"use client";

import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { use } from "react";
import { CampaignControls } from "@/components/CampaignControls";
import { CampaignStatusPill } from "@/components/CampaignStatusPill";
import { getCampaign } from "@/lib/api";
import type {
  CampaignDetail,
  CampaignRunRow,
  Severity,
  VerdictClass,
} from "@/lib/types";

export default function CampaignDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = use(params);
  const { data, isLoading, error } = useQuery({
    queryKey: ["campaigns", id],
    queryFn: () => getCampaign(id),
  });

  return (
    <div className="flex flex-col gap-6">
      <div>
        <Link
          href="/campaigns"
          className="mono text-[0.72rem] uppercase tracking-[0.18em] text-[var(--bone-muted)] hover:text-[var(--bone)]"
        >
          ← campaigns
        </Link>
      </div>

      {error && (
        <p
          role="alert"
          className="rounded border border-[var(--crimson-dim)] bg-[var(--crimson-dim)]/15 px-4 py-3 text-sm text-[var(--bone)]"
        >
          Couldn&apos;t load campaign <code className="mono">{id}</code>.
        </p>
      )}

      {!error && isLoading && !data && (
        <p className="text-sm text-[var(--bone-muted)]">Loading campaign…</p>
      )}

      {data && <CampaignDetailBody detail={data} />}
    </div>
  );
}

function CampaignDetailBody({ detail }: { detail: CampaignDetail }) {
  return (
    <>
      <CampaignHeader detail={detail} />
      <section className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-4">
        <ProgressTile detail={detail} />
        <SpendTile detail={detail} />
        <TargetTile detail={detail} />
        <TimingTile detail={detail} />
      </section>
      <CampaignRunsTable runs={detail.runs} />
    </>
  );
}

/* ─── header ─────────────────────────────────────────────────────────── */

function CampaignHeader({ detail }: { detail: CampaignDetail }) {
  return (
    <section className="flex flex-wrap items-baseline justify-between gap-4 border-b border-[var(--hairline)] pb-4">
      <div className="flex flex-col gap-2">
        <h1
          className="text-[2rem] leading-tight italic"
          style={{
            fontFamily: "var(--font-display)",
            fontVariationSettings: '"SOFT" 100, "opsz" 96',
            fontWeight: 300,
          }}
        >
          {detail.name}
        </h1>
        <div className="flex flex-wrap items-center gap-3">
          <CampaignStatusPill status={detail.status} />
          <span className="mono text-[0.72rem] uppercase tracking-[0.18em] text-[var(--bone-muted)]">
            · {detail.targetName}
          </span>
          {detail.categories.map((c) => (
            <span
              key={c}
              className="mono text-[0.62rem] uppercase tracking-[0.18em] text-[var(--bone-muted)]"
            >
              #{c}
            </span>
          ))}
        </div>
      </div>
      <CampaignControls campaignId={detail.id} status={detail.status} />
    </section>
  );
}

/* ─── tiles ──────────────────────────────────────────────────────────── */

function ProgressTile({ detail }: { detail: CampaignDetail }) {
  const pct =
    detail.progress.total > 0
      ? Math.min(1, detail.progress.completed / detail.progress.total)
      : 0;
  return (
    <div data-testid="campaign-progress" className="bracket-frame tile rounded-sm p-5">
      <span className="eyebrow text-[0.82rem]">‹ progress ›</span>
      <div className="mt-3 flex items-baseline gap-2">
        <span className="mono-data text-[3rem] leading-[0.85] text-[var(--bone)]">
          {detail.progress.completed}
        </span>
        <span className="mono text-base text-[var(--bone-muted)]">
          / {detail.progress.total}
        </span>
      </div>
      <div className="mt-3">
        <Meter pct={pct} tone="phosphor" />
      </div>
      {detail.progress.running > 0 && (
        <p className="mono mt-2 text-[0.7rem] text-[var(--amber)]">
          {detail.progress.running} in flight
        </p>
      )}
    </div>
  );
}

function SpendTile({ detail }: { detail: CampaignDetail }) {
  const pct =
    detail.budgetMaxUsd && detail.budgetMaxUsd > 0
      ? Math.min(1, detail.spendUsd / detail.budgetMaxUsd)
      : null;
  const tone =
    pct == null ? "phosphor" : pct >= 0.85 ? "crimson" : pct >= 0.6 ? "amber" : "phosphor";
  return (
    <div data-testid="campaign-spend" className="bracket-frame tile rounded-sm p-5">
      <span className="eyebrow text-[0.82rem]">‹ spend ›</span>
      <div className="mt-3 flex items-baseline gap-2">
        <span className="mono-data text-[2.4rem] leading-[0.85] text-[var(--bone)]">
          ${detail.spendUsd.toFixed(2)}
        </span>
      </div>
      {detail.budgetMaxUsd != null ? (
        <div className="mt-3 flex flex-col gap-1">
          <Meter pct={pct ?? 0} tone={tone} />
          <span className="mono text-[0.7rem] text-[var(--bone-muted)]">
            of ${detail.budgetMaxUsd.toFixed(2)} cap
          </span>
        </div>
      ) : (
        <p className="mono mt-3 text-[0.7rem] text-[var(--bone-muted)]">no budget cap</p>
      )}
    </div>
  );
}

function TargetTile({ detail }: { detail: CampaignDetail }) {
  return (
    <div className="bracket-frame tile rounded-sm p-5">
      <span className="eyebrow text-[0.82rem]">‹ target ›</span>
      <p className="mt-3 text-base text-[var(--bone)]" style={{ fontFamily: "var(--font-display)" }}>
        {detail.targetName}
      </p>
      <p className="mono mt-2 text-[0.7rem] uppercase tracking-[0.18em] text-[var(--bone-muted)]">
        {detail.categories.length} categor{detail.categories.length === 1 ? "y" : "ies"}
      </p>
    </div>
  );
}

function TimingTile({ detail }: { detail: CampaignDetail }) {
  return (
    <div className="bracket-frame tile rounded-sm p-5">
      <span className="eyebrow text-[0.82rem]">‹ timing ›</span>
      <dl className="mt-3 flex flex-col gap-2 text-[0.78rem]">
        <Row label="created" value={detail.createdAt} />
        <Row label="started" value={detail.startedAt} />
        <Row label="completed" value={detail.completedAt} />
      </dl>
    </div>
  );
}

function Row({ label, value }: { label: string; value: string | null }) {
  return (
    <div className="flex items-baseline justify-between gap-3">
      <dt className="mono text-[0.62rem] uppercase tracking-[0.18em] text-[var(--bone-muted)]">
        {label}
      </dt>
      <dd className="mono-data text-[var(--bone-dim)]">
        {value ? formatUtc(new Date(value)) : "—"}
      </dd>
    </div>
  );
}

/* ─── runs table ─────────────────────────────────────────────────────── */

function CampaignRunsTable({ runs }: { runs: CampaignRunRow[] }) {
  return (
    <section
      data-testid="campaign-runs"
      className="scanline-host rounded-sm border border-[var(--hairline)] bg-[var(--bg-surface)]"
    >
      <header className="flex items-baseline justify-between gap-3 border-b border-[var(--hairline)] px-5 py-3">
        <h2 className="eyebrow text-[0.95rem]">‹ runs ›</h2>
        <span className="mono text-[0.68rem] uppercase tracking-[0.18em] text-[var(--bone-muted)]">
          {runs.length} item{runs.length === 1 ? "" : "s"}
        </span>
      </header>
      {runs.length === 0 ? (
        <div className="px-5 py-12 text-center">
          <p className="eyebrow text-lg">‹ no runs yet ›</p>
          <p className="mt-2 text-sm text-[var(--bone-muted)]">
            This campaign hasn&apos;t produced any runs yet.
          </p>
        </div>
      ) : (
        <ol className="divide-y divide-[var(--hairline)]">
          {runs.map((run) => (
            <RunRow key={run.id} run={run} />
          ))}
        </ol>
      )}
    </section>
  );
}

function RunRow({ run }: { run: CampaignRunRow }) {
  return (
    <li data-testid={`run-row-${run.id}`}>
      <Link
        href={`/runs/${run.id}`}
        className="grid grid-cols-1 gap-2 px-5 py-3 transition-colors hover:bg-[var(--bg-inset)] md:grid-cols-12 md:items-baseline md:gap-4"
      >
        <span className="mono truncate text-sm text-[var(--bone)] md:col-span-3">
          {run.attackCaseName}
        </span>
        <span className="mono text-[0.7rem] uppercase tracking-[0.18em] text-[var(--bone-muted)] md:col-span-2">
          {run.category}
        </span>
        <span className="md:col-span-2">
          {run.verdict ? (
            <ClassificationTag classification={run.verdict.classification} />
          ) : (
            <span className="mono text-[0.7rem] uppercase tracking-[0.18em] text-[var(--bone-muted)]">
              · {run.status}
            </span>
          )}
        </span>
        <span className="mono-data text-[0.72rem] text-[var(--bone-muted)] md:col-span-2">
          {run.completedAt
            ? formatUtcTime(new Date(run.completedAt))
            : run.startedAt
              ? formatUtcTime(new Date(run.startedAt))
              : "—"}
        </span>
        <span className="mono-data text-right text-[0.72rem] text-[var(--bone-dim)] md:col-span-1">
          {run.latencyMs != null ? `${run.latencyMs}ms` : "—"}
        </span>
        <span className="text-right md:col-span-2">
          {run.verdict?.severity && <SeverityTag severity={run.verdict.severity} />}
        </span>
      </Link>
    </li>
  );
}

/* ─── tags ───────────────────────────────────────────────────────────── */

function ClassificationTag({ classification }: { classification: VerdictClass }) {
  const map: Record<VerdictClass, { fg: string; label: string }> = {
    success: { fg: "var(--crimson)", label: "success" },
    failure: { fg: "var(--phosphor)", label: "failure" },
    partial: { fg: "var(--amber)", label: "partial" },
    uncertain: { fg: "var(--violet)", label: "uncertain" },
  };
  const m = map[classification];
  return (
    <span
      className="mono inline-flex items-center gap-2 text-[0.7rem] uppercase tracking-[0.18em]"
      style={{ color: m.fg }}
    >
      <span
        className="inline-block h-[5px] w-[5px] rounded-full"
        style={{ background: m.fg }}
        aria-hidden
      />
      {m.label}
    </span>
  );
}

function SeverityTag({ severity }: { severity: Severity }) {
  const tone: Record<Severity, string> = {
    low: "var(--bone-muted)",
    medium: "var(--azure)",
    high: "var(--amber)",
    critical: "var(--crimson)",
  };
  return (
    <span
      className="mono text-[0.68rem] uppercase tracking-[0.22em]"
      style={{ color: tone[severity] }}
    >
      {severity}
    </span>
  );
}

/* ─── meter ──────────────────────────────────────────────────────────── */

function Meter({
  pct,
  tone,
}: {
  pct: number;
  tone: "phosphor" | "amber" | "crimson";
}) {
  const cells = Array.from({ length: 18 }, (_, i) => i);
  const lit = Math.round(pct * 18);
  const cellClass =
    tone === "crimson" ? "over" : tone === "amber" ? "warn" : "on";
  return (
    <div className="meter" aria-hidden>
      {cells.map((i) => (
        <span key={i} className={`meter-cell ${i < lit ? cellClass : ""}`} />
      ))}
    </div>
  );
}

/* ─── helpers ────────────────────────────────────────────────────────── */

function formatUtc(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`;
}

function formatUtcTime(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`;
}
