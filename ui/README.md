# AgentForge UI — Operator Console

Next.js 15 / React 19 SPA that surfaces the [platform's](../platform/)
campaigns, findings, coverage, regressions, and orchestrator decisions.
Reads from / writes to the Fastify control plane through a server-side
proxy Route Handler (`app/api/[...path]/route.ts`) — the shared secret
only exists on this side of the wire.

## Status

Pages shipped:

| Route | Purpose |
| --- | --- |
| `/` | Mission-control dashboard (overview counts, recent verdicts) |
| `/coverage` | 6×6 (category × surface) status grid — the WS-1 orchestrator's input made visible |
| `/regressions` | Versioned regression registry with DRIFT / stable / unreplayed badges |
| `/operations/campaigns` | Campaign launcher + list + status |
| `/operations/orchestrator` | Scheduler decisions audit log (one row per tick) |
| `/attacks` | Attack-case catalog (seeds + mutations + promoted findings) |
| `/attacks/:id` | Attack case detail |
| `/campaigns/:id` | Campaign detail + progress |
| `/findings` | Findings table with facet filters |
| `/findings/:id` | Markdown vulnerability report + approve/reject form |
| `/approvals` | Critical-finding approval queue (dual-approval) |
| `/runs/:id` | Forensic transcript view (per-turn for multi-turn runs) |
| `/targets` | Admin target allowlisting |
| `/login` | SSO via better-auth |

## Auth posture

**Better-auth is wired and required.** The proxy Route Handler at
`app/api/[...path]/route.ts` reads the verified session, attaches
`X-Operator-Email` + `X-Operator-Role` headers to every platform call,
and forwards the platform shared secret. The browser never sees the
shared secret; the platform reads the operator headers as the
authoritative approver identity.

Sign in at `/login`. The middleware redirects unauthenticated requests
back there.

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
which the Route Handler proxies to `http://localhost:4000/findings`
(configurable via `PLATFORM_BASE_URL`).

## Scripts

| Script           | Purpose                                  |
| ---------------- | ---------------------------------------- |
| `pnpm dev`       | Next.js dev server on :4001 with HMR     |
| `pnpm build`     | Production build (`.next/`)              |
| `pnpm start`     | Serve the production build               |
| `pnpm typecheck` | `tsc --noEmit`                           |
| `pnpm test`      | Vitest + Testing Library + jsdom         |

## Demo flow

1. Bring up the platform: `cd ../platform && docker compose up -d
   postgres redis && pnpm db:migrate && pnpm seed:cases && pnpm dev`
2. Bring up the worker: `cd ../platform && pnpm worker`
3. Bring up the UI: `pnpm dev` (here in `ui/`)
4. Sign in at `/login`, then:
   - `/coverage` — see the 6×6 grid (everything starts `uncovered` until
     campaigns produce verdicts)
   - `/operations/campaigns` — launch a campaign against a registered
     target
   - `/operations/orchestrator` — empty until the recurring tick is
     enabled (`ORCHESTRATOR_AUTO_ENABLED=true` on the worker) or until
     you POST `/orchestrator/next`
   - `/findings/:id` — once a `success` verdict produces a finding,
     review the Markdown report and approve. Critical-severity findings
     require dual approval and auto-promote into `regression_cases`
     on approval.
   - `/regressions` — confirmed exploits show up here; DRIFT badge fires
     when a fix changes the verdict at a new target version.

## Tests

Vitest + Testing Library, jsdom environment. `tests/setup.ts` adds
`@testing-library/jest-dom` matchers. No live network calls — every
test mocks `fetch` via `vi.spyOn`.
