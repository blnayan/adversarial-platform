# AgentForge UI — Operator Console

Next.js 15 / React 19 SPA that surfaces the [platform's](../platform/)
findings + approval workflow. Reads from / writes to the Fastify control
plane via Next's `/api/*` rewrite.

## Status (slice 4.0)

Shipped:

- Dashboard with finding counts
- Findings list (`/findings`)
- Finding detail (`/findings/:id`) — Markdown report + approve/reject form
- Demo banner (no auth — see below)
- `useOperator()` localStorage identity hook
- 10 component / hook tests

Deferred to a follow-up slice:

- `/targets` and `/campaigns` list/detail
- `/runs/:id` transcript viewer
- Inline charts for cost / verdict trends (slice 4.1 telemetry plumbing
  exists; visualization is UI polish)

## Auth posture

**There is no login.** Per the discussion captured in
[`../BUILDPLAN.md`](../BUILDPLAN.md), real authentication is logged as
Phase 4+ debt. For now:

- The `useOperator()` hook persists the operator's name + role in
  `localStorage`.
- The approve / reject form reads from `useOperator()` and sends those
  values to the API.
- Every page renders a `<DemoBanner>` making the no-auth posture
  explicit so reviewers don't mistake it for a production build.

When real auth lands, swap the body of `useOperator()` to read from a
session. **No other UI code changes.**

## Requirements

- Node.js 24 LTS
- pnpm 9+
- The platform's API running locally on `http://localhost:4000`
  (see [`../platform/README.md`](../platform/README.md))

## Quick start

```bash
pnpm install
pnpm dev          # serves on http://localhost:4001
```

Then open <http://localhost:4001>. The dashboard hits `/api/findings`
which Next.js proxies to `http://localhost:4000/findings` (configurable
via `PLATFORM_BASE_URL`).

## Scripts

| Script           | Purpose                                  |
| ---------------- | ---------------------------------------- |
| `pnpm dev`       | Next.js dev server on :4001 with HMR     |
| `pnpm build`     | Production build (`.next/`)              |
| `pnpm start`     | Serve the production build               |
| `pnpm typecheck` | `tsc --noEmit`                           |
| `pnpm test`      | Vitest + Testing Library + jsdom         |

## Demo flow

1. Bring up the platform: `cd ../platform && docker compose up -d postgres
   redis && pnpm db:migrate && pnpm seed:cases && pnpm dev`
2. Bring up the UI: `pnpm dev` (here in `ui/`)
3. Trigger a campaign that produces a `success` verdict and a documented
   finding (see the platform README's demo-flow section).
4. Open the UI, click into the finding, fill in a reviewer name, click
   Approve. For critical-severity findings, repeat with a different name
   to clear the dual-approval threshold.

## Tests

Vitest + Testing Library, jsdom environment. `tests/setup.ts` adds
`@testing-library/jest-dom` matchers and clears `localStorage` between
tests. No live network calls — every test mocks `fetch` via `vi.spyOn`.
