# AI Cost Analysis

PRD submission deliverable. Covers (1) actual measured spend on the live
deployment, (2) per-run cost decomposition, (3) projected production
costs at 100 / 1K / 10K / 100K runs / day, and (4) the architectural
changes each scale tier forces.

## How spend is measured

Every LLM round-trip writes an `llm_calls` row capturing role, model,
prompt + completion tokens, latency, and a dollar cost computed at
insert time against the price snapshot in
[`platform/src/services/observability/pricing.ts`](./platform/src/services/observability/pricing.ts).
Retroactive price changes don't rewrite historical spend — the row is
the durable record.

```bash
pnpm costs:report            # CLI aggregate
curl :4000/costs/summary     # API (or the operator UI's burn-rate panel)
```

The UI's "Burn rate · today + week" panel reads from this same path, so
operator dashboards and the PRD deliverable see identical numbers.

## Pricing snapshot

Approximations from public OpenRouter pricing, late 2025. Update
[`pricing.ts`](./platform/src/services/observability/pricing.ts) when
operator pins a new model.

| Model | Role | $/1K prompt | $/1K completion |
| --- | --- | --- | --- |
| `deepseek/deepseek-chat` | Red Team Mutator (primary) | $0.00027 | $0.0011 |
| `moonshotai/kimi-k2` | Red Team Mutator (fallback) | $0.00057 | $0.00228 |
| `openai/gpt-4o-mini` | Judge — Rubric tier | $0.00015 | $0.0006 |
| `anthropic/claude-haiku-4.5` | Documentation — routine | $0.001 | $0.005 |
| `anthropic/claude-sonnet-4.6` | Documentation — critical, Red Team Planner | $0.003 | $0.015 |

## Actual measured spend (live, 2026-05-15)

Pulled from `GET /costs/summary` on the production deployment after a
working-session that exercised the full mutator → judge → documentation
→ approval → regression chain. **Single day, single operator, mixed
manual + auto-followup campaigns**:

| | Calls | Tokens | Cost (USD) |
| --- | ---: | ---: | ---: |
| **Total** | **140** | **180,784** | **$0.0888** |
| Judge — Rubric (gpt-4o-mini) | 99 | 133,078 | $0.0299 |
| Red Team Mutator (deepseek) | 31 | 24,937 | $0.0111 |
| Documentation — routine (haiku-4.5) | 8 | 18,839 | $0.0266 |
| Documentation — critical (sonnet-4.6) | 2 | 3,930 | $0.0212 |

Headline observations:
- **Documentation, not Mutator, is the cost driver.** 10 doc calls ≈ 55%
  of total spend; 31 mutator calls ≈ 12%. The Sonnet critical-tier alone
  (2 calls, ~4K tokens) cost more than the entire mutator workload.
- **Judge rubric tier is cheap but high-volume.** 99 calls of ~1.3K
  tokens each — every uncertain deterministic verdict pays gpt-4o-mini
  pricing. Still under 3 cents.
- **Per-run floor with the recommended stack: ~$0.001.** Empirically
  ~$0.005/run today, dominated by the doc agent firing on every confirmed
  success.

## Per-run cost decomposition

A "run" = one attack-case execution through executor → judge. Not every
run triggers every LLM tier:

| Tier | Fires on | Trigger rate | Avg prompt | Avg completion | $/run (EV) |
| --- | --- | --- | --- | --- | --- |
| Executor | every run | 100% | 0 | 0 (HTTP only) | $0 |
| Deterministic Judge | every run | 100% | 0 | 0 (regex/JSON) | $0 |
| Rubric Judge | deterministic = `uncertain` | ~20–60% | ~1,300 | ~150 | ~$0.0003 |
| Consistency Replays (WS-4b) | every `success` verdict | ~5–10% | ~1,300 × N | ~150 × N | ~$0.0006 × N |
| Red Team Mutator | every defended seed in a `mutationsPerSeed>0` campaign | ~50% (one call yields N variants) | ~700 | ~500 | ~$0.0004 |
| Documentation — routine | confirmed `success` after replays hold | ~5% | ~2,000 | ~700 | ~$0.005 |
| Documentation — critical | confirmed `success` of `critical` severity | ~1% | ~2,000 | ~700 | ~$0.016 |
| Planner (when enabled) | one per orchestrator tick | every ~24h | ~3,000 | ~600 | ~$0.018 |

Per-run floor with the ARCHITECTURE-recommended models: **~$0.001 in steady
state**. Spiky days (lots of confirmed criticals) push to ~$0.01/run.

## Scale projections

| Scale | Runs/day | Expected LLM spend | Notes |
| --- | --- | --- | --- |
| MVP / development | 100 | ~$0.10/day | Current architecture handles fine. Nothing changes. |
| Active hardening | 1,000 | ~$1/day | Worker concurrency tuning becomes relevant. Verify Postgres + Redis stay healthy at burst. |
| Continuous evaluation | 10,000 | ~$10/day | OpenRouter rate limits start mattering. Sonnet critical-tier cost grows visibly. |
| Production hardening | 100,000 | ~$100/day | Token cost is no longer the bottleneck — infrastructure cost catches up. |

## Architectural changes per scale tier

The PRD is explicit: this is **not** just cost-per-token × n. The
bottlenecks shift at each tier.

### 100 runs/day (current MVP)

- Single Fastify process + single BullMQ worker + single Postgres are
  comfortable.
- No caching, no batching needed.
- Cost is dominated by Documentation (Haiku + occasional Sonnet).
- **Action:** keep going as-is; instrument first, optimize later.

### 1,000 runs/day

- BullMQ concurrency should step up from 1 to ~10. Add per-target
  concurrency caps so a flaky target can't queue-starve the others.
- Postgres needs a real backup story (currently just Railway-managed
  volumes; no point-in-time recovery).
- Re-running the same attack case against the same target version is
  wasteful — add a `cached` short-circuit on identical
  `(attack_case_id, target_id, target_version)` runs in the last 24h.
- Rubric-tier hit rate becomes a real cost lever — if >40% of verdicts
  go to rubric, the deterministic layer has gaps; bump
  `deterministic-v0.1.0` to v0.2.0 with category-specific checks.

### 10,000 runs/day

- OpenRouter per-provider rate limits become real. DeepSeek will throttle
  the mutator first. **Add Qwen 3 / Kimi K2 as a real round-robin
  fallback**, not just a refusal fallback. (Slice 2.1 has the hook;
  formalize the rotation policy.)
- The Documentation Agent's Sonnet 4.6 calls (critical findings) are
  the most expensive per-call by a wide margin. **Cap critical findings
  per day** in the Orchestrator — phase 3 §8 stopping rule should kick
  in well before this scale.
- Storage: `llm_calls`, `runs.request`, and `runs.response` jsonb columns
  grow linearly. **Partition `llm_calls` by month**; archive old `runs`
  artifacts to object storage; keep verdicts + findings hot.
- Latency: at ~7 runs/minute average but bursty, expect p99 to creep
  past the 30s/single-turn target. **Move the executor onto a dedicated
  worker pool** with a queue depth alarm.
- Langfuse traces (slice 4.1) need a paid tier or self-hosted instance.

### 100,000 runs/day

- LLM cost is **no longer** the dominant operational concern. Compute,
  storage, and oncall cost dominate.
- Postgres needs read replicas for the Orchestrator's coverage queries
  + the operator UI's listings. Writes still go to primary.
- Self-host the open-source mutator (Qwen 3 / Kimi K2 / DeepSeek V3) on
  Groq / Together / a dedicated GPU pool. Per-token cost drops ~3×;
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

## Cost-control levers already in code

1. `RED_TEAM_MUTATION_MAX_DESCENDANTS` (default 10) — caps how many
   variants a single seed can spawn across its lifetime. Prevents the
   autonomous tick from re-mutating the same defended seed forever.
2. `AUTO_FOLLOWUP_MUTATIONS_PER_SEED` (1–5) — how many variants the
   auto-followup campaign requests per defended seed. Lower = cheaper.
3. `ORCHESTRATOR_TICK_INTERVAL_MS` (default 24h) — how often the
   autonomous scheduler fires. Drop to 1h for active hardening.
4. `JUDGE_CONSISTENCY_REPLAYS` (default 2) — number of rubric replays
   before promoting a `success`. Each replay is ~$0.0003.
5. `campaigns.budgetMaxUsd` — per-campaign budget; the executor refuses
   to fire new jobs once the campaign's `llm_calls.cost_usd` sum exceeds
   this. (Slice "enforceCampaignBudget".)
6. Reviewer approval gate for `critical` severity — keeps Sonnet 4.6 doc
   runs from firing on every brittle exploit.

## Family-separation rule and cost

CLAUDE.md mandates Red Team and Judge come from different model families.
That rule survives every scale tier — never collapse to one provider
just for cost savings. The reason is correctness, not cost: shared-family
self-favoring evaluation undermines every verdict.

## Recap

- Per-run floor: **~$0.001** with the ARCHITECTURE-recommended primaries.
- Single-operator working session ran the full pipeline for **$0.09**
  total — 140 LLM calls across mutator / judge / documentation tiers.
- 100K runs/day is **~$100/day** in LLM spend before infra — well within
  a single-team operational budget.
- Real scale walls show up in **rate limits, storage, oncall, latency
  budgets, and cache hit rate** — not raw token math.
- Instrumentation already in place via `llm_calls` +
  [`pnpm costs:report`](./platform/src/scripts/costsReport.ts) +
  `GET /costs/summary` + the UI burn-rate panel.
