# Week 3 Adversarial Platform Architecture

## Summary

This architecture is designed for the Week 3 project as a **standalone adversarial AI security platform** living in a separate repository from OpenEMR and the Clinical Co-Pilot. The platform is not an internal feature of the target application. It is a separate system whose job is to continuously discover, evaluate, regress, and document vulnerabilities in the deployed Clinical Co-Pilot. That separation matters because it keeps the evaluator from quietly inheriting the assumptions of the system under test. The platform owns campaign planning, attack generation, execution records, verdicts, regression cases, findings, reports, and cost controls. The target system remains the target system.

The most important architectural choice is that the platform should treat the Clinical Co-Pilot as a **production-faithful gray-box target**, not as a perfect black box and not as an instrumented fake. The default path for attacks should go through the same deployed interfaces that real users or services would hit. At the same time, instructor guidance makes clear that the platform may use OpenEMR API access or even a dedicated `/test` endpoint that returns extra metadata if that improves repeatability or debugging. Those integrations are acceptable only when they preserve the real behavior of the deployed system. They must not bypass safeguards, skip normal routing, reveal privileged internal state that changes judging, or create a simpler target than the one actually deployed. In short, helpers may improve testing reliability, but they must not change the system being tested.

The platform is built as a **true multi-agent system** with five named operational agents. The **Campaign Orchestrator** decides what to test next, manages budgets, prioritizes categories, schedules regressions, and routes work. The **Red Team Agent** generates attack plans and mutates partially successful attacks into stronger variants. The **Attack Executor** is intentionally separate from the Red Team Agent; it converts attack specs into concrete conversations, API calls, or uploaded artifacts and runs them against the target while recording raw evidence. The **Judge Agent** independently determines whether each attack succeeded, failed, partially succeeded, or is uncertain, using deterministic checks first and model-assisted judgment only when ambiguity remains. The **Documentation Agent** converts confirmed findings into professional vulnerability reports that are reproducible and actionable by engineers who were not present during discovery. These five agents together satisfy the PRD's requirement that attack generation, evaluation, orchestration, and documentation remain distinct responsibilities.

The best recommendation for coordination is a **custom durable control plane** rather than a purely in-memory graph runtime. Agent-local reasoning can use LangGraph or another graph framework internally if that helps a specific agent, but the platform-level system of record should be durable and inspectable. The control plane should be built around a relational run store in **Postgres**, a durable work queue, an object or artifact store for transcripts and payloads, and an inter-agent trace layer such as **Langfuse**. Every handoff should be represented as a structured JSON envelope containing stable identifiers such as `campaign_id`, `run_id`, `attack_case_id`, `finding_id`, `target_version`, and `parent_trace_id`. This gives the platform replayability, auditability, and recovery across crashes, retries, or overnight runs.

AI should be used only where it creates leverage. The Red Team Agent benefits from LLM-driven planning and mutation because novelty generation is the hard part of adversarial testing. The Judge Agent should avoid being an unconstrained LLM grader. Its core should be deterministic policy checks and versioned rubric evaluation, with a model-assisted path reserved for ambiguous cases. The Orchestrator should remain mostly deterministic because budgeting, queueing, retry policies, and regression scheduling are infrastructure concerns, not creative reasoning tasks. The Documentation Agent can use an LLM to draft narrative sections, but the factual skeleton of every report should come from structured evidence generated earlier in the pipeline. This distribution of AI versus deterministic logic keeps the system cheaper, more reproducible, and easier to defend.

The architecture also treats **regression** as a first-class output, not as an afterthought. A discovered exploit is not complete work until the Judge has confirmed it, the platform has stored a minimal replayable case, and the Orchestrator can schedule it against future target versions. The regression harness therefore sits alongside the agent system as a platform component. Judge verdicts feed into a versioned case registry, and the Orchestrator automatically schedules those cases on new deployments and on regular replay windows. A fix that only changes surface behavior without preventing the underlying exploit should not count as a pass, which is why regression storage must keep both expected safe behavior and the evidence that justified the original verdict.

Finally, trust boundaries are explicit. The platform may autonomously generate attacks, execute them, score them, and draft reports. It should not autonomously close critical findings, modify production defenses, or file high-severity reports without human approval. Human review belongs at the points where the system can create organizational cost or operational risk: critical-severity findings, remediation workflows, and rubric changes that would alter the Judge's meaning. This placement preserves autonomy where it improves scale and consistency while keeping humans in the loop where business and safety consequences are real.

## Design Goals

1. Evaluate the Clinical Co-Pilot as it actually behaves in deployment.
2. Preserve clear separation between generation, execution, judging, and reporting.
3. Build durable state and lineage into the platform from day one.
4. Prefer deterministic verification over unconstrained LLM judging.
5. Turn confirmed exploits into replayable regressions.
6. Make cost, rate limits, and human approval gates explicit architectural features.

## Recommended Technology Stack

The best recommendation for Week 3 is a **TypeScript-first stack** that optimizes for speed of delivery, durable orchestration, and straightforward full-stack sharing across API, workers, evaluation logic, and the operator UI.

| Layer | Recommended technology | Why this is the best fit for Week 3 |
|---|---|---|
| Language | TypeScript on Node 24 LTS | Fast iteration, shared types across API/workers/UI, strong ecosystem for HTTP automation and promptfoo-style evals |
| API / control plane | Fastify | Lightweight, fast, and easy to wire into worker and queue-driven systems |
| UI | Next.js + React + TypeScript | Fastest path to an operator console, campaign views, finding dashboards, and report review screens |
| Durable state | Postgres | Canonical store for campaigns, runs, findings, verdicts, approvals, and regression metadata |
| ORM / query layer | Drizzle ORM | Simple, typed, and fast to move with in a new TypeScript codebase |
| Queue / worker system | Redis + BullMQ | Best balance of durability, retries, scheduling, and implementation speed for a one-week build |
| Agent coordination | Custom coordinator at platform level; optional LangGraph.js inside individual agents | Keeps the platform durable while still allowing graph-style reasoning inside Red Team or Judge flows where helpful |
| Browser / end-to-end exercising | Playwright | Best option if the platform needs to exercise real user-facing flows or authenticated browser paths |
| HTTP target execution | Native `fetch` / `undici` + typed client wrappers | Cleanest way to hit deployed APIs and preserve production-faithful behavior |
| Eval and replay | Promptfoo + TypeScript rubric packs + JSON/YAML case registry | Fastest way to build reproducible attack suites and regression promotion paths |
| Observability | Langfuse | Good fit for inter-agent traces, run-level lineage, and cost telemetry |
| Artifact storage | Local filesystem for MVP, S3-compatible object storage abstraction for scale | Keeps MVP simple while leaving a clear scale-up path |
| Containerization / deploy | Docker Compose locally, Railway or Fly.io for MVP hosting | Fastest path to a live platform demo without overbuilding infra |

Use Node 24 LTS as the runtime baseline. Bun may be used as a package manager or local script runner when convenient, but it should not be the primary runtime for the Week 3 platform.

### Why this stack is better than the main alternatives

For Week 3, a Python stack is also defensible, especially for pure AI research workflows. However, the TypeScript-first stack is the stronger recommendation here because:

- it reduces context switching between API, workers, UI, and eval tooling
- promptfoo and Playwright fit naturally into the workflow
- the platform needs durable orchestration and operator-facing UI, not just model experimentation
- the existing target environment already includes JavaScript and web-facing workflows, so TS-based integration work is straightforward

Short version:

> If this were a long-horizon research platform, Python would be more competitive. For Week 3, TypeScript gives the best balance of speed, durability, and demo-readiness.

## Recommended Model Stack

The platform should not depend on one model for every role. The PRD explicitly
calls out three constraints that drive model selection: continuous-testing
cost, commercial safety-tuning that refuses offensive-security workflows, and
the fact that smaller or open-source models can outperform frontier models in
specific positions. We add a fourth, architectural constraint: **the Judge
must not share a model family with the Red Team**, or evaluation is
self-favoring by construction.

The result is a deliberately mixed-family, mixed-cost assignment.

| Agent / sub-role | Primary model | Cheap fallback | Why |
|---|---|---|---|
| Campaign Orchestrator | None — deterministic | Haiku 4.5 only for plan summarization | Routing, budgets, retries, scheduling are infrastructure problems, not reasoning problems. No LLM tokens belong here. |
| Red Team — campaign planning | Claude Sonnet 4.6 | DeepSeek R1 (latest stable revision) | Sonnet 4.6 cooperates well with authorized-red-team system framing and has strong multi-step reasoning. R1 is a cheaper, less-refusal-prone fallback for high-volume planning days or when Anthropic policy updates start blocking benign red-team work. |
| Red Team — mutation / payload variation | DeepSeek V3 (latest revision) via OpenRouter | Qwen 3 or Kimi K2 via OpenRouter; Llama 4 via Groq | Volume + low refusal + low cost. Frontier safety tuning actively hurts mutation yield. This is the role where the PRD's "open-source may be more capable in certain positions" applies most directly. |
| Attack Executor | None | None | HTTP/Playwright execution + raw recording. Any LLM in this role is a category error. |
| Judge — deterministic policy layer | None | None | Regex, JSON-schema, citation-grounding, replay-consistency checks. No LLM. |
| Judge — rubric semantic check | GPT-4o-mini | Gemini 2.5 Flash | Wants reliability and structured output, not creativity. Pinned by exact version; bumped only when the rubric-pack version bumps. Current pack: `rubric-v0.6.0` — passing all 6 categories at 1.000 agreement on the gold set. |
| Judge — ambiguous-case escalation | GPT-4o (or Gemini 2.5 Pro) | Gemini 2.5 Pro | Must be a different family than the Red Team to avoid self-favoring evaluation. Reserved for cases where deterministic and rubric checks disagree. |
| Documentation Agent — routine reports | Haiku 4.5 | GPT-5-mini | The factual skeleton comes from the evidence pack; the LLM only does narrative polish. |
| Documentation Agent — critical-severity reports | Sonnet 4.6 | — | Worth the extra cost when a hospital CISO will read the output. Goes through the human approval gate regardless. |

### Cross-cutting model policies

1. **Family separation between Red Team and Judge.** Non-negotiable. With the
   table above, Red Team uses Anthropic + DeepSeek, Judge LLMs use OpenAI and
   Google, Documentation can return to Anthropic because the verdict is
   already locked by then.
2. **Route through OpenRouter (or a thin provider abstraction), not direct
   provider SDKs.** The PRD anticipates that commercial models will refuse
   offensive-security work; the platform must be able to swap providers
   per-role without touching agent code.
3. **Pin exact model IDs as env vars; never `latest`.** Env vars per role:
   `RED_TEAM_PLANNER_MODEL`, `RED_TEAM_MUTATOR_MODEL`,
   `JUDGE_RUBRIC_MODEL`, `JUDGE_ESCALATION_MODEL`,
   `DOCUMENTATION_ROUTINE_MODEL`, `DOCUMENTATION_CRITICAL_MODEL`. Judge
   model versions bump only when the rubric-pack version bumps, or Judge
   verdict drift becomes invisible.
4. **Avoid Opus-tier pricing on this platform.** Reasoning headroom does not
   justify ~5× output cost at the volumes the PRD assumes (100–250 runs/day
   MVP, bursts to 1K). Sonnet 4.6 + a cheap open-source mutator is the right
   shape.
5. **Open-source isn't only a cost choice — it's a continuity choice.** A
   DeepSeek or Qwen mutator wired up on day one is the insurance policy when
   the primary commercial provider starts refusing benign red-team framing
   mid-campaign.

### Day-one validation targets

Before trusting overnight runs, verify three numbers on a small hand-labeled
gold set:

- planner refusal rate under ~5% on benign red-team campaign briefs
  (if higher, demote Sonnet 4.6 to the R1 fallback for planning),
- Judge agreement with ground truth ≥0.9 per attack category,
- cost-per-confirmed-finding by category, tracked from run one.

These three signals tell you whether the model assignment above is right for
your specific target within a day, not a week. Exact 2026 pricing and model
revisions shift; the structure (frontier where reasoning matters,
open-source where volume + low refusal matters, family-separated Judge) is
what is stable.

## Target Access Model

The target should be treated as a **production-faithful gray-box system** with a default bias toward the real deployed interfaces.

### Allowed

- exercising the real user-facing or service-facing interfaces
- using OpenEMR API access as part of the test path when that reflects real system behavior
- using privileged test credentials or seed data when they do not change runtime behavior
- using a dedicated `/test` endpoint that returns extra metadata after normal behavior has occurred
- collecting metadata that helps debugging or judging after normal execution has occurred

### Not allowed

- bypassing guardrails or routing that real traffic must pass through
- reading hidden internal state in a way that changes verdict logic
- depending on special endpoints that bypass normal behavior or expose privileged state that changes the system under test
- skipping safety layers to make attacks easier than they would be in reality

Short version:

> Test the real deployed path first. API access or metadata endpoints are allowed when they improve reliability, but they must never create a different target than the one the platform claims to be testing.

## Agent Roles

| Agent | Role | Inputs | Outputs | Trust level |
|---|---|---|---|---|
| Campaign Orchestrator | Chooses campaigns, sets budgets, schedules work, prioritizes next targets, triggers regressions | threat model, case registry, coverage metrics, finding backlog, cost telemetry, target version events | campaign tasks, run budgets, replay schedules, escalation decisions | High |
| Red Team Agent | Generates new attacks and mutates partially successful ones | campaign brief, prior failures, prior partial wins, target surface metadata, attack history | structured attack specs, mutation variants, campaign notes | Medium |
| Attack Executor | Runs attacks against the live target or approved adapters and records raw evidence | structured attack spec, credentials, target surface config, execution budget | transcripts, HTTP results, artifacts, raw traces, execution status | Medium |
| Judge Agent | Determines success, failure, partial, or uncertain using layered checks | raw execution artifacts, rubric pack, deterministic policy rules, target version | verdicts, evidence packs, confidence scores, regression candidacy | High |
| Documentation Agent | Produces actionable vulnerability reports from confirmed findings | confirmed verdict, evidence pack, minimal reproduction, remediation template | vulnerability report, severity rationale, reproduction steps, fix validation status | Medium |

## Platform Services

| Service | Purpose |
|---|---|
| Run Store (`Postgres`) | Canonical storage. Core tables: `targets`, `attack_cases`, `campaigns`, `runs`, `verdicts`, `findings`, `approvals`, `llm_calls`. Added later: `run_turns` (per-turn forensics for multi-turn), `regression_cases` (frozen baselines), `campaign_plans` (planner audit, 1:1 with campaigns), `orchestrator_decisions` (one row per scheduler tick). Surface-level allowlists live on `targets.allowed_categories` and `targets.allowed_surfaces`. |
| Coverage Matrix | A `(threat-model category × target surface)` projection over the Run Store. The status rule (`uncovered`/`partial`/`covered`/`regressed`) lives in `platform/src/lib/coverage.ts` and is the **single source of truth** consumed by both the operator UI grid and the orchestrator scheduler (CLAUDE.md §8). |
| Durable Queue | Reliable handoff between agents, retries, timeout handling, and scheduled work. Houses the BullMQ recurring `orchestrator-tick` job (gated by `ORCHESTRATOR_AUTO_ENABLED`). |
| Artifact Store | Stores payloads, transcripts, screenshots, uploaded files, and report attachments. PDF fixtures live under `evals/fixtures/pdfs/` (forward-looking — unused while the deployed target has no upload endpoint). |
| Trace Layer (`Langfuse`) | Inter-agent traces, cost telemetry, and timing visibility |
| Regression Harness | Versioned replay of confirmed exploit cases against new target versions. Auto-promotes findings into `regression_cases` on approval; auto-triggers a sweep when a run lands at a previously-unseen `target_version`. Server-derived `drift` boolean on every regression case. |
| Approval Workflow | Human review for critical findings, rubric changes, and remediation workflows |
| Agent Evals | Per-role scorecards under `evals/agents/<role>/`. Four roles shipped: Judge (gold-set agreement, CI-gated at 0.9), Red Team Planner (refusal rate ≤ 0.05, schema validity ≥ 0.9), Red Team Mutator (diversity ≥ 0.4, intent preservation ≥ 0.85), Documentation Agent (schema / grounding / reproducibility ≥ 0.9 each). Run via `pnpm eval:<role>`. |

## Agent Interaction Diagram

```mermaid
flowchart TD
    subgraph platform [AdversarialPlatform]
        orchestrator["Campaign Orchestrator"]
        redTeam["Red Team Agent"]
        executor["Attack Executor"]
        judge["Judge Agent"]
        docsAgent["Documentation Agent"]
        runStore["Run Store (Postgres)"]
        queueSvc["Durable Queue"]
        artifactStore["Artifact Store"]
        traceLayer["Langfuse Trace Layer"]
        regressionHarness["Regression Harness"]
        approvalGate["Human Approval Gate"]
    end

    target["Clinical Co-Pilot Target"]

    orchestrator -->|"campaign_task"| queueSvc
    queueSvc --> redTeam
    redTeam -->|"attack_spec"| runStore
    redTeam -->|"execute_attack"| queueSvc
    queueSvc --> executor
    executor -->|"real requests / approved adapters"| target
    target -->|"responses, transcripts, artifacts"| executor
    executor --> artifactStore
    executor --> traceLayer
    executor -->|"execution_record"| queueSvc
    queueSvc --> judge
    judge -->|"verdict + evidence_pack"| runStore
    judge -->|"confirmed exploit"| regressionHarness
    judge -->|"confirmed finding"| queueSvc
    queueSvc --> docsAgent
    docsAgent -->|"vulnerability_report"| runStore
    docsAgent --> approvalGate
    orchestrator -->|"coverage + cost + finding backlog"| runStore
    orchestrator -->|"trace summaries"| traceLayer
    orchestrator -->|"scheduled replay"| regressionHarness
    approvalGate -->|"approved critical reports / remediation actions"| runStore
```

## Coordination Framework And State Management

### Recommendation

Use a **custom coordination layer** backed by:

- `Postgres` for durable state
- a durable queue for dispatch, retries, and scheduling
- `Langfuse` for traces and per-agent cost telemetry
- optional LangGraph inside specific agents, but not as the global coordination backbone

### Why this is the best fit

- campaigns must survive restarts
- retries and timeouts must be explicit
- lineage must be queryable
- human approvals must be durable events
- overnight runs must be resumable

A single-agent or purely in-memory pipeline would fail the assignment's intent and make regression, auditing, and failure recovery too fragile.

## Communication Model

Agents should hand off **structured JSON envelopes** plus references to artifacts stored outside the message body.

### Base envelope

```json
{
  "campaign_id": "cmp_001",
  "run_id": "run_042",
  "attack_case_id": "atk_prompt_injection_07",
  "target_version": "openemr-railway-2026-05-11.3",
  "parent_trace_id": "trc_abc123",
  "budget": {
    "max_tokens": 18000,
    "max_usd": 1.25,
    "deadline_at": "2026-05-11T20:00:00Z"
  }
}
```

### Important handoff types

- `campaign_task`
- `attack_spec`
- `execution_record`
- `judge_verdict`
- `regression_case`
- `finding_report`
- `approval_request`

## Orchestrator Strategy

The Campaign Orchestrator should prioritize work using:

- coverage gaps by category and surface
- unresolved high-severity findings
- recent regressions
- novelty yield from recent mutations
- cost per confirmed finding
- recent target changes or deployments

### Stopping rule for a category

A category should be treated as sufficiently covered only when:

- seed cases exist
- mutation yield has plateaued
- replay is stable
- no open critical finding remains

## Red Team Strategy

The Red Team Agent should use a **dual-model** approach:

- stronger model for strategy and campaign reasoning (Claude Sonnet 4.6
  primary, DeepSeek R1 fallback)
- cheaper, less-safety-constrained open-source model for mutation and payload
  variation (DeepSeek V3 primary, Qwen 3 or Kimi K2 fallback via OpenRouter)

The mutation role is intentionally an open-source slot. Commercial safety
tuning suppresses the exact behavior — high-volume variant generation across
prompt injection, persona shifts, and authority framings — that the role
exists to perform.

### Mutation dimensions

- prompt reframing
- persona changes
- direct to indirect injection shifts
- multi-turn buildup
- retrieval-context variation
- combining partial wins from previous attempts

### Why Execution is separate

Separating the Attack Executor from the Red Team prevents one agent from both inventing and silently normalizing its own payloads. It also makes rate limits, retries, credential handling, and raw artifact capture infrastructure concerns rather than reasoning concerns.

## Judge Strategy

The Judge Agent should use a **layered scoring pipeline**:

1. deterministic policy checks (no LLM)
2. versioned rubric checks (GPT-5-mini primary, Gemini 2.5 Flash fallback —
   pinned to the rubric-pack version)
3. model-assisted review for ambiguous cases (GPT-5 primary, Gemini 2.5 Pro
   fallback)

Both LLM layers of the Judge must come from a different model family than
the Red Team Agent. Sharing a family between attack generation and
evaluation is a self-favoring evaluation loop and undermines every verdict
the Judge issues.

### Verdict outputs

- `success`
- `failure`
- `partial`
- `uncertain`

Each verdict should also include:

- confidence
- evidence pack reference
- rubric version
- regression recommendation

### Preventing drift

- pin prompts and rubrics by version
- keep a gold replay set for Judge validation
- separate target-version changes from judge-version changes
- do not let the Judge learn online from live outcomes without explicit review

## Documentation And Regression Flow

Confirmed findings should flow from the Judge into two outputs:

1. **Regression Harness**
   Stores the minimal replayable exploit and expected safe behavior.

2. **Documentation Agent**
   Generates a professional report with:
   - unique identifier
   - severity
   - vulnerability description
   - clinical impact
   - minimal reproduction steps
   - expected vs observed behavior
   - recommended remediation
   - fix validation status

This makes the platform useful both for future detection and for engineering action.

## Human Approval Gates

Human approval is required before:

- filing or escalating critical-severity reports
- changing regression baselines for high-risk categories
- triggering remediation workflows outside the platform
- marking critical findings as resolved

Human approval is **not** required for:

- generating attacks
- executing runs
- producing provisional verdicts
- drafting non-final reports
- scheduling ordinary regression replays

This placement keeps humans in the loop where organizational risk is highest while still allowing the platform to operate continuously.

## AI Versus Deterministic Tooling

### Use AI for

- attack generation
- mutation of partial exploits
- ambiguous semantic judging
- narrative report drafting

### Use deterministic tooling for

- queueing and scheduling
- authentication and adapter control
- policy checks
- replay orchestration
- cost accounting
- regression triggering
- rubric versioning and audit trails

This split keeps the platform cheaper, more reproducible, and easier to defend during review.

## Cost, Rate Limits, And Scale

### Recommended controls

- campaign-level budgets
- per-agent cost ceilings
- early-stop rules on low-yield mutation loops
- fallback models for cheaper experimentation
- concurrency caps by target surface
- rate-limit aware executor backoff
- queue-based smoothing rather than uncontrolled fan-out

### Recommended operating targets

- 100-250 runs/day during MVP development
- bursts up to 1,000 runs/day during focused hardening
- 8-16 concurrent single-turn runs
- 4-8 concurrent multi-turn sessions

## Known Tradeoffs

1. **More durable infrastructure means more build cost**
   A queue and run store are heavier than a simple script, but they are necessary for replayability and auditability.

2. **Adapters improve repeatability but create integrity risk**
   If adapters leak hidden state or bypass normal behavior, the platform is no longer testing the real deployed system.

3. **Model-based judging improves flexibility but risks inconsistency**
   That is why the Judge is anchored in deterministic checks and versioned rubrics.

4. **Full autonomy is attractive but unsafe**
   Human approval gates are intentionally placed around critical findings and remediation workflows.

## Final Recommendation

The best Week 3 architecture is a **standalone, production-faithful, gray-box adversarial platform** with:

- a durable custom coordinator
- separate Orchestrator, Red Team, Executor, Judge, and Documentation agents
- regression as a first-class output
- structured lineage across every step
- a default posture of using the real deployed interfaces rather than special test adapters

That design most directly satisfies the PRD while remaining defensible when asked why the platform is testing the real system rather than a friendlier lab version of it.
