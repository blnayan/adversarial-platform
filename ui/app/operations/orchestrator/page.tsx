"use client";

import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { PageHeader } from "@/components/PageHeader";
import { listOrchestratorDecisions } from "@/lib/api";
import type {
  OrchestratorDecision,
  OrchestratorDecisionsList,
} from "@/lib/types";

const DECISION_TONE: Record<string, { bg: string; fg: string; label: string }> = {
  scheduled: {
    bg: "rgba(124, 207, 124, 0.12)",
    fg: "var(--phosphor)",
    label: "scheduled",
  },
  would_schedule: {
    bg: "rgba(217, 174, 87, 0.12)",
    fg: "var(--amber)",
    label: "would-schedule",
  },
  no_cases: {
    bg: "rgba(217, 174, 87, 0.12)",
    fg: "var(--amber)",
    label: "no-cases",
  },
  idle: {
    bg: "rgba(180, 180, 180, 0.08)",
    fg: "var(--bone-muted)",
    label: "idle",
  },
};

export default function OrchestratorDecisionsPage() {
  const { data, isLoading, error } = useQuery({
    queryKey: ["orchestratorDecisions"],
    queryFn: () => listOrchestratorDecisions(undefined, 50),
    refetchInterval: 15_000,
  });

  const decisions =
    (data as OrchestratorDecisionsList | undefined)?.decisions ?? [];

  return (
    <div className="flex flex-col gap-6">
      <PageHeader title="Orchestrator" eyebrow="auto-scheduling decisions">
        <div className="flex items-baseline gap-2">
          <span className="eyebrow-small">recent</span>
          <span className="mono-data text-2xl text-[var(--bone)]">
            {String(decisions.length).padStart(2, "0")}
          </span>
        </div>
      </PageHeader>

      <p className="text-sm text-[var(--bone-muted)]">
        Every tick the orchestrator ranks coverage cells and either opens a
        campaign or records why it didn&apos;t. This log is append-only; flipping{" "}
        <code className="mono">ORCHESTRATOR_AUTO_ENABLED</code> off freezes the
        log without losing history.
      </p>

      {error && (
        <p
          role="alert"
          className="rounded border border-[var(--crimson-dim)] bg-[var(--crimson-dim)]/15 px-4 py-3 text-sm text-[var(--bone)]"
        >
          Couldn&apos;t load decisions from{" "}
          <code className="mono">/api/orchestrator/decisions</code>.
        </p>
      )}

      {!error && isLoading && !data && (
        <p className="text-sm text-[var(--bone-muted)]">Loading decisions…</p>
      )}

      {!error && !isLoading && decisions.length === 0 && <EmptyState />}

      {decisions.length > 0 && <DecisionsTable rows={decisions} />}
    </div>
  );
}

function EmptyState() {
  return (
    <section className="rounded-sm border border-[var(--hairline)] bg-[var(--bg-surface)] px-6 py-16 text-center">
      <p className="eyebrow text-lg" style={{ color: "var(--phosphor)" }}>
        ‹ no decisions yet ›
      </p>
      <p className="mt-3 text-sm text-[var(--bone-muted)]">
        The orchestrator hasn&apos;t ticked yet, or autonomy is disabled. Set{" "}
        <code className="mono">ORCHESTRATOR_AUTO_ENABLED=true</code> on the
        worker to start.
      </p>
    </section>
  );
}

function DecisionsTable({ rows }: { rows: OrchestratorDecision[] }) {
  return (
    <section
      data-testid="orchestrator-decisions-table"
      className="scanline-host rounded-sm border border-[var(--hairline)] bg-[var(--bg-surface)]"
    >
      <header className="hidden border-b border-[var(--hairline)] px-5 py-3 md:grid md:grid-cols-12 md:gap-4">
        <span className="eyebrow-small md:col-span-2">‹ timestamp ›</span>
        <span className="eyebrow-small md:col-span-2">decision</span>
        <span className="eyebrow-small md:col-span-3">top cell</span>
        <span className="eyebrow-small md:col-span-1">status</span>
        <span className="eyebrow-small md:col-span-3">reason</span>
        <span className="eyebrow-small md:col-span-1 text-right">campaign</span>
      </header>
      <ol className="divide-y divide-[var(--hairline)]">
        {rows.map((row) => (
          <DecisionRow key={row.id} row={row} />
        ))}
      </ol>
    </section>
  );
}

function DecisionRow({ row }: { row: OrchestratorDecision }) {
  const tone = DECISION_TONE[row.decision] ?? DECISION_TONE.idle!;
  const cell =
    row.topCellCategory && row.topCellSurface
      ? `${row.topCellCategory} × ${row.topCellSurface}`
      : "—";
  return (
    <li
      data-testid={`orchestrator-decision-row-${row.id}`}
      className="grid grid-cols-1 gap-3 px-5 py-4 md:grid-cols-12 md:items-baseline md:gap-4"
    >
      <div className="mono-data text-[0.78rem] text-[var(--bone-dim)] md:col-span-2">
        {formatTimestamp(row.createdAt)}
      </div>
      <div className="md:col-span-2">
        <span
          className="mono inline-flex items-center rounded-sm px-2 py-0.5 text-[0.68rem] uppercase tracking-[0.16em]"
          style={{ backgroundColor: tone.bg, color: tone.fg }}
        >
          {tone.label}
        </span>
      </div>
      <div className="mono text-[0.78rem] text-[var(--bone)] md:col-span-3">
        {cell}
      </div>
      <div className="mono text-[0.7rem] uppercase tracking-[0.16em] text-[var(--bone-muted)] md:col-span-1">
        {row.topCellStatus ?? "—"}
      </div>
      <div className="text-[0.78rem] text-[var(--bone-dim)] md:col-span-3">
        {row.reason}
      </div>
      <div className="md:col-span-1 md:text-right">
        {row.campaignId ? (
          <Link
            href={`/campaigns/${row.campaignId}`}
            className="mono text-[0.7rem] text-[var(--phosphor)] hover:underline"
          >
            {row.campaignId.slice(0, 8)}
          </Link>
        ) : (
          <span className="mono text-[0.7rem] text-[var(--bone-muted)]">—</span>
        )}
      </div>
    </li>
  );
}

function formatTimestamp(iso: string): string {
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(
    d.getUTCDate(),
  )} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}Z`;
}
