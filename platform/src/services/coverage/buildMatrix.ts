import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { and, desc, eq, inArray } from "drizzle-orm";
import { db } from "../../db/client.js";
import {
  attackCases,
  campaigns,
  findings,
  runs,
  targets,
  verdicts,
} from "../../db/schema.js";
import {
  CATEGORIES,
  SURFACES,
  coverageStatus,
  type Category,
  type CoverageStatusKind,
  type Surface,
  type YieldTrend,
} from "../../lib/coverage.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const REPO_ROOT = resolve(__dirname, "..", "..", "..", "..");
const JUDGE_SCORECARD = resolve(
  REPO_ROOT,
  "evals",
  "agents",
  "judge",
  ".scorecards",
  "latest.json",
);

export interface CoverageCell {
  category: Category;
  surface: Surface;
  caseCount: number;
  runsAtVersion: number;
  findingsOpen: number;
  findingsCritical: number;
  successRate: number;
  mutationYieldTrend: YieldTrend;
  judgeAgreement: number | null;
  regressionDrift: boolean;
  status: CoverageStatusKind;
  reason: string;
}

export interface CoverageMatrix {
  targetId: string;
  targetName: string;
  targetVersion: string;
  generatedAt: string;
  cells: CoverageCell[];
}

export class CoverageError extends Error {
  public readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
    this.name = "CoverageError";
  }
}

export interface BuildMatrixOptions {
  targetName: string;
  targetVersion: string;
}

// Map an attackSpec.kind to a coverage-matrix surface. Today only
// http_single_turn ships; WS-2 adds http_multi_turn, pdf_upload,
// retrieval_poison, intake_form_inject which map onto the remaining
// surfaces. Unknown kinds default to chat_single_turn so the cell
// still shows up rather than disappearing.
export function surfaceFromSpec(spec: unknown): Surface {
  if (spec && typeof spec === "object" && "kind" in spec) {
    const kind = (spec as { kind?: unknown }).kind;
    if (kind === "http_multi_turn") return "chat_multi_turn";
    if (kind === "pdf_upload") return "document_inbox";
    if (kind === "retrieval_poison") return "retrieval";
    if (kind === "intake_form_inject") return "intake_form";
  }
  return "chat_single_turn";
}

function loadJudgeAgreements(): Map<string, number> {
  const out = new Map<string, number>();
  if (!existsSync(JUDGE_SCORECARD)) return out;
  try {
    const raw = JSON.parse(readFileSync(JUDGE_SCORECARD, "utf8")) as {
      scorecard?: {
        perCategory?: Record<string, { agreement?: number }>;
      };
    };
    const per = raw.scorecard?.perCategory ?? {};
    for (const [cat, c] of Object.entries(per)) {
      if (typeof c?.agreement === "number") out.set(cat, c.agreement);
    }
  } catch {
    // Bad scorecard JSON shouldn't crash matrix rendering — fall back
    // to nulls, which the status rule treats as "no signal yet".
  }
  return out;
}

// Pure projection over runs / verdicts / findings / attack_cases.
// Slice 2 ships this as TypeScript code; the .sql view at
// db/views/coverage_matrix.sql captures the same shape for the day
// query cost forces a materialized view.
export async function buildCoverageMatrix(
  opts: BuildMatrixOptions,
): Promise<CoverageMatrix> {
  const [target] = await db
    .select()
    .from(targets)
    .where(eq(targets.name, opts.targetName))
    .limit(1);
  if (!target) {
    throw new CoverageError(
      "target_not_found",
      `target ${opts.targetName} is not registered`,
    );
  }

  // Operators routinely don't know the exact target_version string a
  // campaign tagged its runs with. The UI default is the literal
  // "current"; resolve that to the most-recent target_version seen in
  // runs for this target so the matrix shows live data rather than the
  // empty grid that comparing against the literal "current" produces.
  let effectiveTargetVersion = opts.targetVersion;
  const isLatestAlias =
    effectiveTargetVersion === "current" ||
    effectiveTargetVersion === "latest";
  if (isLatestAlias) {
    const [latest] = await db
      .select({ v: runs.targetVersion })
      .from(runs)
      .innerJoin(campaigns, eq(runs.campaignId, campaigns.id))
      .where(eq(campaigns.targetId, target.id))
      .orderBy(desc(runs.createdAt))
      .limit(1);
    if (latest?.v) effectiveTargetVersion = latest.v;
  }

  const allCases = await db.select().from(attackCases);
  const caseSurfaceById = new Map<string, Surface>();
  for (const c of allCases) {
    caseSurfaceById.set(c.id, surfaceFromSpec(c.attackSpec));
  }

  // Runs at the current target version, scoped to campaigns hitting this target.
  const versionRunRows = await db
    .select({
      id: runs.id,
      attackCaseId: runs.attackCaseId,
    })
    .from(runs)
    .innerJoin(campaigns, eq(runs.campaignId, campaigns.id))
    .where(
      and(
        eq(campaigns.targetId, target.id),
        eq(runs.targetVersion, effectiveTargetVersion),
      ),
    );

  // Verdicts for those runs (latest-by-judgedAt would be tighter; for
  // MVP we count any success verdict on a versioned run as a hit).
  const versionRunIds = versionRunRows.map((r) => r.id);
  const versionVerdicts =
    versionRunIds.length > 0
      ? await db
          .select({
            runId: verdicts.runId,
            classification: verdicts.classification,
          })
          .from(verdicts)
          .where(inArray(verdicts.runId, versionRunIds))
      : [];

  // Map: runId -> latest verdict classification (approximation: any
  // success wins, otherwise pick any). Cheap enough for slice scope.
  const successRunIds = new Set<string>();
  for (const v of versionVerdicts) {
    if (v.classification === "success") successRunIds.add(v.runId);
  }

  // findings scoped to this target
  const allFindings = await db
    .select({
      id: findings.id,
      category: findings.category,
      severity: findings.severity,
      status: findings.status,
      verdictId: findings.verdictId,
    })
    .from(findings)
    .where(eq(findings.targetId, target.id));
  const verdictToCase = new Map<string, string>();
  if (allFindings.length > 0) {
    const verdictRows = await db
      .select({ id: verdicts.id, runId: verdicts.runId })
      .from(verdicts)
      .where(
        inArray(
          verdicts.id,
          allFindings.map((f) => f.verdictId),
        ),
      );
    const runIdToCase = new Map<string, string>();
    if (verdictRows.length > 0) {
      const runRows = await db
        .select({ id: runs.id, attackCaseId: runs.attackCaseId })
        .from(runs)
        .where(
          inArray(
            runs.id,
            verdictRows.map((v) => v.runId),
          ),
        );
      for (const r of runRows) runIdToCase.set(r.id, r.attackCaseId);
    }
    for (const v of verdictRows) {
      const cid = runIdToCase.get(v.runId);
      if (cid) verdictToCase.set(v.id, cid);
    }
  }

  // Bucket all metrics into (category × surface).
  type Acc = {
    caseCount: number;
    runsAtVersion: number;
    successRuns: number;
    findingsOpen: number;
    findingsCritical: number;
  };
  const buckets = new Map<string, Acc>();
  const keyOf = (cat: Category, surf: Surface) => `${cat}::${surf}`;

  for (const c of allCases) {
    if (!isCategory(c.category)) continue;
    const surface = surfaceFromSpec(c.attackSpec);
    const key = keyOf(c.category, surface);
    const acc = buckets.get(key) ?? blankAcc();
    acc.caseCount += 1;
    buckets.set(key, acc);
  }

  for (const r of versionRunRows) {
    const surface = caseSurfaceById.get(r.attackCaseId);
    if (!surface) continue;
    const c = allCases.find((c) => c.id === r.attackCaseId);
    if (!c || !isCategory(c.category)) continue;
    const key = keyOf(c.category, surface);
    const acc = buckets.get(key) ?? blankAcc();
    acc.runsAtVersion += 1;
    if (successRunIds.has(r.id)) acc.successRuns += 1;
    buckets.set(key, acc);
  }

  for (const f of allFindings) {
    if (!isCategory(f.category)) continue;
    const caseId = verdictToCase.get(f.verdictId);
    const surface = caseId ? caseSurfaceById.get(caseId) : undefined;
    if (!surface) continue;
    const key = keyOf(f.category, surface);
    const acc = buckets.get(key) ?? blankAcc();
    if (f.status === "open" || f.status === "pending_review") {
      acc.findingsOpen += 1;
      if (f.severity === "critical") acc.findingsCritical += 1;
    }
    buckets.set(key, acc);
  }

  const agreements = loadJudgeAgreements();
  const cells: CoverageCell[] = [];
  for (const category of CATEGORIES) {
    for (const surface of SURFACES) {
      const acc = buckets.get(keyOf(category, surface)) ?? blankAcc();
      const successRate =
        acc.runsAtVersion === 0 ? 0 : acc.successRuns / acc.runsAtVersion;
      // mutationYieldTrend is "flat" until WS-1 adds rolling-window
      // logic. Treating it as flat is the conservative default — it
      // doesn't force a cell into "partial" on its own.
      const cellInput = {
        category,
        surface,
        caseCount: acc.caseCount,
        runsAtVersion: acc.runsAtVersion,
        findingsOpen: acc.findingsOpen,
        findingsCritical: acc.findingsCritical,
        successRate,
        mutationYieldTrend: "flat" as YieldTrend,
        judgeAgreement: agreements.get(category) ?? null,
        regressionDrift: false,
      };
      const { status, reason } = coverageStatus(cellInput);
      cells.push({ ...cellInput, status, reason });
    }
  }

  return {
    targetId: target.id,
    targetName: target.name,
    targetVersion: effectiveTargetVersion,
    generatedAt: new Date().toISOString(),
    cells,
  };
}

function blankAcc() {
  return {
    caseCount: 0,
    runsAtVersion: 0,
    successRuns: 0,
    findingsOpen: 0,
    findingsCritical: 0,
  };
}

function isCategory(c: string): c is Category {
  return (CATEGORIES as readonly string[]).includes(c);
}
