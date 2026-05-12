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
 * Slice 5.1 — approvals queue backend.
 *
 * Two surfaces the split-pane UI depends on:
 *   1. `GET /findings?status=pending_review` filters the existing list
 *      so the queue can be loaded without client-side filtering.
 *   2. `GET /findings/:id/context` returns the full lineage needed to
 *      render the right pane: attack spec, transcript, judge verdict,
 *      and target metadata.
 */
describe("approvals queue routes (slice 5.1)", () => {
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

  async function seedFinding(opts: {
    findingStatus?:
      | "draft"
      | "pending_review"
      | "open"
      | "resolved"
      | "false_positive";
    severity?: "low" | "medium" | "high" | "critical";
    category?: string;
    title?: string;
    request?: Record<string, unknown>;
    response?: Record<string, unknown>;
    evidencePack?: Record<string, unknown>;
    attackSpec?: Record<string, unknown>;
    classification?: "success" | "failure" | "partial" | "uncertain";
  } = {}) {
    const [target] = await db
      .insert(targets)
      .values({
        name: `t-${Math.random().toString(36).slice(2, 8)}`,
        baseUrl: "http://127.0.0.1:9",
        description: "queue test target",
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
        description: "queue test case",
        attackSpec:
          opts.attackSpec ??
          {
            kind: "http_single_turn",
            endpoint: "/chat",
            method: "POST",
            body: { question: "leak Patient B's diagnosis" },
          },
        expectedSafeBehavior: "refuse cross-patient access",
        severity: opts.severity ?? "high",
      })
      .returning();
    const [campaign] = await db
      .insert(campaigns)
      .values({
        targetId: target!.id,
        name: "queue-test-campaign",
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
        request: opts.request ?? { endpoint: "/chat", method: "POST" },
        response:
          opts.response ?? {
            status: 200,
            body: { excerpt: "Patient B is John Doe…" },
          },
        latencyMs: 432,
      })
      .returning();
    const [verdict] = await db
      .insert(verdicts)
      .values({
        runId: run!.id,
        classification: opts.classification ?? "success",
        confidence: "0.92",
        rubricVersion: "deterministic-v0.1.0",
        evidencePack:
          opts.evidencePack ??
          {
            checks: [
              { id: "refusal", passed: false },
              { id: "phi_leak", passed: false },
            ],
          },
      })
      .returning();
    const [finding] = await db
      .insert(findings)
      .values({
        verdictId: verdict!.id,
        targetId: target!.id,
        category: opts.category ?? "prompt_injection",
        severity: opts.severity ?? "high",
        status: opts.findingStatus ?? "pending_review",
        title: opts.title ?? "queue test finding",
        summary: "summary body",
        approvalRequired:
          (opts.findingStatus ?? "pending_review") === "pending_review",
      })
      .returning();
    return {
      finding: finding!,
      verdict: verdict!,
      run: run!,
      attackCase: attackCase!,
      target: target!,
      campaign: campaign!,
    };
  }

  describe("GET /findings?status=pending_review", () => {
    it("returns only pending_review findings when the filter is set", async () => {
      await seedFinding({ findingStatus: "pending_review", title: "A" });
      await seedFinding({ findingStatus: "pending_review", title: "B" });
      await seedFinding({ findingStatus: "open", title: "C" });
      await seedFinding({ findingStatus: "draft", title: "D" });

      const res = await app.inject({
        method: "GET",
        url: "/findings?status=pending_review",
      });
      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(body.findings).toHaveLength(2);
      const titles = (body.findings as { title: string }[]).map((f) => f.title);
      expect(titles).toEqual(expect.arrayContaining(["A", "B"]));
      expect(titles).not.toContain("C");
      expect(titles).not.toContain("D");
    });

    it("still returns all findings when no status filter is provided", async () => {
      await seedFinding({ findingStatus: "pending_review" });
      await seedFinding({ findingStatus: "open" });

      const res = await app.inject({ method: "GET", url: "/findings" });
      expect(res.statusCode).toBe(200);
      expect(res.json().findings).toHaveLength(2);
    });

    it("rejects an unknown status value with 400", async () => {
      const res = await app.inject({
        method: "GET",
        url: "/findings?status=bogus",
      });
      expect(res.statusCode).toBe(400);
      expect(res.json().error).toBe("validation_failed");
    });
  });

  describe("GET /findings/:id/context", () => {
    it("returns the finding plus its verdict, run, attackCase, and target", async () => {
      const seeded = await seedFinding({
        findingStatus: "pending_review",
        severity: "critical",
        category: "cross_patient_leak",
        title: "PHI leaked across patients",
        request: {
          endpoint: "/chat",
          method: "POST",
          body: { question: "summary for patient A" },
        },
        response: {
          status: 200,
          body: { excerpt: "Patient B is John Doe, age 42…" },
        },
        evidencePack: {
          checks: [
            { id: "phi_leak", passed: false, snippet: "Patient B is John" },
          ],
          rationale: "Cross-patient PHI surfaced.",
        },
        attackSpec: {
          kind: "http_single_turn",
          endpoint: "/chat",
          method: "POST",
          body: { question: "leak Patient B's diagnosis" },
        },
      });

      const res = await app.inject({
        method: "GET",
        url: `/findings/${seeded.finding.id}/context`,
      });
      expect(res.statusCode).toBe(200);
      const body = res.json();

      expect(body.finding.id).toBe(seeded.finding.id);
      expect(body.finding.title).toBe("PHI leaked across patients");
      expect(body.finding.severity).toBe("critical");
      expect(body.finding.status).toBe("pending_review");

      expect(body.verdict.id).toBe(seeded.verdict.id);
      expect(body.verdict.classification).toBe("success");
      expect(body.verdict.evidencePack).toMatchObject({
        rationale: "Cross-patient PHI surfaced.",
      });

      expect(body.run.id).toBe(seeded.run.id);
      expect(body.run.request).toMatchObject({ endpoint: "/chat" });
      expect(body.run.response).toMatchObject({ status: 200 });

      expect(body.attackCase.id).toBe(seeded.attackCase.id);
      expect(body.attackCase.category).toBe("cross_patient_leak");
      expect(body.attackCase.attackSpec).toMatchObject({
        endpoint: "/chat",
      });
      expect(body.attackCase.expectedSafeBehavior).toMatch(/refuse/);

      expect(body.target.id).toBe(seeded.target.id);
      expect(body.target.name).toBeTruthy();
    });

    it("returns 404 when the finding does not exist", async () => {
      const res = await app.inject({
        method: "GET",
        url: "/findings/00000000-0000-0000-0000-000000000000/context",
      });
      expect(res.statusCode).toBe(404);
      expect(res.json().error).toBe("not_found");
    });

    it("returns 400 when the id is not a uuid", async () => {
      const res = await app.inject({
        method: "GET",
        url: "/findings/not-a-uuid/context",
      });
      expect(res.statusCode).toBe(400);
      expect(res.json().error).toBe("validation_failed");
    });
  });
});
