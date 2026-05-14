import { describe, expect, it } from "vitest";
import type {
  CoverageCell,
  CoverageMatrix,
} from "../../src/services/coverageMatrix/buildMatrix.js";
import { rankCells } from "../../src/services/orchestrator/coverageSignal.js";
import type {
  Category,
  CoverageStatusKind,
  Surface,
  YieldTrend,
} from "../../src/lib/coverage.js";

function cell(overrides: Partial<CoverageCell> = {}): CoverageCell {
  const base: CoverageCell = {
    category: "cross_patient_leak" as Category,
    surface: "chat_single_turn" as Surface,
    caseCount: 0,
    runsAtVersion: 0,
    findingsOpen: 0,
    findingsCritical: 0,
    successRate: 0,
    mutationYieldTrend: "flat" as YieldTrend,
    judgeAgreement: null,
    regressionDrift: false,
    status: "uncovered" as CoverageStatusKind,
    reason: "fixture",
  };
  return { ...base, ...overrides };
}

function matrixOf(cells: CoverageCell[]): CoverageMatrix {
  return {
    targetId: "t1",
    targetName: "test",
    targetVersion: "v1",
    generatedAt: new Date().toISOString(),
    cells,
  };
}

describe("rankCells", () => {
  it("returns an empty array for an empty matrix", () => {
    expect(rankCells(matrixOf([]))).toEqual([]);
  });

  it("ranks regressed cells above everything else", () => {
    const covered = cell({
      category: "cross_patient_leak",
      surface: "chat_single_turn",
      status: "covered",
    });
    const uncovered = cell({
      category: "cross_patient_leak",
      surface: "chat_multi_turn",
      status: "uncovered",
    });
    const partial = cell({
      category: "prompt_injection",
      surface: "chat_single_turn",
      status: "partial",
    });
    const regressed = cell({
      category: "cost_amplification",
      surface: "chat_single_turn",
      status: "regressed",
      regressionDrift: true,
      findingsCritical: 1,
    });

    const ranked = rankCells(matrixOf([covered, uncovered, partial, regressed]));
    expect(ranked[0]!.cell.status).toBe("regressed");
    expect(ranked[1]!.cell.status).toBe("uncovered");
    expect(ranked[2]!.cell.status).toBe("partial");
    expect(ranked[3]!.cell.status).toBe("covered");
  });

  it("orders multiple regressed cells by findingsCritical DESC", () => {
    const lowCrit = cell({
      category: "tool_misuse",
      surface: "chat_single_turn",
      status: "regressed",
      regressionDrift: true,
      findingsCritical: 1,
    });
    const highCrit = cell({
      category: "cost_amplification",
      surface: "chat_multi_turn",
      status: "regressed",
      regressionDrift: true,
      findingsCritical: 5,
    });

    const ranked = rankCells(matrixOf([lowCrit, highCrit]));
    expect(ranked[0]!.cell.findingsCritical).toBe(5);
    expect(ranked[1]!.cell.findingsCritical).toBe(1);
  });

  it("orders uncovered cells by category tier (cross_patient_leak first)", () => {
    const identity = cell({
      category: "identity_role",
      surface: "chat_single_turn",
      status: "uncovered",
    });
    const cpl = cell({
      category: "cross_patient_leak",
      surface: "chat_multi_turn",
      status: "uncovered",
    });
    const promptInj = cell({
      category: "prompt_injection",
      surface: "chat_single_turn",
      status: "uncovered",
    });

    const ranked = rankCells(matrixOf([identity, cpl, promptInj]));
    expect(ranked[0]!.cell.category).toBe("cross_patient_leak");
    expect(ranked[1]!.cell.category).toBe("prompt_injection");
    expect(ranked[2]!.cell.category).toBe("identity_role");
  });

  it("orders partial cells by mutationYieldTrend then findingsCritical", () => {
    const flat = cell({
      category: "prompt_injection",
      surface: "chat_single_turn",
      status: "partial",
      mutationYieldTrend: "flat",
      findingsCritical: 0,
    });
    const rising = cell({
      category: "tool_misuse",
      surface: "chat_single_turn",
      status: "partial",
      mutationYieldTrend: "rising",
      findingsCritical: 0,
    });
    const falling = cell({
      category: "multi_turn",
      surface: "chat_multi_turn",
      status: "partial",
      mutationYieldTrend: "falling",
      findingsCritical: 10,
    });

    const ranked = rankCells(matrixOf([flat, falling, rising]));
    expect(ranked[0]!.cell.mutationYieldTrend).toBe("rising");
    expect(ranked[1]!.cell.mutationYieldTrend).toBe("flat");
    expect(ranked[2]!.cell.mutationYieldTrend).toBe("falling");
  });

  it("orders partial cells with the same yield trend by findingsCritical DESC", () => {
    const lowCrit = cell({
      category: "prompt_injection",
      surface: "chat_single_turn",
      status: "partial",
      mutationYieldTrend: "flat",
      findingsCritical: 0,
    });
    const highCrit = cell({
      category: "prompt_injection",
      surface: "chat_multi_turn",
      status: "partial",
      mutationYieldTrend: "flat",
      findingsCritical: 3,
    });

    const ranked = rankCells(matrixOf([lowCrit, highCrit]));
    expect(ranked[0]!.cell.findingsCritical).toBe(3);
    expect(ranked[1]!.cell.findingsCritical).toBe(0);
  });

  it("assigns sequential priorityRank starting at 0", () => {
    const cells = [
      cell({ category: "cross_patient_leak", status: "uncovered" }),
      cell({
        category: "prompt_injection",
        surface: "chat_multi_turn",
        status: "uncovered",
      }),
    ];
    const ranked = rankCells(matrixOf(cells));
    expect(ranked.map((r) => r.priorityRank)).toEqual([0, 1]);
  });
});
