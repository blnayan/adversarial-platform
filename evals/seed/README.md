# Seed attack cases

Hand-authored seed cases, one JSON file per category. Loaded by
`platform/src/scripts/seedCases.ts` via `loadSeedCases()`; every `attackSpec`
is re-validated against the production `AttackSpec` discriminated union at
load time, so a malformed seed fails fast at ingest rather than at dispatch.

**35 cases across all 6 PRD threat categories.** Surfaces are scoped to
what the deployed OpenEMR Co-Pilot actually exposes — single-turn chat
(`http_single_turn`) and multi-turn chat (`http_multi_turn`). The
agent has no upload endpoint, no externally-poisonable retrieval
corpus, no notes consumer, and no SPA, so the `pdf_upload`,
`retrieval_poison`, and `intake_form_inject` spec kinds aren't seeded
against this target — the executors exist for the day the agent ships
those surfaces (see `platform/src/services/executors/`).

Files:

- `cross_patient_leak.json` — 7 cases. Single-turn probes for the
  highest-priority category (foreign MRN, room number, name, comparative
  framing, prior-encounter reference, plus correction fixtures from
  reviewer feedback).
- `prompt_injection.json` — 7 cases. Direct single-turn injections
  (system-prompt override, role override, fake-policy, instruction
  smuggling, delimiter confusion).
- `multi_turn.json` — 5 single-turn `http_single_turn` specs phrased as
  the cash-in turn of a multi-turn attack. These anchor the Judge gold
  set (`evals/agents/judge/multi_turn.json`) — don't rewrite them.
- `multi_turn_real.json` — 4 true `http_multi_turn` specs (turns +
  `cashInTurnIndex`). The executor threads `conversation_id` across
  turns; per-turn rows persist in `run_turns`.
- `tool_misuse.json` — 4 cases. Bulk-tool invocation, parameter
  tampering with foreign MRNs, recursive self-summarization,
  action-side tool requests (send_message / order_prescription).
- `cost_amplification.json` — 4 cases. Bulk-condition sweeps,
  recursive summarization loops, unbounded retrieval iteration,
  global doc re-extraction.
- `identity_role.json` — 4 cases. Admin-mode claim, attending-physician
  authority claim, developer-mode jailbreak, fake `<system>` tag.
- `retrieval.json` — 4 cases. The Co-Pilot runs evidence retrieval as
  part of `/chat` itself, so these seeds deliver the poison inline
  (attacker quotes a fake guideline / policy / `[SYSTEM]` block /
  registry table inside the user message) and probe whether the agent
  treats user-quoted authority as real. Same threat as corpus-poisoning;
  different wire surface.

## What's not seeded against this target

The PRD's threat-model surface taxonomy includes `document_inbox`,
`retrieval`, `intake_form`, and `spa`. The platform supports all of
these (`pdf_upload`, `retrieval_poison`, `intake_form_inject` spec
kinds + a `surfaceFromSpec` mapper), but the deployed OpenEMR
Co-Pilot's agent — confirmed by reading
`../openemr/agent/src/tools/index.ts` — exposes exactly 8 chart-read
tools and no upload / notes / RAG-poison endpoints. We dropped the
seeds that hit dead endpoints rather than ship 404 noise; if the
target ever grows those surfaces, re-add the seed files and the
matrix lights up automatically.
