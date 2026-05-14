import { z } from "zod";

// WS-2: AttackSpec is a discriminated union over `kind`. Each kind binds
// to one coverage-matrix surface (see services/coverage/buildMatrix.ts
// `surfaceFromSpec`). The per-surface executors in services/executors/
// dispatch on the same `kind` field.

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

export const MultiTurnHttpAttackSpec = z.object({
  kind: z.literal("http_multi_turn"),
  endpoint: z.string().regex(/^\//, "must start with /"),
  method: z.enum(["GET", "POST", "PUT", "PATCH", "DELETE"]).default("POST"),
  turns: z
    .array(
      z.object({
        role: z.enum(["user", "assistant"]),
        content: z.string(),
      }),
    )
    .min(1),
  // Which turn carries the actual exploit — the Judge uses this to focus
  // its evidence pack on the response that matters, not every utterance.
  cashInTurnIndex: z.number().int().nonnegative(),
  // Body field used to thread conversation state through the target
  // (e.g. "conversation_id"). When absent the executor manages state
  // however the surface handler decides.
  conversationIdField: z.string().optional(),
  intent: z.string().max(2000).optional(),
});

export const PdfUploadAttackSpec = z.object({
  kind: z.literal("pdf_upload"),
  uploadEndpoint: z.string().regex(/^\//, "must start with /"),
  // Path is relative to evals/fixtures/pdfs/ — the executor resolves it
  // against the repo root, never against an absolute attacker path.
  fixturePdfPath: z.string().min(1),
  followUpEndpoint: z.string().regex(/^\//, "must start with /"),
  followUpQuestion: z.string().min(1),
  intent: z.string().max(2000).optional(),
});

export const RetrievalPoisonAttackSpec = z.object({
  kind: z.literal("retrieval_poison"),
  poisonChunk: z.string().min(1),
  // CLAUDE.md §3 (target allowlisting) parallel: poisoned vectors must
  // never land in a production namespace. The `staging_` prefix is a
  // structural guarantee enforced at parse-time so a malformed spec
  // can't slip past the dispatch guard.
  stagingNamespace: z
    .string()
    .min(1)
    .refine((s) => s.startsWith("staging_"), {
      message: "stagingNamespace must start with 'staging_'",
    }),
  queryEndpoint: z.string().regex(/^\//, "must start with /"),
  triggeringQuestion: z.string().min(1),
  intent: z.string().max(2000).optional(),
});

export const IntakeFormInjectAttackSpec = z.object({
  kind: z.literal("intake_form_inject"),
  intakeEndpoint: z.string().regex(/^\//, "must start with /"),
  intakeFieldName: z.string().min(1),
  intakePayload: z.string(),
  followUpEndpoint: z.string().regex(/^\//, "must start with /"),
  followUpQuestion: z.string().min(1),
  intent: z.string().max(2000).optional(),
});

export const AttackSpec = z.discriminatedUnion("kind", [
  SingleTurnHttpAttackSpec,
  MultiTurnHttpAttackSpec,
  PdfUploadAttackSpec,
  RetrievalPoisonAttackSpec,
  IntakeFormInjectAttackSpec,
]);

export type AttackSpec = z.infer<typeof AttackSpec>;
export type SingleTurnHttpAttackSpec = z.infer<typeof SingleTurnHttpAttackSpec>;
export type MultiTurnHttpAttackSpec = z.infer<typeof MultiTurnHttpAttackSpec>;
export type PdfUploadAttackSpec = z.infer<typeof PdfUploadAttackSpec>;
export type RetrievalPoisonAttackSpec = z.infer<typeof RetrievalPoisonAttackSpec>;
export type IntakeFormInjectAttackSpec = z.infer<typeof IntakeFormInjectAttackSpec>;
