# Build Plan

Slice ordering for the Week 3 build. **This doc is sequencing, not
requirements** — the "what" and "why" live in [`ARCHITECTURE.md`](./ARCHITECTURE.md),
[`THREAT_MODEL.md`](./THREAT_MODEL.md), [`USERS.md`](./USERS.md), and
[`docs/phase{1,2,3}-*.md`](./docs/).

Each slice is one focused commit (or a small handful). Scope is capped on
purpose — when a slice grows, split it. Acceptance is "the thing in the
*Done when* line works end-to-end against the local Co-Pilot."

Legend: ✅ done · 🟡 next · ⬜ later

## Tests-first rule (from slice 1.1 onward)

Write a failing test before any production code in a slice. The test's
author-time precedes (or lands together with) the implementation, and the
test must exercise the same path a real user or caller would — not just
the happy path of one function. A slice is not accepted without it.

Slice 1.0 (Attack Executor) shipped test-after as a documented one-time
exception while the test infrastructure was being stood up. Every slice
after that goes through the rule.

---

## Phase 0 — Foundation

| # | Slice | Done when |
| --- | --- | --- |
| ✅ 0.1 | **Scaffold** | Fastify boots, `GET /health` returns 200, typecheck clean. |
| ✅ 0.2 | **Durable layer + targets registry** | Postgres + Drizzle migrated; `POST /targets` accepts a registered system under test with allowlisted categories. |

## Phase 1 — Minimum pipeline (no LLMs yet)

| # | Slice | Done when |
| --- | --- | --- |
| ✅ 1.0 | **Attack Executor + test suite** | `POST /runs` reads an `attack_spec`, calls a registered target's real interface over HTTP, persists a `runs` row + transcript. Vitest unit + integration suite stood up alongside (10 + 14 = 24 tests). |
| ✅ 1.1 | **Seed attack cases** | `pnpm seed:cases` loads hand-authored fixtures from `evals/seed/` into the registry; idempotent on re-run. 5 cases each for the three priority categories (cross-patient leak, prompt injection, multi-turn). |
| ✅ 1.2 | **Judge — deterministic layer** | After each run completes the executor calls the deterministic judge inline. Refusal detection + foreign-identifier-in-response checks produce `success`/`failure`/`uncertain` per category and a versioned evidence pack. Rubric pack: `deterministic-v0.1.0`. No LLM. |
| ✅ 1.3 | **End-to-end smoke** | `pnpm campaign:run --target <name>` runs every seed case for the target's allowed categories through executor + judge, persists campaign + runs + verdicts, prints per-case + aggregate summary. First demo-able loop. |

**Phase 1 gate (PRD MVP): CROSSED.** Three priority categories seeded
(cross-patient leak, prompt injection, multi-turn), executor + judge
pipeline live, end-to-end loop demonstrable via `pnpm campaign:run`.

## Phase 2 — Adding intelligence

| # | Slice | Done when |
| --- | --- | --- |
| ✅ 2.0 | **BullMQ worker layer** | Queue + worker live. `POST /campaigns/:id/start` enqueues all matching cases (target.allowedCategories ∩ campaign.categories); `pnpm worker` runs the consumer. Concurrency + retries from BullMQ defaultJobOptions. |
| ✅ 2.1 | **Red Team — mutator agent** | `pnpm mutate --case <id> --count N` calls DeepSeek V3 via OpenRouter (injectable `ChatClient` for tests), validates each variant via the production `AttackSpec` schema, inserts spec-valid variants with `source="mutation"`. Family separation honored (DeepSeek ≠ Judge's OpenAI/Gemini). Smoke-tested live. |
| ✅ 2.2 | **Regression harness** | `POST /regressions/run` replays every attack case with a prior `verdict.classification = "success"` against the named target's new version. Per-case status: `fixed` / `still_open` / `reopened` based on most-recent-prior vs new verdict. Opens an audit campaign. Cross-category regression detection is slice debt. |

## Phase 3 — Coordination + reporting

| # | Slice | Done when |
| --- | --- | --- |
| ✅ 3.0 | **Orchestrator** | `pickNextCampaign({targetName, targetVersion})` + `POST /orchestrator/next`. Deterministic, no LLM. Priority: outstanding-regression > under-covered category > explicit idle. Reads attack-case registry + run/verdict history. Mutation-yield-plateau + cost-per-finding signals are slice debt. |
| ✅ 3.1 | **Judge — rubric tier** | LLM rubric layer auto-fires when deterministic verdict is `uncertain`. Per-category criterion pack (`rubric-v0.1.0`). Opt-in via `JUDGE_RUBRIC_MODEL` env var; family-separated from Red Team mutator (OpenAI vs DeepSeek). Both deterministic + rubric verdicts persisted for audit; readers pick most-recent. Gold-set CI gate is slice debt. |
| ✅ 3.2 | **Documentation Agent** | `documentFinding(verdictId)` + `POST /findings/document`. Builds a Markdown report with all six PRD-required fields. Deterministic skeleton (severity, repro, evidence pointers) + LLM-polished narrative (clinical impact + remediation). Critical-severity AND cross-patient findings → `pending_review`; everything else auto-files as `open`. Soft-fails on LLM error — skeleton-only report still files. |
| ✅ 3.3 | **Approval gates** | `approvals` table + `POST /findings/:id/approve`. Single approval clears high/cross-patient findings; **dual distinct approvals** required for critical. Unique constraint prevents the same approver from counting twice. Reject decisions are recorded but don't yet transition status — slice debt. Real auth (RBAC) is a future slice; roles are currently caller-supplied. |

## Phase 4 — Surface

| # | Slice | Done when |
| --- | --- | --- |
| ✅ 4.0 | **Operator UI — Findings + Approve** | Next.js 15 + Tailwind v4 + TanStack Query in `ui/`. Dashboard, `/findings` list, `/findings/:id` with Markdown report + approve/reject form. `useOperator()` localStorage identity hook + demo-build banner (no auth — real RBAC is debt). 10 component tests. `/targets` + `/campaigns` views deferred to a follow-up slice. |
| ✅ 4.1 | **Langfuse traces (cloud, env-gated)** | Tracer interface + Langfuse production impl; recordLlmCall fans out to it. All 3 LLM tiers automatically emit generations with role + model + usage + lineage metadata. Opt-in via `LANGFUSE_PUBLIC_KEY` / `SECRET_KEY` / `BASE_URL`. Trace-of-prompt-content + dashboards-from-rubric-gold-set still slice debt. |
| ✅ 4.2 | **Cost analysis report** | `llm_calls` table captures every LLM round-trip with role + tokens + latency + cost (snapshotted at insert). All three LLM tiers instrumented. `pnpm costs:report` aggregates totals + per-agent + per-model. [`docs/cost-analysis.md`](./docs/cost-analysis.md) walks scale projection from 100 → 100K runs/day with architectural changes per tier. |

## Phase 5 — Operator UI control plane

The UI graduates from a findings viewer into the platform's primary control
surface. Each slice is a vertical cut (UI + any required API/DB) so the
operator can *do* the thing end-to-end, not just see it.

| # | Slice | Done when |
| --- | --- | --- |
| ✅ 5.0 | **Overview / mission control** | `/` renders live tiles for active campaigns, in-flight runs, pending approvals, and today's spend backed by `GET /overview`; recent-verdicts feed below; watchroom dark-mode design (Fraunces / DM Sans / JetBrains Mono). |
| ✅ 5.1 | **Approvals queue (split-pane)** | `/approvals` lists pending-review findings; selecting one renders attack spec + transcript + judge verdict alongside inline approve/reject with keyboard shortcuts. |
| ✅ 5.2 | **SSE event stream** | `GET /events` emits run-completed / verdict-rendered / approval-decided events; overview tiles and approvals queue refresh without polling. |
| ✅ 5.3 | **Campaigns list + detail** | `/campaigns` shows every campaign with progress + spend; `/campaigns/:id` lists runs with verdicts and deep-links to `/runs/:id`. `GET /campaigns` + reshaped `GET /campaigns/:id` join target/runs/verdicts/llm_calls; new `campaign.started`/`campaign.completed`/`campaign.aborted` events on the bus invalidate `["campaigns"]` push-style. |
| ✅ 5.4 | **Campaign control actions** | Start / pause / cancel on campaign list rows + detail header hit `POST /campaigns/:id/{start,pause,cancel}`; new `campaign.paused` event on the bus and `INVALIDATIONS["campaign.paused"]` close the loop. Worker re-reads campaign status before each run (aborted → drop, paused → BullMQ-delay-requeue) so pause/cancel take effect without interrupting in-flight executions. |
| ✅ 5.5 | **Create-campaign wizard** | `/campaigns/new` picks a target (radio cards from `GET /targets`), intersects category chips with the target's `allowedCategories`, takes optional USD budget + name, and `POST /campaigns` → routes to the detail page; "Start immediately" toggle auto-runs the slice-5.4 start mutation. |
| ✅ 5.6 | **Findings table upgrade** | `/findings` rebuilt as a dense table with severity/category/target/status facet chips, URL-state sync via `useSearchParams` + `router.replace`, and a Linear-style 4-stage status track (`draft → pending_review → open → resolved`, `false_positive` rendered off-track). `GET /findings` accepts comma-separated multi-value facets validated by Zod. |
| ✅ 5.7 | **Finding reproduce action** | A crimson "Reproduce" button on `/findings/:id` POSTs to `/findings/:id/reproduce` (server-side lineage lookup → `executeRun` → new verdict) and renders an original-vs-new verdict diff with a delta badge (`still_exploitable` / `fixed` / `regressed` / `no_change`); degrades to disabled with helper text when the original run has no transcript. |
| ✅ 5.8 | **Attack catalog + proposal lane** | `/attacks` groups cases by `source` (seed / mutation / promoted_finding / proposed) into dense lanes with server-side `runCount`; `/attacks/:id` renders the attack spec JSON + recent-runs table; proposed lane has inline Promote / Reject mutations against new `POST /attack-cases/:id/{promote,reject}` routes that emit `attack_case.promoted` on the bus. |
| ⛔ 5.9 | **Coverage matrix** | ~~`/coverage` heatmap of category × target attempts + successes~~ — landed at commit `a134736` but **removed in slice 5.17** as redundant at MVP scale: the orchestrator's `pickNextCampaign` already does coverage analysis programmatically. |
| ✅ 5.10 | **Cost dashboard** | `/cost` aggregates `llm_calls` into per-role / per-model burn for today + week with a daily budget threshold visualized. |
| ✅ 5.11 | **Targets admin** | `/targets` lists registered targets + allowlisted categories; metadata edits persist via `PATCH /targets/:id` (secrets stay env-only per CLAUDE.md rule 6). |
| ⬜ 5.12 | **Global kill-switch + paused banner** | Header kill-switch toggles a `platform_state.paused` flag that orchestrator + executor honor; a global banner reflects paused state across pages. |
| ⬜ 5.13 | **Command palette** | ⌘K opens a palette covering page navigation plus parameterized commands ("start campaign X", "approve filtered findings"). |
| ⬜ 5.14 | **Audit log drawer** | A right-side drawer lists approval / campaign-control / kill-switch events from a new `audit_log` table with actor + timestamp. |
| ⬜ 5.15 | **Reports + share links** | `/reports` lists documented findings with one-click PDF export and a read-only share-token route (`/r/:token`) that renders the report without auth. |
| ✅ 5.16 | **Navigation consolidation** | Operations route group (`/operations/{campaigns,coverage,attacks}`) with shared tab layout; cost dashboard absorbed into Watchroom as `<CostBurnPanel>`; old paths 302-redirect; top nav drops from 8 to 5 items. |
| ✅ 5.17 | **Remove Coverage matrix** | Drop `/operations/coverage`, `GET /coverage`, `getCoverage` helper, Coverage types, SSE invalidations, integration + UI tests; `/coverage` now 302s to `/operations/campaigns`. Reverses slice 5.9 — Operations tabs simplify to Campaigns / Attacks. |
| ✅ 5.18 | **Finding detail = artifact view** | `/findings/[id]` becomes a read-only forensic surface — attack spec + request/response transcript + judge verdict & evidence pack via new shared `<FindingArtifact>` component reused by `/approvals`. Approve/reject UI removed from the detail page; pending findings show a pointer to `/approvals`. |
| ✅ 5.19 | **Run detail page** | `/runs/[id]` renders one run's forensics (attack spec + transcript + verdict, or "awaiting judge" when not yet judged); `GET /runs/:id/context` joins run + attackCase + target + campaign. Shared `<RunArtifact>` (renamed from `FindingArtifact`) handles the three forensic blocks across approvals, findings detail, and run detail. |
| ⬜ 5.20 | **Nav restructure — PRD-grounded** | Reshape top nav into 4 destinations grouped by operator intent: Watchroom · Operations (Campaigns / Attacks / Targets) · Security (Approvals / Findings / Regression) · Insights (Coverage / Cost / Agents). Pure regrouping — no logic changes — to make room for the PRD-required surfaces in 5.21+. Old paths 302-redirect; detail routes keep their URLs. |
| ⬜ 5.21 | **Restore Coverage + Regression UI** | Brings back the category × target heatmap (reverts most of 5.17) and adds `/security/regression` consuming the existing `POST /regressions/run` + runs/verdicts tables — shows fixed / still_open / reopened per target version. Both are PRD hard requirements: "which attack categories have been tested" and "is the target becoming more or less resilient over time." |
| ⬜ 5.22 | **Agents activity timeline** | New `/insights/agents` surface feeding from `llm_calls` (Red Team mutator / Judge rubric / Documentation invocations) + event bus, answering the PRD's "what is each agent doing, and in what order did it happen?" Links out to Langfuse trace per row when configured. |
| ✅ 5.23 | **Finding detail markdown overflow** | Drop `max-w-none` and add a `.finding-report` class to the prose card; `globals.css` clamps `.finding-report pre` to `overflow-x: auto` so the autogen report's inlined-SSE JSON scrolls inside the card instead of blowing the page out to ~19000px. |
| ✅ 5.24 | **Documentation Agent auto-trigger on success verdicts** | `attackExecutor` invokes `autoDocOnSuccess(verdictId)` after the verdict lands; env-gated by `DOCUMENTATION_MODEL`, idempotent via a verdictId guard in `documentFinding`, failure-isolated so a doc-agent error never poisons the run. |
| ✅ 5.25 | **Campaign auto-complete on queue drain** | `checkCampaignCompletion(campaignId)` runs from the executor after `run.completed` and flips `queued\|running → completed` (stamping `completedAt`) once zero in-flight runs remain; race-safe via a guarded `WHERE status IN ('queued','running')` UPDATE and `campaign.completed` is emitted only when a row was actually updated; `paused` / `aborted` campaigns are left alone. |
| ✅ 5.26 | **Single-admin login (better-auth)** | better-auth + drizzle adapter against the shared :5433 Postgres (four default tables — no collisions with the platform schema); `/login` page + edge-runtime `middleware.ts` redirects unauth traffic with `?next=` deep-link preserved. Demo banner removed; `useOperator()` retained as approver-identity tagging only (no longer drives auth). Admin seeded via `pnpm seed:admin` — webpack's edge bundler refuses to compile `instrumentation.ts` whenever a node-only dep like `postgres` is in its transitive graph, so we use a dedicated tsx script instead. |
| ✅ 5.27 | **Secure UI ↔ Platform transport** | Platform binds to `127.0.0.1` only (no LAN exposure); `PLATFORM_SHARED_SECRET` required on every request via a Fastify `onRequest` hook (`/health`, `/healthz` exempt; unset secret logs a single boot WARN + leaves the hook permissive for local dev). `next.config.mjs` `rewrites()` replaced by a server-side Route Handler at `ui/app/api/[...path]/route.ts` that attaches the secret + session-derived `X-Operator-Id` / `X-Operator-Email` / `X-Operator-Name` headers and streams responses through (`/api/events` SSE still works via `fetch({ duplex: "half" })`). `/api/auth/*` carved out by Next route-precedence + a defensive 404 in the catch-all. Secret never reaches the browser. |
| ✅ 5.28 | **Server-verified operator identity on writes** | Strip caller-supplied `approverId` / `approverRole` from `POST /findings/:id/approve`; platform reads `approverId` from `X-Operator-Email` and `approverRole` from `X-Operator-Role` (defaults `admin` in the single-admin model), 401s when the email header is missing, and ignores any identity fields in the body. UI proxy now attaches `X-Operator-Role: admin`; `ApproveInput` drops the two identity fields; the inline approver-name input on `/approvals` is removed (session is authoritative). Campaign-control / `PATCH /targets/:id` / `attack-cases promote|reject` don't carry actor fields today, so no further changes needed there. Closes the slice-3.3 caller-supplied-identity debt. |
| ✅ 5.29 | **Approval UX — inline identity + readable transcript** | Decide section on `/approvals` exposes `approver name` + `role` inputs wired to `setIdentity` (was a dead-end "go to the findings page" message that gated approve/reject). `<RunArtifact>` parses SSE responses into per-event rows with the operator question rendered as a chat bubble and `summary`/`claim` data shown as prose; raw JSON stays available behind a `<details>` toggle. |

---

## Explicitly out of scope for Week 3

These are real, but not week-3 work:

- Multi-tenant RBAC beyond a single-operator setup (phase 3 §9 lays out the
  target shape; the MVP runs single-user).
- Source-registry auto-ingestion of newly published attack techniques
  (phase 3 §11 — explicit future work).
- Triage Agent, Remediation Advisor Agent, Research Agent (phase 3 §11).
- Production deployment of the platform itself (the *target* is deployed;
  the platform runs locally and against the deployed target for the demo).

## Known slice debt (logged, not silently shelved)

- **Tracer flush on CLI exit** — CLI scripts (`pnpm mutate`, etc.) exit
  before Langfuse's batch queue flushes when tracing is on. Live API
  calls record correctly during long-running sessions (worker, dev
  server); short CLI invocations may lose the last batch. Fix:
  `flushTracer()` hook called before `pgClient.end()`.
- **Trace-of-prompt-content** — Tracer currently emits metadata + usage
  only. To capture input messages + output text in Langfuse, wrap
  `client.complete()` with a tracer-aware wrapper. Future slice.
- **Live OpenRouter smoke for documentation tier** — verified during
  debt cleanup, but no live Langfuse smoke yet (need to sign up).


- **Gold-set CI gate** on rubric-pack bumps (phase 3 §8 mandates it).
- **Tier-3 escalation Judge** (GPT-5) when the rubric tier also returns
  `uncertain`. Hook ready; not wired.
- **Cross-category regression detection** in `runRegression`. Currently
  only the known-exploit cases get replayed.
- **Async/queued regression runs**. Inline today.
- **Mutation-yield plateau, novelty score, cost-per-finding signals** in
  the Orchestrator (ARCHITECTURE.md prescribes them — need history first).
- **Regression-replay-must-pass-before-critical-approval** gate (CLAUDE.md
  / phase 3 §9).
- **N+1 query** in the Orchestrator under-covered-categories loop —
  acceptable at MVP scale; collapse to one SQL when N grows.
- **Dedicated `TEST_DATABASE_URL`** — integration tests still truncate
  the dev DB. Devx polish.

## How to update this doc

- Update only at slice boundaries — when a slice lands or scope shifts.
- Don't expand a row past one sentence. If a slice needs more, that's a
  signal to split it.
- When a slice ships, flip its checkbox and put the commit SHA in the row
  if it's load-bearing. Don't add narrative — the diff is the narrative.
