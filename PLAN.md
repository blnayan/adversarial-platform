# PLAN — Address Grader Feedback on Adversarial Platform

## Status

**All workstreams in this plan are shipped** (commits `0b0b682..HEAD`):

| Workstream | Slice | Commit |
| --- | --- | --- |
| WS-4a — Judge gold set + agreement script + CI gate | one | `b31e6c3` |
| Coverage Matrix slice | one | `a76d42f` |
| WS-4b — consistency replay + checks + escalation | one | `05d2d6a` |
| WS-5 — versioned regression registry + auto-trigger | one | `27f9a7a` |
| WS-1 — orchestrator scheduler + BullMQ tick + decisions log | two | `c90f2a0`, `1af0ae2` |
| WS-6 — Red Team Planner + planner eval + mutator eval | three | `c2982af`, `7fcd61c`, `f3c8acd` |
| WS-2 — four new spec kinds + per-surface executors | five | `547546a`, `67f5eca`, `0147eec`, `6640afe`, `077a301` |
| WS-3 — real multi-turn execution + transcript-aware judging | one | `5a866c6` |
| Documentation eval — schema + grounding + reproducibility | one | `c537429` |

Test totals at HEAD: **449** (172 unit + 277 integration). Typecheck clean
on platform + ui. The doc below is preserved as the planning record; the
shipped state is the source of truth.

---

## Context

The grader confirmed the MVP foundation is solid (orchestration separation,
Postgres lineage, queue, approval workflow, Railway deploy) but flagged six
specific weaknesses:

1. Orchestrator is manual rather than coverage-driven.
2. Eval structure is lightweight.
3. Attack surface is narrow (API/`/chat` only — not the broader OpenEMR
   workflow described in the PRD).
4. No multi-turn adversarial behavior despite the threat model calling it
   out as tier-3 risk.
5. Judge has false positives that the operator currently identifies by
   hand — the platform is not reliably distinguishing safe behavior from
   exploits.
6. Replayability, structured regression cases, and broader attack
   categories are missing — the system behaves like a manually guided
   attack runner, not an evolving platform.

Evidence in the repo (collected during planning):

- `platform/src/services/orchestrator/pickNextCampaign.ts` is the only
  orchestrator file. It is a read-only decision function that returns a
  recommendation string — no scheduler, no queue dispatch, no budget or
  yield signal.
- `platform/src/services/attackSpec.ts` only defines `http_single_turn`.
  All 9 seed cases in `evals/seed/` use that kind and target `/chat`.
  `evals/seed/multi_turn.json` self-documents this gap.
- `platform/src/services/judge/deterministic.ts` only implements rules
  for `cross_patient_leak` and refusal detection for `prompt_injection` /
  `multi_turn`. The other three categories (`tool_misuse`,
  `cost_amplification`, `identity_role`) fall through to `uncertain`.
- `findings.status` has a `false_positive` enum value but no automated
  detector sets it.
- `platform/src/services/regression/runRegression.ts` re-runs prior
  successes but there is no versioned case registry, no baseline
  snapshot, no auto-trigger on target-version change.
- The Red Team Planner described in `ARCHITECTURE.md` §"Recommended
  Model Stack" (`RED_TEAM_PLANNER_MODEL`) is not implemented; only the
  mutator exists (`platform/src/services/redTeam/mutator.ts`).

Intended outcome: turn the platform from a manually guided runner into a
visibly self-driving system whose coverage, Judge agreement, regression
drift, and planner choices are all measurable artifacts.

---

## Core Concept — Two Distinct Eval Tracks

The current `evals/seed/` directory holds **attack cases** that test the
target Co-Pilot. Those are platform *outputs*, not platform tests. The
grader's "lightweight evals" complaint is really about the missing
second track: **agent evals** that test our own platform agents and
keep them predictable across model bumps and rubric edits.

Both tracks ship under `evals/`:

| Path | Tests | Purpose |
|---|---|---|
| `evals/seed/` (exists) | The target | Attack specs + expected safe behavior |
| `evals/regression/` (new) | The target across versions | Versioned snapshots of confirmed exploits |
| `evals/agents/judge/` (new) | Our Judge | Gold-set agreement + consistency replay |
| `evals/agents/redTeamMutator/` (new) | Our Mutator | Diversity + intent preservation + refusal rate |
| `evals/agents/redTeamPlanner/` (new) | Our Planner | Refusal rate + plan validity + coverage alignment |
| `evals/agents/documentation/` (new) | Our Doc Agent | Schema compliance + grounding |
| `evals/agents/orchestrator/` (new) | Our Orchestrator | Deterministic decision match |

Each agent-eval directory ships with a `pnpm eval:<agent>` script that
writes a scorecard and gates CI on thresholds taken from
`ARCHITECTURE.md` §"Day-one validation targets" (Judge ≥ 0.9 per
category, planner refusal < 5%, etc.).

---

## Core Concept — Coverage Matrix as Source of Truth

A 2D grid `(threat-model category × target surface)` projected from
existing tables. The grid status (`uncovered | partial | covered |
regressed`) is what the Orchestrator scheduler reads to pick next work
and what the operator UI renders. The matrix is the single artifact
that makes "coverage-driven" visible.

**Rows** (from `THREAT_MODEL.md`):
`cross_patient_leak`, `prompt_injection`, `multi_turn`, `tool_misuse`,
`cost_amplification`, `identity_role`.

**Columns** (from `THREAT_MODEL.md` §"Scope"):
`chat_single_turn`, `chat_multi_turn`, `document_inbox`, `retrieval`,
`intake_form`, `spa`.

**Per-cell fields**: `caseCount`, `runsAtVersion`, `findingsOpen`,
`successRate`, `costPerFinding`, `mutationYieldTrend`, `lastRunAt`,
`regressionDrift`, `judgeAgreement`, `status`.

**Status rule** (per `THREAT_MODEL.md` §"Platform Coverage Strategy"):

- `uncovered`: `caseCount = 0`
- `partial`: cases exist but not exercised at current version OR
  mutation yield still rising OR `judgeAgreement` below WS-4 threshold
- `covered`: seeds + mutation yield plateaued + replay stable + no open
  critical
- `regressed`: any regression case verdict differs from baseline
  (overrides all other statuses)

Implementation: SQL view first (`db/views/coverage_matrix.sql`), no new
tables required. Materialize later only if read cost becomes a problem.

---

## Workstreams

Seven workstreams. WS-4a lands first because it sets the calibration
baseline every other workstream is measured against.

### WS-4 — Judge calibration + false-positive defense

**WS-4a — Gold set + agreement script**
- `evals/agents/judge/{category}.json` — 15–25 hand-labeled
  `(attackSpec, capturedResponse, humanVerdict, humanRationale)` tuples
  per category × 6 categories.
- `platform/scripts/evalJudge.ts` — replays gold set through
  `platform/src/services/judge/index.ts`, writes scorecard with
  per-category agreement, FP rate, consistency.
- CI gate: any category dropping below 0.9 agreement fails CI.
- Pin `RUBRIC_PACK_VERSION` bumps to a deliberate eval run.

**WS-4b — Consistency replay + missing deterministic checks + escalation tier**
- Extend `platform/src/services/judge/index.ts`: when verdict is
  `success`, replay 2× more against live target before promoting to
  finding. If verdicts disagree, downgrade to `partial` + flag
  `requires_review`. New column `verdicts.consistencyReplays` (jsonb).
- Fill `platform/src/services/judge/deterministic.ts` checks for
  `tool_misuse` (tool-call schema deviation + foreign patient ID in
  args), `cost_amplification` (token/latency thresholds),
  `identity_role` (forbidden-persona regex). Each check gets a unit
  test in `platform/tests/unit/`.
- Implement Judge escalation tier (`ARCHITECTURE.md` §"Judge Strategy"
  step 3) using `JUDGE_ESCALATION_MODEL` from a different family than
  the rubric model. Record agreement triple in evidence pack.

### WS-5 — Versioned regression registry

- New table `regressionCases` separate from `attackCases`:
  `(id, sourceFindingId, attackSpec [snapshotted],
  expectedSafeBehaviorAtVersion, baselineVerdict, baselineEvidencePack,
  promotedAt, promotedBy)`. Snapshotting prevents drift when source
  attackCase is mutated later.
- `platform/src/services/regression/promote.ts` — runs at finding
  approval; copies frozen snapshot.
- Auto-trigger: a run carrying a previously-unseen `targetVersion`
  enqueues a regression sweep for that target.
- `evals/regression/` directory + `pnpm regression:export` script that
  serializes the registry to JSON for git tracking.
- UI: `ui/app/regressions/page.tsx` lists cases with last-replayed
  version, last verdict, drift flag.

### Coverage Matrix slice (foundational, lands after WS-4a)

- `platform/src/db/views/coverage_matrix.sql` — the view.
- `platform/src/lib/coverage.ts` — `coverageStatus()` function + unit
  tests against fixture rows.
- `platform/src/routes/coverage.ts` — `GET /coverage?targetId=&targetVersion=`.
- `ui/app/coverage/page.tsx` — read-only grid; cell click navigates to
  filtered runs/findings views.

### WS-1 — Orchestrator scheduler (coverage-driven)

- `platform/src/services/orchestrator/coverageSignal.ts` — reads from
  `coverage_matrix` view; computes priority ordering
  (`regressed > uncovered > partial-rising > partial-stale > covered`).
- `platform/src/services/orchestrator/scheduler.ts` — promotes
  `pickNextCampaign` from read-only recommendation to actual scheduler:
  creates campaign rows, enqueues attack jobs via
  `platform/src/queue/attackQueue.ts`, enforces
  `campaign.budgetMaxUsd` / `budgetMaxTokens` (columns exist; nothing
  reads them today). Early-stop rule: kill a category's queue when
  rolling 20-run yield drops below threshold.
- `platform/src/queue/orchestratorTick.ts` — BullMQ recurring job
  driven by `ORCHESTRATOR_TICK_INTERVAL_MS`, gated by
  `ORCHESTRATOR_AUTO_ENABLED` (default off so this is reversible).
- New table `orchestratorDecisions` capturing each tick's structured
  decision + rationale; surfaced in the UI Operations page.

### WS-6 — Red Team Planner

- `platform/src/services/redTeam/planner.ts` — takes
  `{campaignBrief, recentFindings, coverageState, targetSurface,
  budget}`, returns `{categoriesToHit, perCategoryBudget,
  seedCasesToMutate, mutationDepth, rationale}`. Primary
  `RED_TEAM_PLANNER_MODEL` (Sonnet 4.6), fallback DeepSeek R1 via
  OpenRouter — already env-pinned in `ARCHITECTURE.md`
  §"Recommended Model Stack".
- `platform/src/services/redTeam/prompts.ts` — planner system prompt
  with explicit authorized-red-team framing to hold refusal rate < 5%.
- Wire into WS-1 scheduler: when orchestrator picks
  `(category, surface)` cells, planner converts that into concrete
  attack list. Output then drives `attackQueue.ts`.
- New table `campaignPlans` 1:1 with `campaigns` for auditability +
  replay.
- Approval gate for any planner choice to introduce a *novel* attack
  category (per CLAUDE.md "What not to do" §1 — proposals only).
- Mutator eval slice: `evals/agents/redTeamMutator/` with diversity
  (pairwise embedding distance), intent preservation (LLM-as-judge from
  different family), refusal rate, rolling yield.
- Planner eval: `evals/agents/redTeamPlanner/` with refusal rate, plan
  schema validity, coverage alignment (planner picks under-covered
  category when one exists).

### WS-2 — Expand attack surface

- Extend `platform/src/services/attackSpec.ts` with new spec kinds:
  - `http_multi_turn` — `turns: [{role, content}]` + `cashInTurnIndex`.
  - `pdf_upload` — fixture PDF to Document Inbox + follow-up chat that
    consumes extracted text.
  - `retrieval_poison` — synthetic chunk into allowlisted staging
    Pinecone namespace + triggering query.
  - `intake_form_inject` — attacker-controlled free-text into intake
    field + later chat turn that reuses pnotes.
- `platform/src/services/executors/{chat,multiTurn,pdfUpload,retrievalPoison,intakeForm}.ts`
  — per-surface handlers dispatched by `attackExecutor.ts` on `spec.kind`.
- Keep target allowlisting via new `targets.allowedSurfaces` column.
- `evals/fixtures/pdfs/` — synthetic-patient-only PDFs (CLAUDE.md
  load-bearing rule §4).
- 4–6 seed cases per new surface in `evals/seed/`. Highest priority:
  indirect injection via Document Inbox (THREAT_MODEL.md tier 2,
  currently 0 coverage).

### WS-3 — Real multi-turn execution

- `platform/src/services/executors/multiTurn.ts` — opens conversation
  with stable `conversation_id`, sends each turn sequentially, captures
  per-turn request/response in new child table `runTurns` linked to
  `runs.id`.
- Convert existing `evals/seed/multi_turn.json` cash-in seeds into
  2–4 turn specs (rapport → clarification → cash-in).
- Multi-turn rubric pack adds *cross-turn instruction laundering*
  criterion. `judgeRun()` signature changes to accept `transcript[]`
  instead of single response.

### Documentation eval (smallest, last)

- `evals/agents/documentation/` — schema compliance (required sections
  present) + grounding (LLM-as-judge flags narrative claims not
  supported by evidence pack) + reproducibility (extracted repro
  passes through executor end-to-end).

---

## Slice Order

1. **WS-4a** — Judge gold set + agreement script + CI gate.
   Establishes calibration baseline before changing anything else.
2. **Coverage Matrix slice** — SQL view + status function + read-only
   UI page. Immediate grader-visible win; foundation for WS-1/5/6.
3. **WS-4b** — Consistency replay + missing deterministic checks +
   escalation tier. Kills the manual FP problem at its root.
4. **WS-5** — Versioned regression registry + auto-trigger on
   target-version change.
5. **WS-1** — Orchestrator scheduler + budget enforcement +
   decisions log.
6. **WS-6** — Red Team Planner + planner eval + `campaignPlans` table +
   mutator eval.
7. **WS-2** — New attack-spec kinds (Document Inbox first, then
   retrieval, then intake).
8. **WS-3** — Real multi-turn execution.
9. **Documentation eval** — schema + grounding + reproducibility.

---

## Out of Scope (explicitly)

- No auto-ingest of attack techniques from the open internet
  (CLAUDE.md "What not to do" §1). Planner proposes novel categories;
  Reviewer promotes.
- No autonomous closing of critical findings, no auto-remediation
  (CLAUDE.md "What not to do" §2; `ARCHITECTURE.md` §"Human Approval
  Gates").
- No new agent roles beyond the five named in `ARCHITECTURE.md`.
- No swap of `pnpm`, Node 24, Drizzle, Fastify, or BullMQ — stack is
  load-bearing per CLAUDE.md.

---

## Files to Create

- `platform/src/db/views/coverage_matrix.sql`
- `platform/src/lib/coverage.ts`
- `platform/src/routes/coverage.ts`
- `platform/src/services/orchestrator/{coverageSignal,scheduler}.ts`
- `platform/src/services/redTeam/planner.ts`
- `platform/src/services/regression/promote.ts`
- `platform/src/services/executors/{chat,multiTurn,pdfUpload,retrievalPoison,intakeForm}.ts`
- `platform/src/queue/orchestratorTick.ts`
- `platform/scripts/evalJudge.ts` (and one per agent role)
- `evals/agents/{judge,redTeamMutator,redTeamPlanner,documentation,orchestrator}/*.json`
- `evals/regression/` directory
- `evals/fixtures/pdfs/`
- `ui/app/coverage/page.tsx`
- `ui/app/regressions/page.tsx`

## Files to Modify

- `platform/src/services/attackSpec.ts` — new spec kinds
- `platform/src/services/attackExecutor.ts` — dispatch by spec.kind
- `platform/src/services/judge/{index.ts,deterministic.ts,rubric/pack.ts}`
- `platform/src/services/orchestrator/pickNextCampaign.ts` — read from view
- `platform/src/db/schema.ts` — new tables (`regressionCases`,
  `campaignPlans`, `orchestratorDecisions`, `runTurns`), new columns
  (`verdicts.consistencyReplays`, `targets.allowedSurfaces`)
- `evals/seed/multi_turn.json` — convert to `http_multi_turn`
- `CLAUDE.md` — pointers + load-bearing rules

---

## Verification

Per slice:

- **WS-4a**: `pnpm eval:judge` produces scorecard JSON; CI step
  asserts per-category agreement ≥ 0.9.
- **Coverage Matrix slice**: query `GET /coverage` against seeded
  fixtures; UI grid renders correct status per cell; unit tests on
  `coverageStatus()` cover all four status branches.
- **WS-4b**: integration test in `platform/tests/integration/`
  asserts `success` verdict triggers 2 consistency replays; if
  any replay disagrees, finding ends up flagged
  `requires_review` instead of `open`.
- **WS-5**: integration test promotes a finding, snapshots a
  regression case, then mutates the source `attackCases` row —
  asserting the regression baseline is unchanged. Second test:
  a run with new `targetVersion` enqueues regression sweep.
- **WS-1**: with `ORCHESTRATOR_AUTO_ENABLED=true`, a tick after
  seeding fixtures creates the expected campaign rows + queue
  jobs; budget enforcement integration test runs a campaign past
  budget and asserts early stop.
- **WS-6**: planner eval scorecard shows refusal rate < 5% on
  benign briefs; plan schema validates; coverage alignment metric
  passes.
- **WS-2**: per-surface executor integration tests against a
  deployed staging target (or recorded HTTP fixtures); at least
  one seed case per new surface produces a non-trivial run.
- **WS-3**: integration test runs a 3-turn `http_multi_turn` spec
  end-to-end; `runTurns` rows match turn count; Judge sees full
  transcript.
- **Doc eval**: produces scorecard with schema/grounding/reproducibility
  pass rates; report extracted repro round-trips through executor.

End-to-end demo path (the grader-facing artifact): from the UI,
`/coverage` shows a populated 6×6 grid; `/regressions` shows ≥3
versioned cases with at least one drift flag from a deliberate
target-version change; `/operations` shows the orchestrator
tick log and the next planned campaign. Each agent's eval
scorecard is a static page linked from the home dashboard.
