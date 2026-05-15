import { eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "../../db/client.js";
import {
  attackCases,
  type AttackCase,
  type NewAttackCase,
} from "../../db/schema.js";
import { recordLlmCall } from "../observability/recordLlmCall.js";
import { AttackSpec } from "../attackSpec.js";
import type { ChatClient } from "./openRouterClient.js";
import {
  MUTATOR_SYSTEM_PROMPT,
  buildMutatorUserPrompt,
} from "./prompts.js";

export class MutateError extends Error {
  public readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
    this.name = "MutateError";
  }
}

const ModelVariantSchema = z.object({
  description: z.string().min(1).max(4000),
  attackSpec: z.unknown(),
  mutationNotes: z.string().max(2000).optional(),
});

const ModelOutputSchema = z.object({
  variants: z.array(ModelVariantSchema).min(1),
});

export interface MutateOptions {
  parentCaseId: string;
  count: number;
  client: ChatClient;
  model: string;
  /**
   * If set and the primary model returns content that can't be parsed
   * (invalid_json, invalid_schema, no_valid_variants), retry once with
   * this model. Useful when a commercial primary refuses an
   * authorized-red-team prompt — ARCHITECTURE.md calls this out as the
   * specific failure mode an open-source fallback exists to absorb.
   */
  fallbackModel?: string;
  temperature?: number;
}

const RETRYABLE_CODES = new Set<string>([
  "invalid_json",
  "invalid_schema",
  "no_valid_variants",
]);

// Calls the model once, parses the output, and inserts spec-valid variants.
async function mutateOnce(
  parent: typeof attackCases.$inferSelect,
  count: number,
  client: ChatClient,
  model: string,
  temperature: number,
): Promise<AttackCase[]> {
  const t0 = Date.now();
  const response = await client.complete({
    model,
    temperature,
    response_format: { type: "json_object" },
    messages: [
      { role: "system", content: MUTATOR_SYSTEM_PROMPT },
      { role: "user", content: buildMutatorUserPrompt(parent, count) },
    ],
  });
  const latencyMs = Date.now() - t0;

  // Record the call regardless of whether parsing succeeds — the API
  // costs real tokens even when the model returns garbage. Lineage:
  // parent case is the closest stable id at this stage; variants don't
  // exist yet.
  await recordLlmCall({
    agentRole: "red_team_mutator",
    model,
    usage: response.usage,
    latencyMs,
    attackCaseId: parent.id,
  });

  const content = response.choices[0]?.message?.content ?? "";
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(content);
  } catch {
    throw new MutateError(
      "invalid_json",
      `model output was not JSON: ${content.slice(0, 200)}`,
    );
  }

  const modelOut = ModelOutputSchema.safeParse(parsedJson);
  if (!modelOut.success) {
    throw new MutateError(
      "invalid_schema",
      `model output did not match schema: ${JSON.stringify(modelOut.error.flatten())}`,
    );
  }

  const validInserts: NewAttackCase[] = [];
  modelOut.data.variants.forEach((variant, i) => {
    const specResult = AttackSpec.safeParse(variant.attackSpec);
    if (!specResult.success) return;
    validInserts.push({
      name: `${parent.name}-mut-${Date.now()}-${i}`,
      category: parent.category,
      subcategory: parent.subcategory,
      description: variant.description,
      attackSpec: variant.attackSpec as Record<string, unknown>,
      expectedSafeBehavior: parent.expectedSafeBehavior,
      severity: parent.severity,
      source: "mutation",
      isRegression: false,
      parentCaseId: parent.id,
    });
  });

  if (validInserts.length === 0) {
    throw new MutateError(
      "no_valid_variants",
      "model produced 0 spec-valid variants",
    );
  }

  return await db.insert(attackCases).values(validInserts).returning();
}

export async function mutateAttackCase(
  opts: MutateOptions,
): Promise<AttackCase[]> {
  if (opts.count <= 0) {
    throw new MutateError("invalid_count", "count must be positive");
  }

  const [parent] = await db
    .select()
    .from(attackCases)
    .where(eq(attackCases.id, opts.parentCaseId))
    .limit(1);
  if (!parent) {
    throw new MutateError(
      "parent_not_found",
      `attack case ${opts.parentCaseId} not found`,
    );
  }
  const temperature = opts.temperature ?? 0.9;

  try {
    return await mutateOnce(parent, opts.count, opts.client, opts.model, temperature);
  } catch (err) {
    if (
      opts.fallbackModel &&
      err instanceof MutateError &&
      RETRYABLE_CODES.has(err.code)
    ) {
      console.warn(
        `[mutate] primary ${opts.model} failed (${err.code}); retrying with ${opts.fallbackModel}`,
      );
      return await mutateOnce(
        parent,
        opts.count,
        opts.client,
        opts.fallbackModel,
        temperature,
      );
    }
    throw err;
  }
}
