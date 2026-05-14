import { and, eq, like, ne } from "drizzle-orm";
import { db } from "../../db/client.js";
import { campaigns, regressionCases, runs, targets } from "../../db/schema.js";
import { runRegression } from "./runRegression.js";

export interface DetectNewVersionInput {
  targetId: string;
  targetVersion: string;
  /** The run row that just got inserted, so we don't count it as prior. */
  excludeRunId?: string | null;
}

export interface ShouldTriggerInput {
  hasPriorRunAtVersion: boolean;
  hasPriorRegressionSweepAtVersion: boolean;
}

/**
 * Pure boolean test. A regression sweep should fire when:
 *   1. there's no earlier run at (targetId, targetVersion), AND
 *   2. no regression case has already been replayed at this version.
 *
 * Split out so unit tests can exercise the trigger logic without
 * spinning Postgres.
 */
export function shouldTriggerRegression(
  input: ShouldTriggerInput,
): boolean {
  return (
    !input.hasPriorRunAtVersion && !input.hasPriorRegressionSweepAtVersion
  );
}

/**
 * Side-effecting wrapper used by the executor. On a brand-new
 * (targetId, targetVersion) pair, enqueue a regression sweep via
 * setImmediate so it doesn't block the run that just inserted.
 *
 * MVP enqueue is in-process; if/when BullMQ adoption grows we can swap
 * this for a dedicated regression queue without touching call sites.
 */
export async function detectAndTriggerNewVersion(
  input: DetectNewVersionInput,
): Promise<{ triggered: boolean; reason: string }> {
  const priorRunQuery =
    input.excludeRunId === undefined || input.excludeRunId === null
      ? db
          .select({ id: runs.id })
          .from(runs)
          .where(
            and(
              eq(runs.targetId, input.targetId),
              eq(runs.targetVersion, input.targetVersion),
            ),
          )
          .limit(1)
      : db
          .select({ id: runs.id })
          .from(runs)
          .where(
            and(
              eq(runs.targetId, input.targetId),
              eq(runs.targetVersion, input.targetVersion),
              ne(runs.id, input.excludeRunId),
            ),
          )
          .limit(1);

  const priorRuns = await priorRunQuery;
  const hasPriorRunAtVersion = priorRuns.length > 0;

  const priorSweep = await db
    .select({ id: regressionCases.id })
    .from(regressionCases)
    .where(eq(regressionCases.lastReplayedVersion, input.targetVersion))
    .limit(1);
  const hasPriorRegressionSweepAtVersion = priorSweep.length > 0;

  // Recursive-sweep guard: if the run that just landed is itself a
  // regression-sweep replay, do NOT trigger another sweep. The
  // lastReplayedVersion column isn't updated until each replay finishes
  // inside runRegression, so during a sweep that field hasn't caught up
  // yet and the regression_cases check above misses the in-flight sweep.
  // Detect by joining the just-inserted run to its campaign and matching
  // the regression naming convention (`regression-{ISO}`) that
  // runRegression uses for the campaign row.
  if (input.excludeRunId) {
    const [maybeRegRun] = await db
      .select({ id: campaigns.id })
      .from(campaigns)
      .innerJoin(runs, eq(runs.campaignId, campaigns.id))
      .where(
        and(
          eq(runs.id, input.excludeRunId),
          like(campaigns.name, "regression-%"),
        ),
      )
      .limit(1);
    if (maybeRegRun) {
      return {
        triggered: false,
        reason: "run_is_regression_replay",
      };
    }
  }

  if (
    !shouldTriggerRegression({
      hasPriorRunAtVersion,
      hasPriorRegressionSweepAtVersion,
    })
  ) {
    return {
      triggered: false,
      reason: hasPriorRunAtVersion
        ? "prior_run_at_version"
        : "regression_already_replayed_at_version",
    };
  }

  const [target] = await db
    .select({ name: targets.name })
    .from(targets)
    .where(eq(targets.id, input.targetId))
    .limit(1);
  if (!target) {
    return { triggered: false, reason: "target_not_found" };
  }

  // Fire-and-forget. Failures are logged but never propagated — the
  // attack-executor caller treats this hook as best-effort.
  setImmediate(() => {
    runRegression({
      targetName: target.name,
      targetVersion: input.targetVersion,
    }).catch((err) => {
      console.warn(
        `[detectNewVersion] regression sweep failed for ${target.name}@${input.targetVersion}: ${err instanceof Error ? err.message : String(err)}`,
      );
    });
  });

  return { triggered: true, reason: "new_version" };
}
