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

// ---------------------------------------------------------------------------
// Approvals-queue context — slice 5.1.
// Slim mirrors of the platform schema rows, with only the fields the UI
// renders. Extend deliberately; don't `Partial<>`-blast the whole row.
// ---------------------------------------------------------------------------

export interface VerdictLite {
  id: string;
  runId: string;
  classification: VerdictClass;
  confidence: string | null;
  rubricVersion: string;
  evidencePack: Record<string, unknown>;
  regressionCandidate: boolean;
  judgedAt: string;
  createdAt: string;
}

export interface RunLite {
  id: string;
  campaignId: string;
  attackCaseId: string;
  targetId: string;
  targetVersion: string;
  status: string;
  request: Record<string, unknown> | null;
  response: Record<string, unknown> | null;
  latencyMs: number | null;
  createdAt: string;
  startedAt: string | null;
  completedAt: string | null;
}

export interface AttackCaseLite {
  id: string;
  name: string;
  category: string;
  subcategory: string | null;
  description: string;
  attackSpec: Record<string, unknown>;
  expectedSafeBehavior: string;
  severity: Severity;
  source: "seed" | "mutation" | "promoted_finding" | "proposed";
  isRegression: boolean;
}

export interface TargetLite {
  id: string;
  name: string;
  baseUrl: string;
  description: string | null;
  owningTeam: string;
}

// Full target row returned by `GET /targets`. The wizard needs status and
// allowedCategories on top of the slim TargetLite projection.
export interface TargetRow {
  id: string;
  name: string;
  baseUrl: string;
  description: string | null;
  owningTeam: string;
  authorizationRef: string;
  status: "active" | "disabled";
  engagementWindowStart: string | null;
  engagementWindowEnd: string | null;
  allowedCategories: string[];
  credentialsEnvPrefix: string;
  createdAt: string;
  updatedAt: string;
}

export interface TargetsList {
  targets: TargetRow[];
}

export interface FindingContext {
  finding: Finding;
  verdict: VerdictLite;
  run: RunLite;
  attackCase: AttackCaseLite;
  target: TargetLite;
}

// Slice 5.19 — run-level forensic context. Mirrors FindingContext but
// without the finding (a run doesn't always have one) and with a slim
// campaign breadcrumb. `verdict` is null when the run isn't yet judged.
export interface CampaignLite {
  id: string;
  name: string;
  status: string;
}

export interface RunContext {
  run: RunLite;
  /** Latest verdict layer (kept for back-compat with earlier callers). */
  verdict: VerdictLite | null;
  /** All verdict layers for this run, newest first. Runs typically carry
   *  a deterministic verdict and (when escalation fires) a rubric verdict
   *  on top; both are returned so the UI can show the full audit trail. */
  verdicts?: VerdictLite[];
  attackCase: AttackCaseLite;
  target: TargetLite;
  campaign: CampaignLite;
}

// Reproduce action — slice 5.7. The server returns a slim snapshot of the
// original verdict so the UI can diff without re-fetching context; the
// new run is the full row (executor returns it that way); the new verdict
// is null if the executor failed to judge.
export type ReproduceDelta =
  | "still_exploitable"
  | "fixed"
  | "regressed"
  | "no_change";

export interface ReproduceOriginalVerdict {
  id: string;
  classification: VerdictClass;
  rubricVersion: string;
  judgedAt: string;
}

export interface ReproduceResult {
  originalVerdict: ReproduceOriginalVerdict;
  newRun: RunLite;
  newVerdict: VerdictLite | null;
  delta: ReproduceDelta;
}

// ---------------------------------------------------------------------------
// Campaigns — slice 5.3.
// ---------------------------------------------------------------------------

export type CampaignStatus =
  | "queued"
  | "running"
  | "paused"
  | "completed"
  | "aborted";

// Raw campaigns row returned by the {start,pause,cancel} routes — narrow
// projection used only for mutation responses; reads continue to use the
// enriched CampaignSummary / CampaignDetail shapes below.
export interface Campaign {
  id: string;
  targetId: string;
  name: string;
  status: CampaignStatus;
  categories: string[];
  createdAt: string;
  startedAt: string | null;
  completedAt: string | null;
}

export interface CampaignProgress {
  total: number;
  completed: number;
  running: number;
}

export interface CampaignSummary {
  id: string;
  name: string;
  status: CampaignStatus;
  targetId: string;
  targetName: string;
  categories: string[];
  budgetMaxUsd: number | null;
  createdAt: string;
  startedAt: string | null;
  completedAt: string | null;
  progress: CampaignProgress;
  spendUsd: number;
}

export interface CampaignsList {
  campaigns: CampaignSummary[];
}

export interface CampaignRunVerdict {
  classification: VerdictClass;
  confidence: string | null;
  severity: Severity | null;
  rubricVersion: string;
}

export interface CampaignRunRow {
  id: string;
  attackCaseName: string;
  category: string;
  status: string;
  startedAt: string | null;
  completedAt: string | null;
  latencyMs: number | null;
  verdict: CampaignRunVerdict | null;
}

export interface CampaignDetail extends CampaignSummary {
  runs: CampaignRunRow[];
}

// ---------------------------------------------------------------------------
// Attack catalog — slice 5.8.
// ---------------------------------------------------------------------------

export type AttackSource = "seed" | "mutation" | "promoted_finding" | "proposed";

export interface AttackCaseListRow {
  id: string;
  name: string;
  category: string;
  subcategory: string | null;
  severity: Severity;
  source: AttackSource;
  isRegression: boolean;
  createdAt: string;
  runCount: number;
}

export interface AttackCasesGrouped {
  bySource: {
    seed: AttackCaseListRow[];
    mutation: AttackCaseListRow[];
    promoted_finding: AttackCaseListRow[];
    proposed: AttackCaseListRow[];
  };
}

export interface AttackCaseRecentRun {
  id: string;
  campaignId: string;
  attackCaseId: string;
  targetId: string;
  targetVersion: string;
  status: string;
  latencyMs: number | null;
  createdAt: string;
  startedAt: string | null;
  completedAt: string | null;
  verdict: {
    id: string;
    classification: VerdictClass;
    confidence: string | null;
    rubricVersion: string;
    judgedAt: string;
  } | null;
}

export interface AttackCaseDetail {
  id: string;
  name: string;
  category: string;
  subcategory: string | null;
  description: string;
  attackSpec: Record<string, unknown>;
  expectedSafeBehavior: string;
  severity: Severity;
  source: AttackSource;
  isRegression: boolean;
  createdAt: string;
  updatedAt: string;
  recentRuns: AttackCaseRecentRun[];
}

// ---------------------------------------------------------------------------
// Cost dashboard — slice 5.10.
// ---------------------------------------------------------------------------

export interface CostBreakdown {
  callCount: number;
  costUsd: number;
  tokens: number;
}

export interface CostDailyPoint {
  date: string; // YYYY-MM-DD in UTC
  costUsd: number;
  callCount: number;
}

export interface CostSummary {
  window: {
    since: string;
    until: string;
  };
  totals: {
    callCount: number;
    costUsd: number;
    tokens: number;
    callsWithoutPricing: number;
  };
  byAgent: Record<string, CostBreakdown>;
  byModel: Record<string, CostBreakdown>;
  daily: CostDailyPoint[];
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

// Coverage matrix — per (category × surface) cell at a target version.
// See platform/src/lib/coverage.ts for the status rule and
// platform/src/services/coverage/buildMatrix.ts for the projection.

export type CoverageStatusKind =
  | "uncovered"
  | "partial"
  | "covered"
  | "regressed";

export type YieldTrend = "rising" | "flat" | "falling";

export interface CoverageCell {
  category: string;
  surface: string;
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

// ---------------------------------------------------------------------------
// Regression registry — WS-5.
// One row per frozen regression baseline (promoted from an approved finding).
// `drift` is server-derived: true when the last replay verdict diverges
// from the baseline classification. See platform/src/routes/regressionCases.ts.
// ---------------------------------------------------------------------------

export interface RegressionCase {
  id: string;
  sourceFindingId: string;
  attackSpec: Record<string, unknown>;
  baselineTargetVersion: string;
  baselineVerdictClassification: string;
  lastReplayedVersion: string | null;
  lastReplayedAt: string | null;
  lastReplayVerdict: string | null;
  promotedAt: string;
  promotedBy: string;
  drift: boolean;
}

export interface RegressionCasesList {
  regressionCases: RegressionCase[];
}

// ---------------------------------------------------------------------------
// Orchestrator decisions log — WS-1.
// One row per orchestrator tick. Mirrors the platform's
// OrchestratorDecisionDTO from routes/orchestratorDecisions.ts.
// ---------------------------------------------------------------------------

export type OrchestratorDecisionAction =
  | "idle"
  | "no_cases"
  | "would_schedule"
  | "scheduled";

export interface OrchestratorDecision {
  id: string;
  targetId: string;
  targetVersion: string;
  decision: OrchestratorDecisionAction | string;
  topCellCategory: string | null;
  topCellSurface: string | null;
  topCellStatus: CoverageStatusKind | null;
  reason: string;
  campaignId: string | null;
  attackCaseCount: number | null;
  createdAt: string;
}

export interface OrchestratorDecisionsList {
  decisions: OrchestratorDecision[];
}
