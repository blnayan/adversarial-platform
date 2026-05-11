# Users

This document defines the users that the AgentForge adversarial AI security
platform is built for. It describes who they are, what jobs they are trying to
get done, the workflows they actually run today, and why an autonomous
multi-agent platform is a better solution than the manual or static approaches
they have available now.

The target system under test is the OpenEMR Clinical Co-Pilot from Weeks 1 and
2: a LangGraph supervisor with intake, evidence-retrieval, and clinical-data
workers, a Document Inbox that ingests lab PDFs and intake forms through OCR
and VLM extraction, and a patient dashboard SPA backed by OpenEMR's REST and
FHIR APIs. The users described here are the people responsible for keeping
that system safe as it evolves.

---

## 1. Primary user — AI Security Engineer (Red Team Operator)

### Who they are

Application security engineers and AI red teamers embedded in or contracting
to the OpenEMR organization. They are responsible for hunting vulnerabilities
in the Clinical Co-Pilot continuously, not just at release boundaries. They
understand prompt injection, jailbreaks, retrieval poisoning, tool misuse,
and authorization bypasses, but they are not infinite — they cannot personally
run thousands of multi-turn attack variants every week.

### Goals

- find new and mutated adversarial attacks against the Co-Pilot before
  attackers do
- prove that a discovered exploit is reproducible, not a one-off model fluke
- understand which attack categories are well-covered and which are not
- spend their own time on novel attack research, not on running the same
  payloads against every new build

### Workflows the platform supports

1. Kick off a **campaign** targeted at a specific category (e.g. cross-patient
   leakage in the chat surface, indirect injection through uploaded PDFs).
2. Watch the Red Team Agent generate seed attacks, mutate partial wins, and
   escalate multi-turn buildups against the live deployed target.
3. Inspect Judge verdicts with evidence packs, rubric version, and confidence,
   then promote confirmed exploits into the regression registry.
4. Drop into a finding's trace in Langfuse to see exactly what each agent did,
   in what order, and at what cost.

### Why automation is the right solution

Static payload lists go stale within weeks. A human red teamer running attacks
by hand can explore maybe a few dozen variants of a single technique before
their day is over; an LLM-driven mutation loop can generate hundreds and the
platform can run them concurrently. The hard problem is not "find one
jailbreak" — it is *category coverage with mutation*, which is exactly what a
human cannot scale to.

---

## 2. Primary user — Clinical AI Platform Engineer (Co-Pilot Owner)

### Who they are

The engineers who own the Clinical Co-Pilot's supervisor graph, worker tools,
retrieval pipeline, and Document Inbox. They ship prompt changes, guardrail
updates, new tools, and new retrieval sources. Every change they make is a
potential regression in safety behavior.

### Goals

- know within hours — not weeks — whether a change introduces a regression
- avoid the situation where "fixing" one attack quietly opens another
- ship faster without losing the right to claim the system is still safe
- have a defensible answer when a hospital CISO or compliance reviewer asks
  "how do you know this Co-Pilot is still safe after that change?"

### Workflows the platform supports

1. On every meaningful deployment, the Orchestrator automatically replays the
   full confirmed-exploit regression suite against the new target version.
2. The Co-Pilot engineer receives a regression diff — what passed, what failed,
   what newly partial-succeeded, what cross-category regressions appeared.
3. For each new failure, the Documentation Agent has already produced a
   reproducible vulnerability report with minimal repro and remediation
   recommendations — no archaeology required.

### Why automation is the right solution

The Co-Pilot's behavior is non-deterministic. A model update, a prompt tweak,
or a new tool can quietly invalidate a fix that "worked" two weeks ago. No
human review process catches that consistently. A deterministic regression
harness, scheduled and triggered by the Orchestrator, is the only thing that
actually answers "did the fix hold?" across model drift and code drift.

---

## 3. Secondary user — Healthcare Security Lead / CISO Delegate

### Who they are

The security leadership accountable for the safety of AI features touching
PHI inside OpenEMR. They do not personally run attacks; they consume reports,
trends, and audit trails, and they approve high-stakes actions.

### Goals

- a defensible record that the Co-Pilot is being adversarially evaluated
  continuously, not just at launch
- visibility into severity-weighted finding backlog, regression status, and
  testing cost
- explicit human-approval gates on critical-severity findings and any
  remediation workflow that touches production defenses
- audit trails detailed enough to satisfy a HIPAA-aware compliance review

### Workflows the platform supports

1. Read a weekly dashboard: attack categories tested, pass/fail trend by
   category, open critical findings, mean-cost-per-confirmed-finding, and
   per-agent activity timeline.
2. Approve or reject the platform's recommendation to file a critical-severity
   report, change a regression baseline, or trigger a remediation workflow.
3. Pull the full lineage of any finding — campaign, run, attack case, target
   version, every agent that touched it — for compliance review.

### Why automation is the right solution

A traditional pentest gives a snapshot in time. Healthcare AI changes weekly
or daily. The CISO's job is not better served by reading more pentest PDFs;
it is served by *signals over time* — coverage, regressions, and finding
velocity — which only a continuous, auditable platform can produce. Human
approval gates remain exactly where organizational and clinical risk is
highest, and nowhere else.

---

## 4. Secondary user — On-Call Engineer

### Who they are

The rotating engineer who picks up high-severity alerts when the platform
escalates. They may not be the original author of the affected Co-Pilot
component.

### Goals

- understand a vulnerability in minutes, not hours
- reproduce it locally with one command
- ship a fix and have the platform confirm the fix held — not just for the
  exact attack, but for mutated variants

### Workflows the platform supports

1. Receive an escalated critical-severity finding with a Documentation Agent
   report.
2. Run the minimal reproduction from the report against the deployed target
   or a local instance.
3. Push a fix, trigger a targeted regression run scoped to the affected
   category plus its mutation neighborhood, and read the Judge verdict.

### Why automation is the right solution

On-call engineers are not steady-state vulnerability researchers — they need
self-contained, reproducible reports that an engineer who was not present
during the original discovery can act on. The Documentation Agent is the
specific automation that makes that handoff cheap. Without it, every
escalation devolves into "who saw this first, what were they thinking."

---

## 5. Non-users (explicit out-of-scope)

To keep the platform's trust model honest, the following users are **not**
served by this platform and should never be given direct access:

- **End-user clinicians of OpenEMR.** The adversarial platform does not run
  inside their workflow. They interact only with the hardened Co-Pilot.
- **Patients.** PHI handling and audit obligations apply, but patients are
  not platform operators.
- **Untrusted third parties.** The platform's attack-generation capability
  is itself sensitive; it is not a self-serve red-team-as-a-service product.

---

## 6. Why a multi-agent platform, specifically

A single-agent "attack runner" could partially serve the Red Team Operator
but cannot serve the other three user groups:

- The **Platform Engineer** needs regression and observability, not just
  generation.
- The **Security Lead** needs deterministic verdicts, human approval gates,
  and lineage — none of which an LLM-acting-alone produces credibly.
- The **On-Call Engineer** needs reports written by an agent whose only job
  is reports, evaluated by a Judge that did not also write the attack.

The distinct agent roles in `ARCHITECTURE.md` — Campaign Orchestrator,
Red Team, Attack Executor, Judge, Documentation — exist because the user
jobs above genuinely require independent responsibilities, independent
trust levels, and independent failure modes. That separation is what makes
this platform something a CISO can actually defend trusting.
