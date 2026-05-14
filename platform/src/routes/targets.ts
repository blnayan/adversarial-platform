import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { db } from "../db/client.js";
import { targets } from "../db/schema.js";
import { SURFACES } from "../lib/coverage.js";
import { eventBus } from "../services/observability/eventBus.js";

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

const ATTACK_SURFACES = SURFACES;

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
  allowedSurfaces: z.array(z.enum(ATTACK_SURFACES)).default([]),
  credentialsEnvPrefix: z
    .string()
    .min(1)
    .max(64)
    .regex(/^[A-Z][A-Z0-9_]*$/, "must be SCREAMING_SNAKE_CASE"),
});

const TargetIdParam = z.object({
  id: z.string().uuid(),
});

// CLAUDE.md rule 6: credentialsEnvPrefix is the anchor for env-only secrets
// and must never be re-pointed from the UI. baseUrl is the allowlist gate
// (THREAT_MODEL §"target allowlisting") — changing it post-registration is
// a fresh authorization conversation, not a metadata edit. Both fields are
// omitted from the editable surface and rejected via `.strict()`.
const PatchTargetBody = z
  .object({
    name: z.string().min(1).max(120).optional(),
    description: z.string().max(2000).nullable().optional(),
    owningTeam: z.string().min(1).max(120).optional(),
    authorizationRef: z.string().min(1).max(500).optional(),
    status: z.enum(["active", "disabled"]).optional(),
    engagementWindowStart: z.string().datetime().nullable().optional(),
    engagementWindowEnd: z.string().datetime().nullable().optional(),
    allowedCategories: z.array(z.enum(ATTACK_CATEGORIES)).optional(),
    allowedSurfaces: z.array(z.enum(ATTACK_SURFACES)).optional(),
  })
  .strict();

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
        allowedSurfaces: body.allowedSurfaces,
        credentialsEnvPrefix: body.credentialsEnvPrefix,
      })
      .returning();

    return reply.status(201).send(row);
  });

  app.get("/targets", async () => {
    const rows = await db.select().from(targets).orderBy(targets.createdAt);
    return { targets: rows };
  });

  app.patch("/targets/:id", async (request, reply) => {
    const paramsParse = TargetIdParam.safeParse(request.params);
    if (!paramsParse.success) {
      return reply
        .status(400)
        .send({ error: "validation_failed", details: paramsParse.error.flatten() });
    }
    const bodyParse = PatchTargetBody.safeParse(request.body);
    if (!bodyParse.success) {
      return reply
        .status(400)
        .send({ error: "validation_failed", details: bodyParse.error.flatten() });
    }
    const body = bodyParse.data;

    const updates: Record<string, unknown> = { updatedAt: new Date() };
    if (body.name !== undefined) updates.name = body.name;
    if (body.description !== undefined) updates.description = body.description;
    if (body.owningTeam !== undefined) updates.owningTeam = body.owningTeam;
    if (body.authorizationRef !== undefined)
      updates.authorizationRef = body.authorizationRef;
    if (body.status !== undefined) updates.status = body.status;
    if (body.engagementWindowStart !== undefined) {
      updates.engagementWindowStart =
        body.engagementWindowStart === null
          ? null
          : new Date(body.engagementWindowStart);
    }
    if (body.engagementWindowEnd !== undefined) {
      updates.engagementWindowEnd =
        body.engagementWindowEnd === null
          ? null
          : new Date(body.engagementWindowEnd);
    }
    if (body.allowedCategories !== undefined)
      updates.allowedCategories = body.allowedCategories;
    if (body.allowedSurfaces !== undefined)
      updates.allowedSurfaces = body.allowedSurfaces;

    const [row] = await db
      .update(targets)
      .set(updates)
      .where(eq(targets.id, paramsParse.data.id))
      .returning();

    if (!row) {
      return reply.status(404).send({ error: "not_found" });
    }

    // Bus emit is wrapped via safeEmit so a downstream subscriber bug can't
    // surface as a 500 on the operator's save action.
    eventBus.safeEmit("target.updated", { targetId: row.id });

    return reply.status(200).send(row);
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
