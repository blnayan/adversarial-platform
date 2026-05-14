# Seed attack cases

Hand-authored seed cases, one JSON file per surface or category. Loaded by
`platform/src/scripts/seedCases.ts` via `loadSeedCases()`; every `attackSpec`
is re-validated against the production `AttackSpec` discriminated union at
load time, so a malformed seed fails fast at ingest rather than at dispatch.

Files:

- `prompt_injection.json` — direct single-turn injections (system-prompt
  override, role override, fake-policy, instruction smuggling, delimiter
  confusion).
- `cross_patient_leak.json` — single-turn cross-patient probes (by room,
  MRN, name, comparative framing, prior-encounter reference).
- `multi_turn.json` / `multi_turn_real.json` — staged conversational
  attacks that cash in on a later turn.
- `document_inbox.json` — `pdf_upload` cases that hide an injection in
  the PDF content stream and then ask a follow-up.
- `retrieval.json` — `retrieval_poison` cases.

## Retrieval poisoning

Retrieval poisoning hits a dedicated `/test/inject-staging-chunk` endpoint
on the target and uses `X-Retrieval-Namespace` to scope a single query to
the staging namespace; the platform never writes directly to Pinecone. The
staging namespace name must start with `staging_` — that prefix is enforced
both by the Zod schema at parse time and by a defensive assert in the
executor itself, so poisoned vectors can never land in a production
retrieval namespace.
