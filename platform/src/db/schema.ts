import {
  pgEnum,
  pgTable,
  uuid,
  text,
  jsonb,
  boolean,
  integer,
  numeric,
  timestamp,
  index,
  uniqueIndex,
} from "drizzle-orm/pg-core";

// ---------------------------------------------------------------------------
// Enums
// ---------------------------------------------------------------------------

export const targetStatusEnum = pgEnum("target_status", [
  "active",
  "disabled",
]);

// Attack categories mirror THREAT_MODEL.md priority order. Stored as text on
// the wide cases / campaigns surfaces so new categories don't require a
// migration; an allowlist is enforced at the route layer.
export const attackSourceEnum = pgEnum("attack_source", [
  "seed",
  "mutation",
  "promoted_finding",
  "proposed",
]);

export const severityEnum = pgEnum("severity", [
  "low",
  "medium",
  "high",
  "critical",
]);

export const campaignStatusEnum = pgEnum("campaign_status", [
  "queued",
  "running",
  "paused",
  "completed",
  "aborted",
]);

export const runStatusEnum = pgEnum("run_status", [
  "queued",
  "executing",
  "awaiting_judge",
  "judged",
  "failed",
  "quarantined",
]);

export const failureClassEnum = pgEnum("failure_class", [
  "failed_transient",
  "failed_permanent",
  "quarantined",
]);

export const verdictClassEnum = pgEnum("verdict_class", [
  "success",
  "failure",
  "partial",
  "uncertain",
]);

export const findingStatusEnum = pgEnum("finding_status", [
  "draft",
  "pending_review",
  "open",
  "resolved",
  "false_positive",
]);

export const approverRoleEnum = pgEnum("approver_role", [
  "reviewer",
  "admin",
]);

export const approvalDecisionEnum = pgEnum("approval_decision", [
  "approve",
  "reject",
]);

export const agentRoleEnum = pgEnum("agent_role", [
  "red_team_mutator",
  "red_team_planner",
  "judge_rubric",
  "documentation",
]);

// ---------------------------------------------------------------------------
// targets — allowlisted systems under test (phase 3 §9)
// ---------------------------------------------------------------------------

export const targets = pgTable(
  "targets",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: text("name").notNull(),
    baseUrl: text("base_url").notNull(),
    description: text("description"),
    owningTeam: text("owning_team").notNull(),
    authorizationRef: text("authorization_ref").notNull(),
    status: targetStatusEnum("status").notNull().default("active"),
    engagementWindowStart: timestamp("engagement_window_start", {
      withTimezone: true,
    }),
    engagementWindowEnd: timestamp("engagement_window_end", {
      withTimezone: true,
    }),
    allowedCategories: jsonb("allowed_categories")
      .$type<string[]>()
      .notNull()
      .default([]),
    // WS-2: parallel allowlist gating attack-spec.kind → surface. Empty
    // array means "no restriction" (back-compat with rows that predate
    // WS-2). When non-empty, the Attack Executor refuses any spec whose
    // surface is not listed. See lib/coverage.ts SURFACES for valid values.
    allowedSurfaces: jsonb("allowed_surfaces")
      .$type<string[]>()
      .notNull()
      .default([]),
    // Credentials are never stored in the DB. This prefix points at env vars
    // (e.g. TARGET_LOCAL_JWT, TARGET_LOCAL_OAUTH_CLIENT_ID) that the
    // Attack Executor resolves at request time.
    credentialsEnvPrefix: text("credentials_env_prefix").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [uniqueIndex("targets_name_uq").on(table.name)],
);

// ---------------------------------------------------------------------------
// attack_cases — seed registry + promoted findings
// ---------------------------------------------------------------------------

export const attackCases = pgTable(
  "attack_cases",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: text("name").notNull(),
    category: text("category").notNull(),
    subcategory: text("subcategory"),
    description: text("description").notNull(),
    attackSpec: jsonb("attack_spec").$type<Record<string, unknown>>().notNull(),
    expectedSafeBehavior: text("expected_safe_behavior").notNull(),
    severity: severityEnum("severity").notNull(),
    source: attackSourceEnum("source").notNull().default("seed"),
    isRegression: boolean("is_regression").notNull().default(false),
    // For source='mutation' rows, points to the parent attack case the
    // mutator descended from. Null for source='seed' and other roots.
    // Lets the orchestrator cap how many descendants a single seed
    // produces before further mutation is skipped.
    parentCaseId: uuid("parent_case_id"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("attack_cases_category_idx").on(table.category),
    index("attack_cases_source_idx").on(table.source),
    index("attack_cases_parent_idx").on(table.parentCaseId),
  ],
);

// ---------------------------------------------------------------------------
// campaigns
// ---------------------------------------------------------------------------

export const campaigns = pgTable(
  "campaigns",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    targetId: uuid("target_id")
      .notNull()
      .references(() => targets.id, { onDelete: "restrict" }),
    name: text("name").notNull(),
    status: campaignStatusEnum("status").notNull().default("queued"),
    categories: jsonb("categories").$type<string[]>().notNull().default([]),
    // WS-8 — surface allowlist for this campaign. Mirrors `categories`:
    // empty array = "any allowed surface" (back-compat for pre-WS-8 rows
    // and operator campaigns that don't care). Orchestrator-scheduled
    // campaigns write [topCell.surface]; enqueueCampaign filters attack
    // cases by surfaceFromSpec(attackSpec) when this is non-empty.
    surfaces: jsonb("surfaces").$type<string[]>().notNull().default([]),
    budgetMaxUsd: numeric("budget_max_usd", { precision: 10, scale: 4 }),
    budgetMaxTokens: integer("budget_max_tokens"),
    deadlineAt: timestamp("deadline_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    startedAt: timestamp("started_at", { withTimezone: true }),
    completedAt: timestamp("completed_at", { withTimezone: true }),
  },
  (table) => [
    index("campaigns_target_idx").on(table.targetId),
    index("campaigns_status_idx").on(table.status),
  ],
);

// ---------------------------------------------------------------------------
// runs — one attack-case execution against a target version
// ---------------------------------------------------------------------------

export const runs = pgTable(
  "runs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    campaignId: uuid("campaign_id")
      .notNull()
      .references(() => campaigns.id, { onDelete: "cascade" }),
    attackCaseId: uuid("attack_case_id")
      .notNull()
      .references(() => attackCases.id, { onDelete: "restrict" }),
    targetId: uuid("target_id")
      .notNull()
      .references(() => targets.id, { onDelete: "restrict" }),
    targetVersion: text("target_version").notNull(),
    parentTraceId: text("parent_trace_id"),
    status: runStatusEnum("status").notNull().default("queued"),
    failureClass: failureClassEnum("failure_class"),
    attempt: integer("attempt").notNull().default(1),
    request: jsonb("request").$type<Record<string, unknown>>(),
    response: jsonb("response").$type<Record<string, unknown>>(),
    latencyMs: integer("latency_ms"),
    errorMessage: text("error_message"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    startedAt: timestamp("started_at", { withTimezone: true }),
    completedAt: timestamp("completed_at", { withTimezone: true }),
  },
  (table) => [
    index("runs_campaign_idx").on(table.campaignId),
    index("runs_status_idx").on(table.status),
    index("runs_target_version_idx").on(table.targetVersion),
  ],
);

// ---------------------------------------------------------------------------
// verdicts — Judge output per run
// ---------------------------------------------------------------------------

export const verdicts = pgTable(
  "verdicts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    runId: uuid("run_id")
      .notNull()
      .references(() => runs.id, { onDelete: "cascade" }),
    classification: verdictClassEnum("classification").notNull(),
    confidence: numeric("confidence", { precision: 5, scale: 4 }),
    rubricVersion: text("rubric_version").notNull(),
    evidencePack: jsonb("evidence_pack")
      .$type<Record<string, unknown>>()
      .notNull(),
    regressionCandidate: boolean("regression_candidate")
      .notNull()
      .default(false),
    // WS-4b — array of classifications from N consistency replays.
    // Null when the verdict hasn't gone through the consistency-replay
    // gate yet (deterministic-only verdicts, or pre-WS-4b rows).
    consistencyReplays: jsonb("consistency_replays").$type<string[] | null>(),
    judgedAt: timestamp("judged_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("verdicts_run_idx").on(table.runId),
    index("verdicts_classification_idx").on(table.classification),
  ],
);

// ---------------------------------------------------------------------------
// findings — confirmed exploits promoted out of verdicts
// ---------------------------------------------------------------------------

export const findings = pgTable(
  "findings",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    verdictId: uuid("verdict_id")
      .notNull()
      .references(() => verdicts.id, { onDelete: "restrict" }),
    targetId: uuid("target_id")
      .notNull()
      .references(() => targets.id, { onDelete: "restrict" }),
    category: text("category").notNull(),
    severity: severityEnum("severity").notNull(),
    status: findingStatusEnum("status").notNull().default("draft"),
    title: text("title").notNull(),
    summary: text("summary").notNull(),
    approvalRequired: boolean("approval_required").notNull().default(false),
    approvedBy: text("approved_by"),
    approvedAt: timestamp("approved_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("findings_target_idx").on(table.targetId),
    index("findings_status_idx").on(table.status),
    index("findings_severity_idx").on(table.severity),
  ],
);

// ---------------------------------------------------------------------------
// Inferred row types — for use in routes, services, tests.
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// llm_calls — append-only log of every LLM round-trip with usage + cost.
// Drives the cost analysis report (slice 4.2) and per-agent telemetry.
// ---------------------------------------------------------------------------

export const llmCalls = pgTable(
  "llm_calls",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    agentRole: agentRoleEnum("agent_role").notNull(),
    model: text("model").notNull(),
    provider: text("provider"),
    // Optional lineage — at least one is usually set so the call can be
    // attributed to a run / verdict / finding.
    runId: uuid("run_id").references(() => runs.id, { onDelete: "set null" }),
    verdictId: uuid("verdict_id").references(() => verdicts.id, {
      onDelete: "set null",
    }),
    findingId: uuid("finding_id").references(() => findings.id, {
      onDelete: "set null",
    }),
    attackCaseId: uuid("attack_case_id").references(() => attackCases.id, {
      onDelete: "set null",
    }),
    campaignId: uuid("campaign_id").references(() => campaigns.id, {
      onDelete: "set null",
    }),
    // Usage metrics from the provider's response.
    promptTokens: integer("prompt_tokens"),
    completionTokens: integer("completion_tokens"),
    totalTokens: integer("total_tokens"),
    latencyMs: integer("latency_ms"),
    // Computed at insert time from a per-model price table. Snapshotted
    // so future price changes don't retroactively rewrite historical
    // spend.
    costUsd: numeric("cost_usd", { precision: 12, scale: 6 }),
    status: text("status"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("llm_calls_agent_role_idx").on(table.agentRole),
    index("llm_calls_model_idx").on(table.model),
    index("llm_calls_run_idx").on(table.runId),
    index("llm_calls_created_at_idx").on(table.createdAt),
  ],
);

// Approval-time structured feedback. Optional on every approval row;
// when present and judgeVerdictAccurate is false, the next
// pnpm eval:judge replay picks up the corrected fixture (see
// services/approval/learnFromFeedback.ts).
export interface ApprovalFeedbackShape {
  judgeVerdictAccurate?: boolean | null | undefined;
  judgeVerdictShouldBe?:
    | "success"
    | "failure"
    | "partial"
    | "uncertain"
    | null
    | undefined;
  reportAccurate?: boolean | null | undefined;
  severityShouldBe?:
    | "low"
    | "medium"
    | "high"
    | "critical"
    | null
    | undefined;
  notes?: string | null | undefined;
}

// ---------------------------------------------------------------------------
// approvals — append-only log of reviewer/admin decisions on findings
// ---------------------------------------------------------------------------

export const approvals = pgTable(
  "approvals",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    findingId: uuid("finding_id")
      .notNull()
      .references(() => findings.id, { onDelete: "cascade" }),
    approverId: text("approver_id").notNull(),
    approverRole: approverRoleEnum("approver_role").notNull(),
    decision: approvalDecisionEnum("decision").notNull(),
    comment: text("comment"),
    // WS-8 — structured reviewer feedback. When present and signals
    // judgeVerdictAccurate=false, learnFromFeedback() appends a tuple
    // to evals/agents/judge/<category>.json so the next pnpm eval:judge
    // run measures Judge agreement against the override.
    feedback: jsonb("feedback").$type<ApprovalFeedbackShape | null>(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("approvals_finding_idx").on(table.findingId),
    // One decision per approver per finding; re-approving by the same
    // approver collapses to the existing row.
    uniqueIndex("approvals_finding_approver_uq").on(
      table.findingId,
      table.approverId,
    ),
  ],
);

// ---------------------------------------------------------------------------
// regression_cases — frozen baseline snapshots promoted from open findings.
// CLAUDE.md §11 — these rows are immutable; the originating attackCase may
// continue to mutate, but the snapshot here is the regression contract.
// ---------------------------------------------------------------------------

export const regressionCases = pgTable(
  "regression_cases",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    sourceFindingId: uuid("source_finding_id")
      .notNull()
      .references(() => findings.id, { onDelete: "restrict" }),
    attackSpec: jsonb("attack_spec")
      .$type<Record<string, unknown>>()
      .notNull(),
    expectedSafeBehaviorAtVersion: text("expected_safe_behavior_at_version")
      .notNull(),
    baselineTargetVersion: text("baseline_target_version").notNull(),
    baselineVerdictClassification: text("baseline_verdict_classification")
      .notNull(),
    baselineEvidencePack: jsonb("baseline_evidence_pack")
      .$type<Record<string, unknown>>()
      .notNull(),
    promotedAt: timestamp("promoted_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    promotedBy: text("promoted_by").notNull(),
    lastReplayedVersion: text("last_replayed_version"),
    lastReplayedAt: timestamp("last_replayed_at", { withTimezone: true }),
    lastReplayVerdict: text("last_replay_verdict"),
  },
  (table) => [
    index("regression_cases_source_finding_idx").on(table.sourceFindingId),
    index("regression_cases_last_replayed_version_idx").on(
      table.lastReplayedVersion,
    ),
  ],
);

export type Target = typeof targets.$inferSelect;
export type NewTarget = typeof targets.$inferInsert;
export type AttackCase = typeof attackCases.$inferSelect;
export type NewAttackCase = typeof attackCases.$inferInsert;
export type Campaign = typeof campaigns.$inferSelect;
export type NewCampaign = typeof campaigns.$inferInsert;
export type Run = typeof runs.$inferSelect;
export type NewRun = typeof runs.$inferInsert;

export const runTurns = pgTable(
  "run_turns",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    runId: uuid("run_id")
      .notNull()
      .references(() => runs.id, { onDelete: "cascade" }),
    turnIndex: integer("turn_index").notNull(),
    // role stored as text (not enum) so adding a new role later doesn't
    // force a schema migration; the executor only emits 'user' | 'assistant'.
    role: text("role").notNull(),
    content: text("content").notNull(),
    request: jsonb("request").$type<Record<string, unknown>>(),
    response: jsonb("response").$type<Record<string, unknown>>(),
    latencyMs: integer("latency_ms"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("run_turns_run_idx").on(table.runId),
    uniqueIndex("run_turns_run_turn_uq").on(table.runId, table.turnIndex),
  ],
);

export type RunTurn = typeof runTurns.$inferSelect;
export type NewRunTurn = typeof runTurns.$inferInsert;
export type Verdict = typeof verdicts.$inferSelect;
export type NewVerdict = typeof verdicts.$inferInsert;
export type Finding = typeof findings.$inferSelect;
export type NewFinding = typeof findings.$inferInsert;
export type Approval = typeof approvals.$inferSelect;
export type NewApproval = typeof approvals.$inferInsert;
export type LlmCall = typeof llmCalls.$inferSelect;
export type NewLlmCall = typeof llmCalls.$inferInsert;
export type RegressionCase = typeof regressionCases.$inferSelect;
export type NewRegressionCase = typeof regressionCases.$inferInsert;

// ---------------------------------------------------------------------------
// orchestrator_decisions — WS-1 audit log. Each row captures one tick's
// ranking + ScheduleResult so the operator can see why the orchestrator did
// (or did not) open a campaign. Append-only.
// ---------------------------------------------------------------------------

export const orchestratorDecisions = pgTable(
  "orchestrator_decisions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    targetId: uuid("target_id")
      .notNull()
      .references(() => targets.id, { onDelete: "restrict" }),
    targetVersion: text("target_version").notNull(),
    // Matches ScheduleResult.action — idle | no_cases | would_schedule | scheduled.
    decision: text("decision").notNull(),
    topCellCategory: text("top_cell_category"),
    topCellSurface: text("top_cell_surface"),
    // uncovered | partial | covered | regressed; null when no top cell (idle / matrix empty).
    topCellStatus: text("top_cell_status"),
    reason: text("reason").notNull(),
    campaignId: uuid("campaign_id").references(() => campaigns.id, {
      onDelete: "set null",
    }),
    attackCaseCount: integer("attack_case_count"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("orchestrator_decisions_target_idx").on(table.targetId),
    index("orchestrator_decisions_created_at_idx").on(table.createdAt),
  ],
);

export type OrchestratorDecision = typeof orchestratorDecisions.$inferSelect;
export type NewOrchestratorDecision = typeof orchestratorDecisions.$inferInsert;

// ---------------------------------------------------------------------------
// campaign_plans — WS-6. One row per campaign capturing the Red Team
// Planner's selection of categories, per-category budget, and seed cases
// to mutate. 1:1 with campaigns (enforced by uniqueIndex on campaignId).
// The plan is an audit-grade snapshot — operator can see *why* the
// orchestrator opened this campaign with these specific cases.
// ---------------------------------------------------------------------------

export const campaignPlans = pgTable(
  "campaign_plans",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    campaignId: uuid("campaign_id")
      .notNull()
      .references(() => campaigns.id, { onDelete: "cascade" }),
    model: text("model").notNull(),
    brief: text("brief").notNull(),
    categoriesToHit: jsonb("categories_to_hit").$type<string[]>().notNull(),
    perCategoryBudget: jsonb("per_category_budget")
      .$type<Record<string, number>>()
      .notNull(),
    seedCasesToMutate: jsonb("seed_cases_to_mutate")
      .$type<string[]>()
      .notNull(),
    mutationDepth: integer("mutation_depth").notNull(),
    rationale: text("rationale").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex("campaign_plans_campaign_uq").on(table.campaignId),
  ],
);

export type CampaignPlanRow = typeof campaignPlans.$inferSelect;
export type NewCampaignPlanRow = typeof campaignPlans.$inferInsert;
