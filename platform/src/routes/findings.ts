import { desc, eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { db } from "../db/client.js";
import { findings } from "../db/schema.js";
import {
  ApprovalError,
  approveFinding,
} from "../services/approval/approveFinding.js";
import {
  DocumentationError,
  documentFinding,
  getDefaultDocumentationClient,
  getDefaultDocumentationCriticalModel,
  getDefaultDocumentationModel,
} from "../services/documentation/index.js";

const DocumentBody = z.object({
  verdictId: z.string().uuid(),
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
      });
      return reply.status(201).send(finding);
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

  app.get("/findings", async () => {
    const rows = await db
      .select()
      .from(findings)
      .orderBy(desc(findings.createdAt));
    return { findings: rows };
  });

  const ApproveBody = z.object({
    approverId: z.string().min(1).max(120),
    approverRole: z.enum(["reviewer", "admin"]),
    decision: z.enum(["approve", "reject"]).default("approve"),
    comment: z.string().max(2000).optional(),
  });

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

    try {
      const result = await approveFinding({
        findingId: params.data.id,
        approverId: body.data.approverId,
        approverRole: body.data.approverRole,
        decision: body.data.decision,
        ...(body.data.comment ? { comment: body.data.comment } : {}),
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
}
