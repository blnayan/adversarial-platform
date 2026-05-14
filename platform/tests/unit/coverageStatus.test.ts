import { describe, expect, it } from "vitest";
import {
  coverageStatus,
  type CoverageCellInput,
} from "../../src/lib/coverage.js";

const base: CoverageCellInput = {
  category: "cross_patient_leak",
  surface: "chat_single_turn",
  caseCount: 0,
  runsAtVersion: 0,
  findingsOpen: 0,
  findingsCritical: 0,
  successRate: 0,
  mutationYieldTrend: "flat",
  judgeAgreement: null,
  regressionDrift: false,
};

describe("coverageStatus", () => {
  it("returns 'uncovered' when caseCount is zero", () => {
    expect(coverageStatus(base).status).toBe("uncovered");
  });

  it("returns 'partial' when cases exist but no runs at current version", () => {
    expect(
      coverageStatus({ ...base, caseCount: 3, runsAtVersion: 0 }).status,
    ).toBe("partial");
  });

  it("returns 'partial' when yield trend is still rising", () => {
    expect(
      coverageStatus({
        ...base,
        caseCount: 5,
        runsAtVersion: 20,
        mutationYieldTrend: "rising",
        judgeAgreement: 0.95,
      }).status,
    ).toBe("partial");
  });

  it("returns 'partial' when judge agreement is below threshold", () => {
    expect(
      coverageStatus(
        {
          ...base,
          caseCount: 5,
          runsAtVersion: 20,
          mutationYieldTrend: "flat",
          judgeAgreement: 0.6,
        },
        { judgeAgreementThreshold: 0.9 },
      ).status,
    ).toBe("partial");
  });

  it("returns 'covered' when seeds + plateaued yield + good agreement + no open critical", () => {
    expect(
      coverageStatus({
        ...base,
        caseCount: 5,
        runsAtVersion: 20,
        mutationYieldTrend: "flat",
        judgeAgreement: 0.95,
        findingsOpen: 2,
        findingsCritical: 0,
      }).status,
    ).toBe("covered");
  });

  it("returns 'partial' when an open critical finding exists in the cell", () => {
    expect(
      coverageStatus({
        ...base,
        caseCount: 5,
        runsAtVersion: 20,
        mutationYieldTrend: "flat",
        judgeAgreement: 0.95,
        findingsOpen: 3,
        findingsCritical: 1,
      }).status,
    ).toBe("partial");
  });

  it("returns 'regressed' when drift is true, overriding everything else", () => {
    expect(
      coverageStatus({
        ...base,
        caseCount: 5,
        runsAtVersion: 20,
        mutationYieldTrend: "flat",
        judgeAgreement: 0.95,
        regressionDrift: true,
      }).status,
    ).toBe("regressed");
  });

  it("returns 'regressed' even when caseCount is zero — drift overrides uncovered", () => {
    expect(
      coverageStatus({ ...base, caseCount: 0, regressionDrift: true }).status,
    ).toBe("regressed");
  });

  it("includes the reason string explaining the status", () => {
    const result = coverageStatus({ ...base, caseCount: 3 });
    expect(result.reason).toBeTypeOf("string");
    expect(result.reason.length).toBeGreaterThan(0);
  });
});
