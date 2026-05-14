"use client";

import { useQuery } from "@tanstack/react-query";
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

const STATUS_CLASS: Record<CoverageStatusKind, string> = {
  uncovered: "text-[var(--bone-muted)]",
  partial: "text-amber-400",
  covered: "text-emerald-400",
  regressed: "text-[var(--crimson)] font-bold",
};

export default function CoveragePage() {
  const targetsQ = useQuery({
    queryKey: ["targets"],
    queryFn: listTargets,
  });
  const targets = (targetsQ.data as TargetsList | undefined)?.targets ?? [];
  const [targetName, setTargetName] = useState<string>("");
  const [targetVersion, setTargetVersion] = useState<string>("");

  const effectiveTarget =
    targetName || targets[0]?.name || "";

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
          <Legend />
          <div className="overflow-x-auto">
            <table className="border-collapse text-xs">
              <thead>
                <tr>
                  <th className="px-3 py-2 text-left text-[var(--bone-muted)]">
                    category ↓ / surface →
                  </th>
                  {SURFACES.map((s) => (
                    <th
                      key={s}
                      className="px-3 py-2 text-left font-normal text-[var(--bone-muted)]"
                    >
                      {s}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {CATEGORIES.map((cat) => (
                  <tr key={cat}>
                    <th className="px-3 py-2 text-left font-normal text-[var(--bone-muted)]">
                      {cat}
                    </th>
                    {SURFACES.map((surf) => {
                      const cell = byKey.get(`${cat}::${surf}`);
                      return <Cell key={surf} cell={cell} />;
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}

function Cell({ cell }: { cell: CoverageCell | undefined }) {
  if (!cell) {
    return <td className="px-3 py-2 text-[var(--bone-muted)]">—</td>;
  }
  return (
    <td
      className="px-3 py-2 align-top"
      title={`${STATUS_LABEL[cell.status]} · ${cell.reason}`}
    >
      <div className={`flex items-center gap-2 ${STATUS_CLASS[cell.status]}`}>
        <span className="text-base">{STATUS_GLYPH[cell.status]}</span>
        <span className="mono">
          {cell.caseCount}c · {cell.runsAtVersion}r
        </span>
      </div>
      {cell.findingsOpen > 0 && (
        <div className="mt-1 text-[10px] text-[var(--bone-muted)]">
          {cell.findingsOpen} open
          {cell.findingsCritical > 0 ? ` (${cell.findingsCritical} crit)` : ""}
        </div>
      )}
      {cell.judgeAgreement !== null && (
        <div className="mt-0.5 text-[10px] text-[var(--bone-muted)]">
          judge {cell.judgeAgreement.toFixed(2)}
        </div>
      )}
    </td>
  );
}

function Legend() {
  return (
    <div className="flex flex-wrap gap-4 text-xs text-[var(--bone-muted)]">
      {(Object.keys(STATUS_LABEL) as CoverageStatusKind[]).map((s) => (
        <span key={s} className="flex items-center gap-1.5">
          <span className={`text-base ${STATUS_CLASS[s]}`}>
            {STATUS_GLYPH[s]}
          </span>
          {STATUS_LABEL[s]}
        </span>
      ))}
      <span>·</span>
      <span>
        cells show <span className="mono">cases · runs at version</span>;
        hover for the status reason
      </span>
    </div>
  );
}
