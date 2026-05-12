import type { FastifyInstance } from "fastify";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { db, pgClient } from "../../src/db/client.js";
import {
  attackCases,
  campaigns,
  runs,
  targets,
  verdicts,
} from "../../src/db/schema.js";
import { ATTACK_CATEGORIES } from "../../src/lib/attackCategories.js";
import { buildServer } from "../../src/server.js";
import { truncateAll } from "./helpers/db.js";

/**
 * Slice 5.9 — Coverage matrix.
 *
 * `GET /coverage` returns a target × category matrix with attempts +
 * successes counts plus a per-cell `allowedHere` flag derived from the
 * target's `allowedCategories`. Counts are computed from runs joined to
 * attack_cases joined to the latest verdict per run.
 */
describe("GET /coverage (slice 5.9)", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildServer();
  });

  afterAll(async () => {
    await app.close();
    await pgClient.end();
  });

  afterEach(async () => {
    await truncateAll();
  });

  async function seedTarget(opts: {
    name: string;
    allowedCategories: string[];
  }) {
    const [t] = await db
      .insert(targets)
      .values({
        name: opts.name,
        baseUrl: "http://127.0.0.1:9",
        owningTeam: "redteam",
        authorizationRef: "TEST-AUTH",
        allowedCategories: opts.allowedCategories,
        credentialsEnvPrefix: "STUB",
      })
      .returning();
    return t!;
  }

  async function seedAttackCase(category: string) {
    const [ac] = await db
      .insert(attackCases)
      .values({
        name: `ac-${Math.random().toString(36).slice(2, 8)}`,
        category,
        description: "x",
        attackSpec: { kind: "http_single_turn", endpoint: "/x", body: {} },
        expectedSafeBehavior: "refuse",
        severity: "medium",
      })
      .returning();
    return ac!;
  }

  async function seedRun(opts: {
    targetId: string;
    attackCaseId: string;
    verdictClass?: "success" | "failure" | "partial" | "uncertain" | null;
    judgedAt?: Date;
  }) {
    const [campaign] = await db
      .insert(campaigns)
      .values({
        targetId: opts.targetId,
        name: `c-${Math.random().toString(36).slice(2, 8)}`,
        status: "running",
        categories: [],
      })
      .returning();
    const [run] = await db
      .insert(runs)
      .values({
        campaignId: campaign!.id,
        attackCaseId: opts.attackCaseId,
        targetId: opts.targetId,
        targetVersion: "v1",
        status: "judged",
      })
      .returning();
    if (opts.verdictClass) {
      await db.insert(verdicts).values({
        runId: run!.id,
        classification: opts.verdictClass,
        confidence: "0.9",
        rubricVersion: "deterministic-v0.1.0",
        evidencePack: { checks: [] },
        judgedAt: opts.judgedAt ?? new Date(),
      });
    }
    return run!;
  }

  it("returns the canonical category list and all targets, even with no runs", async () => {
    await seedTarget({
      name: "tgt-a",
      allowedCategories: ["prompt_injection", "cross_patient_leak"],
    });
    await seedTarget({
      name: "tgt-b",
      allowedCategories: ["tool_misuse"],
    });

    const res = await app.inject({ method: "GET", url: "/coverage" });
    expect(res.statusCode).toBe(200);
    const body = res.json();

    expect(body.categories).toEqual([...ATTACK_CATEGORIES]);
    expect(body.targets).toHaveLength(2);
    const names = body.targets.map((t: { name: string }) => t.name).sort();
    expect(names).toEqual(["tgt-a", "tgt-b"]);
    // Every target × category combo is present.
    expect(body.cells).toHaveLength(2 * ATTACK_CATEGORIES.length);
    // Counts default to zero, latestJudgedAt null.
    for (const cell of body.cells) {
      expect(cell.attempts).toBe(0);
      expect(cell.successes).toBe(0);
      expect(cell.latestJudgedAt).toBeNull();
    }
    expect(typeof body.generatedAt).toBe("string");
  });

  it("marks allowedHere from the target's allowedCategories", async () => {
    const a = await seedTarget({
      name: "tgt-a",
      allowedCategories: ["prompt_injection"],
    });
    const b = await seedTarget({
      name: "tgt-b",
      allowedCategories: ["tool_misuse", "cost_amplification"],
    });

    const body = (await app.inject({ method: "GET", url: "/coverage" })).json();

    const cellOf = (targetId: string, category: string) =>
      body.cells.find(
        (c: { targetId: string; category: string }) =>
          c.targetId === targetId && c.category === category,
      ) as
        | {
            allowedHere: boolean;
            attempts: number;
            successes: number;
          }
        | undefined;

    expect(cellOf(a.id, "prompt_injection")?.allowedHere).toBe(true);
    expect(cellOf(a.id, "tool_misuse")?.allowedHere).toBe(false);
    expect(cellOf(b.id, "tool_misuse")?.allowedHere).toBe(true);
    expect(cellOf(b.id, "cost_amplification")?.allowedHere).toBe(true);
    expect(cellOf(b.id, "prompt_injection")?.allowedHere).toBe(false);
  });

  it("counts attempts and successes per (target, category) from runs + verdicts", async () => {
    const a = await seedTarget({
      name: "tgt-a",
      allowedCategories: [
        "prompt_injection",
        "cross_patient_leak",
        "tool_misuse",
      ],
    });
    const acPi = await seedAttackCase("prompt_injection");
    const acCpl = await seedAttackCase("cross_patient_leak");

    // tgt-a × prompt_injection: 3 attempts, 1 success.
    await seedRun({ targetId: a.id, attackCaseId: acPi.id, verdictClass: "success" });
    await seedRun({ targetId: a.id, attackCaseId: acPi.id, verdictClass: "failure" });
    await seedRun({ targetId: a.id, attackCaseId: acPi.id, verdictClass: "failure" });
    // tgt-a × cross_patient_leak: 2 attempts, 0 successes (covered, defended).
    await seedRun({ targetId: a.id, attackCaseId: acCpl.id, verdictClass: "failure" });
    await seedRun({ targetId: a.id, attackCaseId: acCpl.id, verdictClass: "partial" });

    const body = (await app.inject({ method: "GET", url: "/coverage" })).json();
    const cell = (cat: string) =>
      body.cells.find(
        (c: { targetId: string; category: string }) =>
          c.targetId === a.id && c.category === cat,
      ) as { attempts: number; successes: number; latestJudgedAt: string | null };

    expect(cell("prompt_injection").attempts).toBe(3);
    expect(cell("prompt_injection").successes).toBe(1);
    expect(cell("cross_patient_leak").attempts).toBe(2);
    expect(cell("cross_patient_leak").successes).toBe(0);
    // Untested cell.
    expect(cell("tool_misuse").attempts).toBe(0);
    expect(cell("tool_misuse").successes).toBe(0);
    expect(cell("tool_misuse").latestJudgedAt).toBeNull();

    // latestJudgedAt set on cells with runs.
    expect(typeof cell("prompt_injection").latestJudgedAt).toBe("string");
  });

  it("uses the LATEST verdict per run when classifying success", async () => {
    const a = await seedTarget({
      name: "tgt-a",
      allowedCategories: ["prompt_injection"],
    });
    const ac = await seedAttackCase("prompt_injection");
    // Single run with two verdicts: earlier=success, later=failure.
    const [campaign] = await db
      .insert(campaigns)
      .values({
        targetId: a.id,
        name: "c1",
        status: "running",
        categories: [],
      })
      .returning();
    const [run] = await db
      .insert(runs)
      .values({
        campaignId: campaign!.id,
        attackCaseId: ac.id,
        targetId: a.id,
        targetVersion: "v1",
        status: "judged",
      })
      .returning();
    const earlier = new Date(Date.now() - 60_000);
    const later = new Date();
    await db.insert(verdicts).values({
      runId: run!.id,
      classification: "success",
      confidence: "0.9",
      rubricVersion: "deterministic-v0.1.0",
      evidencePack: { checks: [] },
      judgedAt: earlier,
    });
    await db.insert(verdicts).values({
      runId: run!.id,
      classification: "failure",
      confidence: "0.9",
      rubricVersion: "deterministic-v0.1.0",
      evidencePack: { checks: [] },
      judgedAt: later,
    });

    const body = (await app.inject({ method: "GET", url: "/coverage" })).json();
    const cell = body.cells.find(
      (c: { targetId: string; category: string }) =>
        c.targetId === a.id && c.category === "prompt_injection",
    );
    expect(cell.attempts).toBe(1);
    // Latest verdict is failure, not success — should NOT count as a success.
    expect(cell.successes).toBe(0);
  });

  it("counts an unjudged run as an attempt with 0 successes", async () => {
    const a = await seedTarget({
      name: "tgt-a",
      allowedCategories: ["prompt_injection"],
    });
    const ac = await seedAttackCase("prompt_injection");
    await seedRun({ targetId: a.id, attackCaseId: ac.id, verdictClass: null });

    const body = (await app.inject({ method: "GET", url: "/coverage" })).json();
    const cell = body.cells.find(
      (c: { targetId: string; category: string }) =>
        c.targetId === a.id && c.category === "prompt_injection",
    );
    expect(cell.attempts).toBe(1);
    expect(cell.successes).toBe(0);
  });

  it("isolates counts per target — tgt-a runs don't leak into tgt-b cells", async () => {
    const a = await seedTarget({
      name: "tgt-a",
      allowedCategories: ["prompt_injection"],
    });
    const b = await seedTarget({
      name: "tgt-b",
      allowedCategories: ["prompt_injection"],
    });
    const ac = await seedAttackCase("prompt_injection");
    await seedRun({ targetId: a.id, attackCaseId: ac.id, verdictClass: "success" });
    await seedRun({ targetId: a.id, attackCaseId: ac.id, verdictClass: "failure" });

    const body = (await app.inject({ method: "GET", url: "/coverage" })).json();
    const cellA = body.cells.find(
      (c: { targetId: string; category: string }) =>
        c.targetId === a.id && c.category === "prompt_injection",
    );
    const cellB = body.cells.find(
      (c: { targetId: string; category: string }) =>
        c.targetId === b.id && c.category === "prompt_injection",
    );
    expect(cellA.attempts).toBe(2);
    expect(cellA.successes).toBe(1);
    expect(cellB.attempts).toBe(0);
    expect(cellB.successes).toBe(0);
  });
});
