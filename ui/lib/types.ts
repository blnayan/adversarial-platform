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
