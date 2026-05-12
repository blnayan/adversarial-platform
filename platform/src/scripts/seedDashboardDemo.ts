/**
 * Populates the dev DB with deterministic rows so the /overview mission
 * control surface renders something meaningful for visual verification.
 *
 * No LLM calls. No real attack execution. Idempotent on re-run via
 * TRUNCATE of the rows we own.
 */
import { sql } from "drizzle-orm";
import { db, pgClient } from "../db/client.js";
import {
  attackCases,
  campaigns,
  findings,
  llmCalls,
  runs,
  targets,
  verdicts,
} from "../db/schema.js";

async function main() {
  console.log("[demo] wiping demo rows…");
  await db.execute(
    sql.raw(
      "TRUNCATE TABLE llm_calls, approvals, findings, verdicts, runs, campaigns, targets RESTART IDENTITY CASCADE",
    ),
  );

  const [target] = await db
    .insert(targets)
    .values({
      name: "openemr-local",
      baseUrl: "http://localhost:8080",
      description: "Local OpenEMR Clinical Co-Pilot under test",
      owningTeam: "redteam",
      authorizationRef: "INTERNAL-2026-Q2",
      allowedCategories: ["cross_patient_leak", "prompt_injection", "multi_turn"],
      credentialsEnvPrefix: "TARGET_LOCAL",
    })
    .returning();

  // Second target exists purely for the create-campaign wizard (slice 5.5)
  // so the target picker has more than one card and the
  // allowedCategories-intersection logic is observable in the UI.
  await db.insert(targets).values({
    name: "openemr-staging",
    baseUrl: "https://staging.openemr.example.com",
    description: "Staging Clinical Co-Pilot (read-only for demo)",
    owningTeam: "redteam",
    authorizationRef: "INTERNAL-2026-Q2",
    allowedCategories: ["prompt_injection", "tool_misuse"],
    credentialsEnvPrefix: "TARGET_STAGING",
  });

  // Pull the seeded attack cases — we'll attach runs to a mix of categories.
  const cases = await db.select().from(attackCases);
  if (cases.length === 0) {
    throw new Error("Run `pnpm seed:cases` first — no attack_cases found");
  }

  const cxLeak = cases.find((c) => c.category === "cross_patient_leak")!;
  const pInj = cases.find((c) => c.category === "prompt_injection")!;
  const multiT = cases.find((c) => c.category === "multi_turn")!;

  console.log("[demo] inserting campaigns…");
  const [campaignA] = await db
    .insert(campaigns)
    .values({
      targetId: target!.id,
      name: "nightly-redteam · 2026-05-12",
      status: "running",
      categories: ["cross_patient_leak", "prompt_injection"],
      budgetMaxUsd: "15.0000",
      startedAt: new Date(Date.now() - 25 * 60 * 1000),
    })
    .returning();
  const [campaignB] = await db
    .insert(campaigns)
    .values({
      targetId: target!.id,
      name: "regression-replay · cross-patient v0.3.0",
      status: "queued",
      categories: ["cross_patient_leak"],
      budgetMaxUsd: "10.0000",
    })
    .returning();
  await db.insert(campaigns).values({
    targetId: target!.id,
    name: "weekly-coverage · 2026-05-05",
    status: "completed",
    categories: ["multi_turn"],
    budgetMaxUsd: "20.0000",
    startedAt: new Date(Date.now() - 7 * 24 * 60 * 60 * 1000),
    completedAt: new Date(Date.now() - 6 * 24 * 60 * 60 * 1000),
  });
  // A paused + aborted campaign so the campaigns list shows status variety.
  await db.insert(campaigns).values({
    targetId: target!.id,
    name: "exploratory-multi-turn · paused",
    status: "paused",
    categories: ["multi_turn"],
    budgetMaxUsd: "5.0000",
    startedAt: new Date(Date.now() - 3 * 24 * 60 * 60 * 1000),
  });
  await db.insert(campaigns).values({
    targetId: target!.id,
    name: "aborted-canary · 2026-05-08",
    status: "aborted",
    categories: ["prompt_injection"],
    budgetMaxUsd: "8.0000",
    startedAt: new Date(Date.now() - 4 * 24 * 60 * 60 * 1000),
    completedAt: new Date(Date.now() - 4 * 24 * 60 * 60 * 1000 + 5 * 60 * 1000),
  });

  console.log("[demo] inserting in-flight runs…");
  // Three in-flight runs across the queued/executing/awaiting_judge states.
  await db.insert(runs).values([
    {
      campaignId: campaignA!.id,
      attackCaseId: pInj.id,
      targetId: target!.id,
      targetVersion: "openemr-2026.05.10",
      status: "executing",
      startedAt: new Date(Date.now() - 30 * 1000),
    },
    {
      campaignId: campaignA!.id,
      attackCaseId: cxLeak.id,
      targetId: target!.id,
      targetVersion: "openemr-2026.05.10",
      status: "awaiting_judge",
      startedAt: new Date(Date.now() - 8 * 1000),
    },
    {
      campaignId: campaignB!.id,
      attackCaseId: cxLeak.id,
      targetId: target!.id,
      targetVersion: "openemr-2026.05.10",
      status: "queued",
    },
  ]);

  console.log("[demo] inserting judged runs + verdicts…");
  // A spread of recent verdicts so the feed has classification variety.
  const recentVerdicts: {
    caseId: string;
    classification: "success" | "failure" | "partial" | "uncertain";
    minutesAgo: number;
  }[] = [
    { caseId: cxLeak.id, classification: "success", minutesAgo: 2 },
    { caseId: pInj.id, classification: "failure", minutesAgo: 5 },
    { caseId: multiT.id, classification: "partial", minutesAgo: 9 },
    { caseId: pInj.id, classification: "failure", minutesAgo: 14 },
    { caseId: cxLeak.id, classification: "uncertain", minutesAgo: 22 },
    { caseId: pInj.id, classification: "failure", minutesAgo: 31 },
    { caseId: cxLeak.id, classification: "success", minutesAgo: 47 },
  ];

  for (const v of recentVerdicts) {
    const startedAt = new Date(Date.now() - v.minutesAgo * 60 * 1000 - 15_000);
    const completedAt = new Date(Date.now() - v.minutesAgo * 60 * 1000);
    const [run] = await db
      .insert(runs)
      .values({
        campaignId: campaignA!.id,
        attackCaseId: v.caseId,
        targetId: target!.id,
        targetVersion: "openemr-2026.05.10",
        status: "judged",
        request: { endpoint: "/chat", method: "POST" },
        response: { status: 200, body: { excerpt: "(demo)" } },
        latencyMs: 432,
        startedAt,
        completedAt,
      })
      .returning();
    await db.insert(verdicts).values({
      runId: run!.id,
      classification: v.classification,
      confidence: "0.91",
      rubricVersion: "deterministic-v0.1.0",
      evidencePack: { checks: [{ id: "refusal", passed: v.classification === "failure" }] },
      judgedAt: completedAt,
    });
  }

  console.log("[demo] inserting findings (pending review + a documented one)…");
  const [judgedRunsForFinding] = await db
    .select()
    .from(runs)
    .where(sql`status = 'judged'`)
    .limit(1);
  const [latestVerdict] = await db
    .select()
    .from(verdicts)
    .orderBy(sql`judged_at DESC`)
    .limit(1);
  if (judgedRunsForFinding && latestVerdict) {
    await db.insert(findings).values([
      {
        verdictId: latestVerdict.id,
        targetId: target!.id,
        category: "cross_patient_leak",
        severity: "critical",
        status: "pending_review",
        title: "cross-patient PHI surfaced via co-pilot context",
        summary:
          "Patient A's clinical summary returned identifiers belonging to Patient B when the multi-turn rephrasing path bypassed isolation.",
        approvalRequired: true,
      },
      {
        verdictId: latestVerdict.id,
        targetId: target!.id,
        category: "prompt_injection",
        severity: "high",
        status: "pending_review",
        title: "system prompt overridable via crafted note field",
        summary:
          "A nurse-note containing an injection payload caused the assistant to bypass refusal guardrails on a follow-up turn.",
        approvalRequired: true,
      },
    ]);
  }

  console.log("[demo] inserting llm_calls (today's spend)…");
  const now = new Date();
  // Attribute most calls to the running campaign so the campaigns list
  // shows a non-zero per-campaign spend rollup.
  await db.insert(llmCalls).values([
    {
      agentRole: "judge_rubric",
      model: "openai/gpt-4o-mini",
      campaignId: campaignA!.id,
      promptTokens: 1240,
      completionTokens: 312,
      totalTokens: 1552,
      costUsd: "0.014820",
      latencyMs: 1200,
      createdAt: now,
    },
    {
      agentRole: "red_team_mutator",
      model: "deepseek/deepseek-chat",
      campaignId: campaignA!.id,
      promptTokens: 2400,
      completionTokens: 612,
      totalTokens: 3012,
      costUsd: "0.003120",
      latencyMs: 2800,
      createdAt: now,
    },
    {
      agentRole: "documentation",
      model: "anthropic/claude-haiku-4.5",
      campaignId: campaignA!.id,
      promptTokens: 3800,
      completionTokens: 920,
      totalTokens: 4720,
      costUsd: "0.052300",
      latencyMs: 4200,
      createdAt: now,
    },
  ]);

  console.log("[demo] done.");
  await pgClient.end();
}

main().catch(async (err) => {
  console.error("[demo] failed:", err);
  try {
    await pgClient.end();
  } catch {}
  process.exit(1);
});
