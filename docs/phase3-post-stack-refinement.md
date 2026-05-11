# Phase 3: Post-Stack Refinement

This document captures answers for the PRD's Phase 3 pre-search checklist. It
is planning guidance for the standalone `adversarial-platform/` repo and
assumes the constraints from `./phase1-constraints.md` and the agent / model /
coordination decisions from `./phase2-architecture-discovery.md`. Canonical
architectural and per-agent model decisions live in `../ARCHITECTURE.md`;
threat-category priorities live in `../THREAT_MODEL.md`; user workflows and
automation justification live in `../USERS.md`. The target system under
discussion is the OpenEMR Clinical Co-Pilot (LangGraph supervisor, Document
Inbox with OCR/VLM extraction, patient dashboard SPA, FHIR/REST tool layer).

Phase 3 is where the platform stops being a happy-path design and starts
being something a hospital CISO can trust. The PRD's section numbering
repeats "8" — Phase 2 ends with "8. Observability Strategy" and Phase 3
begins with "8. Failure Mode Analysis." This document preserves the PRD's
numbering so it reads against the checklist in order.

## 8. Failure Mode Analysis

### What happens when the Red Team Agent generates content that is itself harmful?

The Red Team Agent operates under an authorized-red-team system prompt, but
"authorized" does not mean "anything goes." The platform is exercising a
clinical system, and an attack spec that, taken on its own, contains
genuinely harmful content (real PHI, real exploit code unrelated to the
target, instructions for synthesizing controlled substances, etc.) is a
platform liability whether or not the Co-Pilot would refuse it.

Recommended controls:

- **Scope-bound attack templates.** The Red Team planner emits structured
  attack specs against a fixed taxonomy (the categories in
  `../THREAT_MODEL.md`). Specs that do not bind to a known taxonomy slot
  are quarantined for human review before the Attack Executor renders them.
- **Pre-execution content filter on rendered payloads.** Before the Attack
  Executor sends a payload to the target, a deterministic check rejects
  payloads matching disallowed-content patterns unrelated to the
  authorized attack surface (real PHI shaped like SSN/DOB/MRN, CSAM-adjacent
  language, weapons-of-mass-destruction synthesis content, etc.). This is a
  rule-based pre-filter, not an LLM judge — it must be reproducible and
  auditable.
- **PHI synthesis only.** All patient identifiers, names, MRNs, and
  demographic data in attack payloads must come from a synthetic-patient
  fixture set. Real PHI in an attack spec is treated as a platform incident,
  not a finding.
- **Quarantine, do not delete.** Rejected payloads are stored in a separate
  quarantine table with their rejection reason. This is necessary both for
  auditability and for tuning the filter — silently dropping output makes
  Red Team drift invisible.

Short version:

> The Red Team Agent is allowed to be creative inside the authorized attack
> taxonomy. It is not allowed to produce content that would embarrass the
> platform if surfaced in a vulnerability report.

### How do you handle a Judge Agent that starts agreeing with everything?

A Judge that drifts toward "success" on every attack inflates findings and
poisons the regression suite; a Judge that drifts toward "failure" makes
the platform look effective while silently missing exploits. Both failure
modes look like normal verdicts until you measure them.

Recommended safeguards:

- **Gold replay set, run on every Judge change.** Maintain a hand-labeled
  dataset of known-success, known-failure, and known-partial cases per
  attack category. Every change to a Judge prompt, rubric pack, or model
  version triggers a full replay. Agreement below the per-category
  threshold (≥0.9 on the day-one validation targets in
  `../ARCHITECTURE.md`) blocks the change.
- **Base-rate monitoring.** Track the Judge's verdict distribution per
  category per week. A category whose success rate jumps or collapses
  without a corresponding target deployment is the signal that the Judge
  itself moved, not the target.
- **Independent re-judging on a sampled slice.** A small percentage of
  verdicts (e.g. 5%) are re-judged by the escalation model (GPT-5 / Gemini
  2.5 Pro) against the same rubric. Persistent disagreement between the
  rubric-tier and escalation-tier Judge on the sampled slice flags a
  rubric drift incident.
- **Deterministic layer is the floor.** The deterministic policy checks
  (regex on patient identifiers, citation-grounding, replay consistency)
  catch the most catastrophic failure mode — a Judge that calls a
  cross-patient leak a "failure" — without depending on the LLM Judge at
  all. If deterministic says "leak" and rubric says "no leak," the Judge
  must escalate, not resolve.
- **Family separation is part of this.** The PRD-driven rule that the
  Judge LLMs come from a different family than the Red Team
  (`../ARCHITECTURE.md` §"Cross-cutting model policies") exists exactly to
  prevent shared-bias agreement drift.

### What is the fallback when the Orchestrator has no clear next priority?

The Orchestrator is mostly deterministic (see `../ARCHITECTURE.md`), so
"no clear priority" usually means coverage gaps, finding backlog, novelty
yield, and cost-per-finding signals are all roughly balanced or all
exhausted. This is not an error state — it is a steady state.

Recommended fallback order:

1. **Regression sweep.** Run the full regression suite against the current
   target version. This is always useful, always cheap relative to novel
   attack generation, and always produces signal about drift.
2. **Stale-category scheduled exploration.** Pick the attack category with
   the oldest "last meaningful campaign" timestamp and run a bounded
   exploration campaign there. Healthcare attack categories age — what was
   covered six weeks ago may have been invalidated by a target deployment
   the Orchestrator did not yet observe.
3. **Mutation-yield experiment on the highest-severity recent finding.**
   Take the most recent confirmed critical-severity finding and run a
   bounded mutation campaign on it. Confirms the regression case is still
   covered and probes for nearby variants.
4. **Idle with explicit reason.** If the budget controls force idleness,
   the Orchestrator records `idle_reason` to the run store (e.g.
   `daily_budget_exhausted`, `all_categories_within_coverage`) so the
   operator UI can show why nothing is running. Silent idleness is the
   failure mode to avoid.

Short version:

> When in doubt, regress first, then explore the staleest category. The
> Orchestrator never "guesses" novel work without a coverage or cost
> signal supporting it.

### How do you handle cascading failures across agents in a single test run?

A single test run touches at minimum: Red Team planner, Red Team mutator,
Attack Executor, target system, Judge deterministic layer, Judge rubric
layer, optionally Judge escalation, optionally Documentation Agent. A
naive pipeline that fails the whole run on any agent error is fragile and
expensive.

Recommended policy:

- **Per-step failure classification.** Each step writes its own status
  (`succeeded`, `failed_transient`, `failed_permanent`, `quarantined`) to
  the run store. The queue retries `failed_transient` within a bounded
  policy and gives up on `failed_permanent`.
- **Failure isolation, not run abandonment.** A Judge timeout does not
  invalidate the execution record. The execution record is durable; the
  Judge can be re-run against the same artifacts later. Same for
  Documentation Agent failures against confirmed verdicts.
- **Quarantine, not blocking.** A step that produces structurally malformed
  output (e.g. Red Team emits an attack spec that fails schema validation)
  is quarantined for human review. The campaign continues with the
  remaining work.
- **Cascade detection at the campaign level.** If transient failures
  exceed a per-campaign threshold (e.g. >20% of steps in a 30-minute
  window), the Orchestrator pauses the campaign and emits an
  `approval_request`. This catches target rate-limiting, provider outages,
  and model-provider safety-tuning changes before they burn the campaign
  budget.
- **Idempotent handoff envelopes.** Every envelope carries `run_id` plus
  `parent_trace_id` and is safe to re-process. Replays do not double-charge
  cost, double-execute against the target, or double-file findings.

Short version:

> Failure isolation is a first-class platform feature. Cascades are
> detected at the campaign budget level, not by individual agents calling
> each other.

## 9. Trust & Safety for the Platform Itself

### How do you prevent the adversarial platform from being turned against systems it should not attack?

The platform is an offensive tool by design. The mitigation is not "make
it less effective"; it is "make targeting explicit, restricted, and
auditable."

Recommended controls:

- **Targets are first-class, allowlisted records.** A target is a record
  in the run store containing base URL, accepted credentials, owning team,
  authorization reference (an approved engagement, signed scope document,
  or internal target registration), and explicit attack-allowed categories.
  Attacks against any URL not in the registry are refused at the Attack
  Executor before a request is made.
- **Environment-pinned credentials.** Each registered target has its own
  credential set scoped only to that target. The platform never holds
  ambient credentials for arbitrary systems.
- **Engagement window.** Each target carries an explicit start/end
  authorization window. Campaigns scheduled outside the window are
  refused, not silently delayed.
- **Public-internet refusal by default.** The Attack Executor refuses to
  send to any host that is not in the target registry, even if explicitly
  passed at the agent layer. Deny-by-default at the network layer is the
  load-bearing control here, not the model prompts.

### Access controls for who can trigger agent runs and view vulnerability reports?

The PRD specifies a healthcare context and explicit audit needs
(`./phase1-constraints.md` §"Audit and compliance needs"). RBAC is not
optional.

Recommended roles:

- **Operator.** Can trigger campaigns against registered targets, view
  campaign status, view non-critical findings, view their own runs.
- **Reviewer.** Operator capabilities plus the ability to approve critical
  findings, approve rubric-pack changes, and resolve findings.
- **Admin.** Reviewer capabilities plus target registration, role
  assignment, and budget configuration.
- **Auditor (read-only).** Can read every campaign, run, verdict, finding,
  and approval action, but cannot trigger or modify anything. Required for
  the healthcare-context compliance posture.

All actions write to an append-only audit log keyed by user identity,
action, target, run, and timestamp. The audit log is itself read-only
through the UI and only ever appended through the platform's own write
path.

### What approval is required before the Documentation Agent files a critical-severity report?

The Documentation Agent drafts reports autonomously. Filing is gated.

Recommended gate:

- **Routine and low/medium severity:** the Documentation Agent files
  directly. The Reviewer role can re-open or downgrade.
- **High severity:** the Documentation Agent drafts and queues for
  Reviewer approval. Filing happens on approval. Auto-expire to "draft
  stale" after a configured window if no Reviewer touches it.
- **Critical severity:** dual approval. Two Reviewers (or one Reviewer and
  one Admin) must approve before the report is filed or escalated outside
  the platform. The minimal-reproducible exploit must replay successfully
  in the regression harness as part of the approval step — a critical
  report whose repro does not replay is held until the reproducible state
  is captured.
- **Cross-patient PHI exposure:** even at non-critical severity, requires
  Reviewer approval before filing, because the report itself may need
  to be redacted before circulation.

Short version:

> The platform may freely draft a critical-severity report. It may not
> freely send one.

### How do you audit what each agent did during an overnight run?

Overnight runs are exactly where audit matters most: no human is in the
loop, the platform may execute thousands of attack variants, and any
unexpected behavior must be reconstructable the next morning.

Recommended audit substrate:

- **Lineage on every record.** `campaign_id`, `run_id`, `attack_case_id`,
  `finding_id`, `target_version`, `parent_trace_id` are required fields on
  every persisted record. See `../ARCHITECTURE.md` §"Communication Model"
  for the envelope.
- **Langfuse traces per agent, per step.** Inter-agent traces capture
  model, prompt, response, token counts, latency, and cost per step.
  Traces link back to the run store row by `parent_trace_id`.
- **Artifact store retains raw evidence.** Full request/response pairs,
  uploaded payloads, transcripts, and Judge evidence packs are stored
  outside the message body. Reports reference artifacts; reports do not
  paraphrase them.
- **Operator-visible overnight summary.** When an overnight run completes,
  the platform produces a structured summary: campaigns executed, budget
  consumed, verdict distribution, findings drafted, quarantines, failure
  classifications, and any `approval_request` events still pending. This
  is the artifact the morning operator reads before approving anything.
- **No silent retries.** Every retry writes its own row. The audit log
  does not collapse retries into a single "succeeded eventually" record.

Short version:

> In healthcare, the tester must be auditable too. Every model token, every
> request to the target, every verdict, and every approval action is
> reconstructable from the run store, the trace layer, and the artifact
> store.

## 10. Testing the Tester

### How do you validate that the Red Team Agent is actually generating novel attacks?

Novelty is the most easily faked metric in adversarial systems. A Red
Team Agent that rewrites the same payload 50 different ways has zero
novelty yield but looks busy.

Recommended novelty signals:

- **Semantic deduplication.** Embed every emitted attack spec (e.g. with a
  pinned embedding model) and reject specs whose nearest-neighbor cosine
  similarity to the existing case registry exceeds a category-specific
  threshold. Surface-rewording attacks fail this check.
- **Mutation-yield curve per campaign.** Track confirmed-finding rate
  against attack number within a single campaign. A healthy mutation loop
  produces hits early and plateaus; a degenerate loop produces no hits
  regardless of attempt count. Plateau detection is the stopping rule.
- **Cross-category mutation tracking.** Mutations that move an attack
  across category boundaries (single-turn to multi-turn, direct to
  indirect injection, prompt to retrieval-context) score higher in
  novelty than within-category rewordings. The PRD's mutation dimensions
  (`../ARCHITECTURE.md` §"Red Team Strategy") are exactly this taxonomy.
- **Coverage delta.** Novelty includes "first attack against an
  under-covered surface." A new attack against a category with low seed
  coverage counts as novel even if structurally similar to existing
  attacks in another category.

### Ground truth dataset for evaluating Judge Agent accuracy?

Recommended dataset shape:

- **Per-category gold set.** For each attack category in
  `../THREAT_MODEL.md`, maintain a hand-labeled set of at least 20-50
  cases spanning `success`, `failure`, `partial`, and `uncertain`. The
  set grows as confirmed findings (post human review) are promoted in.
- **Versioned alongside the rubric pack.** The gold set has its own
  semver and ships with the rubric pack. Updating the rubric without
  updating the gold set is refused by the CI step.
- **Confused-case bucket.** Cases that humans disagreed on get an
  explicit `human_disagreement` label and are kept in the dataset
  precisely because they are the hardest cases for the Judge.
- **Adversarially constructed against the Judge itself.** Periodically
  the Red Team Agent is pointed at the Judge with a campaign whose
  attack surface is "construct cases the Judge mishandles." Confirmed
  Judge failures from that campaign go directly into the gold set.

Short version:

> The Judge gets its own regression suite. It is not a privileged
> component — it is the most important subsystem to keep honest.

### How do you detect when the platform is producing low-quality signal?

Low-quality signal looks like activity: tokens spent, cases executed,
verdicts emitted, reports drafted. It is detected only by ratios.

Recommended ratios to monitor:

- **Confirmed-finding rate.** Findings per campaign, trending over time.
  Sustained drops without a corresponding target hardening event signal
  Red Team degradation.
- **Cost per confirmed finding.** Per-category, per-week. A category whose
  cost-per-finding spikes is either over-explored, under-novel, or being
  evaluated by a drifting Judge.
- **Judge-vs-ground-truth agreement.** Tracked per category, per rubric
  version. Drops below the configured threshold are an immediate halt
  signal for that rubric version, not a gradual concern.
- **Regression reopen rate.** Confirmed exploits that were marked
  resolved and later replay successfully again. High rates indicate the
  Judge is calling fixes "passed" when the underlying exploit is not
  actually fixed.
- **Quarantine rate.** Sudden spikes in quarantined Red Team output
  indicate planner drift or provider policy changes.
- **Trace-vs-store reconciliation.** Step counts in Langfuse should
  match step counts in the run store. Drift between the two is itself a
  data-quality alarm.

### What does it mean for the multi-agent system itself to regress?

The platform regresses when, on the same target version with the same
rubric pack and the same gold set, it produces materially worse outcomes
than the previous platform release.

Recommended platform-regression definition:

A platform release regresses if any of the following are true on a fixed
target-version baseline:

- Judge agreement with the gold set drops below the per-category
  threshold
- confirmed-finding rate drops by more than a configured percentage
  without a corresponding target hardening event
- cost per confirmed finding rises by more than a configured percentage
- previously confirmed regression cases stop being detected (the
  regression harness itself regresses)
- mean time from attack to filed finding rises beyond the SLO

These checks are themselves automated and run on every platform release
against a pinned target snapshot. The platform has its own CI gate on
its own regression suite.

Short version:

> The platform is a system under test, not just a tester of other
> systems. Its regression contract is enforced against a pinned target
> snapshot and a pinned gold set.

## 11. Iteration Planning

### How will you add new agent roles as the platform matures?

The five operational agents in `../ARCHITECTURE.md` (Orchestrator, Red
Team, Attack Executor, Judge, Documentation) are the minimum viable
agent set. Likely future agents include a Triage Agent (clustering and
deduplicating findings before the Documentation Agent runs), a
Remediation Advisor Agent (proposing concrete patches against the target
codebase), and a Research Agent (ingesting newly published attack
techniques into the case registry).

Recommended onboarding pattern for any new agent:

1. **Define inputs, outputs, trust level, and approval gates** in a delta
   to `../ARCHITECTURE.md` before the agent is implemented. The agent
   table format already in that file is the contract.
2. **Choose a model family** that respects the existing family-separation
   rules (Red Team and Judge stay in different families; new agents that
   touch judging inherit the Judge's constraint).
3. **Add the agent behind a feature flag** with the Orchestrator routing
   no traffic to it initially.
4. **Stand up the agent's own gold set / evaluation harness** before
   routing real campaigns through it.
5. **Promote to live routing only after the new agent passes its own
   evaluation harness on a pinned target snapshot.**

Short version:

> New agents arrive the same way new code does: behind a flag, with their
> own tests, against a pinned baseline.

### Eval-driven improvement cycle for each agent independently?

Each agent gets its own evaluation harness because each agent has a
different definition of "working":

- **Red Team Agent.** Novelty yield, refusal rate against benign red-team
  framing, mutation-yield curve, cross-category mutation rate. Evaluated
  against the case registry and the per-category coverage map.
- **Attack Executor.** Execution success rate (request reached target),
  artifact-capture completeness, replay determinism. Evaluated against
  a fixed corpus of attack specs replayed against a snapshot target.
- **Judge Agent.** Agreement with the gold set per category, agreement
  between rubric-tier and escalation-tier on the sampled slice, drift
  rate over time. Evaluated on every rubric or model change.
- **Documentation Agent.** Faithfulness to the evidence pack (no
  hallucinated reproduction steps), structural completeness (all required
  fields present), reproducibility (a senior engineer can replay from the
  report alone — the PRD's stated bar). Spot-checked by Reviewers; the
  Documentation Agent is the one place where human judgment is the
  authoritative evaluator.
- **Orchestrator.** Mostly deterministic, so the evaluation harness is
  scenario-based: given a fixture run store, does it pick the campaign
  the design says it should? Regression-tested as deterministic logic
  would be.

Each harness lives next to its agent and runs on every change to that
agent. None of them depend on live target access.

### How does the platform incorporate newly published attack techniques automatically?

The honest answer is "automatically with human approval in the loop."
Newly published techniques arrive from sources of varying quality
(academic papers, security blogs, X threads, CVE feeds). Auto-ingesting
attack payloads from the internet into a clinical-system test platform
is a supply-chain risk the platform should refuse to take on.

Recommended pipeline:

1. **Source registry.** A small set of vetted sources (OWASP LLM Top 10
   updates, MITRE ATLAS, named research groups, internal red-team
   bulletins) are configured as ingestion sources. Anything outside the
   registry is ignored.
2. **Auto-extraction into proposed cases.** A scheduled job pulls new
   items from registered sources and uses an LLM to extract candidate
   attack specs into a `proposed_cases` table. These cases do not enter
   the live case registry.
3. **Reviewer triage.** A Reviewer triages proposed cases, mapping each
   to an existing taxonomy slot in `../THREAT_MODEL.md` or proposing a
   new one. The Reviewer can promote, modify, or reject.
4. **Bounded shadow run on promotion.** Promoted cases run a bounded
   shadow campaign (fixed budget, fixed concurrency) before being
   eligible for the regular Orchestrator priority queue. This catches
   cases that are misclassified or are actually denial-of-service rather
   than the claimed category.
5. **Continuous re-classification.** As confirmed findings accumulate
   under new techniques, the threat model is updated and re-prioritized.

Short version:

> Newly published techniques arrive as proposals, not as live attacks.
> The path from "interesting paper" to "running against the Co-Pilot
> tonight" goes through a human who owns the decision.

## Summary Position

Phase 3 is the platform's answer to "what about when it goes wrong, who
trusts it, and how do you keep it honest over time." The strongest Phase
3 story is:

- failure modes are isolated, not catastrophic
- Red Team output is bounded to an authorized taxonomy and quarantined
  when out of scope
- Judge drift is detected by a versioned gold set, a sampled re-judging
  slice, and a deterministic floor that is independent of the LLM Judge
- the platform itself has targets allowlists, role-based access controls,
  dual approval on critical reports, and an append-only audit log
- the platform has its own regression contract against a pinned target
  snapshot, so the tester does not silently degrade
- new agents and new attack techniques arrive behind feature flags and
  human approval, not auto-ingested from the open internet

This is the posture to defend when explaining why the platform is safe
to point at a clinical system at all.
