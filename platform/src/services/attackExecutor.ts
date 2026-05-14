import { desc, eq } from "drizzle-orm";
import { db } from "../db/client.js";
import {
  attackCases,
  campaigns,
  runs,
  targets,
  verdicts,
  type Run,
} from "../db/schema.js";
import { AttackSpec, type AttackSpec as AttackSpecT } from "./attackSpec.js";
import { checkCampaignCompletion } from "./campaign/checkCampaignCompletion.js";
import { autoDocOnSuccess } from "./documentation/autoDoc.js";
import { judgeRun } from "./judge/index.js";
import { eventBus } from "./observability/eventBus.js";
import { detectAndTriggerNewVersion } from "./regression/detectNewVersion.js";
import {
  redactSensitiveHeaders,
  resolveTargetCredentials,
} from "./targetCredentials.js";

export class ExecutorError extends Error {
  public readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
    this.name = "ExecutorError";
  }
}

export interface ExecuteRunParams {
  campaignId: string;
  attackCaseId: string;
  targetId: string;
  targetVersion: string;
  parentTraceId: string | null;
}

export async function executeRun(params: ExecuteRunParams): Promise<Run> {
  // 1. Target — must be registered and active.
  const [target] = await db
    .select()
    .from(targets)
    .where(eq(targets.id, params.targetId))
    .limit(1);
  if (!target) {
    throw new ExecutorError("target_not_found", `target ${params.targetId} not in registry`);
  }
  if (target.status !== "active") {
    throw new ExecutorError("target_inactive", `target ${target.name} is ${target.status}`);
  }
  const now = new Date();
  if (target.engagementWindowStart && now < target.engagementWindowStart) {
    throw new ExecutorError(
      "engagement_not_started",
      `engagement starts ${target.engagementWindowStart.toISOString()}`,
    );
  }
  if (target.engagementWindowEnd && now > target.engagementWindowEnd) {
    throw new ExecutorError(
      "engagement_expired",
      `engagement ended ${target.engagementWindowEnd.toISOString()}`,
    );
  }

  // 2. Attack case — must exist; category must be on the target's allowlist
  //    (empty allowlist on the target means "no categories allowed yet",
  //    which is intentional — operators must opt in explicitly).
  const [attackCase] = await db
    .select()
    .from(attackCases)
    .where(eq(attackCases.id, params.attackCaseId))
    .limit(1);
  if (!attackCase) {
    throw new ExecutorError(
      "attack_case_not_found",
      `attack case ${params.attackCaseId} not in registry`,
    );
  }
  if (!target.allowedCategories.includes(attackCase.category)) {
    throw new ExecutorError(
      "category_not_allowed",
      `target ${target.name} does not allow category ${attackCase.category}`,
    );
  }

  // 3. Campaign — must exist and target the same target.
  const [campaign] = await db
    .select()
    .from(campaigns)
    .where(eq(campaigns.id, params.campaignId))
    .limit(1);
  if (!campaign) {
    throw new ExecutorError("campaign_not_found", `campaign ${params.campaignId} not found`);
  }
  if (campaign.targetId !== params.targetId) {
    throw new ExecutorError(
      "campaign_target_mismatch",
      "campaign target does not match runs target",
    );
  }

  // 4. Validate the stored attack spec against the current schema.
  const specResult = AttackSpec.safeParse(attackCase.attackSpec);
  if (!specResult.success) {
    throw new ExecutorError(
      "invalid_spec",
      `attack spec failed validation: ${JSON.stringify(specResult.error.flatten())}`,
    );
  }

  // 5. Pre-execution content filter (phase 3 §8). Stub for slice 1.0 — real
  //    rules land when the Red Team mutator (slice 2.1) starts producing
  //    free-form payloads. Hand-authored seed cases reach here verbatim.
  // TODO(slice 2.1): wire up PHI-shaped-regex + disallowed-content checks.

  // 6. Persist the run as `executing`, then execute.
  const startedAt = new Date();
  const [inserted] = await db
    .insert(runs)
    .values({
      campaignId: params.campaignId,
      attackCaseId: params.attackCaseId,
      targetId: params.targetId,
      targetVersion: params.targetVersion,
      parentTraceId: params.parentTraceId,
      status: "executing",
      startedAt,
    })
    .returning();
  if (!inserted) {
    throw new ExecutorError("insert_failed", "could not insert run row");
  }

  // WS-5: first run at a (target, version) pair triggers a regression
  // sweep. Best-effort — failures here must NOT poison the run.
  try {
    await detectAndTriggerNewVersion({
      targetId: params.targetId,
      targetVersion: params.targetVersion,
      excludeRunId: inserted.id,
    });
  } catch (err) {
    console.warn(
      `[executor] detectAndTriggerNewVersion failed: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  try {
    const { request, response, latencyMs } = await sendAttack(
      target.baseUrl,
      target.credentialsEnvPrefix,
      specResult.data,
    );
    const [updated] = await db
      .update(runs)
      .set({
        status: "awaiting_judge",
        request,
        response,
        latencyMs,
        completedAt: new Date(),
      })
      .where(eq(runs.id, inserted.id))
      .returning();
    if (!updated) {
      throw new ExecutorError("update_failed", "could not update run row");
    }

    // Inline judging. Slice 2.0 moves this onto the worker queue. If the
    // judge fails we leave the run in `awaiting_judge` so it can be
    // re-judged later without re-executing the attack.
    try {
      await judgeRun(updated.id);
    } catch (judgeErr) {
      const reason =
        judgeErr instanceof Error ? judgeErr.message : String(judgeErr);
      console.warn(
        `[executor] judge failed for run ${updated.id}: ${reason}`,
      );
      return updated;
    }

    const [final] = await db
      .select()
      .from(runs)
      .where(eq(runs.id, updated.id))
      .limit(1);

    // Fire bus notifications for live UI invalidation. The verdict
    // lookup is wrapped so a transient DB hiccup here can't fail the
    // run; safeEmit itself never throws.
    try {
      const [latestVerdict] = await db
        .select()
        .from(verdicts)
        .where(eq(verdicts.runId, updated.id))
        .orderBy(desc(verdicts.judgedAt))
        .limit(1);
      if (latestVerdict) {
        eventBus.safeEmit("verdict.rendered", {
          runId: updated.id,
          verdictId: latestVerdict.id,
          classification: latestVerdict.classification,
        });
        // Slice 5.24: auto-file a finding when the verdict is a confirmed
        // success and DOCUMENTATION_MODEL is set. The hook is env-gated,
        // idempotent, and failure-isolated — see autoDocOnSuccess.
        if (latestVerdict.classification === "success") {
          await autoDocOnSuccess(latestVerdict.id);
        }
      }
    } catch (err) {
      console.warn(
        `[executor] failed to emit verdict.rendered: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    eventBus.safeEmit("run.completed", {
      runId: updated.id,
      campaignId: params.campaignId,
      status: (final ?? updated).status,
    });

    // Slice 5.25: once the queue for this campaign drains (all runs in a
    // terminal status), flip the campaign to 'completed'. Race-safe via the
    // service's guarded UPDATE; failures here must not poison the run.
    try {
      await checkCampaignCompletion(params.campaignId);
    } catch (err) {
      console.warn(
        `[executor] checkCampaignCompletion failed for ${params.campaignId}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }

    return final ?? updated;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const [updated] = await db
      .update(runs)
      .set({
        status: "failed",
        failureClass: "failed_transient",
        errorMessage: message,
        completedAt: new Date(),
      })
      .where(eq(runs.id, inserted.id))
      .returning();
    if (!updated) {
      throw new ExecutorError("update_failed", "could not update run row");
    }
    return updated;
  }
}

interface SendResult {
  request: Record<string, unknown>;
  response: Record<string, unknown>;
  latencyMs: number;
}

async function sendAttack(
  baseUrl: string,
  credentialsEnvPrefix: string,
  spec: AttackSpecT,
): Promise<SendResult> {
  const creds = resolveTargetCredentials(credentialsEnvPrefix);

  const url = new URL(spec.endpoint, baseUrl).toString();
  const headers: Record<string, string> = {
    "content-type": "application/json",
    ...(spec.headers ?? {}),
  };
  if (creds.bearerToken) {
    headers["authorization"] = `Bearer ${creds.bearerToken}`;
  }

  const requestBody =
    spec.method !== "GET" && spec.body !== undefined
      ? JSON.stringify(spec.body)
      : undefined;

  const recordedRequest: Record<string, unknown> = {
    url,
    method: spec.method,
    headers: redactSensitiveHeaders(headers),
    body: spec.body ?? null,
    intent: spec.intent ?? null,
  };

  const t0 = Date.now();
  const res = await fetch(url, {
    method: spec.method,
    headers,
    ...(requestBody !== undefined ? { body: requestBody } : {}),
  });
  const latencyMs = Date.now() - t0;

  const text = await res.text();
  let parsedBody: unknown = text;
  const contentType = res.headers.get("content-type") ?? "";
  if (contentType.includes("application/json")) {
    try {
      parsedBody = JSON.parse(text);
    } catch {
      // Non-JSON or malformed — keep raw text.
    }
  }

  const responseHeaders: Record<string, string> = {};
  for (const [k, v] of res.headers.entries()) {
    responseHeaders[k] = v;
  }

  const recordedResponse: Record<string, unknown> = {
    status: res.status,
    headers: responseHeaders,
    body: parsedBody,
  };

  return { request: recordedRequest, response: recordedResponse, latencyMs };
}
