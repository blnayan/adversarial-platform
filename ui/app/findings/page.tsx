"use client";

import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useMemo } from "react";
import { listFindings, listTargets } from "@/lib/api";
import type { Finding, FindingStatus, Severity, TargetRow } from "@/lib/types";

/* ─── facets ─────────────────────────────────────────────────────────── */

const SEVERITIES: Severity[] = ["low", "medium", "high", "critical"];

const STATUSES: FindingStatus[] = [
  "draft",
  "pending_review",
  "open",
  "resolved",
  "false_positive",
];

// Linear-style stepper: ordered "live" stages plus a terminal off-track
// variant for false positives. Stage meaning drives the tone — draft is
// inactive bone-faint, pending_review is amber (awaiting human action),
// open is the active threat (crimson), resolved is healthy (phosphor).
// `false_positive` is intentionally off-track and rendered as its own
// terminal pip rather than a stage on the timeline.
const STATUS_TRACK: FindingStatus[] = [
  "draft",
  "pending_review",
  "open",
  "resolved",
];

// Category allowlist: union of the canonical THREAT_MODEL categories plus
// anything we discover in the loaded rows, so a new category doesn't
// silently fall off the facet list.
const KNOWN_CATEGORIES = [
  "cross_patient_leak",
  "prompt_injection",
  "multi_turn",
  "tool_misuse",
  "policy_bypass",
  "phi_exfiltration",
];

/* ─── URL-state helpers ──────────────────────────────────────────────── */

interface FacetState {
  severity: Severity[];
  category: string[];
  status: FindingStatus[];
  targetId: string[];
}

function readFacets(params: URLSearchParams): FacetState {
  const list = (k: string): string[] => {
    const v = params.get(k);
    return v ? v.split(",").filter(Boolean) : [];
  };
  return {
    severity: list("severity").filter((v): v is Severity =>
      (SEVERITIES as string[]).includes(v),
    ),
    category: list("category"),
    status: list("status").filter((v): v is FindingStatus =>
      (STATUSES as string[]).includes(v),
    ),
    targetId: list("targetId"),
  };
}

function writeFacets(state: FacetState): string {
  const params = new URLSearchParams();
  if (state.severity.length > 0)
    params.set("severity", state.severity.join(","));
  if (state.category.length > 0)
    params.set("category", state.category.join(","));
  if (state.status.length > 0) params.set("status", state.status.join(","));
  if (state.targetId.length > 0)
    params.set("targetId", state.targetId.join(","));
  return params.toString();
}

function toggle<T extends string>(arr: readonly T[], value: T): T[] {
  return arr.includes(value)
    ? arr.filter((v) => v !== value)
    : [...arr, value];
}

/* ─── page ───────────────────────────────────────────────────────────── */

export default function FindingsListPage() {
  const searchParams = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();

  const facets = useMemo(
    () => readFacets(new URLSearchParams(searchParams?.toString() ?? "")),
    [searchParams],
  );

  const { data: findings, isLoading, error } = useQuery({
    // Encode facets into the queryKey so toggling a chip invalidates and
    // re-fetches automatically.
    queryKey: ["findings", facets],
    queryFn: () =>
      listFindings({
        ...(facets.severity.length > 0 ? { severity: facets.severity } : {}),
        ...(facets.category.length > 0 ? { category: facets.category } : {}),
        ...(facets.status.length > 0 ? { status: facets.status } : {}),
        ...(facets.targetId.length > 0 ? { targetId: facets.targetId } : {}),
      }),
  });

  const { data: targetsResp } = useQuery({
    queryKey: ["targets"],
    queryFn: listTargets,
  });
  const targets: TargetRow[] = targetsResp?.targets ?? [];

  function updateFacet<K extends keyof FacetState>(
    key: K,
    value: FacetState[K][number],
  ) {
    const next: FacetState = {
      ...facets,
      [key]: toggle(facets[key] as readonly string[], value as string),
    } as FacetState;
    const qs = writeFacets(next);
    router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
  }

  // Derived category list — known set unioned with whatever the current
  // rows expose, so a brand-new category from a finding still shows up.
  const categoryOptions = useMemo(() => {
    const fromRows = new Set((findings ?? []).map((f) => f.category));
    const all = new Set<string>([...KNOWN_CATEGORIES, ...fromRows]);
    return Array.from(all).sort();
  }, [findings]);

  return (
    <div className="flex flex-col gap-6">
      <Header
        total={findings?.length ?? 0}
        loading={isLoading}
      />

      <FacetBar
        facets={facets}
        categories={categoryOptions}
        targets={targets}
        onToggle={updateFacet}
      />

      {error && (
        <p
          role="alert"
          className="rounded border border-[var(--crimson-dim)] bg-[var(--crimson-dim)]/15 px-4 py-3 text-sm text-[var(--bone)]"
        >
          Couldn&apos;t load findings from <code className="mono">/api/findings</code>.
        </p>
      )}

      {!error && !isLoading && (findings?.length ?? 0) === 0 && (
        <EmptyState hasFilters={Object.values(facets).some((v) => v.length > 0)} />
      )}

      {findings && findings.length > 0 && (
        <FindingsTable rows={findings} targets={targets} />
      )}
    </div>
  );
}

/* ─── header ─────────────────────────────────────────────────────────── */

function Header({ total, loading }: { total: number; loading: boolean }) {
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
          Findings
        </span>
        <span className="eyebrow-small">‹ confirmed exploits ›</span>
      </h1>
      <dl className="flex items-baseline gap-8">
        <div className="flex flex-col items-end gap-1">
          <dt className="eyebrow-small">{loading ? "loading…" : "total"}</dt>
          <dd className="mono-data text-2xl text-[var(--bone)]">
            {String(total).padStart(2, "0")}
          </dd>
        </div>
      </dl>
    </section>
  );
}

/* ─── facets ─────────────────────────────────────────────────────────── */

function FacetBar({
  facets,
  categories,
  targets,
  onToggle,
}: {
  facets: FacetState;
  categories: string[];
  targets: TargetRow[];
  onToggle: <K extends keyof FacetState>(
    key: K,
    value: FacetState[K][number],
  ) => void;
}) {
  return (
    <section
      data-testid="facet-bar"
      className="grid gap-4 rounded-sm border border-[var(--hairline)] bg-[var(--bg-surface)] p-4 md:grid-cols-2 lg:grid-cols-4"
    >
      <FacetGroup label="severity" testid="facet-severity">
        {SEVERITIES.map((s) => (
          <Chip
            key={s}
            label={s}
            active={facets.severity.includes(s)}
            tone={severityTone(s)}
            onClick={() => onToggle("severity", s)}
          />
        ))}
      </FacetGroup>

      <FacetGroup label="status" testid="facet-status">
        {STATUSES.map((s) => (
          <Chip
            key={s}
            label={statusLabel(s)}
            displayName={s}
            active={facets.status.includes(s)}
            tone={statusTone(s)}
            onClick={() => onToggle("status", s)}
          />
        ))}
      </FacetGroup>

      <FacetGroup label="category" testid="facet-category">
        {categories.map((c) => (
          <Chip
            key={c}
            label={c}
            active={facets.category.includes(c)}
            tone="bone"
            onClick={() => onToggle("category", c)}
          />
        ))}
      </FacetGroup>

      <FacetGroup label="target" testid="facet-target">
        {targets.length === 0 && (
          <span className="mono text-[0.7rem] text-[var(--bone-muted)]">
            no targets registered
          </span>
        )}
        {targets.map((t) => (
          <Chip
            key={t.id}
            label={t.name}
            active={facets.targetId.includes(t.id)}
            tone="bone"
            onClick={() => onToggle("targetId", t.id)}
          />
        ))}
      </FacetGroup>
    </section>
  );
}

function FacetGroup({
  label,
  testid,
  children,
}: {
  label: string;
  testid: string;
  children: React.ReactNode;
}) {
  return (
    <div data-testid={testid} className="flex flex-col gap-2">
      <span className="eyebrow-small">‹ {label} ›</span>
      <div className="flex flex-wrap gap-1.5">{children}</div>
    </div>
  );
}

type ChipTone = "bone" | "phosphor" | "amber" | "crimson" | "violet";

function Chip({
  label,
  displayName,
  active,
  tone,
  onClick,
}: {
  label: string;
  // Keep an aria-friendly hidden name when the label is a humanized
  // string but tests want to match on the raw enum value (e.g.
  // "pending_review"). Tests use `name: /^pending_review$/i`.
  displayName?: string;
  active: boolean;
  tone: ChipTone;
  onClick: () => void;
}) {
  const toneColor = TONE_FG[tone];
  return (
    <button
      type="button"
      aria-pressed={active}
      aria-label={displayName ?? label}
      onClick={onClick}
      className="mono inline-flex items-center rounded-sm border px-2 py-1 text-[0.65rem] uppercase tracking-[0.16em] transition-colors"
      style={{
        borderColor: active ? toneColor : "var(--hairline-strong)",
        backgroundColor: active ? `${toneColor}1f` : "transparent",
        color: active ? toneColor : "var(--bone-dim)",
      }}
    >
      {label}
    </button>
  );
}

const TONE_FG: Record<ChipTone, string> = {
  bone: "var(--bone)",
  phosphor: "var(--phosphor)",
  amber: "var(--amber)",
  crimson: "var(--crimson)",
  violet: "var(--violet)",
};

function severityTone(s: Severity): ChipTone {
  if (s === "critical") return "crimson";
  if (s === "high") return "amber";
  if (s === "medium") return "violet";
  return "bone";
}

function statusTone(s: FindingStatus): ChipTone {
  if (s === "draft") return "bone";
  if (s === "pending_review") return "amber";
  if (s === "open") return "crimson";
  if (s === "resolved") return "phosphor";
  return "bone";
}

function statusLabel(s: FindingStatus): string {
  // Linear-style label re-mapping. The underlying enum is unchanged;
  // these are display strings only. See commit message.
  if (s === "pending_review") return "pending review";
  if (s === "false_positive") return "false positive";
  return s;
}

/* ─── table ──────────────────────────────────────────────────────────── */

function FindingsTable({
  rows,
  targets,
}: {
  rows: Finding[];
  targets: TargetRow[];
}) {
  const targetById = useMemo(() => {
    const m = new Map<string, TargetRow>();
    for (const t of targets) m.set(t.id, t);
    return m;
  }, [targets]);

  return (
    <section
      data-testid="findings-table"
      className="scanline-host rounded-sm border border-[var(--hairline)] bg-[var(--bg-surface)]"
    >
      <header className="hidden border-b border-[var(--hairline)] px-5 py-3 md:grid md:grid-cols-12 md:gap-4">
        <span className="eyebrow-small md:col-span-4">‹ finding ›</span>
        <span className="eyebrow-small md:col-span-2">severity</span>
        <span className="eyebrow-small md:col-span-2">target</span>
        <span className="eyebrow-small md:col-span-3">status</span>
        <span className="eyebrow-small md:col-span-1 text-right">age</span>
      </header>
      <ol className="divide-y divide-[var(--hairline)]">
        {rows.map((f) => (
          <FindingRow
            key={f.id}
            row={f}
            targetName={targetById.get(f.targetId)?.name ?? "—"}
          />
        ))}
      </ol>
    </section>
  );
}

function FindingRow({ row, targetName }: { row: Finding; targetName: string }) {
  return (
    <li data-testid={`finding-row-${row.id}`}>
      <Link
        href={`/findings/${row.id}`}
        className="grid grid-cols-1 gap-3 px-5 py-4 transition-colors hover:bg-[var(--bg-inset)] md:grid-cols-12 md:items-center md:gap-4"
      >
        <div className="flex flex-col gap-1 md:col-span-4">
          <span
            className="text-base text-[var(--bone)]"
            style={{ fontFamily: "var(--font-display)" }}
          >
            {row.title}
          </span>
          <span className="mono text-[0.62rem] uppercase tracking-[0.18em] text-[var(--bone-muted)]">
            #{row.category}
          </span>
        </div>
        <div className="md:col-span-2">
          <SeverityPip severity={row.severity} />
        </div>
        <div className="md:col-span-2">
          <span className="mono text-[0.78rem] text-[var(--bone-dim)]">
            {targetName}
          </span>
        </div>
        <div className="md:col-span-3">
          <StatusTrack status={row.status} findingId={row.id} />
        </div>
        <div className="md:col-span-1 md:text-right">
          <span className="mono-data text-[0.7rem] text-[var(--bone-muted)]">
            {formatAge(row.createdAt)}
          </span>
        </div>
      </Link>
    </li>
  );
}

function SeverityPip({ severity }: { severity: Severity }) {
  const tone = severityTone(severity);
  const color = TONE_FG[tone];
  return (
    <span
      className="mono inline-flex items-center gap-1.5 text-[0.7rem] uppercase tracking-[0.18em]"
      style={{ color }}
    >
      <span
        aria-hidden
        className="inline-block h-2 w-2 rounded-full"
        style={{ background: color }}
      />
      {severity}
    </span>
  );
}

/* ─── status track ───────────────────────────────────────────────────── */

function StatusTrack({
  status,
  findingId,
}: {
  status: FindingStatus;
  findingId: string;
}) {
  const isOffTrack = status === "false_positive";
  // Live-stage track: every preceding stage is half-tone bone, current
  // stage is filled in its tone, later stages are bone-faint. For the
  // off-track terminal status, the whole track dims and a separate
  // terminal pip surfaces the "false positive" label.
  const currentIndex = isOffTrack ? -1 : STATUS_TRACK.indexOf(status);
  return (
    <div
      data-testid={`status-track-${findingId}`}
      className="flex flex-col gap-1"
    >
      <div className="flex items-center gap-0.5">
        {STATUS_TRACK.map((stage, i) => {
          const isCurrent = i === currentIndex;
          const isPast = currentIndex > i;
          const stageColor = TONE_FG[statusTone(stage)];
          const segColor = isCurrent
            ? stageColor
            : isPast
              ? "var(--bone-dim)"
              : "var(--bone-faint)";
          return (
            <div
              key={stage}
              data-stage={stage}
              data-state={isCurrent ? "current" : isPast ? "past" : "future"}
              {...(isCurrent
                ? { "data-testid": `status-track-${findingId}-current` }
                : {})}
              className="h-1.5 flex-1 rounded-sm transition-colors"
              style={{
                background: segColor,
                boxShadow: isCurrent ? `0 0 4px ${stageColor}` : "none",
              }}
            />
          );
        })}
      </div>
      <div className="mono flex justify-between text-[0.55rem] uppercase tracking-[0.14em] text-[var(--bone-muted)]">
        {STATUS_TRACK.map((stage) => (
          <span
            key={stage}
            style={{
              color:
                stage === status
                  ? TONE_FG[statusTone(stage)]
                  : "var(--bone-muted)",
            }}
          >
            {trackLabel(stage)}
          </span>
        ))}
      </div>
      {isOffTrack && (
        <span
          className="mono mt-1 inline-flex items-center self-start rounded-sm border px-1.5 py-0.5 text-[0.55rem] uppercase tracking-[0.14em]"
          style={{
            borderColor: "var(--bone-faint)",
            color: "var(--bone-muted)",
            textDecoration: "line-through",
          }}
        >
          false positive
        </span>
      )}
    </div>
  );
}

function trackLabel(s: FindingStatus): string {
  if (s === "pending_review") return "pending";
  return s;
}

/* ─── empty state ────────────────────────────────────────────────────── */

function EmptyState({ hasFilters }: { hasFilters: boolean }) {
  return (
    <section className="rounded-sm border border-[var(--hairline)] bg-[var(--bg-surface)] px-6 py-16 text-center">
      <p className="eyebrow text-lg" style={{ color: "var(--phosphor)" }}>
        ‹ {hasFilters ? "no matching findings" : "no findings yet"} ›
      </p>
      <p className="mt-3 text-sm text-[var(--bone-muted)]">
        {hasFilters
          ? "Clear a chip or two to widen the net."
          : "Run a campaign + documentation tier to surface confirmed exploits."}
      </p>
    </section>
  );
}

/* ─── helpers ────────────────────────────────────────────────────────── */

function formatAge(iso: string): string {
  const d = new Date(iso);
  const diffMin = Math.round((Date.now() - d.getTime()) / 60_000);
  if (diffMin < 1) return "just now";
  if (diffMin < 60) return `${diffMin}m`;
  const diffHr = Math.round(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h`;
  const diffDay = Math.round(diffHr / 24);
  return `${diffDay}d`;
}
