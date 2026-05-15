import { and, eq } from "drizzle-orm";
import { db } from "../../db/client.js";
import {
  approvals,
  findings,
  type Approval,
  type ApprovalFeedbackShape,
  type Finding,
} from "../../db/schema.js";
import { eventBus } from "../observability/eventBus.js";
import { promoteFindingToRegression } from "../regression/promote.js";
import type { ChatClient } from "../redTeam/openRouterClient.js";
import { learnFromFeedback } from "./learnFromFeedback.js";
import { mutateOnApproval } from "./mutateOnApproval.js";

export class ApprovalError extends Error {
  public readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
    this.name = "ApprovalError";
  }
}

export interface ApproveFindingOptions {
  findingId: string;
  approverId: string;
  approverRole: "reviewer" | "admin";
  /**
   * Default "approve". A single "reject" decision (from any role) flips
   * the finding to status=false_positive and is final — subsequent
   * approve/reject calls on the same finding are refused via the
   * not_pending_review guard, because the finding is no longer
   * pending_review.
   */
  decision?: "approve" | "reject";
  comment?: string;
  /** WS-8 — structured signals the reviewer captures alongside the
   *  decision. When judgeVerdictAccurate=false and judgeVerdictShouldBe
   *  is set, learnFromFeedback() appends a fixture to the Judge gold
   *  set so the next pnpm eval:judge run measures agreement against the
   *  corrected label. */
  feedback?: ApprovalFeedbackShape;
  /** Tests override the gold-set dir to a tmpdir; production defaults
   *  to evals/agents/judge/. */
  goldSetDirOverride?: string;
  /** Tests inject a stub mutator ChatClient so the on-approval mutate
   *  hook doesn't hit OpenRouter. Production reads the live env client. */
  mutatorClientOverride?: ChatClient;
  /** Tests pin the mutator model; production reads
   *  RED_TEAM_MUTATOR_MODEL from the live env. */
  mutatorModelOverride?: string;
}

export interface ApprovalResult {
  finding: Finding;
  approval: Approval;
  approvalCount: number;
  statusChanged: boolean;
}

/**
 * Single-approval policy: any approve decision flips the finding to
 * `open`, regardless of severity. Previously critical-severity findings
 * required dual approval, but the operator workflow runs with a single
 * reviewer in the loop and the dual-approval gate added friction
 * without a second reviewer present.
 */
function requiredApprovalCount(_severity: string): number {
  return 1;
}

export async function approveFinding(
  opts: ApproveFindingOptions,
): Promise<ApprovalResult> {
  const [finding] = await db
    .select()
    .from(findings)
    .where(eq(findings.id, opts.findingId))
    .limit(1);
  if (!finding) {
    throw new ApprovalError(
      "finding_not_found",
      `finding ${opts.findingId} not found`,
    );
  }
  if (finding.status !== "pending_review") {
    throw new ApprovalError(
      "not_pending_review",
      `finding ${opts.findingId} is ${finding.status}, not pending_review`,
    );
  }

  const decision = opts.decision ?? "approve";

  // Insert or no-op (unique constraint on finding_id + approver_id).
  // ON CONFLICT DO NOTHING returns no row, so we fetch the canonical
  // record afterward.
  await db
    .insert(approvals)
    .values({
      findingId: opts.findingId,
      approverId: opts.approverId,
      approverRole: opts.approverRole,
      decision,
      ...(opts.comment ? { comment: opts.comment } : {}),
      ...(opts.feedback ? { feedback: opts.feedback } : {}),
    })
    .onConflictDoNothing({
      target: [approvals.findingId, approvals.approverId],
    });

  const [approval] = await db
    .select()
    .from(approvals)
    .where(
      and(
        eq(approvals.findingId, opts.findingId),
        eq(approvals.approverId, opts.approverId),
      ),
    )
    .limit(1);
  if (!approval) {
    throw new ApprovalError(
      "approval_insert_failed",
      "could not record approval row",
    );
  }

  let updatedFinding = finding;
  let statusChanged = false;

  if (decision === "reject") {
    // A single reject closes the finding as a false positive. This is
    // intentionally stricter than the dual-approve threshold — rejecting
    // a finding is a strong claim and should not require coordination.
    const [updated] = await db
      .update(findings)
      .set({
        status: "false_positive",
        approvedBy: opts.approverId,
        approvedAt: new Date(),
      })
      .where(eq(findings.id, opts.findingId))
      .returning();
    if (updated) {
      updatedFinding = updated;
      statusChanged = updated.status !== finding.status;
    }
    // Reject WITH feedback is the most informative correction for the
    // Judge: "this is a false positive, here's what the verdict should
    // have been." Run learnFromFeedback on the same path the approve
    // branch does (best-effort; idempotent).
    if (opts.feedback) {
      try {
        await learnFromFeedback({
          findingId: opts.findingId,
          approverId: opts.approverId,
          feedback: opts.feedback,
          ...(opts.goldSetDirOverride
            ? { goldSetDir: opts.goldSetDirOverride }
            : {}),
        });
      } catch (err) {
        console.warn(
          `[approveFinding] learnFromFeedback (reject path) failed for ${opts.findingId}: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
    eventBus.safeEmit("approval.decided", {
      findingId: opts.findingId,
      decision,
      status: updatedFinding.status,
    });
    return {
      finding: updatedFinding,
      approval,
      approvalCount: 0,
      statusChanged,
    };
  }

  const allApprovals = await db
    .select()
    .from(approvals)
    .where(
      and(
        eq(approvals.findingId, opts.findingId),
        eq(approvals.decision, "approve"),
      ),
    );
  const distinctApprovers = new Set(allApprovals.map((a) => a.approverId));
  const approvalCount = distinctApprovers.size;

  const threshold = requiredApprovalCount(finding.severity);

  if (approvalCount >= threshold) {
    const [updated] = await db
      .update(findings)
      .set({
        status: "open",
        approvedBy: opts.approverId,
        approvedAt: new Date(),
      })
      .where(eq(findings.id, opts.findingId))
      .returning();
    if (updated) {
      updatedFinding = updated;
      statusChanged = updated.status !== finding.status;
    }
  }

  // WS-5: auto-promote to regression registry when the finding flips to
  // `open`. Best-effort — a promote failure must not roll back the
  // approval. promote is itself idempotent on sourceFindingId.
  if (updatedFinding.status === "open") {
    try {
      await promoteFindingToRegression(updatedFinding.id, opts.approverId);
    } catch (err) {
      console.warn(
        `[approveFinding] auto-promote failed for ${updatedFinding.id}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  // Auto-mutate-on-approval: when a finding flips to `open` via dual
  // approval, fire the Red Team Mutator against the source attack case
  // to produce variants. Approval is the trust gate — "this is a real
  // exploit, mutate the neighborhood to find more like it." Gated on
  // ORCHESTRATOR_MUTATE_ON_APPROVAL (default false) so flipping the
  // autonomous orchestrator on doesn't immediately start spending
  // OpenRouter money on every approval. Best-effort + idempotent — the
  // mutateOnApproval service skips when variants already exist for the
  // parent (handles the dual-approval second-leg case).
  if (updatedFinding.status === "open") {
    try {
      await mutateOnApproval(updatedFinding.id, {
        ...(opts.mutatorClientOverride
          ? { client: opts.mutatorClientOverride }
          : {}),
        ...(opts.mutatorModelOverride
          ? { model: opts.mutatorModelOverride }
          : {}),
      });
    } catch (err) {
      console.warn(
        `[approveFinding] mutateOnApproval failed for ${updatedFinding.id}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  // WS-8: when the reviewer corrected the Judge verdict, append a
  // fixture to evals/agents/judge/<category>.json so the next
  // pnpm eval:judge run measures agreement against the correction.
  // Best-effort; idempotent on findingId (see learnFromFeedback).
  if (opts.feedback) {
    try {
      await learnFromFeedback({
        findingId: opts.findingId,
        approverId: opts.approverId,
        feedback: opts.feedback,
        ...(opts.goldSetDirOverride
          ? { goldSetDir: opts.goldSetDirOverride }
          : {}),
      });
    } catch (err) {
      console.warn(
        `[approveFinding] learnFromFeedback failed for ${opts.findingId}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  eventBus.safeEmit("approval.decided", {
    findingId: opts.findingId,
    decision,
    status: updatedFinding.status,
  });

  return {
    finding: updatedFinding,
    approval,
    approvalCount,
    statusChanged,
  };
}
