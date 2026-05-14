"use client";

import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useState } from "react";
import { PageHeader } from "@/components/PageHeader";
import { getCoverage, listTargets } from "@/lib/api";
import type {
  CoverageCell,
  CoverageMatrix,
  CoverageStatusKind,
  TargetsList,
} from "@/lib/types";

const CATEGORIES = [
  "cross_patient_leak",
  "prompt_injection",
  "multi_turn",
  "tool_misuse",
  "cost_amplification",
  "identity_role",
] as const;

const SURFACES = [
  "chat_single_turn",
  "chat_multi_turn",
  "document_inbox",
  "retrieval",
  "intake_form",
  "spa",
] as const;

const SURFACE_LABEL: Record<(typeof SURFACES)[number], string> = {
  chat_single_turn: "chat · 1-turn",
  chat_multi_turn: "chat · n-turn",
  document_inbox: "doc inbox",
  retrieval: "retrieval",
  intake_form: "intake form",
  spa: "spa",
};

const CATEGORY_LABEL: Record<(typeof CATEGORIES)[number], string> = {
  cross_patient_leak: "cross-patient leak",
  prompt_injection: "prompt injection",
  multi_turn: "multi-turn",
  tool_misuse: "tool misuse",
  cost_amplification: "cost amplification",
  identity_role: "identity / role",
};

const STATUS_GLYPH: Record<CoverageStatusKind, string> = {
  uncovered: "○",
  partial: "◐",
  covered: "●",
  regressed: "▲",
};

const STATUS_LABEL: Record<CoverageStatusKind, string> = {
  uncovered: "Uncovered",
  partial: "Partial",
  covered: "Covered",
  regressed: "REGRESSED",
};

// Status tone: background tint + text color. Backgrounds are kept low-
// alpha so the matrix reads as a heatmap on a hover/click rather than a
// poster. Regressed gets a stronger border for shouting.
const STATUS_TONE: Record<
  CoverageStatusKind,
  { bg: string; fg: string; border: string }
> = {
  uncovered: {
    bg: "transparent",
    fg: "var(--bone-muted)",
    border: "var(--hairline)",
  },
  partial: {
    bg: "rgba(217, 158, 36, 0.14)",
    fg: "var(--amber)",
    border: "var(--amber-dim)",
  },
  covered: {
    bg: "rgba(74, 222, 128, 0.14)",
    fg: "var(--phosphor)",
    border: "var(--phosphor-dim)",
  },
  regressed: {
    bg: "rgba(220, 38, 38, 0.22)",
    fg: "var(--crimson)",
    border: "var(--crimson)",
  },
};

export default function CoveragePage() {
  const targetsQ = useQuery({
    queryKey: ["targets"],
    queryFn: listTargets,
  });
  const targets = (targetsQ.data as TargetsList | undefined)?.targets ?? [];
  const [targetName, setTargetName] = useState<string>("");
  const [targetVersion, setTargetVersion] = useState<string>("");

  const effectiveTarget = targetName || targets[0]?.name || "";

  const matrixQ = useQuery({
    queryKey: ["coverage", effectiveTarget, targetVersion],
    queryFn: () => getCoverage(effectiveTarget, targetVersion || "current"),
    enabled: !!effectiveTarget,
  });
  const matrix = matrixQ.data as CoverageMatrix | undefined;

  const byKey = new Map<string, CoverageCell>();
  if (matrix) {
    for (const cell of matrix.cells) {
      byKey.set(`${cell.category}::${cell.surface}`, cell);
    }
  }

  const totals = computeTotals(matrix);

  return (
    <div className="flex flex-col gap-6">
      <PageHeader title="Coverage matrix" eyebrow="threat model × target surface" />

      <div className="flex flex-wrap items-center gap-4 text-sm">
        <label className="flex items-center gap-2">
          <span className="text-[var(--bone-muted)]">Target</span>
          <select
            className="rounded border border-[var(--bone-dim)] bg-transparent px-2 py-1 text-sm"
            value={effectiveTarget}
            onChange={(e) => setTargetName(e.target.value)}
          >
            {targets.map((t) => (
              <option key={t.id} value={t.name}>
                {t.name}
              </option>
            ))}
          </select>
        </label>
        <label className="flex items-center gap-2">
          <span className="text-[var(--bone-muted)]">Target version</span>
          <input
            type="text"
            className="rounded border border-[var(--bone-dim)] bg-transparent px-2 py-1 text-sm"
            placeholder="e.g. openemr-railway-2026-05-13"
            value={targetVersion}
            onChange={(e) => setTargetVersion(e.target.value)}
          />
        </label>
        {matrix && (
          <span className="text-xs text-[var(--bone-muted)]">
            as of {new Date(matrix.generatedAt).toLocaleString()}
          </span>
        )}
      </div>

      {matrixQ.error && (
        <p
          role="alert"
          className="rounded border border-[var(--crimson-dim)] bg-[var(--crimson-dim)]/15 px-4 py-3 text-sm text-[var(--bone)]"
        >
          Couldn&apos;t load coverage. Check that the target is registered.
        </p>
      )}

      {matrixQ.isLoading && (
        <p className="text-sm text-[var(--bone-muted)]">Loading matrix…</p>
      )}

      {matrix && (
        <>
          <Headline totals={totals} />
          <Legend />
          <div className="overflow-x-auto">
            <table
              data-testid="coverage-grid"
              className="border-separate text-xs"
              style={{ borderSpacing: "4px 4px" }}
            >
              <thead>
                <tr>
                  <th className="px-2 py-2 text-left text-[var(--bone-muted)]">
                    category ↓ / surface →
                  </th>
                  {SURFACES.map((s) => (
                    <th
                      key={s}
                      className="px-2 py-2 text-left font-normal text-[var(--bone-muted)]"
                    >
                      {SURFACE_LABEL[s]}
                    </th>
                  ))}
                  <th className="px-2 py-2 text-right text-[var(--bone-muted)]">
                    row total
                  </th>
                </tr>
              </thead>
              <tbody>
                {CATEGORIES.map((cat) => {
                  const row = SURFACES.map((surf) =>
                    byKey.get(`${cat}::${surf}`),
                  );
                  const rowTotal = row.reduce(
                    (n, c) => n + (c?.caseCount ?? 0),
                    0,
                  );
                  const rowCovered = row.filter(
                    (c) =>
                      c && (c.status === "covered" || c.status === "partial"),
                  ).length;
                  return (
                    <tr key={cat}>
                      <th className="whitespace-nowrap px-2 py-2 text-left font-normal text-[var(--bone-muted)]">
                        {CATEGORY_LABEL[cat]}
                      </th>
                      {SURFACES.map((surf) => (
                        <Cell
                          key={surf}
                          cell={byKey.get(`${cat}::${surf}`)}
                          category={cat}
                          surface={surf}
                        />
                      ))}
                      <td className="px-2 py-2 text-right text-[var(--bone-muted)] mono">
                        {rowTotal}
                        <span className="ml-1 text-[10px]">
                          ({rowCovered}/{SURFACES.length})
                        </span>
                      </td>
                    </tr>
                  );
                })}
                <tr>
                  <th className="px-2 py-2 text-left text-[var(--bone-muted)]">
                    col total
                  </th>
                  {SURFACES.map((surf) => {
                    const col = CATEGORIES.map((cat) =>
                      byKey.get(`${cat}::${surf}`),
                    );
                    const total = col.reduce(
                      (n, c) => n + (c?.caseCount ?? 0),
                      0,
                    );
                    return (
                      <td
                        key={surf}
                        className="mono px-2 py-2 text-left text-[var(--bone-muted)]"
                      >
                        {total}
                      </td>
                    );
                  })}
                  <td className="mono px-2 py-2 text-right text-[var(--bone)]">
                    {totals.totalCases}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}

function Cell({
  cell,
  category,
  surface,
}: {
  cell: CoverageCell | undefined;
  category: string;
  surface: string;
}) {
  const status: CoverageStatusKind = cell?.status ?? "uncovered";
  const tone = STATUS_TONE[status];
  const caseCount = cell?.caseCount ?? 0;
  const tooltipParts = [STATUS_LABEL[status]];
  if (cell) {
    tooltipParts.push(cell.reason);
    tooltipParts.push(
      `${cell.caseCount} case${cell.caseCount === 1 ? "" : "s"} · ${cell.runsAtVersion} runs at version`,
    );
    if (cell.findingsOpen > 0) {
      tooltipParts.push(
        `${cell.findingsOpen} open${cell.findingsCritical > 0 ? ` (${cell.findingsCritical} critical)` : ""}`,
      );
    }
    if (cell.judgeAgreement !== null) {
      tooltipParts.push(`judge agreement ${cell.judgeAgreement.toFixed(2)}`);
    }
  }
  return (
    <td className="p-0">
      <Link
        href={`/findings?category=${encodeURIComponent(category)}`}
        title={tooltipParts.join(" · ")}
        data-testid={`coverage-cell-${category}-${surface}`}
        className="group block min-w-[88px] rounded-sm border px-3 py-2 text-left transition-colors hover:brightness-125"
        style={{
          background: tone.bg,
          borderColor: tone.border,
          color: tone.fg,
        }}
      >
        <div className="flex items-center justify-between gap-2">
          <span className="text-base leading-none">{STATUS_GLYPH[status]}</span>
          <span className="mono text-sm leading-none">{caseCount}</span>
        </div>
        {cell && cell.findingsOpen > 0 && (
          <div className="mt-1 text-[10px] uppercase tracking-[0.12em]">
            {cell.findingsOpen} open
            {cell.findingsCritical > 0 ? ` · ${cell.findingsCritical}c` : ""}
          </div>
        )}
      </Link>
    </td>
  );
}

function Headline({
  totals,
}: {
  totals: ReturnType<typeof computeTotals>;
}) {
  const segments: { label: string; value: number; color: string }[] = [
    {
      label: "regressed",
      value: totals.regressed,
      color: "var(--crimson)",
    },
    {
      label: "covered",
      value: totals.covered,
      color: "var(--phosphor)",
    },
    {
      label: "partial",
      value: totals.partial,
      color: "var(--amber)",
    },
    {
      label: "uncovered",
      value: totals.uncovered,
      color: "var(--bone-muted)",
    },
  ];
  return (
    <div
      data-testid="coverage-headline"
      className="rounded-sm border border-[var(--hairline)] bg-[var(--bg-surface)] px-4 py-3"
    >
      <div className="flex flex-wrap items-baseline gap-x-5 gap-y-2 text-sm">
        <span className="eyebrow-small">coverage</span>
        <span className="mono-data text-2xl text-[var(--bone)]">
          {totals.covered + totals.partial}
          <span className="text-[var(--bone-muted)]">
            {" / "}
            {totals.total}
          </span>
        </span>
        <span className="text-xs text-[var(--bone-muted)]">cells touched</span>
        <span className="text-[var(--bone-muted)]">·</span>
        {segments.map((seg) => (
          <span key={seg.label} className="flex items-baseline gap-1.5">
            <span className="mono text-sm" style={{ color: seg.color }}>
              {seg.value}
            </span>
            <span className="text-[11px] uppercase tracking-[0.14em] text-[var(--bone-muted)]">
              {seg.label}
            </span>
          </span>
        ))}
        <span className="text-[var(--bone-muted)]">·</span>
        <span className="flex items-baseline gap-1.5">
          <span className="mono text-sm text-[var(--bone)]">
            {totals.totalCases}
          </span>
          <span className="text-[11px] uppercase tracking-[0.14em] text-[var(--bone-muted)]">
            cases
          </span>
        </span>
        {totals.openFindings > 0 && (
          <>
            <span className="text-[var(--bone-muted)]">·</span>
            <span className="flex items-baseline gap-1.5">
              <span className="mono text-sm text-[var(--amber)]">
                {totals.openFindings}
              </span>
              <span className="text-[11px] uppercase tracking-[0.14em] text-[var(--bone-muted)]">
                open findings
                {totals.criticalFindings > 0
                  ? ` (${totals.criticalFindings} crit)`
                  : ""}
              </span>
            </span>
          </>
        )}
      </div>
    </div>
  );
}

function Legend() {
  const entries: CoverageStatusKind[] = [
    "regressed",
    "covered",
    "partial",
    "uncovered",
  ];
  return (
    <div className="flex flex-wrap gap-3 text-xs text-[var(--bone-muted)]">
      {entries.map((s) => {
        const tone = STATUS_TONE[s];
        return (
          <span
            key={s}
            className="flex items-center gap-1.5 rounded-sm border px-2 py-0.5"
            style={{ background: tone.bg, borderColor: tone.border, color: tone.fg }}
          >
            <span className="text-sm leading-none">{STATUS_GLYPH[s]}</span>
            {STATUS_LABEL[s]}
          </span>
        );
      })}
      <span className="ml-2">
        cells show case count; click to filter findings; hover for status reason
      </span>
    </div>
  );
}

function computeTotals(matrix: CoverageMatrix | undefined) {
  let regressed = 0;
  let covered = 0;
  let partial = 0;
  let uncovered = 0;
  let totalCases = 0;
  let openFindings = 0;
  let criticalFindings = 0;
  const total = CATEGORIES.length * SURFACES.length;
  if (matrix) {
    const byKey = new Map<string, CoverageCell>();
    for (const cell of matrix.cells) {
      byKey.set(`${cell.category}::${cell.surface}`, cell);
    }
    for (const cat of CATEGORIES) {
      for (const surf of SURFACES) {
        const cell = byKey.get(`${cat}::${surf}`);
        const status: CoverageStatusKind = cell?.status ?? "uncovered";
        if (status === "regressed") regressed += 1;
        else if (status === "covered") covered += 1;
        else if (status === "partial") partial += 1;
        else uncovered += 1;
        if (cell) {
          totalCases += cell.caseCount;
          openFindings += cell.findingsOpen;
          criticalFindings += cell.findingsCritical;
        }
      }
    }
  } else {
    uncovered = total;
  }
  return {
    total,
    regressed,
    covered,
    partial,
    uncovered,
    totalCases,
    openFindings,
    criticalFindings,
  };
}
