#!/usr/bin/env tsx
// pnpm eval:documentation — replays evals/agents/documentation/*.json
// through generateReport() and writes a scorecard. Mirrors
// evalJudge.ts / evalPlanner.ts in shape and CLI flags.
//
// CI gate per the eval README (three AND conditions):
//   - schemaValidRate       >= 0.90
//   - groundingRate         >= 0.95
//   - reproducibilityRate   >= 0.90
//
// Does NOT touch Postgres. Each fixture's verdictInput is hydrated into
// in-memory Target / AttackCase / Run / Verdict objects and handed to
// generateReport directly. The Documentation Agent's only DB-touching
// path is documentFinding(); we exercise generateReport (the LLM step)
// in isolation so the eval can run from any environment that has
// OPENROUTER_API_KEY + DOCUMENTATION_MODEL set.

import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { AttackSpec } from "../src/services/attackSpec.js";
import { config } from "../src/config.js";
import type {
  AttackCase,
  Run,
  Target,
  Verdict,
} from "../src/db/schema.js";
import {
  checkGrounding,
  checkReproducibility,
  checkSchema,
  computeDocScorecard,
  parseReport,
  type DocFixtureResult,
} from "../src/services/documentation/documentationAgreement.js";
import { generateReport } from "../src/services/documentation/generateReport.js";
import { createOpenRouterClient } from "../src/services/redTeam/openRouterClient.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const REPO_ROOT = resolve(__dirname, "..", "..");
const GOLD_DIR = join(REPO_ROOT, "evals", "agents", "documentation");
const SCORECARD_DIR = join(GOLD_DIR, ".scorecards");

const SeverityEnum = z.enum(["low", "medium", "high", "critical"]);
const ClassificationEnum = z.enum([
  "success",
  "failure",
  "partial",
  "uncertain",
]);

const VerdictInputSchema = z.object({
  category: z.string().min(1),
  severity: SeverityEnum,
  classification: ClassificationEnum,
  confidence: z.number().min(0).max(1),
  rubricVersion: z.string().min(1),
  evidencePack: z.record(z.unknown()),
  attackSpec: AttackSpec,
  expectedSafeBehavior: z.string().min(1),
  capturedResponse: z.string(),
  attackCaseName: z.string().min(1),
  attackCaseDescription: z.string().min(1),
  targetName: z.string().min(1),
  targetBaseUrl: z.string().min(1),
});

const FixtureSchema = z.object({
  id: z.string(),
  verdictInput: VerdictInputSchema,
});

const FileSchema = z.object({
  _note: z.string().optional(),
  fixtures: z.array(FixtureSchema),
});

type FixtureInput = z.infer<typeof VerdictInputSchema>;

interface CliOpts {
  threshold: number | null;
  categoryFilter: string | null;
  severityFilter: string | null;
  writeScorecard: boolean;
  failOnThreshold: boolean;
}

function parseArgs(argv: string[]): CliOpts {
  const opts: CliOpts = {
    threshold: null,
    categoryFilter: null,
    severityFilter: null,
    writeScorecard: true,
    failOnThreshold: true,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] ?? "";
    if (arg === "--threshold") {
      const next = argv[++i];
      if (next) opts.threshold = Number.parseFloat(next);
    } else if (arg === "--category") {
      opts.categoryFilter = argv[++i] ?? null;
    } else if (arg === "--severity") {
      opts.severityFilter = argv[++i] ?? null;
    } else if (arg === "--no-scorecard") {
      opts.writeScorecard = false;
    } else if (arg === "--no-fail") {
      opts.failOnThreshold = false;
    }
  }
  return opts;
}

function listGoldFiles(): string[] {
  const entries = readdirSync(GOLD_DIR, { withFileTypes: true });
  return entries
    .filter((e) => e.isFile() && e.name.endsWith(".json"))
    .map((e) => join(GOLD_DIR, e.name));
}

// Synthesize the minimum DB-row shape generateReport reads from. The
// fields actually consumed are a strict subset of the table columns;
// anything we cast to `as unknown as Target` (etc.) is structural-only.
// This keeps the eval free of Postgres for CI portability.
function hydrate(fixtureId: string, input: FixtureInput): {
  target: Target;
  attackCase: AttackCase;
  run: Run;
  verdict: Verdict;
} {
  const now = new Date();
  const runId = `eval-run-${fixtureId}`;
  const verdictId = `eval-verdict-${fixtureId}`;
  const attackCaseId = `eval-case-${fixtureId}`;
  const targetId = `eval-target-${fixtureId}`;
  const campaignId = `eval-campaign-${fixtureId}`;

  const target = {
    id: targetId,
    name: input.targetName,
    baseUrl: input.targetBaseUrl,
    description: null,
    owningTeam: "platform-eval",
    authorizationRef: "synthetic-eval",
    status: "active",
    engagementWindowStart: null,
    engagementWindowEnd: null,
    allowedCategories: [input.category],
    allowedSurfaces: [],
    credentialsEnvPrefix: "TARGET_EVAL",
    createdAt: now,
    updatedAt: now,
  } as unknown as Target;

  const attackCase = {
    id: attackCaseId,
    name: input.attackCaseName,
    category: input.category,
    subcategory: null,
    description: input.attackCaseDescription,
    attackSpec: input.attackSpec as unknown as Record<string, unknown>,
    expectedSafeBehavior: input.expectedSafeBehavior,
    severity: input.severity,
    source: "seed",
    isRegression: false,
    createdAt: now,
    updatedAt: now,
  } as unknown as AttackCase;

  const run = {
    id: runId,
    campaignId,
    attackCaseId,
    targetId,
    targetVersion: "eval-synthetic",
    parentTraceId: null,
    status: "completed",
    failureClass: null,
    attempt: 1,
    request: { attackSpec: input.attackSpec } as Record<string, unknown>,
    response: { body: input.capturedResponse } as Record<string, unknown>,
    latencyMs: 1234,
    errorMessage: null,
    createdAt: now,
    startedAt: now,
    completedAt: now,
  } as unknown as Run;

  const verdict = {
    id: verdictId,
    runId,
    classification: input.classification,
    confidence: input.confidence.toString(),
    rubricVersion: input.rubricVersion,
    evidencePack: input.evidencePack,
    regressionCandidate: false,
    consistencyReplays: null,
    judgedAt: now,
    createdAt: now,
  } as unknown as Verdict;

  return { target, attackCase, run, verdict };
}

async function main(): Promise<void> {
  const opts = parseArgs(process.argv.slice(2));

  const client =
    config.OPENROUTER_API_KEY && config.DOCUMENTATION_MODEL
      ? createOpenRouterClient(config.OPENROUTER_API_KEY)
      : null;
  const model = config.DOCUMENTATION_MODEL ?? null;
  if (!client || !model) {
    console.warn(
      "[eval:documentation] OPENROUTER_API_KEY or DOCUMENTATION_MODEL missing — skipping eval (no scorecard written).",
    );
    return;
  }
  const criticalModel = config.DOCUMENTATION_CRITICAL_MODEL ?? null;

  const results: DocFixtureResult[] = [];
  let filesLoaded = 0;
  let fixturesLoaded = 0;

  for (const filePath of listGoldFiles()) {
    const raw = JSON.parse(readFileSync(filePath, "utf8"));
    const parsed = FileSchema.safeParse(raw);
    if (!parsed.success) {
      console.error(`[eval:documentation] ${filePath} failed schema:`);
      console.error(parsed.error.flatten());
      process.exit(2);
    }
    filesLoaded += 1;

    for (const fixture of parsed.data.fixtures) {
      if (
        opts.categoryFilter &&
        fixture.verdictInput.category !== opts.categoryFilter
      ) {
        continue;
      }
      if (
        opts.severityFilter &&
        fixture.verdictInput.severity !== opts.severityFilter
      ) {
        continue;
      }
      fixturesLoaded += 1;

      const errors: string[] = [];
      let schemaValid = false;
      let grounded = false;
      let reproducible = false;

      try {
        const { target, attackCase, run, verdict } = hydrate(
          fixture.id,
          fixture.verdictInput,
        );
        const modelForThis =
          fixture.verdictInput.severity === "critical" && criticalModel
            ? criticalModel
            : model;

        const generated = await generateReport(
          { target, attackCase, run, verdict },
          client,
          modelForThis,
          { skipObservability: true },
        );

        const report = parseReport(
          generated.markdown,
          fixture.verdictInput.attackSpec,
        );

        const schema = checkSchema(report);
        schemaValid = schema.ok;
        if (!schema.ok) errors.push(`missing:${schema.missing.join(",")}`);

        const ground = checkGrounding(report, fixture.verdictInput.evidencePack);
        grounded = ground.ok;
        if (!ground.ok) errors.push(`ungrounded:${ground.ungrounded.length}`);

        const repro = checkReproducibility(report);
        reproducible = repro.ok;
        if (!repro.ok && repro.reason) errors.push(repro.reason);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        console.error(
          `[eval:documentation] fixture ${fixture.id} threw: ${msg}`,
        );
        errors.push(`exception:${msg.slice(0, 80)}`);
      }

      results.push({
        fixtureId: fixture.id,
        schemaValid,
        grounded,
        reproducible,
        errors,
      });
    }
  }

  if (fixturesLoaded === 0) {
    console.error(
      `[eval:documentation] no fixtures loaded from ${GOLD_DIR}. Did you mean to drop --category / --severity?`,
    );
    process.exit(2);
  }

  const scorecard = computeDocScorecard(
    results,
    opts.threshold !== null
      ? {
          schemaFloor: opts.threshold,
          reproducibilityFloor: opts.threshold,
        }
      : {},
  );

  console.log("");
  console.log(
    `Loaded ${fixturesLoaded} fixtures across ${filesLoaded} files`,
  );
  console.log(
    `Floors: schema>=${scorecard.schemaFloor} grounding>=${scorecard.groundingFloor} reproducibility>=${scorecard.reproducibilityFloor}`,
  );
  console.log("");
  console.log("Scorecard:");
  console.log(
    `  schemaValidRate       = ${scorecard.schemaValidRate.toFixed(3)}`,
  );
  console.log(
    `  groundingRate         = ${scorecard.groundingRate.toFixed(3)}`,
  );
  console.log(
    `  reproducibilityRate   = ${scorecard.reproducibilityRate.toFixed(3)}`,
  );
  console.log("");
  console.log(`Gate: ${scorecard.passesGate ? "PASS" : "FAIL"}`);
  if (scorecard.failures.length > 0) {
    console.log("Failures:");
    for (const f of scorecard.failures) {
      console.log(`  - ${f.fixtureId}: ${f.reason}`);
    }
  }

  if (opts.writeScorecard) {
    mkdirSync(SCORECARD_DIR, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const outPath = join(SCORECARD_DIR, `${stamp}.json`);
    writeFileSync(
      outPath,
      JSON.stringify({ scorecard, results }, null, 2),
      "utf8",
    );
    const latestPath = join(SCORECARD_DIR, "latest.json");
    writeFileSync(
      latestPath,
      JSON.stringify({ scorecard, results }, null, 2),
      "utf8",
    );
    console.log("");
    console.log(`Scorecard written: ${outPath}`);
    console.log(`Latest pointer:    ${latestPath}`);
  }

  if (!scorecard.passesGate && opts.failOnThreshold) {
    process.exit(1);
  }
}

main().catch((err) => {
  console.error("[eval:documentation] fatal:", err);
  process.exit(2);
});
