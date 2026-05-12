import { sql } from "drizzle-orm";
import { db } from "../../db/client.js";
import { llmCalls } from "../../db/schema.js";

export interface DailyCostPoint {
  /** YYYY-MM-DD in UTC. */
  date: string;
  costUsd: number;
  callCount: number;
}

/**
 * Returns a 7-day daily cost series ending on `now`'s UTC day (inclusive).
 * Days with zero activity are still present so the sparkline draws a stable
 * 7-bar baseline. Output is ordered oldest → newest.
 */
export async function dailySeries(
  now: Date = new Date(),
): Promise<DailyCostPoint[]> {
  const todayStart = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()),
  );
  const sinceStart = new Date(todayStart);
  sinceStart.setUTCDate(sinceStart.getUTCDate() - 6);

  // Pass the timestamp bound as text and cast in SQL — postgres-js doesn't
  // bind raw Date objects through drizzle's `sql` template (it tries to
  // call Buffer.byteLength on the Date and crashes). ISO-8601 round-trips
  // safely through `::timestamptz`.
  const sinceIso = sinceStart.toISOString();
  const aggRows = await db.execute<{
    day: Date | string;
    cost: string | number | null;
    call_count: string | number;
  }>(sql`
    SELECT
      date_trunc('day', ${llmCalls.createdAt}) AS day,
      coalesce(sum(${llmCalls.costUsd}), 0)::text AS cost,
      count(*)::int AS call_count
    FROM ${llmCalls}
    WHERE ${llmCalls.createdAt} >= ${sinceIso}::timestamptz
    GROUP BY day
    ORDER BY day ASC
  `);

  const rows: Array<{
    day: Date | string;
    cost: string | number | null;
    call_count: string | number;
  }> = Array.isArray(aggRows)
    ? (aggRows as unknown as Array<{
        day: Date | string;
        cost: string | number | null;
        call_count: string | number;
      }>)
    : (aggRows as unknown as {
        rows: Array<{
          day: Date | string;
          cost: string | number | null;
          call_count: string | number;
        }>;
      }).rows;

  const byDate = new Map<string, { costUsd: number; callCount: number }>();
  for (const r of rows) {
    const d = r.day instanceof Date ? r.day : new Date(r.day);
    byDate.set(toUtcDateString(d), {
      costUsd: Number(r.cost ?? 0),
      callCount: Number(r.call_count),
    });
  }

  const out: DailyCostPoint[] = [];
  for (let i = 6; i >= 0; i -= 1) {
    const d = new Date(todayStart);
    d.setUTCDate(d.getUTCDate() - i);
    const key = toUtcDateString(d);
    const entry = byDate.get(key);
    out.push({
      date: key,
      costUsd: entry?.costUsd ?? 0,
      callCount: entry?.callCount ?? 0,
    });
  }
  return out;
}

function toUtcDateString(d: Date): string {
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, "0");
  const day = String(d.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}
