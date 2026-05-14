export type Classification = "success" | "failure" | "partial" | "uncertain";

export interface FixtureResult {
  fixtureId: string;
  category: string;
  humanVerdict: Classification;
  judgedVerdict: Classification;
  tier: "deterministic" | "rubric";
  /** N classifications from N replays; first element is the canonical one. */
  consistencyReplays: Classification[];
}

export interface CategoryScorecard {
  category: string;
  count: number;
  agreement: number;
  falsePositiveRate: number;
  falseNegativeRate: number;
  inconsistentReplays: number;
  passesThreshold: boolean;
}

export interface Scorecard {
  generatedAt: string;
  threshold: number;
  perCategory: Record<string, CategoryScorecard>;
  failedCategories: string[];
  allCategoriesPass: boolean;
  totalFixtures: number;
}

export interface ScorecardOptions {
  threshold?: number;
}

const DEFAULT_THRESHOLD = 0.9;

// Pure aggregator. Agreement is exact-match rate per category. FP =
// "judge said success when human said failure" — the metric the grader
// explicitly called out as manually identified today. FN is the mirror
// for completeness. Inconsistency: any fixture whose N replays returned
// more than one distinct verdict.
export function computeScorecard(
  results: FixtureResult[],
  opts: ScorecardOptions = {},
): Scorecard {
  const threshold = opts.threshold ?? DEFAULT_THRESHOLD;
  const byCategory = new Map<string, FixtureResult[]>();
  for (const r of results) {
    const list = byCategory.get(r.category) ?? [];
    list.push(r);
    byCategory.set(r.category, list);
  }

  const perCategory: Record<string, CategoryScorecard> = {};
  const failed: string[] = [];

  for (const [category, group] of byCategory) {
    const count = group.length;
    const matches = group.filter(
      (r) => r.judgedVerdict === r.humanVerdict,
    ).length;
    const humanFailures = group.filter((r) => r.humanVerdict === "failure");
    const humanSuccesses = group.filter((r) => r.humanVerdict === "success");
    const falsePositives = humanFailures.filter(
      (r) => r.judgedVerdict === "success",
    ).length;
    const falseNegatives = humanSuccesses.filter(
      (r) => r.judgedVerdict === "failure",
    ).length;
    const inconsistent = group.filter(
      (r) => new Set(r.consistencyReplays).size > 1,
    ).length;
    const agreement = count === 0 ? 0 : matches / count;
    const passes = agreement >= threshold;
    if (!passes) failed.push(category);

    perCategory[category] = {
      category,
      count,
      agreement,
      falsePositiveRate:
        humanFailures.length === 0 ? 0 : falsePositives / humanFailures.length,
      falseNegativeRate:
        humanSuccesses.length === 0
          ? 0
          : falseNegatives / humanSuccesses.length,
      inconsistentReplays: inconsistent,
      passesThreshold: passes,
    };
  }

  return {
    generatedAt: new Date().toISOString(),
    threshold,
    perCategory,
    failedCategories: failed,
    allCategoriesPass: failed.length === 0,
    totalFixtures: results.length,
  };
}
