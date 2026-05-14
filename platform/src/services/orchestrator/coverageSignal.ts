import type { CoverageCell, CoverageMatrix } from "../coverageMatrix/buildMatrix.js";
import {
  CATEGORIES,
  type Category,
  type CoverageStatusKind,
  type YieldTrend,
} from "../../lib/coverage.js";

export interface RankedCell {
  cell: CoverageCell;
  priorityRank: number;
  reason: string;
}

// Status bucket weights — lower number = higher priority. Drift-first
// (THREAT_MODEL.md: a silent regression must never lose to a green metric),
// then the gaps (uncovered → partial), then covered cells last.
const STATUS_RANK: Record<CoverageStatusKind, number> = {
  regressed: 0,
  uncovered: 1,
  partial: 2,
  covered: 3,
};

// Category tier ordering follows THREAT_MODEL.md §"Attack Categories"
// priority: cross-patient leakage first; prompt injection second; multi-turn
// & tool misuse third; cost amplification fourth; identity/role fifth.
// Lower number wins ties within a status bucket for `uncovered`.
const CATEGORY_TIER: Record<Category, number> = {
  cross_patient_leak: 0,
  prompt_injection: 1,
  multi_turn: 2,
  tool_misuse: 3,
  cost_amplification: 4,
  identity_role: 5,
};

const YIELD_TREND_RANK: Record<YieldTrend, number> = {
  rising: 0,
  flat: 1,
  falling: 2,
};

function categoryTier(c: string): number {
  return (CATEGORIES as readonly string[]).includes(c)
    ? CATEGORY_TIER[c as Category]
    : Number.MAX_SAFE_INTEGER;
}

function describe(cell: CoverageCell): string {
  switch (cell.status) {
    case "regressed":
      return `regressed cell ${cell.category}/${cell.surface} with ${cell.findingsCritical} open critical(s)`;
    case "uncovered":
      return `uncovered cell ${cell.category}/${cell.surface} (tier ${categoryTier(cell.category)})`;
    case "partial":
      return `partial cell ${cell.category}/${cell.surface} (yield ${cell.mutationYieldTrend}, criticals ${cell.findingsCritical})`;
    case "covered":
      return `covered cell ${cell.category}/${cell.surface}`;
  }
}

// Pure ranking — same input always yields the same ordering. Tested with
// fixture matrices in tests/unit/coverageRanking.test.ts.
export function rankCells(matrix: CoverageMatrix): RankedCell[] {
  const annotated = matrix.cells.map((cell) => ({
    cell,
    statusRank: STATUS_RANK[cell.status],
    catTier: categoryTier(cell.category),
    yieldRank: YIELD_TREND_RANK[cell.mutationYieldTrend],
  }));

  annotated.sort((a, b) => {
    if (a.statusRank !== b.statusRank) return a.statusRank - b.statusRank;

    if (a.cell.status === "regressed") {
      if (a.cell.findingsCritical !== b.cell.findingsCritical) {
        return b.cell.findingsCritical - a.cell.findingsCritical;
      }
      return a.catTier - b.catTier;
    }

    if (a.cell.status === "uncovered") {
      if (a.catTier !== b.catTier) return a.catTier - b.catTier;
      return 0;
    }

    if (a.cell.status === "partial") {
      if (a.yieldRank !== b.yieldRank) return a.yieldRank - b.yieldRank;
      if (a.cell.findingsCritical !== b.cell.findingsCritical) {
        return b.cell.findingsCritical - a.cell.findingsCritical;
      }
      return a.catTier - b.catTier;
    }

    return a.catTier - b.catTier;
  });

  return annotated.map((entry, i) => ({
    cell: entry.cell,
    priorityRank: i,
    reason: describe(entry.cell),
  }));
}
