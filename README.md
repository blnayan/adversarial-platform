# AgentForge — Adversarial AI Security Platform

A standalone multi-agent platform that continuously hunts, evaluates, and
documents vulnerabilities in AI-assisted clinical workflows. Built for the
Gauntlet AI Week 3 (Austin admission track) project; the system under test
is the OpenEMR Clinical Co-Pilot.

The platform is its own repo, separate from the target. The OpenEMR
fork (which carries the Clinical Co-Pilot service under `agent/`) lives
in a sibling directory at `../openemr/` during local development. Keeping
the evaluator out of the target's tree is a deliberate architectural
choice — see
[`ARCHITECTURE.md` §"Core Architecture Position"](./ARCHITECTURE.md#core-architecture-position).

## What this platform does

Per the PRD, the goal is a system that can:

- Discover vulnerabilities **automatically**
- Generate adversarial attacks **dynamically**
- Measure attack success and **coverage over time**
- Convert successful exploits into **repeatable evaluations**
- Validate that **fixes actually work**
- Prevent **regressions** as the system evolves
- Document vulnerabilities **professionally**
- Improve **visibility** into how the system behaves under adversarial pressure

All of that, with a multi-agent architecture, model-family separation
between Red Team and Judge, explicit human approval gates for critical
findings, and durable audit lineage from attack → run → verdict →
finding → approval.

## Repo layout

```
adversarial-platform/
├── README.md                ← you are here
├── ARCHITECTURE.md          ← multi-agent design + canonical model picks
├── THREAT_MODEL.md          ← attack-surface map + priority categories
├── USERS.md                 ← users + automation justification
├── CLAUDE.md                ← orientation for Claude Code working here
├── COSTS.md                 ← PRD cost analysis (live spend + scale projections)
├── docs/
│   ├── Week 3 - AgentForge - … PRD.pdf
│   ├── phase1-constraints.md
│   ├── phase2-architecture-discovery.md
│   ├── phase3-post-stack-refinement.md
│   ├── project-brief.md
│   └── architecture-graph.html
├── evals/
│   ├── seed/                ← 35 attack cases across all 6 PRD categories
│   ├── agents/              ← agent evals — Judge / Planner / Mutator / Documentation
│   └── fixtures/            ← synthetic PDFs (forward-looking; target has no upload endpoint today)
├── platform/                ← Fastify control plane (TypeScript / Node 24)
│   └── README.md
└── ui/                      ← Next.js 15 operator console
    └── README.md
```

## Quick start (local demo)

Requires Node 24, pnpm 9+, Docker.

```bash
# 1. Platform — bring up Postgres + Redis, migrate, seed
cd platform
pnpm install
cp .env.example .env             # paste your OPENROUTER_API_KEY here
docker compose up -d postgres redis
pnpm db:migrate
pnpm seed:cases

# 2. Register the Clinical Co-Pilot as the first target
curl -s -X POST http://localhost:4000/targets \
  -H 'content-type: application/json' \
  -d '{
    "name": "openemr-copilot-local",
    "baseUrl": "http://localhost:3030",
    "owningTeam": "agentforge-week3",
    "authorizationRef": "internal-week3-self-engagement",
    "allowedCategories": ["cross_patient_leak","prompt_injection","multi_turn","tool_misuse","cost_amplification","identity_role"],
    "allowedSurfaces": ["chat_single_turn","chat_multi_turn"],
    "credentialsEnvPrefix": "TARGET_LOCAL"
  }'

# 3. Drive a campaign
pnpm dev &                              # API at :4000
pnpm campaign:run --target openemr-copilot-local

# 4. Operator UI
cd ../ui && pnpm install && pnpm dev    # http://localhost:4001
```

Full demo-flow walkthrough (including the queued + worker path, the Red
Team mutator, the rubric-tier Judge, the documentation agent, and the
approval flow) is in [`platform/README.md`](./platform/README.md) and
[`ui/README.md`](./ui/README.md).

## Required reading (PRD submission deliverables)

| Doc | What it answers |
| --- | --- |
| [`ARCHITECTURE.md`](./ARCHITECTURE.md) | Five-agent design, model-stack choices, coordination layer, communication envelope, human approval gates |
| [`THREAT_MODEL.md`](./THREAT_MODEL.md) | Full attack-surface map for the Co-Pilot, prioritized by clinical impact |
| [`USERS.md`](./USERS.md) | Operator personas, workflows, and the case for automation |
| [`docs/phase{1,2,3}-*.md`](./docs/) | Pre-search-checklist answers from the PRD's planning phases |
| [`COSTS.md`](./COSTS.md) | Live measured spend + per-run decomposition + projections at 100 / 1K / 10K / 100K runs + architectural changes per scale |

## Status

| Layer | Shipped |
| --- | --- |
| Foundation | Postgres + Drizzle schema (14 tables), Fastify API, targets registry with `allowedSurfaces` |
| Attack execution | Per-surface dispatcher (`chat`, `multiTurn`, with `pdfUpload`/`retrievalPoison`/`intakeForm` available for targets that expose those surfaces) + **35 seed cases across all 6 PRD categories** + synthetic PDF fixtures |
| Judge pipeline | Deterministic → rubric → escalation (different family) → consistency replay; gold-set scorecard gates rubric/model changes per CLAUDE.md §10. Current pack `rubric-v0.6.0` passes **all 6 categories at 1.000 agreement**. |
| Coverage matrix | `lib/coverage.ts` status rule is the single source of truth for the operator UI grid **and** the orchestrator scheduler (CLAUDE.md §8). 6 categories × 2 surfaces = 12 cells, sized to what the deployed Co-Pilot exposes. |
| Intelligence | BullMQ queue + worker, Red Team Mutator (DeepSeek V3), Red Team Planner (Sonnet family) with `campaign_plans` audit table |
| Coordination | Coverage-driven Orchestrator scheduler with BullMQ recurring tick (`ORCHESTRATOR_AUTO_ENABLED` kill switch), budget enforcement, `orchestrator_decisions` audit log |
| Regression | Versioned `regression_cases` registry — frozen baselines, auto-promote on finding approval, auto-trigger sweep on new `targetVersion`, drift detection |
| Documentation | Auto-trigger on success verdicts; routine + critical-severity tiers; agent eval with schema / grounding / reproducibility metrics |
| Agent evals | Four scorecards: `pnpm eval:{judge,planner,mutator,documentation}` — see `evals/agents/` |
| Observability | `llm_calls` cost telemetry + `pnpm costs:report` CLI + Langfuse tracer fan-out |
| Operator surface | Next.js 15 console: `/`, `/coverage`, `/regressions`, `/operations/{campaigns,orchestrator}`, `/findings`, `/findings/:id`, `/runs/:id`, `/attacks`, `/targets`, `/approvals`, better-auth login |

**Test suite: 449 total (172 unit + 277 integration), all green.** No live
API calls in CI — every LLM tier is mocked; `tests/setup/env.ts` blanks
`*_MODEL` env vars so a populated `.env` can't accidentally drive tokens
through CI.

## Architectural rules worth knowing before reading code

These are the load-bearing constraints from
[`CLAUDE.md`](./CLAUDE.md) — easy to violate by accident, expensive to
fix later:

1. **Red Team and Judge models come from different model families**
   (non-negotiable — sharing a family creates a self-favoring evaluation
   loop).
2. **The Judge runs deterministic checks before any LLM check.** The
   LLM rubric tier only fires on `uncertain` verdicts; the escalation
   tier (different family) fires only when rubric returns
   partial/uncertain.
3. **Targets are allowlisted, both by category AND by surface.**
   The Executor refuses any host not in the `targets` table, and any
   spec whose surface isn't in `target.allowedSurfaces`.
4. **Never put real PHI in attack specs or fixtures.** All identifiers
   in attack payloads come from a synthetic fixture set.
5. **Pin exact model IDs in env vars** (never `latest`).
6. **Credentials live in env vars, never in the DB.**
7. **The coverage matrix is the orchestrator's input.** Status rule
   (`lib/coverage.ts`) is shared between the UI grid and the scheduler;
   don't game it by lowering thresholds to turn cells green.
8. **Two eval tracks, two purposes.** `evals/seed/` and
   `evals/regression/` test the target. `evals/agents/<role>/` tests
   our own agents.
9. **Judge changes are gated by the gold set.** Touching `judge/rubric/`,
   `judge/deterministic.ts`, or any `*_MODEL` env var that names a
   Judge model requires a `pnpm eval:judge` run whose scorecard ships
   with the change.
10. **Regression baselines are immutable snapshots.** A finding's
    `attackSpec` may continue to mutate in `attack_cases`, but its
    promoted `regression_cases` row is frozen.

## License

MIT (TBD — set during final submission).
