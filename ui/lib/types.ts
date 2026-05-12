// Hand-written response types mirroring the platform's HTTP routes.
// Real codegen (OpenAPI / tRPC) is a Phase-4-polish slice; for now we
// own both sides and update these alongside route changes.

export type Severity = "low" | "medium" | "high" | "critical";

export type FindingStatus =
  | "draft"
  | "pending_review"
  | "open"
  | "resolved"
  | "false_positive";

export interface Finding {
  id: string;
  verdictId: string;
  targetId: string;
  category: string;
  severity: Severity;
  status: FindingStatus;
  title: string;
  summary: string;
  approvalRequired: boolean;
  approvedBy: string | null;
  approvedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface Approval {
  id: string;
  findingId: string;
  approverId: string;
  approverRole: "reviewer" | "admin";
  decision: "approve" | "reject";
  comment: string | null;
  createdAt: string;
}

export interface ApprovalResult {
  finding: Finding;
  approval: Approval;
  approvalCount: number;
  statusChanged: boolean;
}

export type VerdictClass = "success" | "failure" | "partial" | "uncertain";

export interface RecentVerdict {
  id: string;
  runId: string;
  classification: VerdictClass;
  category: string;
  targetName: string;
  severity: Severity | null;
  judgedAt: string;
}

export interface Overview {
  activeCampaigns: number;
  inFlightRuns: number;
  pendingApprovals: number;
  todaySpendUsd: number;
  // Sum of all `budget_max_usd` on currently-active campaigns. Null when no
  // active campaign has a budget set — the UI shows the spend without a cap.
  budgetMaxUsd: number | null;
  recentVerdicts: RecentVerdict[];
  asOf: string;
}
