import type { FastifyInstance } from "fastify";
import { costSummary } from "../services/observability/costSummary.js";
import { dailySeries } from "../services/observability/dailySeries.js";

/**
 * `GET /costs/summary`
 *
 * Aggregates `llm_calls` over a time window (default = today UTC) into
 * per-role / per-model burn plus a 7-day daily series for the week
 * sparkline. Powers the `/cost` operator dashboard (slice 5.10).
 *
 * Query params:
 * - `since` (ISO timestamp, optional) — defaults to start-of-utc-day.
 * - `until` (ISO timestamp, optional) — defaults to `now`.
 */
export async function registerCostsRoutes(app: FastifyInstance) {
  app.get<{
    Querystring: { since?: string; until?: string };
  }>("/costs/summary", async (req, reply) => {
    const now = new Date();

    let since: Date;
    if (req.query.since) {
      const parsed = new Date(req.query.since);
      if (Number.isNaN(parsed.getTime())) {
        return reply
          .code(400)
          .send({ error: "bad_request", message: "invalid since timestamp" });
      }
      since = parsed;
    } else {
      since = new Date(
        Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()),
      );
    }

    let until: Date;
    if (req.query.until) {
      const parsed = new Date(req.query.until);
      if (Number.isNaN(parsed.getTime())) {
        return reply
          .code(400)
          .send({ error: "bad_request", message: "invalid until timestamp" });
      }
      until = parsed;
    } else {
      until = now;
    }

    const [summary, daily] = await Promise.all([
      costSummary({ since, until }),
      dailySeries(now),
    ]);

    return {
      window: {
        since: since.toISOString(),
        until: until.toISOString(),
      },
      totals: {
        callCount: summary.totalCallCount,
        costUsd: summary.totalCostUsd,
        tokens: summary.totalTokens,
        callsWithoutPricing: summary.callsWithoutPricing,
      },
      byAgent: summary.byAgent,
      byModel: summary.byModel,
      daily,
    };
  });
}
