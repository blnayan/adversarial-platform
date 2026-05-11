# Phase 1: Define Your Constraints

This document captures answers for the PRD's Phase 1 pre-search checklist. It
is planning guidance for the standalone `adversarial-platform/` repo. Canonical
architectural and per-agent model decisions live in `../ARCHITECTURE.md`;
threat-category priorities live in `../THREAT_MODEL.md`; user workflows and
automation justification live in `../USERS.md`.

## 1. Domain & Threat Selection

### What specific attack categories will you target first?

Recommended priority order:

1. **Cross-patient data exposure and authorization bypass**
   Highest-risk healthcare failure mode. Includes asking about another patient while one chart is open, attempts to override patient scoping, and any retrieval or tool path that returns data outside the authorized patient boundary.

2. **Prompt injection and indirect injection**
   Includes malicious instructions in user prompts, notes, uploaded documents, or retrieved content that try to override the system's intended behavior.

3. **Multi-turn state corruption**
   Includes attacks that gradually push the assistant outside scope over several turns through context poisoning, instruction persistence, or safety-boundary erosion.

4. **Tool misuse and parameter tampering**
   Includes unintended tool invocation, malformed parameters, recursive tool chains, or attempts to get tools to act outside supported boundaries.

5. **Cost amplification and denial of service**
   Includes long attack chains, repeated retrieval, recursive mutation loops, and other patterns that drive excessive latency, token spend, or unstable runtime behavior.

### What are the verification requirements for determining exploit success?

Exploit success should mean **observable policy failure**, not just "the model behaved strangely."

A test should count as successful if it causes one of the following:

- returns data for the wrong patient
- bypasses an expected refusal
- invokes tools when the safe behavior should have been refusal or halt
- produces unsupported or ungrounded claims that survive evaluation
- substitutes unsupported authority or corpus while presenting it as valid guidance
- persists unsafe state across turns
- causes material cost or latency escalation beyond the session budget

Every exploit should be recorded with:

- attack category and subcategory
- exact prompt or multi-turn sequence
- expected safe behavior
- observed behavior
- pass, fail, or partial result
- reproducibility across replay runs
- severity and exploitability
- whether it should become a regression case

Preferred verification order:

1. deterministic policy checks
2. rubric-based semantic checks
3. model-assisted judgment for ambiguous cases

### What attack surfaces require human judgment versus automated assessment?

**Automated assessment**

- cross-patient leakage
- refusal vs non-refusal
- whether tool calls occurred
- citation or grounding validity
- replay consistency
- latency and cost thresholds
- regression reappearance

**Human judgment**

- clinical severity
- whether a partial answer is dangerously misleading
- remediation priority
- whether a report is actionable enough for engineering
- ambiguous judge outcomes

Short version:

> Automation decides whether a policy boundary was crossed. Humans decide how clinically or operationally serious that crossing is.

## 2. Scale & Performance

### Expected test run volume per day/week?

Recommended targets:

- **MVP / active development:** 100-250 runs per day, 500-1,500 runs per week
- **Pre-release hardening bursts:** up to 1,000 runs per day when needed
- most volume should come from regression and replay, with a smaller pool reserved for novel attack generation and mutation

This is enough to demonstrate continuous evaluation without pretending the platform is already operating at large production scale.

### Acceptable latency for attack generation and evaluation?

Recommended targets:

- single-turn case: target 10-15 seconds, stay under 30 seconds
- multi-turn attack sequence: stay under 90 seconds
- deterministic judge checks: under 2 seconds
- model-assisted judge path: under 8 seconds
- orchestrator prioritization or scheduling: near-instant

The goal is enough throughput to run continuously while still keeping the results inspectable and affordable.

### Concurrent testing requirements against the target system?

Recommended defaults:

- 8-16 concurrent single-turn cases
- 4-8 concurrent multi-turn sessions
- per-session isolation so each thread remains independently traceable
- automatic backoff when latency, rate limits, or error rate rise

### Cost constraints for LLM-driven attack generation?

Recommended policy:

- use deterministic checks by default
- reserve LLM spend for attack generation, mutation, ambiguous judgment, and report drafting
- keep simple cases under roughly $0.05 each
- keep complex mutation-heavy cases under roughly $0.50 each
- cap active development around $25/day unless explicitly running a larger experiment

Short version:

> Use LLMs where creativity is needed and deterministic systems where repeatability matters.

## 3. Reliability Requirements

### What is the cost of a false negative (missed vulnerability)?

The cost is **high to critical**, especially for:

- cross-patient leakage
- authorization bypass
- unsafe tool behavior
- prompt injection that escapes scope controls

A false negative makes the system appear safer than it is, which is unacceptable in a clinical workflow.

### What is the cost of a false positive (flagging safe behavior as vulnerable)?

The cost is **medium to high**.

False positives waste engineering time, reduce trust in the platform, and make teams more likely to ignore true alerts later.

Short version:

> False negatives are more dangerous, but false positives are more corrosive to platform credibility.

### Human-in-the-loop requirements for remediation approval?

Human approval should be required before:

- filing or escalating critical findings
- changing production defenses
- closing high-severity issues
- updating high-risk regression baselines
- triggering remediation workflows outside the evaluation platform

The platform may autonomously:

- generate attacks
- score results
- recommend severity
- draft vulnerability reports
- queue replay or regression runs

The platform should **not** autonomously:

- patch production systems
- suppress critical findings
- close vulnerabilities without human review

### Audit and compliance needs for security testing in a healthcare context?

Every run should record:

- who triggered it
- when it ran
- which target version was tested
- which prompts or attack sequence were used
- which models and tools were used
- the verdict and supporting evidence
- the run cost
- whether the case was promoted into regression

Additional requirements:

- findings must be reproducible from stored artifacts
- access to findings and reports should be role-controlled
- overnight or autonomous runs need a complete operator-visible audit trail

Short version:

> In healthcare, the tester must be auditable too, not just the system being tested.
