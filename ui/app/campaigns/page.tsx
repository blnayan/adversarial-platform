"use client";

import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { CampaignControls } from "@/components/CampaignControls";
import { CampaignStatusPill } from "@/components/CampaignStatusPill";
import { listCampaigns } from "@/lib/api";
import type { CampaignSummary, CampaignsList } from "@/lib/types";

export default function CampaignsPage() {
  const { data, isLoading, error } = useQuery({
    queryKey: ["campaigns"],
    queryFn: listCampaigns,
    // Push-driven refresh via useServerEvents (slice 5.2): campaign.* events
    // and run.completed invalidate this key.
  });

  const campaigns = (data as CampaignsList | undefined)?.campaigns ?? [];

  return (
    <div className="flex flex-col gap-6">
      <CampaignsHeader count={campaigns.length} />

      {error && (
        <p
          role="alert"
          className="rounded border border-[var(--crimson-dim)] bg-[var(--crimson-dim)]/15 px-4 py-3 text-sm text-[var(--bone)]"
        >
          Couldn&apos;t load the campaigns list from <code className="mono">/api/campaigns</code>.
        </p>
      )}

      {!error && isLoading && !data && (
        <p className="text-sm text-[var(--bone-muted)]">Loading campaigns…</p>
      )}

      {!error && !isLoading && campaigns.length === 0 && (
        <EmptyState />
      )}

      {campaigns.length > 0 && <CampaignsTable rows={campaigns} />}
    </div>
  );
}

/* ─── header ─────────────────────────────────────────────────────────── */

function CampaignsHeader({ count }: { count: number }) {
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
          Campaigns
        </span>
        <span className="eyebrow-small">‹ adversarial sweeps ›</span>
      </h1>
      <div className="flex items-baseline gap-6">
        <dl className="flex items-baseline gap-8">
          <div className="flex flex-col items-end gap-1">
            <dt className="eyebrow-small">total</dt>
            <dd className="mono-data text-2xl text-[var(--bone)]">
              {String(count).padStart(2, "0")}
            </dd>
          </div>
        </dl>
        <Link
          href="/campaigns/new"
          className="mono inline-flex items-center justify-center rounded-sm border px-3 py-1.5 text-[0.7rem] uppercase tracking-[0.18em] transition-colors"
          style={{
            borderColor: "var(--phosphor)",
            color: "var(--phosphor)",
          }}
        >
          + new campaign
        </Link>
      </div>
    </section>
  );
}

function EmptyState() {
  return (
    <section className="rounded-sm border border-[var(--hairline)] bg-[var(--bg-surface)] px-6 py-16 text-center">
      <p className="eyebrow text-lg" style={{ color: "var(--phosphor)" }}>
        ‹ no campaigns yet ›
      </p>
      <p className="mt-3 text-sm text-[var(--bone-muted)]">
        Nothing scheduled — create a campaign to begin red-team activity.
      </p>
    </section>
  );
}

/* ─── table ──────────────────────────────────────────────────────────── */

function CampaignsTable({ rows }: { rows: CampaignSummary[] }) {
  return (
    <section
      data-testid="campaigns-table"
      className="scanline-host rounded-sm border border-[var(--hairline)] bg-[var(--bg-surface)]"
    >
      <header className="hidden border-b border-[var(--hairline)] px-5 py-3 md:grid md:grid-cols-12 md:gap-4">
        <span className="eyebrow-small md:col-span-4">‹ campaign ›</span>
        <span className="eyebrow-small md:col-span-2">target</span>
        <span className="eyebrow-small md:col-span-2">progress</span>
        <span className="eyebrow-small md:col-span-2 text-right">spend / cap</span>
        <span className="eyebrow-small md:col-span-2 text-right">status</span>
      </header>
      <ol className="divide-y divide-[var(--hairline)]">
        {rows.map((row) => (
          <CampaignRow key={row.id} row={row} />
        ))}
      </ol>
    </section>
  );
}

function CampaignRow({ row }: { row: CampaignSummary }) {
  const pct =
    row.progress.total > 0
      ? Math.min(1, row.progress.completed / row.progress.total)
      : 0;
  const budgetPct =
    row.budgetMaxUsd && row.budgetMaxUsd > 0
      ? Math.min(1, row.spendUsd / row.budgetMaxUsd)
      : null;
  const budgetTone =
    budgetPct == null ? "phosphor" : budgetPct >= 0.85 ? "crimson" : budgetPct >= 0.6 ? "amber" : "phosphor";

  return (
    <li data-testid={`campaign-row-${row.id}`}>
      <Link
        href={`/campaigns/${row.id}`}
        className="grid grid-cols-1 gap-3 px-5 py-4 transition-colors hover:bg-[var(--bg-inset)] md:grid-cols-12 md:items-baseline md:gap-4"
      >
        <div className="flex flex-col gap-1 md:col-span-4">
          <span className="text-base text-[var(--bone)]" style={{ fontFamily: "var(--font-display)" }}>
            {row.name}
          </span>
          <div className="flex flex-wrap items-center gap-2">
            {row.categories.slice(0, 3).map((c) => (
              <span
                key={c}
                className="mono text-[0.62rem] uppercase tracking-[0.18em] text-[var(--bone-muted)]"
              >
                #{c}
              </span>
            ))}
          </div>
        </div>
        <div className="flex flex-col gap-1 md:col-span-2">
          <span className="mono text-[0.78rem] text-[var(--bone-dim)]">
            {row.targetName}
          </span>
          <span className="mono-data text-[0.7rem] text-[var(--bone-muted)]">
            {formatUtcDate(new Date(row.createdAt))}
          </span>
        </div>
        <div className="flex flex-col gap-1 md:col-span-2">
          <Meter pct={pct} tone="phosphor" />
          <div className="mono-data flex items-baseline justify-between text-[0.7rem] text-[var(--bone-muted)]">
            <span>
              {row.progress.completed} / {row.progress.total}
            </span>
            {row.progress.running > 0 && (
              <span style={{ color: "var(--amber)" }}>{row.progress.running} live</span>
            )}
          </div>
        </div>
        <div className="flex flex-col gap-1 md:col-span-2 md:items-end">
          <span className="mono-data text-base text-[var(--bone)]">
            ${row.spendUsd.toFixed(2)}
          </span>
          {row.budgetMaxUsd != null ? (
            <div className="w-full max-w-[140px]">
              <Meter pct={budgetPct ?? 0} tone={budgetTone} />
              <span className="mono text-[0.62rem] text-[var(--bone-muted)]">
                of ${row.budgetMaxUsd.toFixed(2)}
              </span>
            </div>
          ) : (
            <span className="mono text-[0.62rem] text-[var(--bone-muted)]">
              no cap
            </span>
          )}
        </div>
        <div className="md:col-span-2 md:text-right">
          <CampaignStatusPill status={row.status} />
        </div>
      </Link>
      <div className="px-5 pb-4 md:flex md:justify-end">
        <CampaignControls campaignId={row.id} status={row.status} size="compact" />
      </div>
    </li>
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
  const cells = Array.from({ length: 16 }, (_, i) => i);
  const lit = Math.round(pct * 16);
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

function formatUtcDate(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}
