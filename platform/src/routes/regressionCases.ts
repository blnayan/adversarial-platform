import type { FastifyInstance } from "fastify";
import { desc } from "drizzle-orm";
import { z } from "zod";
import { db } from "../db/client.js";
import { regressionCases } from "../db/schema.js";

const Query = z.object({
  // TODO: wire targetName through to filter via sourceFindingId → finding →
  // target join when the UI grows a target picker. For MVP we accept the
  // parameter shape so the client can be forward-compatible, but ignore the
  // value and return all rows.
  targetName: z.string().min(1).max(120).optional(),
});

interface RegressionCaseDTO {
  id: string;
  sourceFindingId: string;
  attackSpec: Record<string, unknown>;
  baselineTargetVersion: string;
  baselineVerdictClassification: string;
  lastReplayedVersion: string | null;
  lastReplayedAt: string | null;
  lastReplayVerdict: string | null;
  promotedAt: string;
  promotedBy: string;
  drift: boolean;
}

export async function registerRegressionCasesRoutes(app: FastifyInstance) {
  app.get("/regression-cases", async (request, reply) => {
    const parse = Query.safeParse(request.query);
    if (!parse.success) {
      return reply
        .status(400)
        .send({ error: "validation_failed", details: parse.error.flatten() });
    }

    try {
      const rows = await db
        .select()
        .from(regressionCases)
        .orderBy(desc(regressionCases.promotedAt));

      const cases: RegressionCaseDTO[] = rows.map((r) => ({
        id: r.id,
        sourceFindingId: r.sourceFindingId,
        attackSpec: r.attackSpec,
        baselineTargetVersion: r.baselineTargetVersion,
        baselineVerdictClassification: r.baselineVerdictClassification,
        lastReplayedVersion: r.lastReplayedVersion,
        lastReplayedAt: r.lastReplayedAt
          ? r.lastReplayedAt.toISOString()
          : null,
        lastReplayVerdict: r.lastReplayVerdict,
        promotedAt: r.promotedAt.toISOString(),
        promotedBy: r.promotedBy,
        drift:
          r.lastReplayVerdict !== null &&
          r.lastReplayVerdict !== r.baselineVerdictClassification,
      }));

      return reply.status(200).send({ regressionCases: cases });
    } catch (err) {
      request.log.error({ err }, "listRegressionCases failed");
      return reply.status(500).send({ error: "internal_error" });
    }
  });
}
