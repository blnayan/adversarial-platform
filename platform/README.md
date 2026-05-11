# AgentForge Platform — Control Plane

Standalone adversarial AI security platform that hunts, evaluates, and
documents vulnerabilities in the OpenEMR Clinical Co-Pilot.

Design rationale and agent boundaries live one directory up:

- [`../ARCHITECTURE.md`](../ARCHITECTURE.md) — multi-agent architecture
- [`../THREAT_MODEL.md`](../THREAT_MODEL.md) — attack surface and priorities
- [`../USERS.md`](../USERS.md) — users and workflows
- [`../docs/`](../docs/) — phase 1–3 pre-search checklist answers

## Requirements

- Node.js 24 LTS
- pnpm 9+

## Quick start

```bash
pnpm install
cp .env.example .env
pnpm dev
```

Health check:

```bash
curl http://localhost:4000/health
```

## Scripts

| Script           | Purpose                                |
| ---------------- | -------------------------------------- |
| `pnpm dev`       | Run the server with hot reload (tsx)   |
| `pnpm build`     | Type-check and emit JS to `dist/`      |
| `pnpm start`     | Run compiled output (`dist/server.js`) |
| `pnpm typecheck` | Type-check without emitting            |
| `pnpm test`      | Run vitest suite                       |

## Status

Skeleton only. Postgres, queue, agents, and the attack executor are not yet
wired up. Next slice adds the durable run store and the Attack Executor.
