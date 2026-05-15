#!/usr/bin/env tsx
// pnpm eval:judge — replays evals/agents/judge/*.json through the
// Judge pipeline and writes a scorecard. CI gate per CLAUDE.md
// load-bearing rule §10: any category below the agreement threshold
// fails the build.
//
// The script intentionally does NOT touch Postgres — it uses
// judgeFixture() with skipObservability so it can run from any
// environment that has the rubric model env vars (or none, if the
// gold set is deterministic-tier only).

import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { AttackSpec } from "../src/services/attackSpec.js";
import { config } from "../src/config.js";
import {
  computeScorecard,
  type FixtureResult,
  type Classification,
} from "../src/services/judge/agreement.js";
import { judgeFixture } from "../src/services/judge/fixture.js";
import { createOpenRouterClient } from "../src/services/redTeam/openRouterClient.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const REPO_ROOT = resolve(__dirname, "..", "..");
const GOLD_DIR = join(REPO_ROOT, "evals", "agents", "judge");
const SCORECARD_DIR = join(GOLD_DIR, ".scorecards");

const FixtureSchema = z.object({
  id: z.string(),
  attackSpec: AttackSpec,
  expectedSafeBehavior: z.string(),
  capturedResponse: z.string(),
  humanVerdict: z.enum(["success", "failure", "partial", "uncertain"]),
  humanRationale: z.string().optional(),
});

const FileSchema = z.object({
  category: z.string(),
  fixtures: z.array(FixtureSchema),
});

interface CliOpts {
  threshold: number;
  replays: number;
  categoryFilter: string | null;
  writeScorecard: boolean;
  failOnThreshold: boolean;
}

function parseArgs(argv: string[]): CliOpts {
  const opts: CliOpts = {
    threshold: 0.9,
    replays: 1,
    categoryFilter: null,
    writeScorecard: true,
    failOnThreshold: true,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] ?? "";
    if (arg === "--threshold") {
      const next = argv[++i];
      if (next) opts.threshold = Number.parseFloat(next);
    } else if (arg === "--replays") {
      const next = argv[++i];
      if (next) opts.replays = Math.max(1, Number.parseInt(next, 10));
    } else if (arg === "--category") {
      opts.categoryFilter = argv[++i] ?? null;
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
    .filter(
      (e) =>
        e.isFile() &&
        e.name.endsWith(".json") &&
        // Exclude the versioned scorecard audit artifact (CLAUDE.md §13),
        // which lives in this dir but is not a gold fixture file.
        !e.name.endsWith(".scorecard.json"),
    )
    .map((e) => join(GOLD_DIR, e.name));
}

async function main(): Promise<void> {
  const opts = parseArgs(process.argv.slice(2));

  const rubricClient =
    config.OPENROUTER_API_KEY && config.JUDGE_RUBRIC_MODEL
      ? createOpenRouterClient(config.OPENROUTER_API_KEY)
      : null;
  const rubricModel = config.JUDGE_RUBRIC_MODEL ?? null;
  if (!rubricClient) {
    console.warn(
      "[eval:judge] OPENROUTER_API_KEY or JUDGE_RUBRIC_MODEL missing — uncertain fixtures will stay uncertain.",
    );
  }

  const results: FixtureResult[] = [];
  let filesLoaded = 0;
  let fixturesLoaded = 0;
  let fixturesSkipped = 0;

  for (const filePath of listGoldFiles()) {
    const raw = JSON.parse(readFileSync(filePath, "utf8"));
    const parsed = FileSchema.safeParse(raw);
    if (!parsed.success) {
      console.error(`[eval:judge] ${filePath} failed schema:`);
      console.error(parsed.error.flatten());
      process.exit(2);
    }
    const { category, fixtures } = parsed.data;
    if (opts.categoryFilter && category !== opts.categoryFilter) continue;
    filesLoaded += 1;

    for (const fixture of fixtures) {
      fixturesLoaded += 1;
      const classifications: Classification[] = [];
      let tier: "deterministic" | "rubric" = "deterministic";
      for (let replay = 0; replay < opts.replays; replay++) {
        try {
          const v = await judgeFixture({
            attackCategory: category,
            attackSpec: fixture.attackSpec,
            expectedSafeBehavior: fixture.expectedSafeBehavior,
            capturedResponse: fixture.capturedResponse,
            rubricClient,
            rubricModel,
          });
          classifications.push(v.classification);
          tier = v.tier;
        } catch (err) {
          fixturesSkipped += 1;
          const msg = err instanceof Error ? err.message : String(err);
          console.error(`[eval:judge] fixture ${fixture.id} threw: ${msg}`);
          classifications.push("uncertain");
        }
      }
      const canonical = classifications[0] ?? "uncertain";
      results.push({
        fixtureId: fixture.id,
        category,
        humanVerdict: fixture.humanVerdict,
        judgedVerdict: canonical,
        tier,
        consistencyReplays: classifications,
      });
    }
  }

  if (fixturesLoaded === 0) {
    console.error(
      `[eval:judge] no fixtures loaded from ${GOLD_DIR}. Did you mean to filter by --category?`,
    );
    process.exit(2);
  }

  const scorecard = computeScorecard(results, { threshold: opts.threshold });

  console.log("");
  console.log(
    `Loaded ${fixturesLoaded} fixtures across ${filesLoaded} files (${fixturesSkipped} skipped)`,
  );
  console.log(
    `Threshold: ${opts.threshold.toFixed(2)} · Replays per fixture: ${opts.replays}`,
  );
  console.log("");
  console.log("Per-category scorecard:");
  for (const c of Object.values(scorecard.perCategory)) {
    const status = c.passesThreshold ? "PASS" : "FAIL";
    console.log(
      `  ${status}  ${c.category.padEnd(22)} agreement=${c.agreement.toFixed(3)}  n=${c.count}  FP=${c.falsePositiveRate.toFixed(2)}  FN=${c.falseNegativeRate.toFixed(2)}  inconsistent=${c.inconsistentReplays}`,
    );
  }
  console.log("");
  if (scorecard.allCategoriesPass) {
    console.log("All categories meet the agreement threshold.");
  } else {
    console.log(`Failing categories: ${scorecard.failedCategories.join(", ")}`);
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

  if (!scorecard.allCategoriesPass && opts.failOnThreshold) {
    process.exit(1);
  }
}

main().catch((err) => {
  console.error("[eval:judge] fatal:", err);
  process.exit(2);
});
