import { and, eq } from "drizzle-orm";
import { db } from "../../db/client.js";
import {
  approvals,
  findings,
  type Approval,
  type Finding,
} from "../../db/schema.js";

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
  comment?: string;
}

export interface ApprovalResult {
  finding: Finding;
  approval: Approval;
  approvalCount: number;
  statusChanged: boolean;
}

/**
 * Per CLAUDE.md + phase 3 §9:
 *   - Critical severity → dual approval (2 distinct approvers)
 *   - Everything else queued for review → single approval
 */
function requiredApprovalCount(severity: string): number {
  return severity === "critical" ? 2 : 1;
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

  // Insert or no-op (unique constraint on finding_id + approver_id).
  // ON CONFLICT DO NOTHING returns no row, so we fetch the canonical
  // record afterward.
  await db
    .insert(approvals)
    .values({
      findingId: opts.findingId,
      approverId: opts.approverId,
      approverRole: opts.approverRole,
      decision: "approve",
      ...(opts.comment ? { comment: opts.comment } : {}),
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
  let updatedFinding = finding;
  let statusChanged = false;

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

  return {
    finding: updatedFinding,
    approval,
    approvalCount,
    statusChanged,
  };
}
