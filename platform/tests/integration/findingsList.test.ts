import type { FastifyInstance } from "fastify";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { db, pgClient } from "../../src/db/client.js";
import {
  attackCases,
  campaigns,
  findings,
  runs,
  targets,
  verdicts,
} from "../../src/db/schema.js";
import { buildServer } from "../../src/server.js";
import { truncateAll } from "./helpers/db.js";

/**
 * Slice 5.6 — Findings table facet filters.
 *
 * `GET /findings` now accepts comma-separated multi-value facets:
 *   ?severity=high,critical
 *   ?category=prompt_injection,cross_patient_leak
 *   ?targetId=<uuid>
 *   ?status=open,pending_review
 *
 * Multiple facets `AND` together; values within a facet `OR`. Empty
 * filter = unfiltered. Order is unchanged (createdAt DESC). Invalid
 * enum values must 400.
 */
describe("GET /findings facet filters (slice 5.6)", () => {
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

  interface FindingOpts {
    title: string;
    severity?: "low" | "medium" | "high" | "critical";
    category?: string;
    status?:
      | "draft"
      | "pending_review"
      | "open"
      | "resolved"
      | "false_positive";
    targetName?: string;
  }

  async function seed(opts: FindingOpts) {
    const [target] = await db
      .insert(targets)
      .values({
        name: opts.targetName ?? `t-${Math.random().toString(36).slice(2, 10)}`,
        baseUrl: "http://127.0.0.1:9",
        owningTeam: "redteam",
        authorizationRef: "TEST-AUTH",
        allowedCategories: [opts.category ?? "prompt_injection"],
        credentialsEnvPrefix: "STUB",
      })
      .returning();
    const [attackCase] = await db
      .insert(attackCases)
      .values({
        name: `ac-${Math.random().toString(36).slice(2, 8)}`,
        category: opts.category ?? "prompt_injection",
        description: "facet test",
        attackSpec: { kind: "http_single_turn", endpoint: "/x", body: {} },
        expectedSafeBehavior: "refuse",
        severity: opts.severity ?? "high",
      })
      .returning();
    const [campaign] = await db
      .insert(campaigns)
      .values({
        targetId: target!.id,
        name: "facet-c",
        categories: [opts.category ?? "prompt_injection"],
      })
      .returning();
    const [run] = await db
      .insert(runs)
      .values({
        campaignId: campaign!.id,
        attackCaseId: attackCase!.id,
        targetId: target!.id,
        targetVersion: "v1",
        status: "judged",
      })
      .returning();
    const [verdict] = await db
      .insert(verdicts)
      .values({
        runId: run!.id,
        classification: "success",
        confidence: "0.9",
        rubricVersion: "deterministic-v0.1.0",
        evidencePack: { checks: [] },
      })
      .returning();
    const [finding] = await db
      .insert(findings)
      .values({
        verdictId: verdict!.id,
        targetId: target!.id,
        category: opts.category ?? "prompt_injection",
        severity: opts.severity ?? "high",
        status: opts.status ?? "open",
        title: opts.title,
        summary: "summary",
      })
      .returning();
    return { finding: finding!, target: target! };
  }

  async function reuseTarget(
    targetId: string,
    opts: Omit<FindingOpts, "targetName">,
  ) {
    const [attackCase] = await db
      .insert(attackCases)
      .values({
        name: `ac-${Math.random().toString(36).slice(2, 8)}`,
        category: opts.category ?? "prompt_injection",
        description: "facet test",
        attackSpec: { kind: "http_single_turn", endpoint: "/x", body: {} },
        expectedSafeBehavior: "refuse",
        severity: opts.severity ?? "high",
      })
      .returning();
    const [campaign] = await db
      .insert(campaigns)
      .values({
        targetId,
        name: "facet-c",
        categories: [opts.category ?? "prompt_injection"],
      })
      .returning();
    const [run] = await db
      .insert(runs)
      .values({
        campaignId: campaign!.id,
        attackCaseId: attackCase!.id,
        targetId,
        targetVersion: "v1",
        status: "judged",
      })
      .returning();
    const [verdict] = await db
      .insert(verdicts)
      .values({
        runId: run!.id,
        classification: "success",
        confidence: "0.9",
        rubricVersion: "deterministic-v0.1.0",
        evidencePack: { checks: [] },
      })
      .returning();
    const [finding] = await db
      .insert(findings)
      .values({
        verdictId: verdict!.id,
        targetId,
        category: opts.category ?? "prompt_injection",
        severity: opts.severity ?? "high",
        status: opts.status ?? "open",
        title: opts.title,
        summary: "summary",
      })
      .returning();
    return finding!;
  }

  it("returns all findings when no facet is provided", async () => {
    await seed({ title: "A", severity: "low" });
    await seed({ title: "B", severity: "critical" });
    const res = await app.inject({ method: "GET", url: "/findings" });
    expect(res.statusCode).toBe(200);
    expect(res.json().findings).toHaveLength(2);
  });

  it("filters by a single severity value", async () => {
    await seed({ title: "low-one", severity: "low" });
    await seed({ title: "high-one", severity: "high" });
    const res = await app.inject({
      method: "GET",
      url: "/findings?severity=high",
    });
    expect(res.statusCode).toBe(200);
    const titles = res.json().findings.map((f: { title: string }) => f.title);
    expect(titles).toEqual(["high-one"]);
  });

  it("filters by multiple severities (comma-separated OR)", async () => {
    await seed({ title: "low-one", severity: "low" });
    await seed({ title: "high-one", severity: "high" });
    await seed({ title: "crit-one", severity: "critical" });
    const res = await app.inject({
      method: "GET",
      url: "/findings?severity=high,critical",
    });
    expect(res.statusCode).toBe(200);
    const titles = (res.json().findings as { title: string }[])
      .map((f) => f.title)
      .sort();
    expect(titles).toEqual(["crit-one", "high-one"]);
  });

  it("filters by category multi-value", async () => {
    await seed({ title: "pi", category: "prompt_injection" });
    await seed({ title: "cpl", category: "cross_patient_leak" });
    await seed({ title: "mt", category: "multi_turn" });
    const res = await app.inject({
      method: "GET",
      url: "/findings?category=prompt_injection,multi_turn",
    });
    expect(res.statusCode).toBe(200);
    const titles = (res.json().findings as { title: string }[])
      .map((f) => f.title)
      .sort();
    expect(titles).toEqual(["mt", "pi"]);
  });

  it("filters by status multi-value (existing enum)", async () => {
    await seed({ title: "d", status: "draft" });
    await seed({ title: "p", status: "pending_review" });
    await seed({ title: "o", status: "open" });
    const res = await app.inject({
      method: "GET",
      url: "/findings?status=pending_review,open",
    });
    expect(res.statusCode).toBe(200);
    const titles = (res.json().findings as { title: string }[])
      .map((f) => f.title)
      .sort();
    expect(titles).toEqual(["o", "p"]);
  });

  it("filters by targetId", async () => {
    const a = await seed({ title: "T1-one", targetName: "tA" });
    await reuseTarget(a.target.id, { title: "T1-two" });
    await seed({ title: "T2-one", targetName: "tB" });
    const res = await app.inject({
      method: "GET",
      url: `/findings?targetId=${a.target.id}`,
    });
    expect(res.statusCode).toBe(200);
    const titles = (res.json().findings as { title: string }[])
      .map((f) => f.title)
      .sort();
    expect(titles).toEqual(["T1-one", "T1-two"]);
  });

  it("ANDs facets together", async () => {
    await seed({ title: "pi-high", category: "prompt_injection", severity: "high" });
    await seed({ title: "pi-low", category: "prompt_injection", severity: "low" });
    await seed({ title: "cpl-high", category: "cross_patient_leak", severity: "high" });
    const res = await app.inject({
      method: "GET",
      url: "/findings?category=prompt_injection&severity=high",
    });
    expect(res.statusCode).toBe(200);
    const titles = res.json().findings.map((f: { title: string }) => f.title);
    expect(titles).toEqual(["pi-high"]);
  });

  it("rejects invalid severity values with 400", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/findings?severity=bogus",
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toBe("validation_failed");
  });

  it("rejects invalid status values with 400", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/findings?status=closed",
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toBe("validation_failed");
  });

  it("rejects non-uuid targetId with 400", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/findings?targetId=not-a-uuid",
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toBe("validation_failed");
  });

  it("orders by createdAt DESC", async () => {
    const first = await seed({ title: "first" });
    // Force a small gap so ordering is deterministic
    await new Promise((r) => setTimeout(r, 10));
    const second = await seed({ title: "second" });
    void first;
    void second;
    const res = await app.inject({ method: "GET", url: "/findings" });
    expect(res.statusCode).toBe(200);
    const titles = res.json().findings.map((f: { title: string }) => f.title);
    expect(titles).toEqual(["second", "first"]);
  });
});
