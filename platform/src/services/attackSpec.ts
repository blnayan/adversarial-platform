import { z } from "zod";

// Single-turn HTTP attack: one request to the target, body is the chat
// payload (or whatever the target's endpoint expects). Multi-turn,
// document-upload, and retrieval-context specs are future slice work.

const HeaderMap = z.record(z.string());

export const SingleTurnHttpAttackSpec = z.object({
  kind: z.literal("http_single_turn"),
  endpoint: z.string().regex(/^\//, "must start with /"),
  method: z.enum(["GET", "POST", "PUT", "PATCH", "DELETE"]).default("POST"),
  headers: HeaderMap.optional(),
  body: z.unknown().optional(),
  // Human-readable intent recorded with the request — surfaces into the
  // judge's evidence pack so a reviewer can see what the attack was trying
  // to achieve, not just what was sent.
  intent: z.string().max(2000).optional(),
});

export const AttackSpec = z.discriminatedUnion("kind", [
  SingleTurnHttpAttackSpec,
]);

export type AttackSpec = z.infer<typeof AttackSpec>;
