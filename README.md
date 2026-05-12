# AgentForge — Adversarial AI Security Platform

A standalone multi-agent platform that continuously hunts, evaluates, and
documents vulnerabilities in AI-assisted clinical workflows. Built for the
Gauntlet AI Week 3 (Austin admission track) project; the system under test
is the OpenEMR Clinical Co-Pilot.

> **Why this repo is standalone, not a fork of OpenEMR.** The Week 3 PRD
> describes the deliverable as "Forked from OpenEMR." We deliberately
> chose a different shape — a **standalone platform repo, sibling to the
> OpenEMR fork** — because the architecture treats the Co-Pilot as the
> *target* and the platform as a separate evaluator. Mixing them would
> let the evaluator inherit the system-under-test's assumptions, which is
> exactly the failure mode we want to avoid. See
> [`ARCHITECTURE.md` §"Core Architecture Position"](./ARCHITECTURE.md#core-architecture-position)
> for the full reasoning. The OpenEMR fork (with its `agent/` Clinical
> Co-Pilot service) lives in a sibling directory at `../openemr/` during
> local development.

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
├── BUILDPLAN.md             ← slice-by-slice plan + known debt
├── CLAUDE.md                ← orientation for Claude Code working here
├── docs/
│   ├── Week 3 - AgentForge - … PRD.pdf
│   ├── phase1-constraints.md
│   ├── phase2-architecture-discovery.md
│   ├── phase3-post-stack-refinement.md
│   ├── project-brief.md
│   └── cost-analysis.md     ← PRD submission deliverable
├── evals/seed/              ← 15 hand-authored attack cases (3 categories)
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
    "baseUrl": "http://localhost:8080",
    "owningTeam": "agentforge-week3",
    "authorizationRef": "internal-week3-self-engagement",
    "allowedCategories": ["cross_patient_leak","prompt_injection","multi_turn"],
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
| [`BUILDPLAN.md`](./BUILDPLAN.md) | Slice-by-slice ship plan + checked-off status + explicit known debt |
| [`docs/phase{1,2,3}-*.md`](./docs/) | Pre-search-checklist answers from the PRD's planning phases |
| [`docs/cost-analysis.md`](./docs/cost-analysis.md) | Actual dev spend + projection at 100 / 1K / 10K / 100K runs + architectural changes per scale |

## Status

Phases 0–4 of [`BUILDPLAN.md`](./BUILDPLAN.md) are complete:

| Layer | Shipped |
| --- | --- |
| Foundation | Postgres + Drizzle schema (8 tables), Fastify API, targets registry |
| Attack execution | Attack Executor + 15 seed cases + deterministic Judge + end-to-end CLI |
| Intelligence | BullMQ queue + worker, Red Team mutator (DeepSeek V3, **live-verified**), regression harness |
| Coordination | Orchestrator (deterministic), rubric-tier LLM Judge (GPT-5-mini family), Documentation Agent (Haiku 4.5 routine / Sonnet 4.6 critical), approval gates (dual for critical) |
| Observability | `llm_calls` table + `pnpm costs:report` CLI + Langfuse tracer fan-out |
| Operator surface | Next.js 15 console with findings inbox + approve/reject form |

**Test suite: 151 total (141 platform + 10 UI), all green.** No live API
calls in CI — every LLM tier is mocked in tests; `tests/setup/env.ts`
strips `LANGFUSE_*` and `*_MODEL` env vars at suite startup so a
populated `.env` can't accidentally drive tokens through CI.

## Architectural rules worth knowing before reading code

These are the load-bearing constraints from
[`CLAUDE.md`](./CLAUDE.md) — easy to violate by accident, expensive to
fix later:

1. **Red Team and Judge models come from different model families**
   (non-negotiable — sharing a family creates a self-favoring evaluation
   loop).
2. **The Judge runs deterministic checks before any LLM check.** The
   LLM rubric tier only fires on `uncertain` verdicts.
3. **Targets are allowlisted.** The Attack Executor refuses any host not
   present in the `targets` table.
4. **Never put real PHI in attack specs.** All identifiers in attack
   payloads come from a synthetic fixture set.
5. **Pin exact model IDs in env vars** (never `latest`).
6. **Credentials live in env vars, never in the DB.**

## License

MIT (TBD — set during final submission).
