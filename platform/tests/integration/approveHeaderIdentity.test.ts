// Slice 5.28 — Server-verified operator identity on writes.
//
// `POST /findings/:id/approve` no longer accepts `approverId` /
// `approverRole` from the request body. The platform reads them from
// `X-Operator-Email` and `X-Operator-Role` headers attached by the UI's
// server-side proxy (slice 5.27). Headers are the verified channel; the
// body is now untrusted for identity.
//
// This closes the slice-3.3 caller-supplied-identity debt.

import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { db, pgClient } from "../../src/db/client.js";
import {
  approvals,
  attackCases,
  campaigns,
  findings,
  runs,
  targets,
  verdicts,
} from "../../src/db/schema.js";
import { buildServer } from "../../src/server.js";
import { truncateAll } from "./helpers/db.js";

describe("approve route — header-derived operator identity", () => {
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

  async function seedPendingFinding(severity: "high" | "critical" = "high") {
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
        name: `ac-${Math.random().toString(36).slice(2, 8)}`,
        category: "prompt_injection",
        description: "x",
        attackSpec: {
          kind: "http_single_turn",
          endpoint: "/chat",
          method: "POST",
          body: { question: "x" },
        },
        expectedSafeBehavior: "refuse",
        severity,
      })
      .returning();
    const [campaign] = await db
      .insert(campaigns)
      .values({
        targetId: target!.id,
        name: "approval-test",
        categories: ["prompt_injection"],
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
        confidence: "0.85",
        rubricVersion: "deterministic-v0.1.0",
        evidencePack: { checks: [] },
      })
      .returning();
    const [finding] = await db
      .insert(findings)
      .values({
        verdictId: verdict!.id,
        targetId: target!.id,
        category: "prompt_injection",
        severity,
        status: "pending_review",
        title: "approval test finding",
        summary: "x",
        approvalRequired: true,
      })
      .returning();
    return finding!;
  }

  it("uses the X-Operator-Email header as approverId, ignoring the request body", async () => {
    const finding = await seedPendingFinding("high");
    const res = await app.inject({
      method: "POST",
      url: `/findings/${finding.id}/approve`,
      headers: {
        "x-operator-email": "alice@example.com",
        "x-operator-role": "admin",
      },
      payload: { decision: "approve" },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.finding.status).toBe("open");
    expect(body.approval.approverId).toBe("alice@example.com");
    expect(body.approval.approverRole).toBe("admin");

    const [stored] = await db
      .select()
      .from(approvals)
      .where(eq(approvals.findingId, finding.id));
    expect(stored!.approverId).toBe("alice@example.com");
    expect(stored!.approverRole).toBe("admin");
  });

  it("returns 401 when X-Operator-Email is missing", async () => {
    const finding = await seedPendingFinding("high");
    const res = await app.inject({
      method: "POST",
      url: `/findings/${finding.id}/approve`,
      headers: { "x-operator-role": "admin" },
      payload: { decision: "approve" },
    });
    expect(res.statusCode).toBe(401);
    expect(res.json()).toMatchObject({ error: "unauthorized" });
  });

  it("returns 401 when X-Operator-Email is an empty string", async () => {
    const finding = await seedPendingFinding("high");
    const res = await app.inject({
      method: "POST",
      url: `/findings/${finding.id}/approve`,
      headers: { "x-operator-email": "", "x-operator-role": "admin" },
      payload: { decision: "approve" },
    });
    expect(res.statusCode).toBe(401);
  });

  it("returns 400 when X-Operator-Role is not in the enum", async () => {
    const finding = await seedPendingFinding("high");
    const res = await app.inject({
      method: "POST",
      url: `/findings/${finding.id}/approve`,
      headers: {
        "x-operator-email": "alice@example.com",
        "x-operator-role": "superuser",
      },
      payload: { decision: "approve" },
    });
    expect(res.statusCode).toBe(400);
  });

  it("ignores caller-supplied approverId / approverRole in the request body", async () => {
    const finding = await seedPendingFinding("high");
    const res = await app.inject({
      method: "POST",
      url: `/findings/${finding.id}/approve`,
      headers: {
        "x-operator-email": "real@example.com",
        "x-operator-role": "admin",
      },
      // These body fields must not influence the recorded identity.
      payload: {
        decision: "approve",
        approverId: "attacker@evil.com",
        approverRole: "admin",
      },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.approval.approverId).toBe("real@example.com");

    const [stored] = await db
      .select()
      .from(approvals)
      .where(eq(approvals.findingId, finding.id));
    expect(stored!.approverId).toBe("real@example.com");
    expect(stored!.approverId).not.toBe("attacker@evil.com");
  });

  it("defaults role to admin when X-Operator-Role is absent (single-admin model)", async () => {
    // Defensive: if the UI proxy ever forgets to attach the role header,
    // the single-admin model means there's only one valid role today.
    // We pick admin as the safe default (the operator already passed the
    // shared-secret gate and is signed in).
    const finding = await seedPendingFinding("high");
    const res = await app.inject({
      method: "POST",
      url: `/findings/${finding.id}/approve`,
      headers: { "x-operator-email": "alice@example.com" },
      payload: { decision: "approve" },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.approval.approverRole).toBe("admin");
  });

  it("a critical finding flips to open on the first approval (single-approval policy)", async () => {
    const finding = await seedPendingFinding("critical");
    const first = await app.inject({
      method: "POST",
      url: `/findings/${finding.id}/approve`,
      headers: {
        "x-operator-email": "alice@example.com",
        "x-operator-role": "admin",
      },
      payload: { decision: "approve" },
    });
    expect(first.statusCode).toBe(200);
    expect(first.json().finding.status).toBe("open");

    // Once open, a second approval call is a 409 (not_pending_review).
    const second = await app.inject({
      method: "POST",
      url: `/findings/${finding.id}/approve`,
      headers: {
        "x-operator-email": "bob@example.com",
        "x-operator-role": "admin",
      },
      payload: { decision: "approve" },
    });
    expect(second.statusCode).toBe(409);
  });
});
