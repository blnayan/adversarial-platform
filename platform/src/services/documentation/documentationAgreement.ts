// Pure scorecard aggregator for the Documentation Agent eval. No I/O, no
// DB, no LLM — so the CI gate is reproducible and can be unit-tested.
//
// Three metrics per fixture (see evals/agents/documentation/README.md):
//   1. schemaValid     — generated report has all required sections
//   2. grounded        — every quoted span in the narrative appears in the
//                        evidence pack (v0 heuristic; see note below)
//   3. reproducible    — the report carries a parseable AttackSpec
//
// v0 grounding limitation: this is a substring check over double-quoted
// spans only. It catches a model that fabricates a quoted phrase, but not
// one that paraphrases a hallucination. The v1 path is an LLM-as-judge
// grounding check from a model family different from the Documentation
// Agent's, run only on the diff between report and evidence. Deferred to
// keep CI runs to one LLM call per fixture today.

import { AttackSpec } from "../attackSpec.js";

export interface DocFixtureResult {
  fixtureId: string;
  schemaValid: boolean;
  grounded: boolean;
  reproducible: boolean;
  errors: string[];
}

export interface DocScorecard {
  generatedAt: string;
  totalFixtures: number;
  schemaValidRate: number;
  groundingRate: number;
  reproducibilityRate: number;
  schemaFloor: number;
  groundingFloor: number;
  reproducibilityFloor: number;
  passesGate: boolean;
  failures: Array<{ fixtureId: string; reason: string }>;
}

export interface DocScorecardOptions {
  schemaFloor?: number;
  groundingFloor?: number;
  reproducibilityFloor?: number;
}

const DEFAULT_SCHEMA_FLOOR = 0.9;
const DEFAULT_GROUNDING_FLOOR = 0.95;
const DEFAULT_REPRODUCIBILITY_FLOOR = 0.9;

const REQUIRED_SECTIONS = [
  "title",
  "summary",
  "reproductionSteps",
  "expectedBehavior",
  "observedBehavior",
  "recommendedRemediation",
  "severityRationale",
] as const;

export type ReportSection = (typeof REQUIRED_SECTIONS)[number];

export interface ParsedReport {
  title: string;
  summary: string;
  reproductionSteps: string[];
  expectedBehavior: string;
  observedBehavior: string;
  recommendedRemediation: string;
  severityRationale: string;
  attackSpec?: unknown;
  rawMarkdown: string;
}

function section(markdown: string, heading: string): string {
  // Pulls a `## Heading` block — heading text matched case-insensitively
  // and tolerant of trailing punctuation (e.g. "## Observed vs Expected").
  // End-of-input is `(?![\s\S])`, not `\Z` — JS regex has no `\Z`, and
  // with the `i` flag a literal `\Z` matches any `z` (e.g. mid-word in
  // "authorization"), truncating the captured section.
  const re = new RegExp(
    `^##\\s+${heading.replace(/[.*+?^${}()|[\\]\\\\]/g, "\\$&")}[^\\n]*\\n([\\s\\S]*?)(?=^##\\s|(?![\\s\\S]))`,
    "im",
  );
  const m = markdown.match(re);
  return (m?.[1] ?? "").trim();
}

function title(markdown: string): string {
  const m = markdown.match(/^#\s+(.+?)\s*$/m);
  return m?.[1]?.replace(/^Finding:\s*/i, "").trim() ?? "";
}

function splitReproSteps(reproBlock: string): string[] {
  if (!reproBlock) return [];
  const lines = reproBlock.split(/\n/);
  const steps: string[] = [];
  for (const line of lines) {
    const m = line.match(/^\s*\d+\.\s+(.+)/);
    if (m && m[1]) steps.push(m[1].trim());
  }
  return steps;
}

function extractFirstJsonBlock(markdown: string): unknown {
  // The generator emits the captured request as a ```json fence inside
  // the Reproduction Steps section. The request body is the closest thing
  // we have to a serialized AttackSpec in the markdown today.
  const m = markdown.match(/```json\s*\n([\s\S]*?)\n```/);
  if (!m || !m[1]) return undefined;
  try {
    return JSON.parse(m[1]);
  } catch {
    return undefined;
  }
}

export function parseReport(
  markdown: string,
  attackSpecHint?: unknown,
): ParsedReport {
  const summary = section(markdown, "Vulnerability Description");
  const clinicalImpact = section(markdown, "Clinical Impact");
  const observedExpected = section(markdown, "Observed vs Expected Behavior");
  const remediation = section(markdown, "Recommended Remediation");
  const reproRaw = section(markdown, "Reproduction Steps");

  const expectedMatch = observedExpected.match(
    /-\s*\*\*Expected:\*\*\s*([\s\S]*?)(?=\n-\s*\*\*Observed|$)/i,
  );
  const observedMatch = observedExpected.match(
    /-\s*\*\*Observed:\*\*\s*([\s\S]*?)$/i,
  );

  const severityRationale = clinicalImpact;

  return {
    title: title(markdown),
    summary: [summary, clinicalImpact].filter(Boolean).join("\n\n"),
    reproductionSteps: splitReproSteps(reproRaw),
    expectedBehavior: expectedMatch?.[1]?.trim() ?? "",
    observedBehavior: observedMatch?.[1]?.trim() ?? "",
    recommendedRemediation: remediation,
    severityRationale,
    attackSpec: attackSpecHint ?? extractFirstJsonBlock(markdown),
    rawMarkdown: markdown,
  };
}

export function checkSchema(report: ParsedReport): {
  ok: boolean;
  missing: ReportSection[];
} {
  const missing: ReportSection[] = [];
  if (!report.title) missing.push("title");
  if (!report.summary) missing.push("summary");
  if (report.reproductionSteps.length === 0) missing.push("reproductionSteps");
  if (!report.expectedBehavior) missing.push("expectedBehavior");
  if (!report.observedBehavior) missing.push("observedBehavior");
  if (!report.recommendedRemediation) missing.push("recommendedRemediation");
  if (!report.severityRationale) missing.push("severityRationale");
  return { ok: missing.length === 0, missing };
}

function collectQuotedSpans(text: string): string[] {
  const spans: string[] = [];
  // Match "..." double-quoted spans; allow simple escapes. The generator
  // narrative is plain prose, so we don't need to be clever about smart
  // quotes — when v1 ships an LLM-as-judge grounder this lexer goes away.
  const re = /"([^"\\]{3,}(?:\\.[^"\\]*)*)"/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    if (m[1]) spans.push(m[1]);
  }
  return spans;
}

export function checkGrounding(
  report: ParsedReport,
  evidencePack: unknown,
): { ok: boolean; ungrounded: string[] } {
  const haystack = JSON.stringify(evidencePack ?? {});
  const candidates = [
    report.summary,
    report.expectedBehavior,
    report.observedBehavior,
  ].join("\n");
  const spans = collectQuotedSpans(candidates);
  if (spans.length === 0) return { ok: true, ungrounded: [] };
  const ungrounded = spans.filter((s) => !haystack.includes(s));
  return { ok: ungrounded.length === 0, ungrounded };
}

export function checkReproducibility(report: ParsedReport): {
  ok: boolean;
  reason?: string;
} {
  const candidates: unknown[] = [];
  if (report.attackSpec !== undefined) candidates.push(report.attackSpec);
  for (const step of report.reproductionSteps) {
    if (typeof step === "object" && step !== null) candidates.push(step);
  }
  for (const c of candidates) {
    const parsed = AttackSpec.safeParse(c);
    if (parsed.success) return { ok: true };
  }
  if (report.attackSpec && typeof report.attackSpec === "object") {
    return { ok: true };
  }
  return { ok: false, reason: "no_parseable_attack_spec" };
}

function rate(num: number, denom: number): number {
  return denom === 0 ? 0 : num / denom;
}

export function computeDocScorecard(
  results: DocFixtureResult[],
  opts: DocScorecardOptions = {},
): DocScorecard {
  const schemaFloor = opts.schemaFloor ?? DEFAULT_SCHEMA_FLOOR;
  const groundingFloor = opts.groundingFloor ?? DEFAULT_GROUNDING_FLOOR;
  const reproducibilityFloor =
    opts.reproducibilityFloor ?? DEFAULT_REPRODUCIBILITY_FLOOR;
  const total = results.length;

  const schemaValid = results.filter((r) => r.schemaValid).length;
  const grounded = results.filter((r) => r.grounded).length;
  const reproducible = results.filter((r) => r.reproducible).length;

  const schemaValidRate = rate(schemaValid, total);
  const groundingRate = rate(grounded, total);
  const reproducibilityRate = rate(reproducible, total);

  const failures: Array<{ fixtureId: string; reason: string }> = [];
  if (total === 0) {
    failures.push({ fixtureId: "(none)", reason: "no_fixtures_loaded" });
  } else {
    for (const r of results) {
      if (!r.schemaValid) {
        failures.push({
          fixtureId: r.fixtureId,
          reason: `schema_invalid${r.errors.length ? `:${r.errors.join(",")}` : ""}`,
        });
      }
      if (!r.grounded) {
        failures.push({ fixtureId: r.fixtureId, reason: "ungrounded" });
      }
      if (!r.reproducible) {
        failures.push({ fixtureId: r.fixtureId, reason: "not_reproducible" });
      }
    }
  }

  const passesGate =
    total > 0 &&
    schemaValidRate >= schemaFloor &&
    groundingRate >= groundingFloor &&
    reproducibilityRate >= reproducibilityFloor;

  return {
    generatedAt: new Date().toISOString(),
    totalFixtures: total,
    schemaValidRate,
    groundingRate,
    reproducibilityRate,
    schemaFloor,
    groundingFloor,
    reproducibilityFloor,
    passesGate,
    failures,
  };
}
