# Week 3 Project Brief

## Purpose

This document is the portable source of truth for the Week 3 project planning context. It now lives in the standalone `adversarial-platform/` repository so future planning and implementation work can reuse the same assumptions without depending on prior chat history.

## Project Summary

The Week 3 project is **not** an extension of the Clinical Co-Pilot codebase itself. It is a **standalone adversarial AI security platform** built in a separate repository.

The Clinical Co-Pilot is treated as the **target system under test**. The adversarial platform is a separate application responsible for:

- discovering vulnerabilities
- generating and mutating adversarial attacks
- evaluating whether attacks succeeded
- converting confirmed exploits into repeatable regressions
- documenting findings professionally
- tracking coverage, cost, and system behavior over time

## Core Interpretation Of The PRD

The PRD is asking for a reusable adversarial evaluation platform, not just a demo that finds a few jailbreaks.

The platform must be able to:

1. run against a **live deployed target**
2. test at least **three distinct attack categories**
3. support a real **multi-agent architecture**
4. separate **attack generation** from **judging**
5. keep a **regression harness** for confirmed exploits
6. provide **observability and cost visibility**
7. generate **professional vulnerability reports**

## Hard Gates To Keep In Mind

- The target application must be live and publicly accessible for checkpoints.
- The platform must run attacks against the live system, not only mocks.
- `THREAT_MODEL.md` must exist and begin with a roughly 500-word summary.
- `ARCHITECTURE.md` must exist and begin with a roughly 500-word summary.
- The architecture must explicitly define each agent, its role, trust level, and interactions.
- A single-agent or simple pipeline design does **not** satisfy the assignment.

## Recommended Project Posture

For this project, the strongest story is:

- a **standalone platform**
- the Clinical Co-Pilot is an **external target**
- the platform owns campaigns, findings, regressions, reports, and cost controls
- the platform should exercise the real deployed attack surfaces, with optional OpenEMR API access or test metadata endpoints only when they preserve real behavior

## Non-Negotiable Design Principles

- Keep **Red Team**, **Judge**, **Orchestrator**, and **Documentation** responsibilities separate.
- Prefer **deterministic checks** wherever possible.
- Use LLMs where creativity or ambiguity handling is required, not where deterministic logic is sufficient.
- Build for **reproducibility**, **auditability**, and **regression prevention**, not only discovery.
- Add **human approval gates** around critical findings and any remediation-related workflows.

## Current Scope Assumptions

- The Week 3 platform lives in the standalone `adversarial-platform/` repo,
  separate from the OpenEMR fork that hosts the Clinical Co-Pilot target.
- The platform is designed around a healthcare AI workflow and should assume healthcare-grade audit needs.
- External services such as observability, retrieval, and OCR may be in scope when allowed by the project's operating model.
- OpenEMR API access is an acceptable testing approach, and a dedicated `/test` endpoint that returns extra metadata can also be acceptable, but neither should bypass normal behavior or expose a different easier system than the one actually deployed.

## Model Stack Summary

The platform uses a deliberately mixed-family model assignment to satisfy the
PRD's cost, refusal, and family-separation constraints. The canonical version
lives in `../ARCHITECTURE.md`; in brief:

- **Red Team planning:** Claude Sonnet 4.6 (fallback DeepSeek R1)
- **Red Team mutation:** DeepSeek V3 via OpenRouter (fallback Qwen 3 / Kimi K2)
- **Judge rubric:** GPT-5-mini (fallback Gemini 2.5 Flash)
- **Judge escalation:** GPT-5 (fallback Gemini 2.5 Pro)
- **Documentation routine / critical:** Haiku 4.5 / Sonnet 4.6
- **Orchestrator + Executor:** no LLM

Judge LLMs must be a different family than Red Team LLMs. All model IDs are
pinned per-role env vars; routing goes through OpenRouter so providers can be
swapped per role without touching agent code.

## Suggested Companion Docs

This brief should be read together with:

- `../ARCHITECTURE.md` — multi-agent platform architecture (hard-gate)
- `../THREAT_MODEL.md` — full attack surface map (hard-gate)
- `../USERS.md` — users, workflows, and automation justification (hard-gate)
- `./phase1-constraints.md` — Phase 1 pre-search checklist answers
- `./phase2-architecture-discovery.md` — Phase 2 pre-search checklist answers
