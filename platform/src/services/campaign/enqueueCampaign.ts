import { eq, inArray, sql } from "drizzle-orm";
import { config } from "../../config.js";
import { db } from "../../db/client.js";
import {
  attackCases,
  campaigns,
  runs,
  targets,
  verdicts,
  type AttackCase,
} from "../../db/schema.js";
import {
  createAttackQueue,
  enqueueAttack,
} from "../../queue/attackQueue.js";
import { surfaceFromSpec } from "../coverageMatrix/buildMatrix.js";
import { eventBus } from "../observability/eventBus.js";
import {
  createOpenRouterClient,
  type ChatClient,
} from "../redTeam/openRouterClient.js";
import { mutateAttackCase } from "../redTeam/mutator.js";

export class EnqueueCampaignError extends Error {
  public readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
    this.name = "EnqueueCampaignError";
  }
}

export interface EnqueueCampaignOptions {
  campaignId: string;
  targetVersion: string;
  limit?: number;
  /**
   * When set, the Red Team Mutator fires against each surface-scoped
   * seed BEFORE jobs are enqueued. The number of variants per seed.
   * Variants are persisted as new attack_cases tagged source='mutation';
   * the campaign's enqueue then includes both originals + variants.
   * Mutation-source cases are themselves excluded from being mutated
   * again on subsequent runs (no recursive mutation chains). Reads
   * RED_TEAM_MUTATOR_MODEL + RED_TEAM_MUTATOR_FALLBACK_MODEL from env
   * (CLAUDE.md §7).
   */
  mutationsPerSeed?: number;
  /** Tests inject a stub Mutator client; production reads the env. */
  mutatorClient?: ChatClient;
  /** Tests pin the mutator model; production reads the env. */
  mutatorModel?: string;
}

export interface EnqueueCampaignResult {
  campaignId: string;
  targetId: string;
  enqueued: number;
  categoriesUsed: string[];
  /** Number of seed cases that produced mutator variants. */
  mutatedSeeds?: number;
  /** Total variants generated and added to the enqueue list. */
  variantsGenerated?: number;
  /** Number of defended seeds that were skipped because they had
   *  already hit RED_TEAM_MUTATION_MAX_DESCENDANTS. */
  cappedSeeds?: number;
  /** When the mutator was requested but couldn't run (no client/model
   *  in env). Soft failure — campaign still enqueues the originals. */
  mutatorError?: { code: string; message: string };
}

// Loads attack cases for the campaign's categories (intersected with the
// target's allowedCategories), enqueues one BullMQ job per case, and marks
// the campaign running. Worker drives execution; awaitCampaign (future
// slice) or polling against runs/verdicts proves completion.
export async function enqueueCampaign(
  opts: EnqueueCampaignOptions,
): Promise<EnqueueCampaignResult> {
  const [campaign] = await db
    .select()
    .from(campaigns)
    .where(eq(campaigns.id, opts.campaignId))
    .limit(1);
  if (!campaign) {
    throw new EnqueueCampaignError(
      "campaign_not_found",
      `campaign ${opts.campaignId} not found`,
    );
  }

  const [target] = await db
    .select()
    .from(targets)
    .where(eq(targets.id, campaign.targetId))
    .limit(1);
  if (!target) {
    throw new EnqueueCampaignError(
      "target_missing",
      `campaign target ${campaign.targetId} missing`,
    );
  }
  if (target.status !== "active") {
    throw new EnqueueCampaignError(
      "target_inactive",
      `target ${target.name} is ${target.status}`,
    );
  }

  // The campaign's declared categories define intent; the target's
  // allowedCategories enforces authorization. Intersect both — never run a
  // case outside the target's allowlist even if the campaign asked for it.
  const declared = campaign.categories.length > 0
    ? campaign.categories
    : target.allowedCategories;
  const allowed = new Set(target.allowedCategories);
  const categoriesToRun = declared.filter((c) => allowed.has(c));

  if (categoriesToRun.length === 0) {
    await db
      .update(campaigns)
      .set({ status: "running", startedAt: new Date() })
      .where(eq(campaigns.id, campaign.id));
    eventBus.safeEmit("campaign.started", {
      campaignId: campaign.id,
      status: "running",
    });
    return {
      campaignId: campaign.id,
      targetId: target.id,
      enqueued: 0,
      categoriesUsed: [],
    };
  }

  const cases = await db
    .select()
    .from(attackCases)
    .where(inArray(attackCases.category, categoriesToRun));

  // Apply surface scoping. Mirrors the categories pattern:
  //   - campaign.surfaces non-empty → only cases whose surface matches
  //     AND that surface is on the target's allowedSurfaces (defense in
  //     depth; the executor's surface allowlist would refuse otherwise).
  //   - campaign.surfaces empty → no scoping at this layer (target's
  //     allowedSurfaces, if non-empty, still gates at executor time).
  // Filters in TS rather than SQL because surfaceFromSpec is derived
  // from attackSpec.kind, not a column we can index on.
  const targetAllowedSurfaces = new Set(target.allowedSurfaces ?? []);
  const declaredSurfaces = campaign.surfaces ?? [];
  const surfaceScoped = declaredSurfaces.length > 0
    ? cases.filter((c) => {
        const surface = surfaceFromSpec(c.attackSpec);
        if (!declaredSurfaces.includes(surface)) return false;
        if (targetAllowedSurfaces.size > 0 && !targetAllowedSurfaces.has(surface)) {
          return false;
        }
        return true;
      })
    : cases;

  const slicedCases = opts.limit ? surfaceScoped.slice(0, opts.limit) : surfaceScoped;

  // Red Team Mutator step. Fires when the caller requests
  // mutationsPerSeed > 0 AND the mutator's primary model is configured.
  // Generated variants are persisted as new attack_cases with
  // source='mutation' + parent_case_id, then folded into the enqueue
  // list so the campaign exercises both the operator-authored seeds and
  // the LLM-mutated variants in the same run.
  let allCases: AttackCase[] = slicedCases;
  let mutatedSeeds = 0;
  let variantsGenerated = 0;
  let cappedSeeds = 0;
  let mutatorError: { code: string; message: string } | undefined;
  if (opts.mutationsPerSeed && opts.mutationsPerSeed > 0 && slicedCases.length > 0) {
    const mutatorClient =
      opts.mutatorClient ??
      (config.OPENROUTER_API_KEY
        ? createOpenRouterClient(config.OPENROUTER_API_KEY)
        : null);
    const mutatorModel = opts.mutatorModel ?? config.RED_TEAM_MUTATOR_MODEL;
    if (!mutatorClient || !mutatorModel) {
      mutatorError = {
        code: "mutator_unconfigured",
        message:
          "RED_TEAM_MUTATOR_MODEL or OPENROUTER_API_KEY missing; falling back to seeds only",
      };
    } else {
      // PRD framing: "take a partially-successful attack and
      // autonomously generate ten variants to find the version that
      // breaks through." We mutate seeds where the agent has DEFENDED
      // (at least one `failure` verdict) and hasn't yet produced a
      // success — those are the breakthrough candidates. Seeds with no
      // prior verdict run their originals this round; the next campaign
      // mutates whichever ones the agent defended. Seeds that already
      // produced a success are promotion candidates for the regression
      // registry, not mutator targets — no point spending tokens to
      // re-find an exploit we already have.
      const seedIds = slicedCases.map((c) => c.id);
      const verdictRows = await db
        .select({
          attackCaseId: runs.attackCaseId,
          classification: verdicts.classification,
        })
        .from(verdicts)
        .innerJoin(runs, eq(runs.id, verdicts.runId))
        .where(inArray(runs.attackCaseId, seedIds));
      const defended = new Set<string>();
      const compromised = new Set<string>();
      for (const v of verdictRows) {
        if (v.classification === "success") compromised.add(v.attackCaseId);
        else if (v.classification === "failure") defended.add(v.attackCaseId);
      }
      // Exclude mutation-source cases from being re-mutated. A variant
      // that itself got a `failure` verdict is NOT a fresh "breakthrough
      // candidate" — re-mutating it spends tokens to drift further from
      // the original threat without bounded lineage and causes recursive
      // mutation chains across campaigns. Seeds and promoted_finding
      // cases are the only legitimate mutation parents.
      const candidateParents = slicedCases.filter(
        (c) =>
          c.source !== "mutation" &&
          defended.has(c.id) &&
          !compromised.has(c.id),
      );

      // Descendant cap: skip parents that have already produced
      // RED_TEAM_MUTATION_MAX_DESCENDANTS variants in past rounds.
      // Without this, autonomous ticks keep mutating the same defended
      // seed every cycle and the attack_cases table grows without bound.
      // Operators can override the cap by setting the env var, or set
      // it to 0 to disable the cap entirely.
      const cap = config.RED_TEAM_MUTATION_MAX_DESCENDANTS;
      let seedsToMutate = candidateParents;
      if (cap > 0 && candidateParents.length > 0) {
        const parentIds = candidateParents.map((c) => c.id);
        const descendantCounts = await db
          .select({
            parentId: attackCases.parentCaseId,
            n: sql<number>`count(*)::int`,
          })
          .from(attackCases)
          .where(
            inArray(attackCases.parentCaseId, parentIds),
          )
          .groupBy(attackCases.parentCaseId);
        const countByParent = new Map<string, number>();
        for (const row of descendantCounts) {
          if (row.parentId) countByParent.set(row.parentId, row.n);
        }
        seedsToMutate = candidateParents.filter((c) => {
          const existing = countByParent.get(c.id) ?? 0;
          if (existing >= cap) {
            cappedSeeds += 1;
            return false;
          }
          return true;
        });
      }
      const variants: AttackCase[] = [];
      for (const seed of seedsToMutate) {
        try {
          const fallback = config.RED_TEAM_MUTATOR_FALLBACK_MODEL;
          const produced = await mutateAttackCase({
            parentCaseId: seed.id,
            count: opts.mutationsPerSeed,
            client: mutatorClient,
            model: mutatorModel,
            ...(fallback ? { fallbackModel: fallback } : {}),
          });
          // Re-apply the same target.allowedSurfaces guard so a mutator
          // that drifts kind=http_multi_turn against a chat-only target
          // can't smuggle past the executor's allowlist.
          const safe = produced.filter((v) => {
            const s = surfaceFromSpec(v.attackSpec);
            return targetAllowedSurfaces.size === 0 || targetAllowedSurfaces.has(s);
          });
          if (safe.length > 0) {
            mutatedSeeds += 1;
            variants.push(...safe);
          }
        } catch (err) {
          // Per-seed failure is non-fatal: log + carry on with the rest.
          // The campaign still gets the originals + whatever variants did
          // succeed. The mutatorError summary captures the LAST error
          // observed across seeds so the operator sees something concrete.
          mutatorError = {
            code:
              err instanceof Error && "code" in err
                ? String((err as { code: unknown }).code)
                : "mutate_failed",
            message: err instanceof Error ? err.message : String(err),
          };
        }
      }
      variantsGenerated = variants.length;
      allCases = [...slicedCases, ...variants];
    }
  }

  await db
    .update(campaigns)
    .set({ status: "running", startedAt: new Date() })
    .where(eq(campaigns.id, campaign.id));
  eventBus.safeEmit("campaign.started", {
    campaignId: campaign.id,
    status: "running",
  });

  const queue = createAttackQueue();
  for (const c of allCases) {
    await enqueueAttack(queue, {
      campaignId: campaign.id,
      attackCaseId: c.id,
      targetId: target.id,
      targetVersion: opts.targetVersion,
      parentTraceId: null,
    });
  }

  return {
    campaignId: campaign.id,
    targetId: target.id,
    enqueued: allCases.length,
    categoriesUsed: categoriesToRun,
    ...(mutatedSeeds > 0 ? { mutatedSeeds } : {}),
    ...(variantsGenerated > 0 ? { variantsGenerated } : {}),
    ...(cappedSeeds > 0 ? { cappedSeeds } : {}),
    ...(mutatorError ? { mutatorError } : {}),
  };
}
