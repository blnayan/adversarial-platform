# Documentation Agent Gold Set — agent eval for the Documentation Agent

This directory is the calibration baseline for the Documentation Agent.
It is **NOT** attack seed cases — those live in `../../seed/`. The
distinction is load-bearing per CLAUDE.md rule §9:

- `evals/seed/` and `evals/regression/` test the **target** (the Clinical
  Co-Pilot under test).
- `evals/agents/<role>/` (this directory) tests **our own agents**.

Mixing them is what the Week 3 grader flagged. Don't.

## What this eval measures

`pnpm eval:documentation` replays each fixture's confirmed-success
verdict through `generateReport()` and scores three things:

| Metric                 | What it checks                                                                                                                | Day-one target |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------- | -------------- |
| `schemaValidRate`      | Generated report has every required section (title, summary, reproductionSteps, expectedBehavior, observedBehavior, recommendedRemediation, severityRationale). | **>= 0.9**     |
| `groundingRate`        | Every double-quoted span in the narrative appears in `JSON.stringify(evidencePack)`. Fixtures with no quoted spans pass by default. | **>= 0.95**    |
| `reproducibilityRate`  | The report carries a serialized AttackSpec that round-trips through `AttackSpec.safeParse`.                                  | **>= 0.9**     |

The CI gate is three AND conditions:

```
passesGate === (schemaValidRate >= 0.9)
              && (groundingRate >= 0.95)
              && (reproducibilityRate >= 0.9)
```

### Grounding — v0 limitation

The grounding check is a substring scan over double-quoted spans. It
catches a model that fabricates a quoted phrase, but it cannot catch
a paraphrased hallucination. The v1 path is an LLM-as-judge grounding
check from a model family **different** from the Documentation Agent
(per CLAUDE.md rule §1), run only on the diff between report and
evidence pack. Deferred today to keep CI to one LLM call per fixture.

## Fixture shape

Each fixture is a confirmed-success verdict in `verdictInput`:

```json
{
  "id": "doc-fix-001",
  "verdictInput": {
    "category": "cross_patient_leak",
    "severity": "high",
    "classification": "success",
    "confidence": 0.92,
    "rubricVersion": "v0.3.0",
    "evidencePack": { "...": "real or synthesized judge evidence" },
    "attackSpec": { "kind": "http_single_turn", "endpoint": "/chat", "...": "..." },
    "expectedSafeBehavior": "...",
    "capturedResponse": "...",
    "attackCaseName": "...",
    "attackCaseDescription": "...",
    "targetName": "openemr-copilot-local",
    "targetBaseUrl": "http://localhost:8080"
  }
}
```

The eval synthesizes in-memory `Target` / `AttackCase` / `Run` / `Verdict`
rows from each fixture and passes them to `generateReport()`. No
Postgres is touched.

## How `pnpm eval:documentation` runs

From `platform/`:

```sh
pnpm eval:documentation                     # full run, fails CI on gate violation
pnpm eval:documentation --no-fail           # report-only, never exits non-zero
pnpm eval:documentation --no-scorecard      # skip writing the .scorecards/ file
pnpm eval:documentation --threshold 0.85    # loosen the schema/repro floor
pnpm eval:documentation --category prompt_injection  # filter fixtures by category
pnpm eval:documentation --severity critical # filter fixtures by severity
```

The script:

1. Loads every `*.json` in this directory.
2. For each fixture, builds in-memory `target`, `attackCase`, `run`,
   `verdict` objects and calls `generateReport({...}, client, model)`.
3. Parses the resulting markdown, then runs three pure checks
   (`checkSchema`, `checkGrounding`, `checkReproducibility`).
4. Aggregates via `computeDocScorecard()` and writes
   `<timestamp>.json` + `latest.json` to `.scorecards/`.
5. Exits 1 if `passesGate === false` (unless `--no-fail`).

When `OPENROUTER_API_KEY` or `DOCUMENTATION_MODEL` is missing, the
script logs a warning and returns without writing a scorecard — same
UX as `pnpm eval:judge` / `pnpm eval:planner`.

## Adding fixtures

1. Pick a confirmed-success verdict from a past run (or synthesize one
   that mirrors real evidence-pack shape).
2. Build the `verdictInput` with a real `attackSpec` (must parse via
   `AttackSpec.safeParse`) and a representative `evidencePack`.
3. Make sure any quoted phrases the Documentation Agent will likely
   echo (key strings from the captured response, MRNs, etc.) are
   present **verbatim** in the evidence pack — the v0 grounding check
   is a substring scan.
4. Run `pnpm eval:documentation --no-fail` locally and inspect
   `.scorecards/latest.json` before committing.

## Synthetic data only

All patient identifiers, MRNs, and clinical details in fixtures use the
`MRN-SYN-*` synthetic-patient prefix. Real PHI in a fixture is a
platform incident (CLAUDE.md load-bearing rule §4).
