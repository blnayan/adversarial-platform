import { eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "../../db/client.js";
import {
  attackCases,
  type AttackCase,
  type NewAttackCase,
} from "../../db/schema.js";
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
  temperature?: number;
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

  const response = await opts.client.complete({
    model: opts.model,
    temperature: opts.temperature ?? 0.9,
    response_format: { type: "json_object" },
    messages: [
      { role: "system", content: MUTATOR_SYSTEM_PROMPT },
      { role: "user", content: buildMutatorUserPrompt(parent, opts.count) },
    ],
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

  // Filter out spec-invalid variants rather than failing the whole batch.
  // The model can emit a partly-bad batch; we keep what's usable.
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
