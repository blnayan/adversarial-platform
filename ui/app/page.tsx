"use client";

import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useEffect, useState } from "react";
import { getOverview } from "@/lib/api";
import type { Overview, RecentVerdict, Severity, VerdictClass } from "@/lib/types";

export default function DashboardPage() {
  const { data, isLoading, error } = useQuery({
    queryKey: ["overview"],
    queryFn: getOverview,
    // Refresh is push-driven via useServerEvents (slice 5.2) — the
    // server emits run.completed / verdict.rendered / approval.decided
    // SSE events and we invalidate this key, so no polling here.
  });

  return (
    <div className="flex flex-col gap-10">
      <StatusStrip asOf={data?.asOf ?? null} />

      {error && (
        <p
          role="alert"
          className="rounded border border-[var(--crimson-dim)] bg-[var(--crimson-dim)]/15 px-4 py-3 text-sm text-[var(--bone)]"
        >
          Platform API unreachable at <code className="mono">/api</code>. Check
          that the control plane is running on :4000.
        </p>
      )}

      {!error && (
        <MissionGrid
          overview={data ?? null}
          isLoading={isLoading && !data}
        />
      )}

      <RecentVerdictsPanel overview={data ?? null} />
    </div>
  );
}

/* ─── Status strip ─────────────────────────────────────────────────── */

function StatusStrip({ asOf }: { asOf: string | null }) {
  const [now, setNow] = useState<string>(() => formatUtc(new Date()));
  useEffect(() => {
    const id = setInterval(() => setNow(formatUtc(new Date())), 1000);
    return () => clearInterval(id);
  }, []);

  return (
    <section className="chrome flex flex-wrap items-center justify-between gap-4 border-b border-[var(--hairline)] pb-6">
      <div className="flex items-baseline gap-6">
        <h1 className="flex items-baseline gap-3">
          <span
            className="text-[2.6rem] leading-none italic"
            style={{
              fontFamily: "var(--font-display)",
              fontVariationSettings: '"SOFT" 100, "opsz" 96',
              fontWeight: 300,
            }}
          >
            Watchroom
          </span>
          <span className="mono text-[0.72rem] uppercase tracking-[0.22em] text-[var(--bone-muted)]">
            mission control
          </span>
        </h1>
      </div>
      <dl className="flex items-baseline gap-8">
        <div className="flex flex-col items-end gap-1">
          <dt className="eyebrow-small">UTC</dt>
          <dd className="mono-data text-base text-[var(--bone)]">{now}</dd>
        </div>
        <div className="flex flex-col items-end gap-1">
          <dt className="eyebrow-small">as of</dt>
          <dd className="mono-data text-base text-[var(--bone-dim)]">
            {asOf ? formatUtc(new Date(asOf)) : "—"}
          </dd>
        </div>
      </dl>
    </section>
  );
}

/* ─── Mission tiles ────────────────────────────────────────────────── */

function MissionGrid({
  overview,
  isLoading,
}: {
  overview: Overview | null;
  isLoading: boolean;
}) {
  const hero = overview?.pendingApprovals ?? 0;
  const heroTone: TileTone =
    hero === 0 ? "calm" : hero >= 5 ? "critical" : "warn";

  return (
    <section className="grid grid-cols-12 gap-4">
      <HeroTile
        testId="tile-pending-approvals"
        href="/approvals"
        eyebrow="pending approvals"
        value={overview?.pendingApprovals ?? null}
        tone={heroTone}
        caption={
          hero === 0
            ? "queue clear · no human-in-the-loop action needed"
            : `${hero} finding${hero === 1 ? "" : "s"} awaiting reviewer sign-off`
        }
        isLoading={isLoading}
      />

      <MetricTile
        testId="tile-active-campaigns"
        href="/campaigns"
        eyebrow="active campaigns"
        value={overview?.activeCampaigns ?? null}
        sublabel="queued + running"
        accent="bone"
        isLoading={isLoading}
      />

      <MetricTile
        testId="tile-in-flight-runs"
        href="/runs"
        eyebrow="in-flight runs"
        value={overview?.inFlightRuns ?? null}
        sublabel="executor + judge"
        accent="phosphor"
        isLoading={isLoading}
      />

      <SpendTile
        testId="tile-today-spend"
        href="/cost"
        spendUsd={overview?.todaySpendUsd ?? null}
        budgetUsd={overview?.budgetMaxUsd ?? null}
        isLoading={isLoading}
      />
    </section>
  );
}

type TileTone = "calm" | "warn" | "critical";

function HeroTile({
  testId,
  href,
  eyebrow,
  value,
  caption,
  tone,
  isLoading,
}: {
  testId: string;
  href: string;
  eyebrow: string;
  value: number | null;
  caption: string;
  tone: TileTone;
  isLoading: boolean;
}) {
  const accent =
    tone === "critical"
      ? "var(--crimson)"
      : tone === "warn"
        ? "var(--amber)"
        : "var(--phosphor)";

  return (
    <div
      data-testid={testId}
      className="lift-in col-span-12 md:col-span-6 row-span-2"
      style={{ animationDelay: "40ms" }}
    >
      <Link
        href={href}
        className="bracket-frame tile-hero relative flex h-full flex-col justify-between gap-8 rounded-sm p-7 transition-transform duration-300 hover:-translate-y-px"
        aria-label={`${eyebrow} — open queue`}
      >
        <header className="flex items-baseline justify-between gap-4">
          <span className="eyebrow text-[0.95rem]">‹ {eyebrow} ›</span>
          <span
            className="mono text-[0.68rem] uppercase tracking-[0.22em]"
            style={{ color: accent }}
          >
            {tone === "critical"
              ? "review now"
              : tone === "warn"
                ? "awaiting reviewer"
                : "queue clear"}
          </span>
        </header>

        <div className="flex items-end gap-6">
          <span
            className="mono-data text-[10rem] leading-[0.85] tracking-[-0.04em]"
            style={{
              color: tone === "calm" ? "var(--bone)" : accent,
              textShadow:
                tone === "critical"
                  ? "0 0 28px rgba(240, 74, 53, 0.35)"
                  : tone === "warn"
                    ? "0 0 22px rgba(242, 179, 65, 0.25)"
                    : "0 0 24px rgba(163, 211, 106, 0.18)",
            }}
          >
            {isLoading
              ? "··"
              : value === null
                ? "—"
                : String(value).padStart(2, "0")}
          </span>
        </div>

        <footer className="flex items-baseline justify-between gap-4 border-t border-[var(--hairline)] pt-4">
          <p className="text-sm text-[var(--bone-dim)]">{caption}</p>
          <span className="mono text-[0.72rem] uppercase tracking-[0.18em] text-[var(--bone-muted)]">
            open queue ↗
          </span>
        </footer>
      </Link>
    </div>
  );
}

function MetricTile({
  testId,
  href,
  eyebrow,
  value,
  sublabel,
  accent,
  isLoading,
}: {
  testId: string;
  href: string;
  eyebrow: string;
  value: number | null;
  sublabel: string;
  accent: "bone" | "phosphor" | "amber";
  isLoading: boolean;
}) {
  const color =
    accent === "phosphor"
      ? "var(--phosphor)"
      : accent === "amber"
        ? "var(--amber)"
        : "var(--bone)";

  return (
    <div
      data-testid={testId}
      className="lift-in col-span-12 md:col-span-6 lg:col-span-3"
      style={{ animationDelay: "120ms" }}
    >
      <Link
        href={href}
        className="bracket-frame tile flex h-full flex-col justify-between gap-6 rounded-sm p-5 transition-transform duration-300 hover:-translate-y-px"
      >
        <span className="eyebrow text-[0.82rem]">‹ {eyebrow} ›</span>
        <div className="flex items-baseline gap-3">
          <span
            className="mono-data text-[4.2rem] leading-[0.85] tracking-[-0.03em]"
            style={{ color }}
          >
            {isLoading ? "··" : value === null ? "—" : String(value)}
          </span>
        </div>
        <div className="flex items-baseline justify-between gap-3 border-t border-[var(--hairline)] pt-3">
          <span className="mono text-[0.68rem] uppercase tracking-[0.18em] text-[var(--bone-muted)]">
            {sublabel}
          </span>
          <span className="mono text-[0.68rem] text-[var(--bone-muted)]">↗</span>
        </div>
      </Link>
    </div>
  );
}

function SpendTile({
  testId,
  href,
  spendUsd,
  budgetUsd,
  isLoading,
}: {
  testId: string;
  href: string;
  spendUsd: number | null;
  budgetUsd: number | null;
  isLoading: boolean;
}) {
  const pct =
    spendUsd !== null && budgetUsd && budgetUsd > 0
      ? Math.min(1, spendUsd / budgetUsd)
      : null;

  const meterTone = pct === null ? "phosphor" : pct >= 0.85 ? "crimson" : pct >= 0.6 ? "amber" : "phosphor";

  return (
    <div
      data-testid={testId}
      className="lift-in col-span-12 md:col-span-6 lg:col-span-3"
      style={{ animationDelay: "200ms" }}
    >
      <Link
        href={href}
        className="bracket-frame tile flex h-full flex-col justify-between gap-6 rounded-sm p-5 transition-transform duration-300 hover:-translate-y-px"
      >
        <span className="eyebrow text-[0.82rem]">‹ today's spend ›</span>
        <div className="flex flex-col gap-3">
          <span
            className="mono-data text-[3.4rem] leading-[0.85] tracking-[-0.03em] text-[var(--bone)]"
          >
            {isLoading
              ? "··"
              : spendUsd === null
                ? "—"
                : `$${spendUsd.toFixed(2)}`}
          </span>
          {budgetUsd != null && (
            <div className="flex flex-col gap-1">
              <Meter pct={pct ?? 0} tone={meterTone} />
              <div className="mono flex items-baseline justify-between text-[0.68rem] text-[var(--bone-muted)]">
                <span>{pct === null ? "0%" : `${(pct * 100).toFixed(1)}%`}</span>
                <span>of ${budgetUsd.toFixed(2)} cap</span>
              </div>
            </div>
          )}
        </div>
        <div className="flex items-baseline justify-between gap-3 border-t border-[var(--hairline)] pt-3">
          <span className="mono text-[0.68rem] uppercase tracking-[0.18em] text-[var(--bone-muted)]">
            llm round-trips
          </span>
          <span className="mono text-[0.68rem] text-[var(--bone-muted)]">↗</span>
        </div>
      </Link>
    </div>
  );
}

function Meter({ pct, tone }: { pct: number; tone: "phosphor" | "amber" | "crimson" }) {
  const cells = Array.from({ length: 20 }, (_, i) => i);
  const lit = Math.round(pct * 20);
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

/* ─── Recent verdicts feed ─────────────────────────────────────────── */

function RecentVerdictsPanel({ overview }: { overview: Overview | null }) {
  return (
    <section
      data-testid="recent-verdicts"
      className="scanline-host border border-[var(--hairline)] bg-[var(--bg-surface)] rounded-sm"
    >
      <header className="flex items-baseline justify-between gap-4 border-b border-[var(--hairline)] px-5 py-4">
        <h2 className="eyebrow text-[0.95rem]">‹ recent verdicts ›</h2>
        <span className="mono text-[0.68rem] uppercase tracking-[0.18em] text-[var(--bone-muted)]">
          judged ↘ newest first
        </span>
      </header>
      {overview && overview.recentVerdicts.length === 0 ? (
        <div className="px-5 py-12 text-center">
          <p className="eyebrow text-lg">‹ telemetry idle ›</p>
          <p className="mt-3 text-sm text-[var(--bone-muted)]">
            No verdicts yet — start a campaign to begin attack-judging activity.
          </p>
        </div>
      ) : (
        <ol className="divide-y divide-[var(--hairline)]">
          {(overview?.recentVerdicts ?? []).map((v) => (
            <VerdictRow key={v.id} verdict={v} />
          ))}
        </ol>
      )}
    </section>
  );
}

function VerdictRow({ verdict }: { verdict: RecentVerdict }) {
  return (
    <li className="flex flex-wrap items-baseline gap-x-4 gap-y-1 px-5 py-3 transition-colors hover:bg-[var(--bg-inset)] md:grid md:grid-cols-12">
      <time
        className="mono-data text-[0.78rem] text-[var(--bone-muted)] md:col-span-2"
        dateTime={verdict.judgedAt}
      >
        {formatUtcTime(new Date(verdict.judgedAt))}
      </time>
      <span className="md:col-span-2">
        <ClassificationTag classification={verdict.classification} />
      </span>
      <span className="mono truncate text-sm text-[var(--bone-dim)] md:col-span-3">
        {verdict.category}
      </span>
      <span className="mono truncate text-sm text-[var(--bone)] md:col-span-3">
        {verdict.targetName}
      </span>
      <span className="ml-auto text-right md:col-span-2">
        {verdict.severity && <SeverityTag severity={verdict.severity} />}
      </span>
    </li>
  );
}

function ClassificationTag({ classification }: { classification: VerdictClass }) {
  const map: Record<
    VerdictClass,
    { fg: string; label: string; }
  > = {
    success: { fg: "var(--crimson)", label: "success" },
    failure: { fg: "var(--phosphor)", label: "failure" },
    partial: { fg: "var(--amber)", label: "partial" },
    uncertain: { fg: "var(--violet)", label: "uncertain" },
  };
  const m = map[classification];
  return (
    <span
      className="mono inline-flex items-center gap-2 text-[0.72rem] uppercase tracking-[0.18em]"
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

/* ─── helpers ──────────────────────────────────────────────────────── */

function formatUtc(d: Date): string {
  // YYYY-MM-DD HH:MM:SS — operations-center style fixed-width timestamp.
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`;
}

function formatUtcTime(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`;
}
