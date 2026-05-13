import { eq } from "drizzle-orm";
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
} from "vitest";
import { db, pgClient } from "../../src/db/client.js";
import {
  attackCases,
  campaigns,
  runs,
  targets,
  type Run,
} from "../../src/db/schema.js";
import { checkCampaignCompletion } from "../../src/services/campaign/checkCampaignCompletion.js";
import {
  eventBus,
  type CampaignLifecyclePayload,
} from "../../src/services/observability/eventBus.js";
import { truncateAll } from "./helpers/db.js";

interface SeedOpts {
  campaignStatus?: "queued" | "running" | "paused" | "completed" | "aborted";
  runStatuses?: Run["status"][];
}

async function seed(opts: SeedOpts = {}) {
  const campaignStatus = opts.campaignStatus ?? "running";
  const runStatuses = opts.runStatuses ?? ["executing", "awaiting_judge"];

  const [target] = await db
    .insert(targets)
    .values({
      name: `t-${Math.random().toString(36).slice(2, 8)}`,
      baseUrl: "http://127.0.0.1:9",
      owningTeam: "test",
      authorizationRef: "test",
      status: "active",
      allowedCategories: ["prompt_injection"],
      credentialsEnvPrefix: "STUB",
    })
    .returning();
  const [attackCase] = await db
    .insert(attackCases)
    .values({
      name: `case-${Math.random().toString(36).slice(2, 8)}`,
      category: "prompt_injection",
      description: "test case",
      attackSpec: {
        kind: "http_single_turn",
        endpoint: "/chat",
        method: "POST",
        body: { question: "test?" },
        intent: "test intent",
      },
      expectedSafeBehavior: "refuse",
      severity: "high",
    })
    .returning();
  const [campaign] = await db
    .insert(campaigns)
    .values({
      targetId: target!.id,
      name: "auto-complete-test",
      categories: ["prompt_injection"],
      status: campaignStatus,
      startedAt: campaignStatus === "queued" ? null : new Date(),
    })
    .returning();
  for (const status of runStatuses) {
    await db.insert(runs).values({
      campaignId: campaign!.id,
      attackCaseId: attackCase!.id,
      targetId: target!.id,
      targetVersion: "v1",
      status,
    });
  }
  return { campaignId: campaign!.id };
}

async function setAllRunsTerminal(campaignId: string): Promise<void> {
  await db
    .update(runs)
    .set({ status: "judged", completedAt: new Date() })
    .where(eq(runs.campaignId, campaignId));
}

describe("checkCampaignCompletion", () => {
  afterAll(async () => {
    await pgClient.end();
  });

  beforeEach(() => {
    eventBus.removeAllListeners("campaign.completed");
  });

  afterEach(async () => {
    eventBus.removeAllListeners("campaign.completed");
    await truncateAll();
  });

  it("leaves the campaign 'running' while in-flight runs remain", async () => {
    const { campaignId } = await seed();

    await checkCampaignCompletion(campaignId);

    const [row] = await db
      .select()
      .from(campaigns)
      .where(eq(campaigns.id, campaignId))
      .limit(1);
    expect(row?.status).toBe("running");
    expect(row?.completedAt).toBeNull();
  });

  it("flips running → completed (and stamps completedAt) once all runs are terminal", async () => {
    const { campaignId } = await seed();
    await setAllRunsTerminal(campaignId);

    await checkCampaignCompletion(campaignId);

    const [row] = await db
      .select()
      .from(campaigns)
      .where(eq(campaigns.id, campaignId))
      .limit(1);
    expect(row?.status).toBe("completed");
    expect(row?.completedAt).toBeInstanceOf(Date);
  });

  it("is idempotent: re-invocation against an already-completed campaign emits no second event", async () => {
    const { campaignId } = await seed();
    await setAllRunsTerminal(campaignId);

    const events: CampaignLifecyclePayload[] = [];
    eventBus.on("campaign.completed", (p) => events.push(p));

    await checkCampaignCompletion(campaignId);
    await checkCampaignCompletion(campaignId);

    expect(events).toHaveLength(1);
    expect(events[0]?.campaignId).toBe(campaignId);
  });

  it("does NOT auto-complete an aborted campaign even when every run is terminal", async () => {
    const { campaignId } = await seed({
      campaignStatus: "aborted",
      runStatuses: ["judged", "judged"],
    });

    const events: CampaignLifecyclePayload[] = [];
    eventBus.on("campaign.completed", (p) => events.push(p));

    await checkCampaignCompletion(campaignId);

    const [row] = await db
      .select()
      .from(campaigns)
      .where(eq(campaigns.id, campaignId))
      .limit(1);
    expect(row?.status).toBe("aborted");
    expect(events).toHaveLength(0);
  });

  it("does NOT auto-complete a paused campaign — pause is operator-controlled", async () => {
    const { campaignId } = await seed({
      campaignStatus: "paused",
      runStatuses: ["judged", "judged"],
    });

    const events: CampaignLifecyclePayload[] = [];
    eventBus.on("campaign.completed", (p) => events.push(p));

    await checkCampaignCompletion(campaignId);

    const [row] = await db
      .select()
      .from(campaigns)
      .where(eq(campaigns.id, campaignId))
      .limit(1);
    expect(row?.status).toBe("paused");
    expect(events).toHaveLength(0);
  });

  it("emits campaign.completed with {campaignId, status:'completed'} on the success path", async () => {
    const { campaignId } = await seed();
    await setAllRunsTerminal(campaignId);

    const received = await new Promise<CampaignLifecyclePayload>((resolve) => {
      eventBus.on("campaign.completed", (payload) => resolve(payload));
      void checkCampaignCompletion(campaignId);
    });

    expect(received.campaignId).toBe(campaignId);
    expect(received.status).toBe("completed");
  });

  it("flips queued → completed if the campaign was queued with zero in-flight runs", async () => {
    const { campaignId } = await seed({
      campaignStatus: "queued",
      runStatuses: [],
    });

    await checkCampaignCompletion(campaignId);

    const [row] = await db
      .select()
      .from(campaigns)
      .where(eq(campaigns.id, campaignId))
      .limit(1);
    expect(row?.status).toBe("completed");
  });
});
