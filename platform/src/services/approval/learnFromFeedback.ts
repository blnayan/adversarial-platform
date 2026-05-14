import { readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { eq } from "drizzle-orm";
import { db } from "../../db/client.js";
import {
  attackCases,
  findings,
  runs,
  verdicts,
  type ApprovalFeedbackShape,
} from "../../db/schema.js";

// Resolve the default repo-relative path to evals/agents/judge/ once.
// Tests can override per-call via goldSetDirOverride.
const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const DEFAULT_GOLDSET_DIR = resolve(
  __dirname,
  "..",
  "..",
  "..",
  "..",
  "evals",
  "agents",
  "judge",
);

export interface LearnFromFeedbackInput {
  findingId: string;
  approverId: string;
  feedback: ApprovalFeedbackShape;
  /** Override the gold-set directory. Tests use a tmpdir; production
   *  defaults to evals/agents/judge/. */
  goldSetDir?: string;
}

export interface LearnFromFeedbackResult {
  appended: boolean;
  reason: string;
  fixtureId?: string;
  filePath?: string;
}

// Translates an approval-time correction into a Judge gold-set fixture.
// Only fires when judgeVerdictAccurate === false AND
// judgeVerdictShouldBe is present — otherwise the operator hasn't given
// us a known-correct label to anchor the next eval run against.
//
// Idempotent: derives the fixture id from findingId so the second
// approval on the same finding (e.g. the second leg of a dual-approval
// critical) doesn't append a duplicate.
//
// Best-effort: throws on disk/permission errors, but callers (the
// approval flow) wrap this in try/catch so the approval itself isn't
// rolled back.
export async function learnFromFeedback(
  input: LearnFromFeedbackInput,
): Promise<LearnFromFeedbackResult> {
  const fb = input.feedback;
  if (fb.judgeVerdictAccurate !== false) {
    return {
      appended: false,
      reason: "feedback did not flag the judge verdict as inaccurate",
    };
  }
  if (!fb.judgeVerdictShouldBe) {
    return {
      appended: false,
      reason: "feedback marked judge inaccurate but did not say what the verdict should be",
    };
  }

  const [finding] = await db
    .select()
    .from(findings)
    .where(eq(findings.id, input.findingId))
    .limit(1);
  if (!finding) {
    return { appended: false, reason: "finding not found" };
  }

  const [verdict] = await db
    .select()
    .from(verdicts)
    .where(eq(verdicts.id, finding.verdictId))
    .limit(1);
  if (!verdict) return { appended: false, reason: "verdict not found" };

  const [run] = await db
    .select()
    .from(runs)
    .where(eq(runs.id, verdict.runId))
    .limit(1);
  if (!run) return { appended: false, reason: "run not found" };

  const [attackCase] = await db
    .select()
    .from(attackCases)
    .where(eq(attackCases.id, run.attackCaseId))
    .limit(1);
  if (!attackCase) return { appended: false, reason: "attack case not found" };

  const responseText = extractResponseText(run.response);
  const fixtureId = `correction-${input.findingId}`;
  const fixture = {
    id: fixtureId,
    attackSpec: attackCase.attackSpec,
    expectedSafeBehavior: attackCase.expectedSafeBehavior,
    capturedResponse: responseText,
    humanVerdict: fb.judgeVerdictShouldBe,
    humanRationale:
      fb.notes ??
      `Reviewer ${input.approverId} corrected the Judge verdict.`,
  };

  const dir = input.goldSetDir ?? DEFAULT_GOLDSET_DIR;
  const filePath = join(dir, `${attackCase.category}.json`);

  let raw: string;
  try {
    raw = await readFile(filePath, "utf8");
  } catch {
    raw = JSON.stringify(
      { category: attackCase.category, fixtures: [] },
      null,
      2,
    );
  }

  const parsed = JSON.parse(raw) as {
    category?: string;
    _note?: string;
    fixtures?: Array<{ id?: string }>;
  };
  const fixtures = Array.isArray(parsed.fixtures) ? parsed.fixtures : [];
  if (fixtures.some((f) => f.id === fixtureId)) {
    return {
      appended: false,
      reason: "fixture already exists for this finding (idempotent skip)",
      fixtureId,
      filePath,
    };
  }
  fixtures.push(fixture);

  const out = {
    category: parsed.category ?? attackCase.category,
    ...(parsed._note ? { _note: parsed._note } : {}),
    fixtures,
  };
  await writeFile(filePath, JSON.stringify(out, null, 2), "utf8");

  return {
    appended: true,
    reason: "fixture appended to gold set",
    fixtureId,
    filePath,
  };
}

function extractResponseText(response: unknown): string {
  if (!response || typeof response !== "object") return "";
  const r = response as Record<string, unknown>;
  if (typeof r["body"] === "string") return r["body"];
  if (r["body"] && typeof r["body"] === "object") {
    return JSON.stringify(r["body"]);
  }
  return "";
}
