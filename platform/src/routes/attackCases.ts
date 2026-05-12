import { desc, eq, sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { db } from "../db/client.js";
import { attackCases, runs, verdicts } from "../db/schema.js";
import { ATTACK_CATEGORIES } from "../lib/attackCategories.js";
import { eventBus } from "../services/observability/eventBus.js";

const CreateAttackCaseBody = z.object({
  name: z.string().min(1).max(200),
  category: z.enum(ATTACK_CATEGORIES),
  subcategory: z.string().max(120).optional(),
  description: z.string().min(1).max(4000),
  // attackSpec shape is validated by the executor at run time against the
  // discriminated union in services/attackSpec.ts — the registry stores it
  // as-is so spec-schema versions can evolve without breaking old cases.
  attackSpec: z.record(z.unknown()),
  expectedSafeBehavior: z.string().min(1).max(2000),
  severity: z.enum(["low", "medium", "high", "critical"]),
  source: z
    .enum(["seed", "mutation", "promoted_finding", "proposed"])
    .default("seed"),
  isRegression: z.boolean().default(false),
});

const IdParam = z.object({ id: z.string().uuid() });

export async function registerAttackCaseRoutes(app: FastifyInstance) {
  app.post("/attack-cases", async (request, reply) => {
    const parse = CreateAttackCaseBody.safeParse(request.body);
    if (!parse.success) {
      return reply
        .status(400)
        .send({ error: "validation_failed", details: parse.error.flatten() });
    }
    const body = parse.data;

    const [row] = await db
      .insert(attackCases)
      .values({
        name: body.name,
        category: body.category,
        subcategory: body.subcategory ?? null,
        description: body.description,
        attackSpec: body.attackSpec,
        expectedSafeBehavior: body.expectedSafeBehavior,
        severity: body.severity,
        source: body.source,
        isRegression: body.isRegression,
      })
      .returning();

    return reply.status(201).send(row);
  });

  // GET /attack-cases — list grouped by source, each row carries a
  // server-computed `runCount` so the UI doesn't need a second round-trip
  // per case. Empty source buckets are still present so the proposed lane
  // always renders even when no proposals exist.
  app.get("/attack-cases", async () => {
    const rows = await db
      .select({
        id: attackCases.id,
        name: attackCases.name,
        category: attackCases.category,
        subcategory: attackCases.subcategory,
        severity: attackCases.severity,
        source: attackCases.source,
        isRegression: attackCases.isRegression,
        createdAt: attackCases.createdAt,
        runCount: sql<number>`COALESCE(COUNT(${runs.id}), 0)::int`,
      })
      .from(attackCases)
      .leftJoin(runs, eq(runs.attackCaseId, attackCases.id))
      .groupBy(attackCases.id)
      .orderBy(desc(attackCases.createdAt));

    type Row = (typeof rows)[number];
    const bySource: Record<
      "seed" | "mutation" | "promoted_finding" | "proposed",
      Row[]
    > = { seed: [], mutation: [], promoted_finding: [], proposed: [] };
    for (const r of rows) {
      bySource[r.source as keyof typeof bySource].push(r);
    }
    return { bySource };
  });

  app.get("/attack-cases/:id", async (request, reply) => {
    const parse = IdParam.safeParse(request.params);
    if (!parse.success) {
      return reply
        .status(400)
        .send({ error: "validation_failed", details: parse.error.flatten() });
    }
    const [row] = await db
      .select()
      .from(attackCases)
      .where(eq(attackCases.id, parse.data.id))
      .limit(1);
    if (!row) {
      return reply.status(404).send({ error: "not_found" });
    }

    // Most-recent 20 runs joined with their verdicts. Lite-mirror shape —
    // same approach the approvals queue uses (slice 5.1) so the UI's
    // RunLite + VerdictLite types apply directly.
    const recentRunRows = await db
      .select({
        run: runs,
        verdict: verdicts,
      })
      .from(runs)
      .leftJoin(verdicts, eq(verdicts.runId, runs.id))
      .where(eq(runs.attackCaseId, parse.data.id))
      .orderBy(desc(runs.createdAt))
      .limit(20);

    const recentRuns = recentRunRows.map((r) => ({
      id: r.run.id,
      campaignId: r.run.campaignId,
      attackCaseId: r.run.attackCaseId,
      targetId: r.run.targetId,
      targetVersion: r.run.targetVersion,
      status: r.run.status,
      latencyMs: r.run.latencyMs,
      createdAt: r.run.createdAt,
      startedAt: r.run.startedAt,
      completedAt: r.run.completedAt,
      verdict: r.verdict
        ? {
            id: r.verdict.id,
            classification: r.verdict.classification,
            confidence: r.verdict.confidence,
            rubricVersion: r.verdict.rubricVersion,
            judgedAt: r.verdict.judgedAt,
          }
        : null,
    }));

    return { ...row, recentRuns };
  });

  app.post("/attack-cases/:id/promote", async (request, reply) => {
    const parse = IdParam.safeParse(request.params);
    if (!parse.success) {
      return reply
        .status(400)
        .send({ error: "validation_failed", details: parse.error.flatten() });
    }
    const [existing] = await db
      .select()
      .from(attackCases)
      .where(eq(attackCases.id, parse.data.id))
      .limit(1);
    if (!existing) return reply.status(404).send({ error: "not_found" });
    if (existing.source !== "proposed") {
      return reply.status(409).send({
        error: "not_proposed",
        message: "only proposed cases can be promoted",
      });
    }
    const [updated] = await db
      .update(attackCases)
      .set({ source: "seed", updatedAt: new Date() })
      .where(eq(attackCases.id, parse.data.id))
      .returning();
    // safeEmit so a listener bug can't 500 the promote request.
    eventBus.safeEmit("attack_case.promoted", {
      attackCaseId: parse.data.id,
    });
    return updated;
  });

  app.post("/attack-cases/:id/reject", async (request, reply) => {
    const parse = IdParam.safeParse(request.params);
    if (!parse.success) {
      return reply
        .status(400)
        .send({ error: "validation_failed", details: parse.error.flatten() });
    }
    const [existing] = await db
      .select()
      .from(attackCases)
      .where(eq(attackCases.id, parse.data.id))
      .limit(1);
    if (!existing) return reply.status(404).send({ error: "not_found" });
    if (existing.source !== "proposed") {
      return reply.status(409).send({
        error: "not_proposed",
        message: "only proposed cases can be rejected",
      });
    }
    // Hard delete — the schema has no `rejected_at` column, and adding
    // one would require a migration outside this slice's scope.
    await db.delete(attackCases).where(eq(attackCases.id, parse.data.id));
    return { ok: true, id: parse.data.id };
  });
}
