"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import {
  ApiError,
  listAttackCases,
  promoteAttackCase,
  rejectAttackCase,
} from "@/lib/api";
import type {
  AttackCaseListRow,
  AttackSource,
  Severity,
} from "@/lib/types";

/**
 * Slice 5.8 — `/attacks` is the operator-facing catalog view of the
 * attack-case registry. Each `source` enum value gets its own lane:
 *
 *   seed             — hand-authored cases from `evals/seed/*.json`
 *   mutation         — variants the red-team mutator produced
 *   promoted_finding — promoted out of a confirmed finding
 *   proposed         — reviewer-pending external proposals; the lane the
 *                       reviewer acts on with Promote / Reject
 *
 * The proposed lane is the active surface — Promote flips the row to
 * seed and Reject hard-deletes it. Neither needs a confirm modal; the
 * mutations are reversible by a Reviewer re-submitting the proposal.
 */
const SOURCE_LANES: { source: AttackSource; label: string; eyebrow: string }[] =
  [
    { source: "proposed", label: "Proposed", eyebrow: "‹ reviewer queue ›" },
    { source: "seed", label: "Seed", eyebrow: "‹ hand-authored corpus ›" },
    { source: "mutation", label: "Mutation", eyebrow: "‹ red-team variants ›" },
    {
      source: "promoted_finding",
      label: "Promoted Findings",
      eyebrow: "‹ from confirmed exploits ›",
    },
  ];

const SOURCE_TONE: Record<AttackSource, string> = {
  seed: "var(--phosphor)",
  mutation: "var(--azure, #60a5fa)",
  promoted_finding: "var(--amber)",
  proposed: "var(--violet)",
};

const SEVERITY_TONE: Record<Severity, string> = {
  low: "var(--bone-dim)",
  medium: "var(--violet)",
  high: "var(--amber)",
  critical: "var(--crimson)",
};

export default function AttacksCatalogPage() {
  const {
    data,
    isLoading,
    error,
  } = useQuery({
    queryKey: ["attack-cases"],
    queryFn: listAttackCases,
  });

  const totals = data
    ? Object.fromEntries(
        SOURCE_LANES.map((lane) => [
          lane.source,
          data.bySource[lane.source]?.length ?? 0,
        ]),
      )
    : null;

  return (
    <div className="flex flex-col gap-6">
      <Header
        total={
          data
            ? SOURCE_LANES.reduce(
                (n, l) => n + (data.bySource[l.source]?.length ?? 0),
                0,
              )
            : 0
        }
        loading={isLoading}
      />

      {error && (
        <p
          role="alert"
          className="rounded border border-[var(--crimson-dim)] bg-[var(--crimson-dim)]/15 px-4 py-3 text-sm text-[var(--bone)]"
        >
          Couldn&apos;t load attack cases from{" "}
          <code className="mono">/api/attack-cases</code>.
        </p>
      )}

      {data && (
        <div className="flex flex-col gap-8">
          {SOURCE_LANES.map((lane) => (
            <Lane
              key={lane.source}
              source={lane.source}
              label={lane.label}
              eyebrow={lane.eyebrow}
              total={totals?.[lane.source] ?? 0}
              rows={data.bySource[lane.source] ?? []}
            />
          ))}
        </div>
      )}
    </div>
  );
}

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
          Attacks
        </span>
        <span className="eyebrow-small">‹ catalog · proposal lane ›</span>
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

function Lane({
  source,
  label,
  eyebrow,
  total,
  rows,
}: {
  source: AttackSource;
  label: string;
  eyebrow: string;
  total: number;
  rows: AttackCaseListRow[];
}) {
  const tone = SOURCE_TONE[source];
  return (
    <section
      data-testid={`attack-section-${source}`}
      className="scanline-host rounded-sm border border-[var(--hairline)] bg-[var(--bg-surface)]"
    >
      <header className="flex flex-wrap items-baseline justify-between gap-3 border-b border-[var(--hairline)] px-5 py-3">
        <div className="flex flex-wrap items-baseline gap-3">
          <SourcePill source={source} />
          <span
            className="text-lg"
            style={{ fontFamily: "var(--font-display)", color: tone }}
          >
            {label}
          </span>
          <span className="eyebrow-small">{eyebrow}</span>
        </div>
        <span className="mono-data text-sm text-[var(--bone-dim)]">
          {String(total).padStart(2, "0")}
        </span>
      </header>
      {rows.length === 0 ? (
        <p className="px-5 py-6 text-sm text-[var(--bone-muted)]">
          {source === "proposed"
            ? "No proposals pending review."
            : `No ${label.toLowerCase()} cases.`}
        </p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left">
            <thead className="border-b border-[var(--hairline)]">
              <tr>
                <Th className="md:w-[40%]">name</Th>
                <Th>category</Th>
                <Th>severity</Th>
                <Th className="text-right">runs</Th>
                {source === "proposed" && <Th className="text-right">action</Th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--hairline)]">
              {rows.map((row) => (
                <Row
                  key={row.id}
                  row={row}
                  proposed={source === "proposed"}
                />
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function Th({
  children,
  className,
}: {
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <th
      className={`eyebrow-small px-5 py-2 text-left font-normal ${className ?? ""}`}
    >
      {children}
    </th>
  );
}

function SourcePill({ source }: { source: AttackSource }) {
  const tone = SOURCE_TONE[source];
  return (
    <span
      className="mono inline-flex items-center rounded-sm border px-2 py-0.5 text-[0.62rem] uppercase tracking-[0.18em]"
      style={{ borderColor: tone, color: tone }}
    >
      {source.replace("_", " ")}
    </span>
  );
}

function SeverityPip({ severity }: { severity: Severity }) {
  const color = SEVERITY_TONE[severity];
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

function Row({ row, proposed }: { row: AttackCaseListRow; proposed: boolean }) {
  return (
    <tr
      data-testid={`attack-row-${row.id}`}
      className="transition-colors hover:bg-[var(--bg-inset)]"
    >
      <td className="px-5 py-3">
        <Link
          href={`/attacks/${row.id}`}
          className="flex flex-col gap-1 text-[var(--bone)]"
        >
          <span style={{ fontFamily: "var(--font-display)" }}>{row.name}</span>
          {row.isRegression && (
            <span className="mono text-[0.6rem] uppercase tracking-[0.18em] text-[var(--amber)]">
              regression
            </span>
          )}
        </Link>
      </td>
      <td className="px-5 py-3">
        <span className="mono text-[0.7rem] uppercase tracking-[0.16em] text-[var(--bone-dim)]">
          #{row.category}
        </span>
      </td>
      <td className="px-5 py-3">
        <SeverityPip severity={row.severity} />
      </td>
      <td className="px-5 py-3 text-right">
        <span className="mono-data text-sm text-[var(--bone-dim)]">
          {row.runCount}
        </span>
      </td>
      {proposed && (
        <td className="px-5 py-3 text-right">
          <ProposalActions caseId={row.id} />
        </td>
      )}
    </tr>
  );
}

function ProposalActions({ caseId }: { caseId: string }) {
  const qc = useQueryClient();

  const invalidate = () =>
    qc.invalidateQueries({ queryKey: ["attack-cases"] });

  const promote = useMutation({
    mutationFn: () => promoteAttackCase(caseId),
    onSuccess: invalidate,
  });
  const reject = useMutation({
    mutationFn: () => rejectAttackCase(caseId),
    onSuccess: invalidate,
  });

  const busy = promote.isPending || reject.isPending;
  const lastError = promote.error ?? reject.error;

  return (
    <div className="flex flex-col items-end gap-1">
      <div className="flex items-center gap-1.5">
        <button
          type="button"
          data-testid={`promote-${caseId}`}
          aria-label={`promote ${caseId}`}
          onClick={() => promote.mutate()}
          disabled={busy}
          className="mono rounded-sm border px-2 py-1 text-[0.62rem] uppercase tracking-[0.18em] transition-colors disabled:opacity-50"
          style={{
            borderColor: "var(--phosphor)",
            color: "var(--phosphor)",
            background: promote.isPending
              ? "color-mix(in oklab, var(--phosphor) 18%, transparent)"
              : "transparent",
          }}
        >
          {promote.isPending ? "promoting…" : "promote"}
        </button>
        <button
          type="button"
          data-testid={`reject-${caseId}`}
          aria-label={`reject ${caseId}`}
          onClick={() => reject.mutate()}
          disabled={busy}
          className="mono rounded-sm border px-2 py-1 text-[0.62rem] uppercase tracking-[0.18em] transition-colors disabled:opacity-50"
          style={{
            borderColor: "var(--crimson, #dc2626)",
            color: "var(--crimson, #dc2626)",
            background: reject.isPending
              ? "color-mix(in oklab, var(--crimson, #dc2626) 18%, transparent)"
              : "transparent",
          }}
        >
          {reject.isPending ? "rejecting…" : "reject"}
        </button>
      </div>
      {lastError && (
        <span role="alert" className="mono text-[0.6rem] text-[var(--crimson, #dc2626)]">
          {lastError instanceof ApiError
            ? `${lastError.code ?? "error"}: ${lastError.message}`
            : (lastError as Error).message}
        </span>
      )}
    </div>
  );
}
