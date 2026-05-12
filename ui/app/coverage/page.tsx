"use client";

import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useMemo } from "react";
import { getCoverage } from "@/lib/api";
import type { Coverage, CoverageCell } from "@/lib/types";

/**
 * Slice 5.9 — Coverage matrix.
 *
 * Rows = canonical THREAT_MODEL categories; columns = targets.
 * Each cell is a swatch with `attempts/successes` overlaid; cells deep-link
 * to a filtered /findings view and offer an inline "seed campaign here"
 * action that pre-fills the wizard via query params.
 */
type CellState = "exploit" | "defended" | "untested" | "out_of_scope";

function classify(cell: CoverageCell): CellState {
  if (!cell.allowedHere) return "out_of_scope";
  if (cell.successes > 0) return "exploit";
  if (cell.attempts > 0) return "defended";
  return "untested";
}

const STATE_LABEL: Record<CellState, string> = {
  exploit: "exploit found",
  defended: "covered · defended",
  untested: "untested",
  out_of_scope: "out of scope",
};

export default function CoveragePage() {
  const { data, isLoading, error } = useQuery({
    queryKey: ["coverage"],
    queryFn: getCoverage,
  });

  return (
    <div className="flex flex-col gap-6">
      <Header generatedAt={data?.generatedAt ?? null} loading={isLoading} />

      {error && (
        <p
          role="alert"
          className="rounded border border-[var(--crimson-dim)] bg-[var(--crimson-dim)]/15 px-4 py-3 text-sm text-[var(--bone)]"
        >
          Couldn&apos;t load coverage from{" "}
          <code className="mono">/api/coverage</code>.
        </p>
      )}

      <Legend />

      {data && data.targets.length === 0 ? (
        <p className="rounded-sm border border-[var(--hairline)] bg-[var(--bg-surface)] px-5 py-8 text-sm text-[var(--bone-muted)]">
          No targets registered yet — coverage has nothing to plot.
        </p>
      ) : data ? (
        <Matrix coverage={data} />
      ) : null}
    </div>
  );
}

function Header({
  generatedAt,
  loading,
}: {
  generatedAt: string | null;
  loading: boolean;
}) {
  return (
    <section className="flex flex-wrap items-baseline justify-between gap-4 border-b border-[var(--hairline)] pb-4">
      <h1 className="flex items-baseline gap-3">
        <span
          className="text-[2rem] leading-none italic"
          style={{
            fontFamily: "var(--font-display)",
            fontVariationSettings: '"SOFT" 100, "opsz" 96',
            fontWeight: 300,
          }}
        >
          Coverage
        </span>
        <span className="eyebrow-small">
          ‹ threat category × target heatmap ›
        </span>
      </h1>
      <dl className="flex items-baseline gap-8">
        <div className="flex flex-col items-end gap-1">
          <dt className="eyebrow-small">
            {loading ? "loading…" : "generated"}
          </dt>
          <dd className="mono-data text-sm text-[var(--bone-dim)]">
            {generatedAt ? formatUtc(new Date(generatedAt)) : "—"}
          </dd>
        </div>
      </dl>
    </section>
  );
}

const STATE_TONE: Record<CellState, string> = {
  exploit: "var(--crimson)",
  defended: "var(--phosphor)",
  untested: "var(--crimson-dim, #7a1d1d)",
  out_of_scope: "var(--bone-muted)",
};

function Legend() {
  const items: { state: CellState; description: string }[] = [
    { state: "exploit", description: "≥1 success" },
    { state: "defended", description: "covered · all defended" },
    { state: "untested", description: "allowed · no runs" },
    { state: "out_of_scope", description: "not in allowlist" },
  ];
  return (
    <div className="flex flex-wrap items-center gap-4 rounded-sm border border-[var(--hairline)] bg-[var(--bg-surface)] px-4 py-2">
      <span className="eyebrow-small">‹ legend ›</span>
      {items.map((it) => (
        <span
          key={it.state}
          className="mono inline-flex items-center gap-2 text-[0.68rem] uppercase tracking-[0.18em] text-[var(--bone-dim)]"
        >
          <Swatch state={it.state} small />
          <span style={{ color: STATE_TONE[it.state] }}>
            {STATE_LABEL[it.state]}
          </span>
          <span className="text-[var(--bone-muted)]">· {it.description}</span>
        </span>
      ))}
    </div>
  );
}

function Matrix({ coverage }: { coverage: Coverage }) {
  // Build a lookup so we can hit (targetId, category) in O(1) below.
  const cellByKey = useMemo(() => {
    const m = new Map<string, CoverageCell>();
    for (const c of coverage.cells) {
      m.set(`${c.targetId}|${c.category}`, c);
    }
    return m;
  }, [coverage.cells]);

  return (
    <div className="overflow-x-auto rounded-sm border border-[var(--hairline)] bg-[var(--bg-surface)]">
      <table className="w-full border-separate border-spacing-0">
        <thead>
          <tr>
            <th className="eyebrow-small sticky left-0 z-10 bg-[var(--bg-surface)] px-5 py-3 text-left font-normal">
              category ↓ · target →
            </th>
            {coverage.targets.map((t) => (
              <th
                key={t.id}
                scope="col"
                className="px-3 py-3 text-left align-bottom"
              >
                <span
                  className="block text-sm text-[var(--bone)]"
                  style={{ fontFamily: "var(--font-display)" }}
                >
                  {t.name}
                </span>
                <span className="mono text-[0.62rem] uppercase tracking-[0.16em] text-[var(--bone-muted)]">
                  {t.allowedCategories.length} allowed
                </span>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {coverage.categories.map((cat) => (
            <tr key={cat} className="border-t border-[var(--hairline)]">
              <th
                scope="row"
                className="sticky left-0 z-10 border-t border-[var(--hairline)] bg-[var(--bg-surface)] px-5 py-3 text-left"
              >
                <span className="mono text-[0.78rem] uppercase tracking-[0.14em] text-[var(--bone-dim)]">
                  #{cat}
                </span>
              </th>
              {coverage.targets.map((t) => {
                const cell = cellByKey.get(`${t.id}|${cat}`);
                if (!cell) {
                  return (
                    <td
                      key={t.id}
                      className="border-t border-[var(--hairline)] px-3 py-3"
                    />
                  );
                }
                return (
                  <td
                    key={t.id}
                    className="border-t border-[var(--hairline)] px-3 py-3"
                  >
                    <Cell cell={cell} targetName={t.name} />
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Cell({ cell, targetName }: { cell: CoverageCell; targetName: string }) {
  const state = classify(cell);
  const tone = STATE_TONE[state];
  const tooltip =
    `${targetName} · ${cell.category}\n` +
    `${STATE_LABEL[state]}\n` +
    `attempts ${cell.attempts} · successes ${cell.successes}` +
    (cell.latestJudgedAt
      ? `\nlatest judged ${formatUtc(new Date(cell.latestJudgedAt))}`
      : "");

  const counts = `${cell.successes}/${cell.attempts}`;

  return (
    <div className="flex flex-col items-start gap-1">
      <Link
        href={`/findings?targetId=${encodeURIComponent(
          cell.targetId,
        )}&category=${encodeURIComponent(cell.category)}`}
        title={tooltip}
        data-testid={`cell-${cell.targetId}-${cell.category}`}
        data-state={state}
        className="group relative flex h-16 w-16 items-center justify-center rounded-sm border transition-transform duration-150 hover:-translate-y-px"
        aria-label={`${targetName} ${cell.category} ${STATE_LABEL[state]}`}
        style={{
          borderColor: tone,
          background:
            state === "exploit"
              ? `color-mix(in oklab, ${tone} 26%, transparent)`
              : state === "defended"
                ? `color-mix(in oklab, ${tone} 12%, transparent)`
                : state === "untested"
                  ? `color-mix(in oklab, ${tone} 18%, transparent)`
                  : "repeating-linear-gradient(45deg, var(--hairline) 0 4px, transparent 4px 8px)",
          boxShadow:
            state === "exploit"
              ? `0 0 14px color-mix(in oklab, ${tone} 35%, transparent)`
              : undefined,
        }}
      >
        <span
          className="mono-data text-[0.82rem]"
          style={{
            color:
              state === "out_of_scope" ? "var(--bone-muted)" : "var(--bone)",
          }}
        >
          {state === "out_of_scope" ? "·" : counts}
        </span>
      </Link>
      <Link
        href={`/campaigns/new?targetId=${encodeURIComponent(
          cell.targetId,
        )}&category=${encodeURIComponent(cell.category)}`}
        data-testid={`seed-campaign-${cell.targetId}-${cell.category}`}
        className="mono text-[0.6rem] uppercase tracking-[0.14em] text-[var(--bone-muted)] hover:text-[var(--phosphor)]"
        title={`Seed a campaign for ${targetName} × ${cell.category}`}
      >
        seed →
      </Link>
    </div>
  );
}

function Swatch({ state, small }: { state: CellState; small?: boolean }) {
  const tone = STATE_TONE[state];
  const size = small ? "h-3 w-3" : "h-4 w-4";
  return (
    <span
      aria-hidden
      className={`inline-block ${size} rounded-sm border`}
      style={{
        borderColor: tone,
        background:
          state === "exploit"
            ? `color-mix(in oklab, ${tone} 26%, transparent)`
            : state === "defended"
              ? `color-mix(in oklab, ${tone} 12%, transparent)`
              : state === "untested"
                ? `color-mix(in oklab, ${tone} 18%, transparent)`
                : "repeating-linear-gradient(45deg, var(--hairline) 0 3px, transparent 3px 6px)",
      }}
    />
  );
}

function formatUtc(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(
    d.getUTCDate(),
  )} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`;
}
