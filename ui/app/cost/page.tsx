"use client";

import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { getCostSummary, getOverview } from "@/lib/api";
import type {
  CostBreakdown,
  CostDailyPoint,
  CostSummary,
} from "@/lib/types";

/**
 * Slice 5.10 — Cost dashboard.
 *
 * Visualizes per-role + per-model burn for today plus a 7-day sparkline
 * and a today-vs-budget meter. Push-driven via `["cost"]` invalidations
 * (slice 5.2 SSE bus); no polling.
 */
type MeterTone = "phosphor" | "amber" | "crimson";

const ROLE_LABEL: Record<string, string> = {
  red_team_mutator: "red team · mutator",
  judge_rubric: "judge · rubric",
  documentation: "documentation",
};
const ROLE_ACCENT: Record<string, string> = {
  red_team_mutator: "var(--crimson)",
  judge_rubric: "var(--phosphor)",
  documentation: "var(--amber)",
};

export default function CostPage() {
  const { data: cost, isLoading, error } = useQuery({
    queryKey: ["cost"],
    queryFn: getCostSummary,
  });
  const { data: overview } = useQuery({
    queryKey: ["overview"],
    queryFn: getOverview,
  });

  return (
    <div className="flex flex-col gap-6">
      <Header window={cost?.window ?? null} loading={isLoading} />

      {error && (
        <p
          role="alert"
          className="rounded border border-[var(--crimson-dim)] bg-[var(--crimson-dim)]/15 px-4 py-3 text-sm text-[var(--bone)]"
        >
          Couldn&apos;t load cost summary from{" "}
          <code className="mono">/api/costs/summary</code>.
        </p>
      )}

      {cost && (
        <BudgetStrip
          todaySpendUsd={cost.totals.costUsd}
          budgetMaxUsd={overview?.budgetMaxUsd ?? null}
          callCount={cost.totals.callCount}
          tokens={cost.totals.tokens}
          callsWithoutPricing={cost.totals.callsWithoutPricing}
        />
      )}

      {cost && cost.totals.callCount === 0 ? (
        <p className="rounded-sm border border-[var(--hairline)] bg-[var(--bg-surface)] px-5 py-12 text-center text-sm text-[var(--bone-muted)]">
          No LLM activity in the current window — kick off a campaign to begin
          burning tokens.
        </p>
      ) : cost ? (
        <div className="grid grid-cols-12 gap-6">
          <ByRolePanel byAgent={cost.byAgent} totalCostUsd={cost.totals.costUsd} />
          <ByModelPanel byModel={cost.byModel} totalCostUsd={cost.totals.costUsd} />
          <WeekPanel daily={cost.daily} />
        </div>
      ) : null}
    </div>
  );
}

/* ─── header strip ───────────────────────────────────────────────── */

function Header({
  window,
  loading,
}: {
  window: CostSummary["window"] | null;
  loading: boolean;
}) {
  const [now, setNow] = useState<string>(() => formatUtc(new Date()));
  useEffect(() => {
    const id = setInterval(() => setNow(formatUtc(new Date())), 1000);
    return () => clearInterval(id);
  }, []);

  return (
    <section className="chrome flex flex-wrap items-center justify-between gap-4 border-b border-[var(--hairline)] pb-6">
      <h1 className="flex items-baseline gap-3">
        <span
          className="text-[2.6rem] leading-none italic"
          style={{
            fontFamily: "var(--font-display)",
            fontVariationSettings: '"SOFT" 100, "opsz" 96',
            fontWeight: 300,
          }}
        >
          Burn rate
        </span>
        <span className="mono text-[0.72rem] uppercase tracking-[0.22em] text-[var(--bone-muted)]">
          ‹ cost · today + week ›
        </span>
      </h1>
      <dl className="flex items-baseline gap-8">
        <div className="flex flex-col items-end gap-1">
          <dt className="eyebrow-small">UTC</dt>
          <dd className="mono-data text-base text-[var(--bone)]">{now}</dd>
        </div>
        <div className="flex flex-col items-end gap-1">
          <dt className="eyebrow-small">
            {loading ? "loading…" : "window since"}
          </dt>
          <dd className="mono-data text-sm text-[var(--bone-dim)]">
            {window ? formatUtc(new Date(window.since)) : "—"}
          </dd>
        </div>
      </dl>
    </section>
  );
}

/* ─── budget meter strip ─────────────────────────────────────────── */

function BudgetStrip({
  todaySpendUsd,
  budgetMaxUsd,
  callCount,
  tokens,
  callsWithoutPricing,
}: {
  todaySpendUsd: number;
  budgetMaxUsd: number | null;
  callCount: number;
  tokens: number;
  callsWithoutPricing: number;
}) {
  const pct =
    budgetMaxUsd && budgetMaxUsd > 0 ? todaySpendUsd / budgetMaxUsd : null;
  const tone: MeterTone =
    pct === null
      ? "phosphor"
      : pct > 1.0
        ? "crimson"
        : pct > 0.85
          ? "amber"
          : "phosphor";

  return (
    <section
      data-testid="budget-strip"
      className="tile rounded-sm p-5 flex flex-col gap-4"
    >
      <header className="flex items-baseline justify-between gap-4 border-b border-[var(--hairline)] pb-3">
        <span className="eyebrow text-[0.9rem]">‹ today vs. budget ›</span>
        <span className="mono text-[0.68rem] uppercase tracking-[0.18em] text-[var(--bone-muted)]">
          push-driven · llm_calls
        </span>
      </header>

      <div className="grid grid-cols-12 gap-6">
        <div className="col-span-12 md:col-span-5 flex flex-col gap-2">
          <span className="eyebrow-small">today's spend</span>
          <span
            className="mono-data text-[3.6rem] leading-[0.85] tracking-[-0.03em] text-[var(--bone)]"
          >
            ${todaySpendUsd.toFixed(2)}
          </span>
          <span className="mono text-[0.68rem] uppercase tracking-[0.18em] text-[var(--bone-muted)]">
            {callCount} call{callCount === 1 ? "" : "s"} · {tokens.toLocaleString("en-US")} tokens
            {callsWithoutPricing > 0 && (
              <> · {callsWithoutPricing} unpriced</>
            )}
          </span>
        </div>

        <div className="col-span-12 md:col-span-7 flex flex-col justify-end gap-2">
          <div
            data-testid="budget-meter"
            data-tone={tone}
            className="flex flex-col gap-1"
          >
            <Meter pct={pct ?? 0} tone={tone} />
            <div className="mono flex items-baseline justify-between text-[0.7rem] text-[var(--bone-muted)]">
              <span>
                {pct === null
                  ? "no active-campaign budget set"
                  : `${(pct * 100).toFixed(1)}% of cap`}
              </span>
              <span>
                {budgetMaxUsd != null
                  ? `cap $${budgetMaxUsd.toFixed(2)}`
                  : "—"}
              </span>
            </div>
            {pct !== null && (
              <span
                className="mono text-[0.66rem] uppercase tracking-[0.18em]"
                style={{
                  color:
                    tone === "crimson"
                      ? "var(--crimson)"
                      : tone === "amber"
                        ? "var(--amber)"
                        : "var(--phosphor)",
                }}
              >
                {tone === "crimson"
                  ? "‹ budget exceeded — pause something ›"
                  : tone === "amber"
                    ? "‹ approaching cap — monitor ›"
                    : "‹ within tolerance ›"}
              </span>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}

function Meter({ pct, tone }: { pct: number; tone: MeterTone }) {
  const cells = Array.from({ length: 20 }, (_, i) => i);
  const lit = Math.min(20, Math.round(Math.min(1, pct) * 20));
  const cellClass = tone === "crimson" ? "over" : tone === "amber" ? "warn" : "on";
  return (
    <div className="meter" aria-hidden>
      {cells.map((i) => (
        <span key={i} className={`meter-cell ${i < lit ? cellClass : ""}`} />
      ))}
    </div>
  );
}

/* ─── per-role panel ─────────────────────────────────────────────── */

function ByRolePanel({
  byAgent,
  totalCostUsd,
}: {
  byAgent: Record<string, CostBreakdown>;
  totalCostUsd: number;
}) {
  // Render a stable canonical order so today's empty roles still show
  // as zero rows (operators expect three known agents).
  const canonical = ["red_team_mutator", "judge_rubric", "documentation"];
  const extras = Object.keys(byAgent).filter((r) => !canonical.includes(r));
  const roles = [...canonical, ...extras];

  const maxCost = Math.max(
    0,
    ...roles.map((r) => byAgent[r]?.costUsd ?? 0),
  );

  return (
    <section
      data-testid="cost-by-role"
      className="col-span-12 lg:col-span-6 tile rounded-sm p-5 flex flex-col gap-4"
    >
      <header className="flex items-baseline justify-between gap-4 border-b border-[var(--hairline)] pb-3">
        <span className="eyebrow text-[0.9rem]">‹ per-role burn ›</span>
        <span className="mono text-[0.68rem] uppercase tracking-[0.18em] text-[var(--bone-muted)]">
          $ · share · calls
        </span>
      </header>
      <ol className="flex flex-col">
        {roles.map((role) => {
          const breakdown = byAgent[role] ?? {
            callCount: 0,
            costUsd: 0,
            tokens: 0,
          };
          const pct = totalCostUsd > 0 ? breakdown.costUsd / totalCostUsd : 0;
          const barPct = maxCost > 0 ? breakdown.costUsd / maxCost : 0;
          const accent = ROLE_ACCENT[role] ?? "var(--bone)";
          return (
            <li
              key={role}
              data-testid={`role-row-${role}`}
              className="flex flex-col gap-1 border-t border-[var(--hairline)] py-3 first:border-t-0"
            >
              <div className="flex items-baseline justify-between gap-4">
                <span
                  className="mono text-[0.82rem] uppercase tracking-[0.14em]"
                  style={{ color: accent }}
                >
                  {ROLE_LABEL[role] ?? role}
                </span>
                <span className="mono-data text-[0.95rem] text-[var(--bone)]">
                  ${breakdown.costUsd.toFixed(4)}
                </span>
              </div>
              <BarTrack pct={barPct} accent={accent} />
              <div className="mono flex items-baseline justify-between text-[0.68rem] text-[var(--bone-muted)]">
                <span>{role}</span>
                <span>
                  {(pct * 100).toFixed(1)}% · {breakdown.callCount} call
                  {breakdown.callCount === 1 ? "" : "s"} ·{" "}
                  {breakdown.tokens.toLocaleString("en-US")} tok
                </span>
              </div>
            </li>
          );
        })}
      </ol>
    </section>
  );
}

/* ─── per-model panel ────────────────────────────────────────────── */

function ByModelPanel({
  byModel,
  totalCostUsd,
}: {
  byModel: Record<string, CostBreakdown>;
  totalCostUsd: number;
}) {
  const rows = useMemo(() => {
    return Object.entries(byModel)
      .map(([model, b]) => ({ model, ...b }))
      .sort((a, b) => b.costUsd - a.costUsd);
  }, [byModel]);

  const maxCost = rows.length > 0 ? rows[0]!.costUsd : 0;

  return (
    <section
      data-testid="cost-by-model"
      className="col-span-12 lg:col-span-6 tile rounded-sm p-5 flex flex-col gap-4"
    >
      <header className="flex items-baseline justify-between gap-4 border-b border-[var(--hairline)] pb-3">
        <span className="eyebrow text-[0.9rem]">‹ per-model burn ›</span>
        <span className="mono text-[0.68rem] uppercase tracking-[0.18em] text-[var(--bone-muted)]">
          most expensive first
        </span>
      </header>
      {rows.length === 0 ? (
        <p className="mono text-[0.78rem] text-[var(--bone-muted)]">
          no model breakdown — zero priced calls
        </p>
      ) : (
        <ol className="flex flex-col">
          {rows.map((row) => {
            const pct = totalCostUsd > 0 ? row.costUsd / totalCostUsd : 0;
            const barPct = maxCost > 0 ? row.costUsd / maxCost : 0;
            return (
              <li
                key={row.model}
                data-testid={`model-row-${row.model}`}
                data-model={row.model}
                className="flex flex-col gap-1 border-t border-[var(--hairline)] py-3 first:border-t-0"
              >
                <div className="flex items-baseline justify-between gap-4">
                  <span className="mono truncate text-[0.82rem] text-[var(--bone)]">
                    {row.model}
                  </span>
                  <span className="mono-data text-[0.95rem] text-[var(--bone)]">
                    ${row.costUsd.toFixed(4)}
                  </span>
                </div>
                <BarTrack pct={barPct} accent="var(--phosphor)" />
                <div className="mono flex items-baseline justify-between text-[0.68rem] text-[var(--bone-muted)]">
                  <span>
                    {(pct * 100).toFixed(1)}% of total
                  </span>
                  <span>
                    {row.callCount} call{row.callCount === 1 ? "" : "s"} ·{" "}
                    {row.tokens.toLocaleString("en-US")} tok
                  </span>
                </div>
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}

function BarTrack({ pct, accent }: { pct: number; accent: string }) {
  const clamped = Math.max(0, Math.min(1, pct));
  return (
    <div className="relative h-[6px] w-full overflow-hidden rounded-sm bg-[var(--bone-faint)]">
      <div
        className="absolute left-0 top-0 h-full transition-[width] duration-300"
        style={{
          width: `${clamped * 100}%`,
          background: accent,
          boxShadow:
            accent === "var(--crimson)"
              ? "0 0 8px rgba(240,74,53,0.45)"
              : accent === "var(--amber)"
                ? "0 0 8px rgba(242,179,65,0.35)"
                : "0 0 8px rgba(163,211,106,0.35)",
        }}
      />
    </div>
  );
}

/* ─── weekly sparkline ──────────────────────────────────────────── */

function WeekPanel({ daily }: { daily: CostDailyPoint[] }) {
  return (
    <section
      data-testid="cost-week"
      className="col-span-12 tile rounded-sm p-5 flex flex-col gap-4"
    >
      <header className="flex items-baseline justify-between gap-4 border-b border-[var(--hairline)] pb-3">
        <span className="eyebrow text-[0.9rem]">‹ 7-day burn ›</span>
        <span className="mono text-[0.68rem] uppercase tracking-[0.18em] text-[var(--bone-muted)]">
          daily totals · UTC
        </span>
      </header>
      <Sparkline daily={daily} />
      <ol className="mono grid grid-cols-7 gap-2 text-center text-[0.62rem] uppercase tracking-[0.14em] text-[var(--bone-muted)]">
        {daily.map((d) => (
          <li key={d.date} className="flex flex-col gap-1">
            <span className="text-[var(--bone-dim)]">{shortDate(d.date)}</span>
            <span className="mono-data text-[0.7rem] text-[var(--bone)]">
              ${d.costUsd.toFixed(2)}
            </span>
          </li>
        ))}
      </ol>
    </section>
  );
}

function Sparkline({ daily }: { daily: CostDailyPoint[] }) {
  const max = Math.max(0.0001, ...daily.map((d) => d.costUsd));
  const W = 700;
  const H = 120;
  const padding = 8;
  const gap = 8;
  const usable = W - padding * 2;
  const barW = (usable - gap * (daily.length - 1)) / daily.length;

  return (
    <svg
      data-testid="weekly-sparkline"
      role="img"
      aria-label="7-day cost sparkline"
      viewBox={`0 0 ${W} ${H}`}
      preserveAspectRatio="none"
      className="h-32 w-full"
    >
      {/* Horizontal gridline at top */}
      <line
        x1={padding}
        x2={W - padding}
        y1={padding}
        y2={padding}
        stroke="var(--hairline)"
        strokeDasharray="2 4"
        strokeWidth={1}
      />
      <line
        x1={padding}
        x2={W - padding}
        y1={H - padding}
        y2={H - padding}
        stroke="var(--hairline)"
        strokeWidth={1}
      />
      {daily.map((d, i) => {
        const h = max > 0 ? ((d.costUsd / max) * (H - padding * 2)) : 0;
        const x = padding + i * (barW + gap);
        const y = H - padding - h;
        const isToday = i === daily.length - 1;
        return (
          <g key={d.date}>
            <rect
              data-spark-bar
              data-date={d.date}
              x={x}
              y={y}
              width={barW}
              height={Math.max(1, h)}
              fill={isToday ? "var(--amber)" : "var(--phosphor)"}
              opacity={d.costUsd === 0 ? 0.25 : 1}
            >
              <title>
                {d.date}: ${d.costUsd.toFixed(4)} · {d.callCount} call
                {d.callCount === 1 ? "" : "s"}
              </title>
            </rect>
          </g>
        );
      })}
    </svg>
  );
}

/* ─── helpers ────────────────────────────────────────────────────── */

function formatUtc(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(
    d.getUTCDate(),
  )} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`;
}

function shortDate(iso: string): string {
  // iso is YYYY-MM-DD
  const [, m, d] = iso.split("-");
  return `${m}/${d}`;
}
