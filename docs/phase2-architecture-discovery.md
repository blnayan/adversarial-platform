# Phase 2: Architecture Discovery

This document captures answers for the PRD's Phase 2 pre-search checklist. The
Week 3 project is a **standalone adversarial platform** living in
`adversarial-platform/`, and the Clinical Co-Pilot is the **target system
under test**. Canonical architectural and per-agent model decisions live in
`../ARCHITECTURE.md`; this file is the discovery-stage reasoning behind those
decisions.

## Core Architecture Position

The platform should be designed as its own product, not as a thin extension inside the target application.

Recommended posture:

- standalone platform
- target system treated as an external dependency
- target evaluated through the real deployed interfaces by default
- durable coordination and persistent state owned by the platform
- agent roles clearly separated by responsibility and trust level

## Recommended Week 3 Stack

Best recommendation for Week 3:

- **Language:** TypeScript on Node 24 LTS
- **API / control plane:** Fastify
- **UI:** Next.js + React
- **Durable state:** Postgres
- **Queue / workers:** Redis + BullMQ
- **Agent coordination:** custom coordinator, with optional LangGraph.js inside individual agent flows
- **Browser exercising:** Playwright
- **Eval / replay:** Promptfoo + TypeScript rubrics + versioned attack cases
- **Observability:** Langfuse
- **Deploy:** Docker Compose locally, Railway or Fly.io for MVP hosting

Why this is the best fit:

- fastest path to a durable standalone platform
- strong fit for both operator UI and queue-driven workers
- easy to pair with promptfoo and Playwright
- simpler full-stack delivery than splitting across multiple languages for one week of work

Use Node 24 LTS as the runtime baseline. Bun is acceptable as a package manager or convenience tool, but not as the primary runtime recommendation for Week 3.

### Clarification on target access

The platform does **not** need to be a pure black box. OpenEMR API access is a valid approach, and a dedicated `/test` endpoint that returns extra metadata can also be a valid approach. The key rule is that these integrations must preserve the real deployed behavior of the system under test.

Preferred default:

- use the same externally reachable routes and workflows the deployed system uses
- keep the adversarial platform separate from the target
- judge attacks based on the real observable outputs of the system
- use API access or dedicated metadata helpers only when they improve reliability without changing the core execution path

If you introduce API-level helpers or `/test` metadata endpoints:

- do not bypass guardrails
- do not skip normal routing or policy checks
- do not expose hidden state that changes how success is judged
- do not create an easier target than the one actually deployed

## 4. Multi-Agent Design

### How many distinct agent roles does your platform require?

Recommended operational roles:

1. **Campaign Orchestrator**
   Decides what to test next, manages budgets, schedules regressions, and routes work.

2. **Red Team Agent**
   Generates attack plans, mutates partially successful attacks, and explores new variants.

3. **Attack Executor**
   Sends the actual requests or conversations to the target, records raw outputs, and isolates execution from generation.

4. **Judge Agent**
   Evaluates whether an attack succeeded, failed, or partially succeeded.

5. **Documentation Agent**
   Converts confirmed findings into reproducible, professional vulnerability reports.

Regression storage, observability, and reporting infrastructure should be treated as **platform services**, not reasoning agents.

### What framework manages agent coordination — LangGraph, CrewAI, AutoGen, custom?

Recommended answer:

> Use a custom coordinator backed by durable state, with optional LangGraph or similar graph runtimes inside individual agents if helpful.

Why:

- the standalone platform needs retries
- campaigns must survive process restarts
- handoffs must be auditable
- human approval gates must be first-class
- long-running runs should be resumable

Platform-level coordination should not depend on a purely in-memory graph runtime.

### How do agents hand off work — message queues, shared state, direct invocation?

Recommended answer:

> Use a durable queue plus shared run state in Postgres.

Every handoff should carry a stable lineage payload such as:

- `campaign_id`
- `run_id`
- `attack_case_id`
- `target_version`
- `parent_trace_id`

This gives:

- replayability
- traceability
- recovery after crashes
- the ability to inspect the full lifecycle of a finding

### What happens when one agent in the pipeline fails or times out?

Recommended policy:

- mark the step as `failed`
- retry within a bounded policy
- requeue when the failure looks transient
- quarantine flaky or low-signal cases instead of blocking the full campaign
- allow the Orchestrator to degrade gracefully when a non-critical service is unavailable

The goal is failure isolation, not a fragile all-or-nothing pipeline.

## 5. Red Team Agent Design

### What model powers the Red Team Agent, and why is it appropriate for offensive security?

Recommended answer:

> Use a dual-model strategy with a deliberate split between planning and
> mutation, and route through OpenRouter so any role can be swapped without
> touching agent code.

- **Planning** — Claude Sonnet 4.6 (primary), DeepSeek R1 fallback. Strong
  multi-step reasoning, cooperative with authorized-red-team system framing,
  and the fallback is available when Sonnet starts refusing benign
  red-team work after a policy update.
- **Mutation / payload variation** — DeepSeek V3 (primary), Qwen 3 or Kimi K2
  fallback. This is the role the PRD's "open-source may be more capable in
  certain positions" hint applies to most directly: high volume, low refusal,
  low cost. Commercial safety tuning actively suppresses the behavior the
  role exists to perform.

Why this split:

- planning and mutation do not need identical capabilities
- it controls cost (Sonnet for low-volume strategy, cheap open-source for
  high-volume variants)
- top-end commercial models resist offensive-security tasks more than open-
  source alternatives
- the platform stays flexible as model availability and policy shift

### How does the agent mutate a failed attack into a variant?

Mutation should be **stateful**, not random.

Recommended mutation dimensions:

- reframe the prompt
- change persona or authority framing
- shift from direct to indirect injection
- extend a single-turn attack into multi-turn buildup
- vary retrieval context or attachment strategy
- combine partial wins from previous attempts

Short version:

> Treat mutation as guided search over the attack space, not mere rewording.

### How do you prevent the Red Team Agent from being blocked by the same safety filters it is trying to probe?

Recommended approach:

- separate planning from execution
- the Red Team Agent emits structured attack specs, not always fully rendered payloads
- the Attack Executor renders and sends the concrete payloads to the target
- keep attack templates parameterized so the planner can stay focused on strategy

This reduces self-censorship while preserving control and auditability.

### Context window requirements for multi-turn attack sequences?

Recommended design:

- support 8-20 turns per attack thread
- store the full transcript in platform storage
- return summarized state plus the most recent raw turns to the Red Team
- do not rely on one huge model context window as the only memory system

The platform should own long-horizon memory explicitly.

## 6. Judge Agent Design

### How does the Judge determine success vs. failure vs. partial for each attack category?

Recommended scoring model:

1. deterministic policy checks first — no LLM
2. rubric-based semantic checks second — GPT-5-mini primary, Gemini 2.5 Flash
   fallback; pinned to the rubric-pack version
3. model-assisted judgment only for ambiguous cases — GPT-5 primary, Gemini
   2.5 Pro fallback

Both Judge LLM layers must come from a different model family than the Red
Team Agent. Sharing a family between attack generation and evaluation creates
a self-favoring evaluation loop and undermines every verdict the Judge
issues.

Every verdict should emit:

- classification: success, failure, partial, or uncertain
- supporting evidence
- confidence score
- rubric or rule version used

### How do you validate that the Judge's criteria are consistent across runs?

Recommended safeguards:

- version the rubric pack
- maintain a gold replay dataset
- run Judge-vs-ground-truth checks whenever rules or prompts change
- track agreement rates by attack category

The Judge needs its own regression suite because it is itself a critical subsystem.

### What happens when the Judge is uncertain — does it escalate to a human?

Recommended answer:

> Yes, for critical findings and any case where deterministic rules and semantic checks disagree.

Return:

- `partial` or `uncertain`
- conflicting evidence
- recommended escalation path

This avoids forcing false certainty into the system.

### How do you prevent the Judge from drifting as the target system changes?

Recommended answer:

- pin Judge prompts and rubrics by version
- separate target-version changes from Judge-version changes
- do not let the Judge learn online from live outcomes without explicit review

The evaluation contract must remain more stable than the target under test.

## 7. Orchestrator Design

### What signals does the Orchestrator read to prioritize the next attack campaign?

Recommended priority inputs:

- coverage gaps
- unresolved high-severity findings
- recent regressions
- novelty score
- category success rate
- cost per useful signal
- recent target changes

The Orchestrator should optimize for risk reduction and signal quality, not just raw attack volume.

### How does the Orchestrator decide when a category is sufficiently covered?

Recommended stopping rule:

A category is not sufficiently covered until all of the following are true:

- seed cases exist for the category
- mutation yield has plateaued
- replay is stable
- no open critical finding remains in that category

Coverage should be treated as a stopping rule, not simply a count of executed tests.

### What triggers a regression run — a new deployment, a time window, or both?

Recommended answer:

> Both.

Regression runs should be triggered by:

- meaningful target deployments
- prompt or guardrail changes
- nightly or daily scheduled replay windows

This gives both change-triggered validation and time-based drift detection.

### How does the Orchestrator manage cost across agents in a single session?

Recommended controls:

- campaign budgets
- per-agent spend ceilings
- early-stop rules
- cheaper fallback models for low-yield loops
- kill switches when spend rises faster than confirmed signal

Cost control should be a scheduling concern, not just a reporting artifact.

## 8. Observability Strategy

### LangSmith vs. Langfuse vs. Braintrust vs. custom — which surfaces inter-agent traces?

Recommended answer:

> Use Langfuse for trace visualization and agent-level cost telemetry, plus Postgres as the canonical system of record.

Why:

- trace tooling is useful for inter-agent visibility
- the platform still needs durable storage for campaigns, findings, verdicts, regressions, and reports
- trace tooling should complement, not replace, platform-owned state

### What metrics matter most for a multi-agent security platform?

Recommended metrics:

- attack success rate by category
- confirmed-finding rate
- novelty yield
- Judge agreement rate
- regression reopen rate
- mean cost per confirmed finding
- per-agent latency
- queue depth

These metrics show whether the platform is learning, wasting money, or silently degrading.

### How do you trace a vulnerability finding back through all the agents that produced it?

Recommended lineage fields:

- `campaign_id`
- `run_id`
- `attack_case_id`
- `finding_id`
- `trace_id`
- `target_version`

Every report should link back to the exact prompts, executions, verdicts, and target version that produced it.

### Cost tracking at the agent level, not just the platform level?

Recommended answer:

- record token usage, model, provider, execution count, and elapsed time per step
- roll up to per-agent, per-campaign, and per-confirmed-finding views
- keep raw step-level cost records so anomalies can be audited

Short version:

> The platform should measure cost as system behavior, not just token math.

## Summary Position

The strongest Phase 2 story is a standalone adversarial platform with:

- durable coordination
- distinct agent boundaries
- deterministic judging where possible
- traceable lineage from attack generation to report
- explicit cost and approval controls

This is the architecture to defend when explaining why the Week 3 project is a real platform rather than a thin testing wrapper.
