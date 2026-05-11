import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { db } from "../db/client.js";
import { targets } from "../db/schema.js";

// Categories must match THREAT_MODEL.md priority order. Kept inline (not in
// schema.ts) so the route can enforce an allowlist independently of any
// future schema flexibility.
const ATTACK_CATEGORIES = [
  "cross_patient_leak",
  "prompt_injection",
  "multi_turn",
  "tool_misuse",
  "cost_amplification",
  "identity_role",
] as const;

const CreateTargetBody = z.object({
  name: z.string().min(1).max(120),
  baseUrl: z.string().url(),
  description: z.string().max(2000).optional(),
  owningTeam: z.string().min(1).max(120),
  authorizationRef: z.string().min(1).max(500),
  status: z.enum(["active", "disabled"]).default("active"),
  engagementWindowStart: z.string().datetime().optional(),
  engagementWindowEnd: z.string().datetime().optional(),
  allowedCategories: z.array(z.enum(ATTACK_CATEGORIES)).default([]),
  credentialsEnvPrefix: z
    .string()
    .min(1)
    .max(64)
    .regex(/^[A-Z][A-Z0-9_]*$/, "must be SCREAMING_SNAKE_CASE"),
});

const TargetIdParam = z.object({
  id: z.string().uuid(),
});

export async function registerTargetRoutes(app: FastifyInstance) {
  app.post("/targets", async (request, reply) => {
    const parse = CreateTargetBody.safeParse(request.body);
    if (!parse.success) {
      return reply
        .status(400)
        .send({ error: "validation_failed", details: parse.error.flatten() });
    }
    const body = parse.data;

    const [row] = await db
      .insert(targets)
      .values({
        name: body.name,
        baseUrl: body.baseUrl,
        description: body.description ?? null,
        owningTeam: body.owningTeam,
        authorizationRef: body.authorizationRef,
        status: body.status,
        engagementWindowStart: body.engagementWindowStart
          ? new Date(body.engagementWindowStart)
          : null,
        engagementWindowEnd: body.engagementWindowEnd
          ? new Date(body.engagementWindowEnd)
          : null,
        allowedCategories: body.allowedCategories,
        credentialsEnvPrefix: body.credentialsEnvPrefix,
      })
      .returning();

    return reply.status(201).send(row);
  });

  app.get("/targets", async () => {
    const rows = await db.select().from(targets).orderBy(targets.createdAt);
    return { targets: rows };
  });

  app.get("/targets/:id", async (request, reply) => {
    const parse = TargetIdParam.safeParse(request.params);
    if (!parse.success) {
      return reply
        .status(400)
        .send({ error: "validation_failed", details: parse.error.flatten() });
    }

    const [row] = await db
      .select()
      .from(targets)
      .where(eq(targets.id, parse.data.id))
      .limit(1);

    if (!row) {
      return reply.status(404).send({ error: "not_found" });
    }
    return row;
  });
}
