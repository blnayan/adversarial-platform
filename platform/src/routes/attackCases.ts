import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { db } from "../db/client.js";
import { attackCases } from "../db/schema.js";
import { ATTACK_CATEGORIES } from "../lib/attackCategories.js";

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
    return row;
  });
}
