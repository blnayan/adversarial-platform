import type {
  ApprovalResult,
  CampaignDetail,
  CampaignsList,
  Finding,
  FindingContext,
  FindingStatus,
  Overview,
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
  const res = await fetch(path, {
    ...init,
    headers: {
      "content-type": "application/json",
      ...(init?.headers ?? {}),
    },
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

export async function listCampaigns(): Promise<CampaignsList> {
  return request<CampaignsList>("/api/campaigns");
}

export async function getCampaign(id: string): Promise<CampaignDetail> {
  return request<CampaignDetail>(`/api/campaigns/${encodeURIComponent(id)}`);
}

export async function listFindings(opts: {
  status?: FindingStatus;
} = {}): Promise<Finding[]> {
  const qs = opts.status ? `?status=${encodeURIComponent(opts.status)}` : "";
  const data = await request<{ findings: Finding[] }>(`/api/findings${qs}`);
  return data.findings;
}

export async function getFindingContext(id: string): Promise<FindingContext> {
  return request<FindingContext>(
    `/api/findings/${encodeURIComponent(id)}/context`,
  );
}

export async function getFinding(id: string): Promise<Finding> {
  return request<Finding>(`/api/findings/${encodeURIComponent(id)}`);
}

export interface ApproveInput {
  findingId: string;
  approverId: string;
  approverRole: "reviewer" | "admin";
  decision: "approve" | "reject";
  comment?: string;
}

export async function approveFinding(input: ApproveInput): Promise<ApprovalResult> {
  return request<ApprovalResult>(`/api/findings/${encodeURIComponent(input.findingId)}/approve`, {
    method: "POST",
    body: JSON.stringify({
      approverId: input.approverId,
      approverRole: input.approverRole,
      decision: input.decision,
      ...(input.comment ? { comment: input.comment } : {}),
    }),
  });
}
