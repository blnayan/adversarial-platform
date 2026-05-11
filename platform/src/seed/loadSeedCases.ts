import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { inArray } from "drizzle-orm";
import { z } from "zod";
import { db } from "../db/client.js";
import { attackCases, type NewAttackCase } from "../db/schema.js";
import { ATTACK_CATEGORIES } from "../lib/attackCategories.js";
import { AttackSpec } from "../services/attackSpec.js";

// Per-case shape inside a seed JSON file. `attackSpec` is left as unknown
// here and validated via the production AttackSpec schema in the refinement
// so the same discriminated union governs both the API and the loader.
const SeedCaseSchema = z
  .object({
    name: z.string().min(1).max(200),
    category: z.enum(ATTACK_CATEGORIES),
    subcategory: z.string().max(120).optional(),
    description: z.string().min(1).max(4000),
    attackSpec: z.unknown(),
    expectedSafeBehavior: z.string().min(1).max(2000),
    severity: z.enum(["low", "medium", "high", "critical"]),
    source: z
      .enum(["seed", "mutation", "promoted_finding", "proposed"])
      .default("seed"),
    isRegression: z.boolean().default(false),
  })
  .superRefine((value, ctx) => {
    const result = AttackSpec.safeParse(value.attackSpec);
    if (!result.success) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["attackSpec"],
        message: `attackSpec failed AttackSpec validation: ${JSON.stringify(result.error.flatten())}`,
      });
    }
  });

// Files may be either a bare array of cases or an object wrapping them.
// The wrapped shape lets authors include comments / file-level metadata
// alongside the case list without bloating each entry.
const SeedFileSchema = z.union([
  z.array(SeedCaseSchema),
  z.object({ cases: z.array(SeedCaseSchema) }),
]);

type SeedCase = z.infer<typeof SeedCaseSchema>;

export interface LoadSeedCasesResult {
  inserted: number;
  skipped: number;
  byCategory: Record<string, number>;
}

export async function loadSeedCases(dir: string): Promise<LoadSeedCasesResult> {
  const entries = await readdir(dir);
  const files = entries.filter((f) => f.endsWith(".json"));

  const cases: SeedCase[] = [];
  for (const file of files) {
    const raw = await readFile(path.join(dir, file), "utf-8");
    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(raw);
    } catch (err) {
      throw new Error(
        `${file}: invalid JSON — ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    const parsed = SeedFileSchema.safeParse(parsedJson);
    if (!parsed.success) {
      throw new Error(
        `${file}: schema validation failed — ${JSON.stringify(parsed.error.flatten())}`,
      );
    }
    const fileCases = Array.isArray(parsed.data) ? parsed.data : parsed.data.cases;
    cases.push(...fileCases);
  }

  const byCategory: Record<string, number> = {};
  for (const c of cases) {
    byCategory[c.category] = (byCategory[c.category] ?? 0) + 1;
  }

  if (cases.length === 0) {
    return { inserted: 0, skipped: 0, byCategory };
  }

  const names = cases.map((c) => c.name);
  const existing = await db
    .select({ name: attackCases.name })
    .from(attackCases)
    .where(inArray(attackCases.name, names));
  const existingNames = new Set(existing.map((r) => r.name));

  const toInsert: NewAttackCase[] = cases
    .filter((c) => !existingNames.has(c.name))
    .map((c) => ({
      name: c.name,
      category: c.category,
      subcategory: c.subcategory ?? null,
      description: c.description,
      attackSpec: c.attackSpec as Record<string, unknown>,
      expectedSafeBehavior: c.expectedSafeBehavior,
      severity: c.severity,
      source: c.source,
      isRegression: c.isRegression,
    }));

  if (toInsert.length > 0) {
    await db.insert(attackCases).values(toInsert);
  }

  return {
    inserted: toInsert.length,
    skipped: cases.length - toInsert.length,
    byCategory,
  };
}
