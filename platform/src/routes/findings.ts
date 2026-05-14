import { and, desc, eq, inArray, type SQL } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { db } from "../db/client.js";
import {
  attackCases,
  findings,
  runs,
  targets,
  verdicts,
} from "../db/schema.js";
import {
  ApprovalError,
  approveFinding,
} from "../services/approval/approveFinding.js";
import {
  ExecutorError,
  executeRun,
} from "../services/attackExecutor.js";
import {
  DocumentationError,
  documentFinding,
  getDefaultDocumentationClient,
  getDefaultDocumentationCriticalModel,
  getDefaultDocumentationModel,
} from "../services/documentation/index.js";

// Reproduce-action delta semantics. Computed server-side so the UI doesn't
// have to re-derive — and so the contract is one place to test/change.
function computeReproduceDelta(
  original: "success" | "failure" | "partial" | "uncertain",
  next: "success" | "failure" | "partial" | "uncertain",
): "still_exploitable" | "fixed" | "regressed" | "no_change" {
  if (original === "success" && next === "success") return "still_exploitable";
  if (original === "success" && next !== "success") return "fixed";
  if (original !== "success" && next === "success") return "regressed";
  return "no_change";
}

const DocumentBody = z.object({
  verdictId: z.string().uuid(),
  // Re-run generateReport on an already-documented verdict and overwrite
  // the existing finding's title + summary in place. Approval state,
  // status, and id are preserved. Useful when iterating on the doc agent
  // or rubric without DB surgery.
  regenerate: z.boolean().default(false),
});

const IdParam = z.object({ id: z.string().uuid() });

export async function registerFindingRoutes(app: FastifyInstance) {
  app.post("/findings/document", async (request, reply) => {
    const parse = DocumentBody.safeParse(request.body);
    if (!parse.success) {
      return reply
        .status(400)
        .send({ error: "validation_failed", details: parse.error.flatten() });
    }

    const client = getDefaultDocumentationClient();
    const model = getDefaultDocumentationModel();
    if (!client || !model) {
      return reply.status(503).send({
        error: "documentation_disabled",
        message:
          "DOCUMENTATION_MODEL and OPENROUTER_API_KEY must be set to file findings via this route",
      });
    }

    const criticalModel = getDefaultDocumentationCriticalModel();

    try {
      const finding = await documentFinding({
        verdictId: parse.data.verdictId,
        client,
        model,
        ...(criticalModel ? { criticalModel } : {}),
        ...(parse.data.regenerate ? { regenerate: true } : {}),
      });
      return reply.status(parse.data.regenerate ? 200 : 201).send(finding);
    } catch (err) {
      if (err instanceof DocumentationError) {
        const status = err.code.endsWith("_not_found")
          ? 404
          : err.code === "not_a_success_verdict"
            ? 409
            : 400;
        return reply.status(status).send({ error: err.code, message: err.message });
      }
      request.log.error({ err }, "documentFinding failed");
      return reply.status(500).send({ error: "internal_error" });
    }
  });

  // Note: register the /context route BEFORE /:id so Fastify's static
  // route matching picks the more-specific path first.
  app.get("/findings/:id/context", async (request, reply) => {
    const parse = IdParam.safeParse(request.params);
    if (!parse.success) {
      return reply
        .status(400)
        .send({ error: "validation_failed", details: parse.error.flatten() });
    }
    const [row] = await db
      .select({
        finding: findings,
        verdict: verdicts,
        run: runs,
        attackCase: attackCases,
        target: targets,
      })
      .from(findings)
      .innerJoin(verdicts, eq(verdicts.id, findings.verdictId))
      .innerJoin(runs, eq(runs.id, verdicts.runId))
      .innerJoin(attackCases, eq(attackCases.id, runs.attackCaseId))
      .innerJoin(targets, eq(targets.id, findings.targetId))
      .where(eq(findings.id, parse.data.id))
      .limit(1);
    if (!row) return reply.status(404).send({ error: "not_found" });
    return row;
  });

  app.get("/findings/:id", async (request, reply) => {
    const parse = IdParam.safeParse(request.params);
    if (!parse.success) {
      return reply
        .status(400)
        .send({ error: "validation_failed", details: parse.error.flatten() });
    }
    const [row] = await db
      .select()
      .from(findings)
      .where(eq(findings.id, parse.data.id))
      .limit(1);
    if (!row) return reply.status(404).send({ error: "not_found" });
    return row;
  });

  const FindingStatusValues = [
    "draft",
    "pending_review",
    "open",
    "resolved",
    "false_positive",
  ] as const;
  const SeverityValues = ["low", "medium", "high", "critical"] as const;

  // Comma-separated multi-value facet: `?severity=high,critical`. Each
  // element is validated against the enum; one bad value rejects the
  // whole request with 400 so the operator notices a typo rather than
  // silently dropping a chip.
  const commaList = <T extends readonly [string, ...string[]]>(values: T) =>
    z
      .string()
      .optional()
      .transform((s) => (s ? s.split(",").filter(Boolean) : []))
      .pipe(z.array(z.enum(values)));

  const ListQuery = z.object({
    severity: commaList(SeverityValues),
    category: z
      .string()
      .optional()
      .transform((s) => (s ? s.split(",").filter(Boolean) : [])),
    status: commaList(FindingStatusValues),
    targetId: z
      .string()
      .optional()
      .transform((s) => (s ? s.split(",").filter(Boolean) : []))
      .pipe(z.array(z.string().uuid())),
  });

  app.get("/findings", async (request, reply) => {
    const parse = ListQuery.safeParse(request.query);
    if (!parse.success) {
      return reply
        .status(400)
        .send({ error: "validation_failed", details: parse.error.flatten() });
    }
    const { severity, category, status, targetId } = parse.data;
    const clauses: SQL[] = [];
    if (severity.length > 0) clauses.push(inArray(findings.severity, severity));
    if (category.length > 0) clauses.push(inArray(findings.category, category));
    if (status.length > 0) clauses.push(inArray(findings.status, status));
    if (targetId.length > 0) clauses.push(inArray(findings.targetId, targetId));

    const baseQuery = db.select().from(findings);
    const rows = await (clauses.length > 0
      ? baseQuery.where(and(...clauses)).orderBy(desc(findings.createdAt))
      : baseQuery.orderBy(desc(findings.createdAt)));
    return { findings: rows };
  });

  // Slice 5.28 — identity comes from headers, not the body. The UI's
  // server-side Route Handler attaches X-Operator-Email + X-Operator-Role
  // after verifying the better-auth session; the body's role on writes
  // is "what to do," never "who I am." We also drop the body-side
  // approverId / approverRole — any such fields in the payload are
  // silently ignored (z.object without .strict() will drop them).
  const ApprovalFeedback = z
    .object({
      judgeVerdictAccurate: z.boolean().nullable().optional(),
      judgeVerdictShouldBe: z
        .enum(["success", "failure", "partial", "uncertain"])
        .nullable()
        .optional(),
      reportAccurate: z.boolean().nullable().optional(),
      severityShouldBe: z
        .enum(["low", "medium", "high", "critical"])
        .nullable()
        .optional(),
      notes: z.string().max(2000).nullable().optional(),
    })
    .strict();
  const ApproveBody = z.object({
    decision: z.enum(["approve", "reject"]).default("approve"),
    comment: z.string().max(2000).optional(),
    feedback: ApprovalFeedback.optional(),
  });
  const OperatorRole = z.enum(["reviewer", "admin"]);

  app.post("/findings/:id/approve", async (request, reply) => {
    const params = IdParam.safeParse(request.params);
    if (!params.success) {
      return reply
        .status(400)
        .send({ error: "validation_failed", details: params.error.flatten() });
    }
    const body = ApproveBody.safeParse(request.body);
    if (!body.success) {
      return reply
        .status(400)
        .send({ error: "validation_failed", details: body.error.flatten() });
    }

    // Server-verified operator identity. The UI proxy already attached
    // these after a better-auth session check; the shared-secret gate
    // (slice 5.27) already proved the request came from our UI. This
    // adds the third leg: who, specifically, is acting.
    const emailHeader = request.headers["x-operator-email"];
    const approverId =
      typeof emailHeader === "string" ? emailHeader.trim() : "";
    if (!approverId) {
      return reply.status(401).send({ error: "unauthorized" });
    }
    const roleHeader = request.headers["x-operator-role"];
    // Default to admin when absent — single-admin model from slice 5.26.
    // When multi-user lands, derive from a users.role column instead.
    const roleRaw =
      typeof roleHeader === "string" && roleHeader.length > 0
        ? roleHeader
        : "admin";
    const roleParse = OperatorRole.safeParse(roleRaw);
    if (!roleParse.success) {
      return reply
        .status(400)
        .send({ error: "validation_failed", details: roleParse.error.flatten() });
    }

    try {
      const result = await approveFinding({
        findingId: params.data.id,
        approverId,
        approverRole: roleParse.data,
        decision: body.data.decision,
        ...(body.data.comment ? { comment: body.data.comment } : {}),
        ...(body.data.feedback ? { feedback: body.data.feedback } : {}),
      });
      return reply.status(200).send(result);
    } catch (err) {
      if (err instanceof ApprovalError) {
        const status =
          err.code === "finding_not_found"
            ? 404
            : err.code === "not_pending_review"
              ? 409
              : 400;
        return reply.status(status).send({ error: err.code, message: err.message });
      }
      request.log.error({ err }, "approveFinding failed");
      return reply.status(500).send({ error: "internal_error" });
    }
  });

  // POST /findings/:id/reproduce — re-runs the persisted attack spec from
  // the finding's original lineage and returns the new run + verdict
  // alongside the original verdict so the UI can render a diff. Reuses
  // the original run's campaignId + targetVersion so the reproduce stays
  // inside the same engagement window + allowlist that the original
  // already passed (slice 5.7).
  app.post("/findings/:id/reproduce", async (request, reply) => {
    const parse = IdParam.safeParse(request.params);
    if (!parse.success) {
      return reply
        .status(400)
        .send({ error: "validation_failed", details: parse.error.flatten() });
    }

    const [row] = await db
      .select({
        finding: findings,
        verdict: verdicts,
        run: runs,
        attackCase: attackCases,
      })
      .from(findings)
      .innerJoin(verdicts, eq(verdicts.id, findings.verdictId))
      .innerJoin(runs, eq(runs.id, verdicts.runId))
      .innerJoin(attackCases, eq(attackCases.id, runs.attackCaseId))
      .where(eq(findings.id, parse.data.id))
      .limit(1);
    if (!row) return reply.status(404).send({ error: "finding_not_found" });

    // Demo-seed degenerate case: many findings can share one verdict, and
    // the shared run has request=null. Refuse rather than fabricate a
    // spec from elsewhere — the UI surfaces this as a disabled button.
    if (row.run.request == null) {
      return reply.status(422).send({
        error: "no_original_transcript",
        message: "the finding's underlying run has no request transcript to reproduce",
      });
    }

    try {
      const newRun = await executeRun({
        campaignId: row.run.campaignId,
        attackCaseId: row.run.attackCaseId,
        targetId: row.finding.targetId,
        targetVersion: row.run.targetVersion,
        parentTraceId: row.run.id,
      });

      const [newVerdict] = await db
        .select()
        .from(verdicts)
        .where(eq(verdicts.runId, newRun.id))
        .orderBy(desc(verdicts.judgedAt))
        .limit(1);

      const delta = newVerdict
        ? computeReproduceDelta(
            row.verdict.classification,
            newVerdict.classification,
          )
        : "no_change";

      return reply.status(201).send({
        originalVerdict: {
          id: row.verdict.id,
          classification: row.verdict.classification,
          rubricVersion: row.verdict.rubricVersion,
          judgedAt: row.verdict.judgedAt,
        },
        newRun,
        newVerdict: newVerdict ?? null,
        delta,
      });
    } catch (err) {
      if (err instanceof ExecutorError) {
        const status =
          err.code.endsWith("_not_found")
            ? 404
            : err.code === "invalid_spec"
              ? 422
              : 409;
        return reply.status(status).send({ error: err.code, message: err.message });
      }
      request.log.error({ err }, "reproduce failed");
      return reply.status(500).send({ error: "internal_error" });
    }
  });
}
