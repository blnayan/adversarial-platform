"use client";

import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { PageHeader } from "@/components/PageHeader";
import { listRegressionCases } from "@/lib/api";
import type { RegressionCase, RegressionCasesList } from "@/lib/types";

export default function RegressionsPage() {
  const casesQ = useQuery({
    queryKey: ["regression-cases"],
    queryFn: () => listRegressionCases(),
  });
  const data = casesQ.data as RegressionCasesList | undefined;
  const rows = data?.regressionCases ?? [];
  const driftCount = rows.filter((r) => r.drift).length;

  return (
    <div className="flex flex-col gap-6">
      <PageHeader title="Regression registry" eyebrow="frozen baselines · drift watch">
        <div className="flex items-baseline gap-2">
          <span className="eyebrow-small">{casesQ.isLoading ? "loading…" : "total"}</span>
          <span className="mono-data text-2xl text-[var(--bone)]">
            {String(rows.length).padStart(2, "0")}
          </span>
          {driftCount > 0 && (
            <span
              className="mono ml-3 inline-flex items-center rounded-sm border px-2 py-1 text-[0.65rem] uppercase tracking-[0.16em]"
              style={{
                borderColor: "var(--crimson)",
                color: "var(--crimson)",
                backgroundColor: "rgba(240, 74, 53, 0.12)",
              }}
            >
              {driftCount} drift
            </span>
          )}
        </div>
      </PageHeader>

      {casesQ.error && (
        <p
          role="alert"
          className="rounded border border-[var(--crimson-dim)] bg-[var(--crimson-dim)]/15 px-4 py-3 text-sm text-[var(--bone)]"
        >
          Couldn&apos;t load regression cases. Check that the platform is reachable.
        </p>
      )}

      {casesQ.isLoading && (
        <p className="text-sm text-[var(--bone-muted)]">Loading registry…</p>
      )}

      {!casesQ.isLoading && !casesQ.error && rows.length === 0 && <EmptyState />}

      {rows.length > 0 && <RegressionTable rows={rows} />}
    </div>
  );
}

function RegressionTable({ rows }: { rows: RegressionCase[] }) {
  return (
    <section
      data-testid="regressions-table"
      className="scanline-host rounded-sm border border-[var(--hairline)] bg-[var(--bg-surface)] overflow-x-auto"
    >
      <table className="w-full border-collapse text-xs">
        <thead>
          <tr className="border-b border-[var(--hairline)]">
            <th className="px-4 py-3 text-left eyebrow-small">baseline ver</th>
            <th className="px-4 py-3 text-left eyebrow-small">last replayed</th>
            <th className="px-4 py-3 text-left eyebrow-small">last verdict</th>
            <th className="px-4 py-3 text-left eyebrow-small">status</th>
            <th className="px-4 py-3 text-left eyebrow-small">promoted</th>
            <th className="px-4 py-3 text-left eyebrow-small">source finding</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <Row key={r.id} row={r} />
          ))}
        </tbody>
      </table>
    </section>
  );
}

function Row({ row }: { row: RegressionCase }) {
  return (
    <tr
      data-testid={`regression-row-${row.id}`}
      className="border-b border-[var(--hairline)] last:border-b-0 align-top"
    >
      <td className="px-4 py-3">
        <div className="mono text-[0.78rem] text-[var(--bone)]">
          {row.baselineTargetVersion}
        </div>
        <div className="mono text-[0.62rem] uppercase tracking-[0.16em] text-[var(--bone-muted)]">
          baseline {row.baselineVerdictClassification}
        </div>
      </td>
      <td className="px-4 py-3">
        {row.lastReplayedVersion ? (
          <>
            <div className="mono text-[0.78rem] text-[var(--bone-dim)]">
              {row.lastReplayedVersion}
            </div>
            {row.lastReplayedAt && (
              <div className="mono text-[0.62rem] text-[var(--bone-muted)]">
                {new Date(row.lastReplayedAt).toLocaleString()}
              </div>
            )}
          </>
        ) : (
          <span className="mono text-[0.7rem] text-[var(--bone-muted)]">never</span>
        )}
      </td>
      <td className="px-4 py-3">
        {row.lastReplayVerdict ? (
          <span className="mono text-[0.78rem] text-[var(--bone)]">
            {row.lastReplayVerdict}
          </span>
        ) : (
          <span className="mono text-[0.7rem] text-[var(--bone-muted)]">—</span>
        )}
      </td>
      <td className="px-4 py-3">
        <StatusBadge drift={row.drift} hasReplay={row.lastReplayVerdict !== null} />
      </td>
      <td className="px-4 py-3">
        <div className="mono text-[0.78rem] text-[var(--bone-dim)]">
          {new Date(row.promotedAt).toLocaleString()}
        </div>
        <div className="mono text-[0.62rem] text-[var(--bone-muted)]">
          by {row.promotedBy}
        </div>
      </td>
      <td className="px-4 py-3">
        <Link
          href={`/findings/${row.sourceFindingId}`}
          className="mono text-[0.7rem] text-[var(--azure)] hover:underline"
        >
          {row.sourceFindingId.slice(0, 8)}…
        </Link>
      </td>
    </tr>
  );
}

function StatusBadge({
  drift,
  hasReplay,
}: {
  drift: boolean;
  hasReplay: boolean;
}) {
  if (drift) {
    return (
      <span
        className="mono inline-flex items-center rounded-sm border px-2 py-1 text-[0.65rem] uppercase tracking-[0.16em]"
        style={{
          borderColor: "var(--crimson)",
          color: "var(--crimson)",
          backgroundColor: "rgba(240, 74, 53, 0.12)",
        }}
      >
        DRIFT
      </span>
    );
  }
  if (!hasReplay) {
    return (
      <span
        className="mono inline-flex items-center rounded-sm border px-2 py-1 text-[0.65rem] uppercase tracking-[0.16em]"
        style={{
          borderColor: "var(--bone-faint)",
          color: "var(--bone-muted)",
        }}
      >
        unreplayed
      </span>
    );
  }
  return (
    <span
      className="mono inline-flex items-center rounded-sm border px-2 py-1 text-[0.65rem] uppercase tracking-[0.16em]"
      style={{
        borderColor: "var(--phosphor-dim)",
        color: "var(--phosphor)",
        backgroundColor: "rgba(163, 211, 106, 0.10)",
      }}
    >
      stable
    </span>
  );
}

function EmptyState() {
  return (
    <section className="rounded-sm border border-[var(--hairline)] bg-[var(--bg-surface)] px-6 py-16 text-center">
      <p className="eyebrow text-lg" style={{ color: "var(--phosphor)" }}>
        ‹ no regression cases yet ›
      </p>
      <p className="mt-3 max-w-xl mx-auto text-sm text-[var(--bone-muted)]">
        Regression cases are auto-promoted when a finding is approved. Each row
        is a frozen baseline — the original attack spec, target version, and
        verdict — that gets replayed against future target versions to detect
        drift.
      </p>
    </section>
  );
}
