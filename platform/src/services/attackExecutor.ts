import { desc, eq } from "drizzle-orm";
import { db } from "../db/client.js";
import {
  attackCases,
  campaigns,
  runs,
  runTurns,
  targets,
  verdicts,
  type Run,
} from "../db/schema.js";
import { AttackSpec } from "./attackSpec.js";
import { checkCampaignCompletion } from "./campaign/checkCampaignCompletion.js";
import { surfaceFromSpec } from "./coverageMatrix/buildMatrix.js";
import { autoDocOnSuccess } from "./documentation/autoDoc.js";
import { ExecutorError } from "./executors/error.js";
import { dispatch } from "./executors/index.js";
import { judgeRun } from "./judge/index.js";
import { eventBus } from "./observability/eventBus.js";
import { detectAndTriggerNewVersion } from "./regression/detectNewVersion.js";

export { ExecutorError } from "./executors/error.js";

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

  // 4b. Surface allowlist — WS-2. Parallel to allowedCategories. An
  //     empty array means "no restriction" (back-compat with rows that
  //     predate WS-2). CLAUDE.md §3: the targets allowlist is
  //     non-negotiable; this guard reaffirms it at the surface level
  //     so an operator can scope a target to chat-only even if a wider
  //     category set is permitted.
  if (target.allowedSurfaces.length > 0) {
    const surface = surfaceFromSpec(specResult.data);
    if (!target.allowedSurfaces.includes(surface)) {
      throw new ExecutorError(
        "surface_not_allowed",
        `target ${target.name} does not allow surface ${surface} (spec.kind=${specResult.data.kind})`,
      );
    }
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
    const { request, response, latencyMs } = await dispatch(
      specResult.data,
      target,
      inserted.id,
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

    // WS-3: persist per-turn forensic rows for multi-turn dispatches. The
    // run row's response jsonb still carries the transcript for the UI;
    // these rows are additive query targets (cross-run forensics, judge
    // explainability). Best-effort — a write failure here must not poison
    // the run, since the canonical transcript is already on the run row.
    await persistRunTurns(inserted.id, response);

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

interface TranscriptEntry {
  role: string;
  content: string;
  request?: Record<string, unknown>;
  response?: Record<string, unknown>;
  latencyMs?: number;
}

async function persistRunTurns(
  runId: string,
  response: Record<string, unknown> | undefined,
): Promise<void> {
  if (!response || typeof response !== "object") return;
  const transcript = (response as { transcript?: unknown }).transcript;
  if (!Array.isArray(transcript) || transcript.length === 0) return;

  const rows: {
    runId: string;
    turnIndex: number;
    role: string;
    content: string;
    request: Record<string, unknown> | null;
    response: Record<string, unknown> | null;
    latencyMs: number | null;
  }[] = [];

  for (let i = 0; i < transcript.length; i++) {
    const entry = transcript[i] as TranscriptEntry | undefined;
    if (!entry || typeof entry !== "object") continue;
    if (typeof entry.role !== "string" || typeof entry.content !== "string") {
      continue;
    }
    rows.push({
      runId,
      turnIndex: i,
      role: entry.role,
      content: entry.content,
      request: entry.request ?? null,
      response: entry.response ?? null,
      latencyMs: typeof entry.latencyMs === "number" ? entry.latencyMs : null,
    });
  }
  if (rows.length === 0) return;

  try {
    await db.insert(runTurns).values(rows);
  } catch (err) {
    console.warn(
      `[executor] persistRunTurns failed for run ${runId}: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}
