# AI Cost Analysis

PRD submission deliverable. Covers (1) actual dev spend, (2) per-run cost
decomposition, (3) projected production costs at 100 / 1K / 10K / 100K
runs, and (4) the architectural changes each scale tier forces.

## How spend is measured

Every LLM round-trip writes an `llm_calls` row capturing role, model,
prompt + completion tokens, latency, and cost — see
[`platform/src/services/observability/recordLlmCall.ts`](../platform/src/services/observability/recordLlmCall.ts).
`cost_usd` is computed at insert time against the price snapshot in
[`platform/src/services/observability/pricing.ts`](../platform/src/services/observability/pricing.ts),
so retroactive price changes don't rewrite historical spend.

Run `pnpm costs:report` for the live aggregate. Filter by `--role`,
`--since`, `--until`.

## Actual dev spend

Instrumentation landed in slice 4.2. The mutator (slice 2.1) and the
rubric / documentation tier smoke runs (debt-cleanup) ran live against
OpenRouter before instrumentation existed, so they are NOT counted; their
combined cost was a few cents at most.

From slice 4.2 onward, every live LLM call is logged. Re-run the report
at any time:

```bash
pnpm costs:report
```

## Per-run cost decomposition

A "run" in the table below means one attack-case execution through the
executor + judge pipeline. Not every run triggers every LLM tier:

| Tier | Fires on | Trigger rate (estimate) | Avg prompt tokens | Avg completion tokens |
| --- | --- | --- | --- | --- |
| Executor | every run | 100% | 0 | 0 (no LLM) |
| Deterministic Judge | every run | 100% | 0 | 0 (no LLM) |
| Rubric Judge | runs where deterministic verdict is `uncertain` | ~20% | ~800 | ~200 |
| Red Team mutator | manual `pnpm mutate` invocations (or a future orchestrator-driven loop) | ~20% of runs (one mutator call yields ~5 variant cases) | ~700 | ~1200 |
| Documentation Agent | confirmed `success` verdicts only | ~10% | ~1500 | ~400 (routine), ~700 (critical) |

Using the ARCHITECTURE.md primary models priced in
[`pricing.ts`](../platform/src/services/observability/pricing.ts):

| Tier | Model | $/run (expected value) |
| --- | --- | --- |
| Mutator | `deepseek/deepseek-chat` | ~$0.0003 |
| Rubric Judge | `openai/gpt-4o-mini` (proxy for GPT-5-mini) | ~$0.00005 |
| Documentation — routine | `anthropic/claude-haiku-4.5` | ~$0.00035 |
| Documentation — critical (5% of findings) | `anthropic/claude-sonnet-4.6` | ~$0.0002 |
| **Total / run** | | **~$0.001** |

This is the floor — actual numbers will drift as prompts evolve and as
the Orchestrator (slice 3.0) gets smarter about when to fire each tier.

## Scale projections

| Scale | Runs | Expected LLM spend | Notes |
| --- | --- | --- | --- |
| MVP / development | 100/day | ~$0.10/day | Current architecture handles fine. Nothing changes. |
| Active hardening | 1,000/day | ~$1/day | Worker concurrency tuning becomes relevant. Verify Postgres + Redis containers stay healthy at burst. |
| Continuous evaluation | 10,000/day | ~$10/day | OpenRouter rate limits start mattering. Latency budgets get tight. Critical-severity Sonnet cost grows visibly. |
| Production hardening | 100,000/day | ~$100/day | Token cost is no longer the bottleneck — infrastructure cost (compute, storage, observability) catches up. |

## Architectural changes per scale tier

The PRD is explicit: this is **not** cost-per-token × n. The real cost
profile changes shape at each tier because the bottlenecks shift.

### At 100 runs/day (current MVP)

- Single Fastify process + single BullMQ worker + single Postgres are
  comfortable.
- No caching, no batching needed.
- Cost is dominated by mutator (DeepSeek V3). Judge + documentation tiers
  are noise.
- **Action:** keep going as-is; instrument first, optimize later.

### At 1,000 runs/day

- BullMQ concurrency needs to step up from 4 to ~10. Add per-target
  concurrency caps so a flaky target can't queue-starve the others.
- Postgres needs a real backup story (currently just docker volumes).
- Re-running the same attack case against the same target version is
  wasteful — add a `cached` short-circuit on identical
  `(attack_case_id, target_id, target_version)` runs in the last 24h.
- Rubric-tier hit rate becomes a real cost lever — if >40% of verdicts
  go to rubric, the deterministic layer has gaps; bump
  `deterministic-v0.1.0` to v0.2.0 with category-specific checks.

### At 10,000 runs/day

- OpenRouter per-provider rate limits become real. DeepSeek will throttle
  the mutator first. **Add Qwen 3 / Kimi K2 as a real round-robin
  fallback**, not just a refusal fallback. (Slice 2.1 has the hook;
  formalize the rotation policy.)
- The Documentation Agent's Sonnet 4.6 calls (critical findings) are
  the most expensive per-call. **Cap critical findings per day** in the
  Orchestrator — phase 3 §8 stopping rule should kick in well before
  this scale.
- Storage: `llm_calls`, `runs.request`, and `runs.response` jsonb columns
  grow linearly. **Partition `llm_calls` by month**; archive old `runs`
  artifacts to object storage; keep verdicts + findings hot.
- Latency: at ~7 runs/minute average but bursty, expect p99 to creep
  past the 30s/single-turn target. **Move the executor onto a dedicated
  worker pool** with a queue depth alarm.
- Langfuse traces (slice 4.1, when wired) need a paid tier or
  self-hosted instance.

### At 100,000 runs/day

- LLM cost is **no longer** the dominant operational concern. Compute,
  storage, and oncall cost dominate.
- Postgres needs read replicas for the Orchestrator's coverage queries
  + the operator UI's listings. Writes still go to primary.
- Self-host the open-source mutator (Qwen 3 / Kimi K2 / DeepSeek V3) on
  Groq / Together / a dedicated GPU pool. Per-token cost drops ~3x;
  rate-limit risk disappears.
- Critical-severity reports stay on Sonnet 4.6 (CISO-facing prose
  quality matters); routine reports go to a self-hosted Haiku-class
  model.
- The Judge rubric tier becomes the second-largest cost slice. Cache
  rubric verdicts keyed on `(rubric_pack_version, response_text_hash,
  attack_category)`.
- Operator UI needs paginated views; the current "select all rows"
  endpoints don't survive at this volume.
- Add a billing-style alert: spend rises faster than confirmed-finding
  rate → automatic Orchestrator pause (phase 3 §8 "kill switches when
  spend rises faster than confirmed signal").

## Family-separation rule and cost

CLAUDE.md mandates Red Team and Judge come from different model families.
That rule survives every scale tier — never collapse to one provider
just for cost savings. The reason is correctness, not cost: shared-family
self-favoring evaluation undermines every verdict.

## Recap

- Per-run floor: ~$0.001 with the ARCHITECTURE.md primaries.
- 100K runs/day is ~$100/day in LLM spend before infra — well within a
  single-team operational budget.
- Real scale walls show up in **rate limits, storage, oncall, latency
  budgets, and cache hit rate** — not raw token math.
- Instrumentation already in place via `llm_calls` + `pnpm costs:report`,
  so the operator can verify these projections rather than trust them.
