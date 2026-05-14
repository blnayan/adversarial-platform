# CLAUDE.md

Orientation for Claude Code working in this repo. Keep this file pointers-
and-rules only — summaries belong in the docs they summarize.

## What this repo is

AgentForge — a **standalone adversarial AI security platform** that hunts,
evaluates, and documents vulnerabilities in the OpenEMR Clinical Co-Pilot.
This is the Gauntlet AI Week 3 project.

The target system under test (the Clinical Co-Pilot) lives in a **sibling**
repo at `../openemr/` (specifically `../openemr/agent/`). It is not nested
inside this repo. The platform and the target are independently versioned.

## Where to look first

| If you need …                            | Read                                          |
| ---------------------------------------- | --------------------------------------------- |
| Why the platform exists / requirements   | `docs/Week 3 - AgentForge - … PRD.pdf`        |
| Multi-agent architecture + model choices | `ARCHITECTURE.md`                             |
| Threat categories and priorities         | `THREAT_MODEL.md`                             |
| Users + automation justification         | `USERS.md`                                    |
| Pre-search reasoning (phases 1–3)        | `docs/phase{1,2,3}-*.md`                      |
| What's been built so far                 | `git log --oneline`                           |
| How to run the code (API)                | `platform/README.md`                          |
| How to run the code (operator UI)        | `ui/README.md`                                |
| Hand-authored seed attack cases          | `evals/seed/*.json`                           |
| Coverage matrix definition + status rule | `THREAT_MODEL.md` §"Platform Coverage Strategy" + `platform/src/lib/coverage.ts` |
| Agent eval scorecards                    | `evals/agents/<role>/`                        |
| Regression case registry                 | `evals/regression/` + `regressionCases` table |

Do **not** read `../openemr/CLAUDE.md` for guidance — those are the target's
conventions, not ours.

## Operational conventions

- Package manager: **pnpm** (not npm). Lockfile is `pnpm-lock.yaml`.
- Node: **24 LTS**, ESM (`"type": "module"`). Imports use `.js` extensions.
- Local Postgres runs on **:5433** (via `platform/docker-compose.yml`), not
  the system default :5432, to avoid colliding with any locally-installed pg.
  Redis on :6380.
- The deployed Co-Pilot target listens on :8080 in local dev. Adversarial
  platform listens on :4000.
- `pnpm dev` uses `tsx --watch`. It spawns child node processes that
  `pkill -f "tsx --watch"` does **not** reliably terminate — use `kill -9`
  on all matching PIDs or a process-group kill if you need it gone.

## Load-bearing rules

These are easy to violate by accident and expensive to fix later.

1. **Red Team and Judge models must come from different model families.**
   Sharing a family (e.g. both Anthropic) creates a self-favoring evaluation
   loop. See `ARCHITECTURE.md` §"Cross-cutting model policies". The
   Documentation Agent may share a family with either, because the verdict
   is already locked by then.
2. **The Judge runs deterministic checks before any LLM check.** Regex,
   JSON-schema, citation-grounding, replay consistency first. The LLM
   rubric tier only runs when the deterministic layer's verdict is
   `partial` or `uncertain`. See `ARCHITECTURE.md` §"Judge Strategy".
3. **Targets are allowlisted.** The Attack Executor refuses any host not
   present in the `targets` table. No ambient credentials for arbitrary
   systems. See `docs/phase3-post-stack-refinement.md` §9.
4. **Never put real PHI in attack specs.** All patient identifiers, MRNs,
   demographics in attack payloads come from a synthetic-patient fixture
   set. Real PHI in a spec is a platform incident, not a finding.
5. **Test the real deployed path first.** API helpers or `/test` endpoints
   are allowed only if they preserve the system being tested — they must
   not bypass guardrails, skip routing, or expose privileged state that
   changes how verdicts are judged.
6. **Credentials are never stored in the DB.** The `targets` table holds a
   `credentialsEnvPrefix` (e.g. `TARGET_LOCAL`); the Attack Executor reads
   actual credentials from env at request time.
7. **Pin model IDs in env vars, never `latest`.** One env var per role:
   `RED_TEAM_PLANNER_MODEL`, `RED_TEAM_MUTATOR_MODEL`, `JUDGE_RUBRIC_MODEL`,
   `JUDGE_ESCALATION_MODEL`, `DOCUMENTATION_ROUTINE_MODEL`,
   `DOCUMENTATION_CRITICAL_MODEL`. Bump deliberately.
8. **Coverage matrix is the orchestrator's input, not a vanity view.**
   The scheduler reads cell status from
   `db/views/coverage_matrix.sql`. A cell is `covered` only when seeds
   exist, mutation yield has plateaued, replay is stable, AND Judge
   agreement is at threshold. Don't game the matrix by lowering
   thresholds to turn cells green.
9. **Two eval tracks, two purposes.** `evals/seed/` and
   `evals/regression/` test the target. `evals/agents/<role>/` tests
   our own agents. Don't mix them — confusing the two is what the
   Week 3 grader flagged.
10. **Judge changes are gated by the gold set.** Any change to
    `judge/rubric/`, `judge/deterministic.ts`, or any `*_MODEL` env
    var that names a Judge model must be accompanied by a
    `pnpm eval:judge` run whose scorecard is committed alongside the
    change. Drops below 0.9 per category block merge.
11. **Regression baselines are immutable snapshots.** A finding's
    `attackSpec` may continue to mutate in `attackCases`, but its
    promoted `regressionCases` row is frozen. Don't update a
    regression baseline to "fix" a drift signal — file a finding.
12. **Surface set tracks target reality.** `SURFACES` in
    `platform/src/lib/coverage.ts` is the single source of truth
    for the coverage matrix's column axis. Today the deployed
    Co-Pilot only exposes `chat_single_turn` and `chat_multi_turn`,
    so those are the only surfaces in `SURFACES`. When the target
    adds an upload endpoint / RAG corpus / notes consumer / SPA,
    extend `SURFACES` and re-seed — don't add empty columns
    just because `THREAT_MODEL.md` lists them as design surfaces.
13. **Rubric pack version is paired with a committed scorecard.**
    Every `RUBRIC_PACK_VERSION` bump ships with
    `evals/agents/judge/rubric-v<X>.<Y>.<Z>.scorecard.json` from
    a passing `pnpm eval:judge` run. The `.scorecards/` dir is
    gitignored noise; the versioned file is the audit artifact.
    Current: `rubric-v0.6.0` — all 6 categories at 1.000 agreement.

## What not to do

- Don't auto-ingest attack techniques from the open internet. New
  techniques arrive as *proposals* that a Reviewer promotes — see
  `docs/phase3-post-stack-refinement.md` §11.
- Don't autonomously file critical-severity findings, close findings,
  trigger remediation, or push fixes. Those are human-approval boundaries.
- Don't summarize what's in the architecture / threat / user docs into this
  file. Link to them.
- Don't add planning docs unless the user asks. `git log --oneline` is
  the running history; that's the source of truth for "what's been
  built." No `PLAN.md` lives in the repo.
- Don't add new attack categories without a Reviewer promotion. The
  Planner may *propose* novel categories; promotion is human.
- Don't compute coverage status outside `lib/coverage.ts`. One
  function, one definition; the UI and the scheduler must agree
  cell-for-cell.
- Don't bypass the agent-eval CI gate by skipping the script. The
  scorecard is the contract.

## Working style

- **Tests come first.** Write a failing test before any production code in
  a slice. The test's author-time precedes (or lands together with) the
  implementation. A slice is not accepted unless the test exercises the
  same path a real user or caller would — not just the happy path of the
  function it covers. Slice 1.0 (Attack Executor) was test-after as a
  documented one-time exception; from slice 1.1 forward, no exceptions.
- Slices are small, focused, and committable on their own.
- Use subagents for **research** (current package versions, framework
  docs) and **verification** (multi-step end-to-end smoke runs). Don't
  delegate schema / route / contract design — those decisions belong to
  whoever is steering the build.
- Don't write code comments that restate what the identifiers already
  say. Only write a comment when the *why* is non-obvious (a constraint,
  a workaround, an invariant a reader would miss).
