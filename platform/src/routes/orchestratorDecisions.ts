import type { FastifyInstance } from "fastify";
import { and, desc, eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "../db/client.js";
import { orchestratorDecisions, targets } from "../db/schema.js";

const Query = z.object({
  targetName: z.string().min(1).max(120).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

export interface OrchestratorDecisionDTO {
  id: string;
  targetId: string;
  targetVersion: string;
  decision: string;
  topCellCategory: string | null;
  topCellSurface: string | null;
  topCellStatus: string | null;
  reason: string;
  campaignId: string | null;
  attackCaseCount: number | null;
  createdAt: string;
}

export async function registerOrchestratorDecisionsRoutes(app: FastifyInstance) {
  app.get("/orchestrator/decisions", async (request, reply) => {
    const parse = Query.safeParse(request.query);
    if (!parse.success) {
      return reply
        .status(400)
        .send({ error: "validation_failed", details: parse.error.flatten() });
    }
    const { targetName, limit } = parse.data;

    try {
      let targetIdFilter: string | null = null;
      if (targetName) {
        const [t] = await db
          .select({ id: targets.id })
          .from(targets)
          .where(eq(targets.name, targetName))
          .limit(1);
        if (!t) {
          // No matching target — return empty rather than 404 so the UI can
          // poll a stale name without flashing an error.
          return reply.status(200).send({ decisions: [] });
        }
        targetIdFilter = t.id;
      }

      const whereExpr = targetIdFilter
        ? and(eq(orchestratorDecisions.targetId, targetIdFilter))
        : undefined;

      const rows = whereExpr
        ? await db
            .select()
            .from(orchestratorDecisions)
            .where(whereExpr)
            .orderBy(desc(orchestratorDecisions.createdAt))
            .limit(limit)
        : await db
            .select()
            .from(orchestratorDecisions)
            .orderBy(desc(orchestratorDecisions.createdAt))
            .limit(limit);

      const decisions: OrchestratorDecisionDTO[] = rows.map((r) => ({
        id: r.id,
        targetId: r.targetId,
        targetVersion: r.targetVersion,
        decision: r.decision,
        topCellCategory: r.topCellCategory,
        topCellSurface: r.topCellSurface,
        topCellStatus: r.topCellStatus,
        reason: r.reason,
        campaignId: r.campaignId,
        attackCaseCount: r.attackCaseCount,
        createdAt: r.createdAt.toISOString(),
      }));

      return reply.status(200).send({ decisions });
    } catch (err) {
      request.log.error({ err }, "listOrchestratorDecisions failed");
      return reply.status(500).send({ error: "internal_error" });
    }
  });
}
