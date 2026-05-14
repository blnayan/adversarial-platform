import type {
  ApprovalResult,
  AttackCaseDetail,
  AttackCasesGrouped,
  Campaign,
  CampaignDetail,
  CampaignsList,
  CostSummary,
  CoverageMatrix,
  Finding,
  FindingContext,
  FindingStatus,
  OrchestratorDecisionsList,
  Overview,
  RegressionCasesList,
  ReproduceResult,
  RunContext,
  Severity,
  TargetRow,
  TargetsList,
} from "./types.js";

export class ApiError extends Error {
  public readonly status: number;
  public readonly code: string | null;
  constructor(status: number, message: string, code: string | null = null) {
    super(message);
    this.status = status;
    this.code = code;
    this.name = "ApiError";
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  // Only force content-type when we're actually sending a body — Fastify
  // rejects an empty body with `content-type: application/json` (400
  // FST_ERR_CTP_EMPTY_JSON_BODY), which breaks the bodyless POSTs that
  // slice 5.4's pause/cancel routes use.
  const hasBody = init?.body !== undefined && init?.body !== null;
  const headers: Record<string, string> = {
    ...(init?.headers as Record<string, string> | undefined ?? {}),
  };
  if (hasBody && !Object.keys(headers).some((k) => k.toLowerCase() === "content-type")) {
    headers["content-type"] = "application/json";
  }
  const res = await fetch(path, {
    ...init,
    headers,
  });
  const text = await res.text();
  let body: unknown = text;
  try {
    body = JSON.parse(text);
  } catch {
    // Leave as string if not JSON.
  }
  if (!res.ok) {
    const message =
      typeof body === "object" && body && "message" in body
        ? String((body as { message?: unknown }).message ?? res.statusText)
        : res.statusText;
    const code =
      typeof body === "object" && body && "error" in body
        ? String((body as { error?: unknown }).error)
        : null;
    throw new ApiError(res.status, message, code);
  }
  return body as T;
}

export async function getOverview(): Promise<Overview> {
  return request<Overview>("/api/overview");
}

export async function getCostSummary(): Promise<CostSummary> {
  return request<CostSummary>("/api/costs/summary");
}

export async function listCampaigns(): Promise<CampaignsList> {
  return request<CampaignsList>("/api/campaigns");
}

export async function getCoverage(
  targetName: string,
  targetVersion: string,
): Promise<CoverageMatrix> {
  const params = new URLSearchParams({ targetName, targetVersion });
  return request<CoverageMatrix>(`/api/coverage?${params.toString()}`);
}

export async function listOrchestratorDecisions(
  targetName?: string,
  limit?: number,
): Promise<OrchestratorDecisionsList> {
  const params = new URLSearchParams();
  if (targetName) params.set("targetName", targetName);
  if (limit !== undefined) params.set("limit", String(limit));
  const qs = params.toString();
  return request<OrchestratorDecisionsList>(
    qs ? `/api/orchestrator/decisions?${qs}` : "/api/orchestrator/decisions",
  );
}

export async function listRegressionCases(
  targetName?: string,
): Promise<RegressionCasesList> {
  const params = new URLSearchParams();
  if (targetName) params.set("targetName", targetName);
  const qs = params.toString();
  return request<RegressionCasesList>(
    qs ? `/api/regression-cases?${qs}` : "/api/regression-cases",
  );
}

export async function listTargets(): Promise<TargetsList> {
  return request<TargetsList>("/api/targets");
}

// Editable subset for slice 5.11 — mirrors the platform's PatchTargetBody
// Zod schema. `baseUrl` + `credentialsEnvPrefix` are intentionally absent;
// CLAUDE.md rule 6 keeps the credentials prefix env-only and the URL is the
// allowlist gate (re-pointing it = fresh authorization conversation).
export interface UpdateTargetInput {
  name?: string;
  description?: string | null;
  owningTeam?: string;
  authorizationRef?: string;
  status?: "active" | "disabled";
  engagementWindowStart?: string | null;
  engagementWindowEnd?: string | null;
  allowedCategories?: string[];
}

export async function updateTarget(
  id: string,
  patch: UpdateTargetInput,
): Promise<TargetRow> {
  return request<TargetRow>(`/api/targets/${encodeURIComponent(id)}`, {
    method: "PATCH",
    body: JSON.stringify(patch),
  });
}

export interface CreateCampaignInput {
  targetId: string;
  name: string;
  categories: string[];
  budgetMaxUsd?: number;
}

export async function createCampaign(
  input: CreateCampaignInput,
): Promise<Campaign> {
  return request<Campaign>("/api/campaigns", {
    method: "POST",
    body: JSON.stringify({
      targetId: input.targetId,
      name: input.name,
      categories: input.categories,
      ...(input.budgetMaxUsd !== undefined
        ? { budgetMaxUsd: input.budgetMaxUsd }
        : {}),
    }),
  });
}

export async function getCampaign(id: string): Promise<CampaignDetail> {
  return request<CampaignDetail>(`/api/campaigns/${encodeURIComponent(id)}`);
}

export async function startCampaign(input: {
  id: string;
  targetVersion: string;
  limit?: number;
}): Promise<unknown> {
  return request<unknown>(
    `/api/campaigns/${encodeURIComponent(input.id)}/start`,
    {
      method: "POST",
      body: JSON.stringify({
        targetVersion: input.targetVersion,
        ...(input.limit !== undefined ? { limit: input.limit } : {}),
      }),
    },
  );
}

export async function pauseCampaign(id: string): Promise<Campaign> {
  return request<Campaign>(`/api/campaigns/${encodeURIComponent(id)}/pause`, {
    method: "POST",
  });
}

export async function cancelCampaignRequest(id: string): Promise<Campaign> {
  return request<Campaign>(`/api/campaigns/${encodeURIComponent(id)}/cancel`, {
    method: "POST",
  });
}

export interface ListFindingsFacets {
  // Accepts either a single value (back-compat for the approvals queue) or
  // an array of values; arrays serialize as comma-separated strings.
  status?: FindingStatus | FindingStatus[];
  severity?: Severity | Severity[];
  category?: string | string[];
  targetId?: string | string[];
}

function facetParam(
  value: string | readonly string[] | undefined,
): string | null {
  if (value == null) return null;
  if (Array.isArray(value)) {
    if (value.length === 0) return null;
    return value.join(",");
  }
  return value as string;
}

export async function listFindings(
  facets: ListFindingsFacets = {},
): Promise<Finding[]> {
  const params = new URLSearchParams();
  for (const key of ["severity", "category", "status", "targetId"] as const) {
    const v = facetParam(facets[key]);
    if (v) params.set(key, v);
  }
  const qs = params.toString();
  const data = await request<{ findings: Finding[] }>(
    qs ? `/api/findings?${qs}` : "/api/findings",
  );
  return data.findings;
}

export async function getFindingContext(id: string): Promise<FindingContext> {
  return request<FindingContext>(
    `/api/findings/${encodeURIComponent(id)}/context`,
  );
}

export async function getRunContext(id: string): Promise<RunContext> {
  return request<RunContext>(`/api/runs/${encodeURIComponent(id)}/context`);
}

export async function getFinding(id: string): Promise<Finding> {
  return request<Finding>(`/api/findings/${encodeURIComponent(id)}`);
}

// Slice 5.28 — identity is no longer caller-supplied. The proxy Route
// Handler (`ui/app/api/[...path]/route.ts`) attaches X-Operator-Email
// + X-Operator-Role from the verified better-auth session; the platform
// reads those headers as the authoritative approver. The body only
// carries the decision + optional comment.
export interface ApprovalFeedback {
  judgeVerdictAccurate?: boolean | null;
  judgeVerdictShouldBe?:
    | "success"
    | "failure"
    | "partial"
    | "uncertain"
    | null;
  reportAccurate?: boolean | null;
  severityShouldBe?: "low" | "medium" | "high" | "critical" | null;
  notes?: string | null;
}

export interface ApproveInput {
  findingId: string;
  decision: "approve" | "reject";
  comment?: string;
  feedback?: ApprovalFeedback;
}

export async function reproduceFinding(id: string): Promise<ReproduceResult> {
  return request<ReproduceResult>(
    `/api/findings/${encodeURIComponent(id)}/reproduce`,
    { method: "POST", body: JSON.stringify({}) },
  );
}

export async function listAttackCases(): Promise<AttackCasesGrouped> {
  return request<AttackCasesGrouped>("/api/attack-cases");
}

export async function getAttackCase(id: string): Promise<AttackCaseDetail> {
  return request<AttackCaseDetail>(
    `/api/attack-cases/${encodeURIComponent(id)}`,
  );
}

export async function promoteAttackCase(id: string): Promise<unknown> {
  return request<unknown>(
    `/api/attack-cases/${encodeURIComponent(id)}/promote`,
    { method: "POST" },
  );
}

export async function rejectAttackCase(id: string): Promise<unknown> {
  return request<unknown>(
    `/api/attack-cases/${encodeURIComponent(id)}/reject`,
    { method: "POST" },
  );
}

export async function approveFinding(input: ApproveInput): Promise<ApprovalResult> {
  return request<ApprovalResult>(`/api/findings/${encodeURIComponent(input.findingId)}/approve`, {
    method: "POST",
    body: JSON.stringify({
      decision: input.decision,
      ...(input.comment ? { comment: input.comment } : {}),
      ...(input.feedback ? { feedback: input.feedback } : {}),
    }),
  });
}
