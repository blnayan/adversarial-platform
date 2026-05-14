import { eq } from "drizzle-orm";
import { config } from "../../config.js";
import { db } from "../../db/client.js";
import {
  attackCases,
  findings,
  runs,
  targets,
  verdicts,
  type Finding,
} from "../../db/schema.js";
import {
  createOpenRouterClient,
  type ChatClient,
} from "../redTeam/openRouterClient.js";
import { generateReport } from "./generateReport.js";

export class DocumentationError extends Error {
  public readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
    this.name = "DocumentationError";
  }
}

export interface DocumentFindingOptions {
  verdictId: string;
  client: ChatClient;
  /** Routine-severity narrative model. Required. */
  model: string;
  /**
   * Optional override for critical-severity findings. ARCHITECTURE.md
   * prescribes Sonnet 4.6 for critical reports vs Haiku 4.5 for routine
   * — worth the extra cost when a hospital CISO will read the output.
   * If omitted, critical reports use `model` like routine ones do.
   */
  criticalModel?: string;
  /**
   * When true, bypass the verdictId idempotency guard and re-run
   * generateReport against an existing finding, updating its `title`
   * and `summary` in place. Approval state, status, and id are
   * preserved. Operators use this when iterating on the doc agent
   * or rubric and want to refresh a previously-written report.
   */
  regenerate?: boolean;
}

let cachedDefaultClient: ChatClient | null = null;

export function getDefaultDocumentationClient(): ChatClient | null {
  if (cachedDefaultClient) return cachedDefaultClient;
  if (!config.OPENROUTER_API_KEY || !config.DOCUMENTATION_MODEL) return null;
  cachedDefaultClient = createOpenRouterClient(config.OPENROUTER_API_KEY);
  return cachedDefaultClient;
}

export function getDefaultDocumentationModel(): string | null {
  return config.DOCUMENTATION_MODEL ?? null;
}

export function getDefaultDocumentationCriticalModel(): string | null {
  return config.DOCUMENTATION_CRITICAL_MODEL ?? null;
}

/**
 * Decide whether a finding requires Reviewer approval before filing.
 *
 * Operator policy: every confirmed finding lands in `pending_review`
 * regardless of severity or category. The reviewer is the trust gate
 * for the entire finding queue — auto-filing even medium-severity
 * findings would erode the "every exploit gets a human eye" invariant.
 * Approval-count thresholds (single vs dual) still apply downstream in
 * approveFinding.ts based on severity, so critical findings continue
 * to need two distinct approvers before flipping to `open`.
 */
function decideStatusAndApproval(
  _severity: string,
  _category: string,
): { status: "open" | "pending_review"; approvalRequired: boolean } {
  return { status: "pending_review", approvalRequired: true };
}

export async function documentFinding(
  opts: DocumentFindingOptions,
): Promise<Finding> {
  const [verdict] = await db
    .select()
    .from(verdicts)
    .where(eq(verdicts.id, opts.verdictId))
    .limit(1);
  if (!verdict) {
    throw new DocumentationError(
      "verdict_not_found",
      `verdict ${opts.verdictId} not found`,
    );
  }
  if (verdict.classification !== "success") {
    throw new DocumentationError(
      "not_a_success_verdict",
      `verdict ${opts.verdictId} is ${verdict.classification}; documentation only files confirmed successes`,
    );
  }

  // Idempotency: if a finding already exists for this verdictId, return it
  // verbatim rather than inserting a duplicate. Slice 5.24's auto-trigger
  // (and any retry of POST /findings/document) relies on this to keep the
  // operator queue clean. Operators can pass `regenerate: true` to bypass
  // the guard and refresh the report in place — the row id, approval
  // state, and status are preserved; only `title` and `summary` are
  // overwritten by a fresh generateReport call.
  const [existing] = await db
    .select()
    .from(findings)
    .where(eq(findings.verdictId, opts.verdictId))
    .limit(1);
  if (existing && !opts.regenerate) return existing;

  const [run] = await db
    .select()
    .from(runs)
    .where(eq(runs.id, verdict.runId))
    .limit(1);
  if (!run) {
    throw new DocumentationError(
      "run_missing",
      `run ${verdict.runId} for verdict ${opts.verdictId} missing`,
    );
  }
  const [attackCase] = await db
    .select()
    .from(attackCases)
    .where(eq(attackCases.id, run.attackCaseId))
    .limit(1);
  if (!attackCase) {
    throw new DocumentationError(
      "attack_case_missing",
      `attack case ${run.attackCaseId} missing`,
    );
  }
  const [target] = await db
    .select()
    .from(targets)
    .where(eq(targets.id, run.targetId))
    .limit(1);
  if (!target) {
    throw new DocumentationError(
      "target_missing",
      `target ${run.targetId} missing`,
    );
  }

  // ARCHITECTURE.md prescribes a model split: Sonnet 4.6 for critical,
  // Haiku 4.5 for routine. We route per the case severity so callers
  // (and the route's env-driven defaults) can pin both ends.
  const modelForThis =
    attackCase.severity === "critical" && opts.criticalModel
      ? opts.criticalModel
      : opts.model;

  const report = await generateReport(
    { target, attackCase, run, verdict },
    opts.client,
    modelForThis,
  );

  // Regeneration path: refresh title + summary on the existing finding
  // without touching approval state, status, or id.
  if (existing && opts.regenerate) {
    const [updated] = await db
      .update(findings)
      .set({ title: report.title, summary: report.markdown })
      .where(eq(findings.id, existing.id))
      .returning();
    if (!updated) {
      throw new DocumentationError(
        "finding_update_failed",
        `could not update existing finding ${existing.id}`,
      );
    }
    return updated;
  }

  const { status, approvalRequired } = decideStatusAndApproval(
    attackCase.severity,
    attackCase.category,
  );

  const [finding] = await db
    .insert(findings)
    .values({
      verdictId: verdict.id,
      targetId: target.id,
      category: attackCase.category,
      severity: attackCase.severity,
      status,
      title: report.title,
      summary: report.markdown,
      approvalRequired,
    })
    .returning();

  if (!finding) {
    throw new DocumentationError(
      "finding_insert_failed",
      "could not insert finding row",
    );
  }

  return finding;
}
