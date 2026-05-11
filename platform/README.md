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
- Docker (for local Postgres + Redis via `docker-compose.yml`)

## Quick start

```bash
pnpm install
cp .env.example .env

# 1. Start Postgres (and Redis, stubbed for the future BullMQ slice)
docker compose up -d postgres redis

# 2. Apply migrations
pnpm db:migrate

# 3. Run the control plane
pnpm dev
```

Health check and target registry:

```bash
curl http://localhost:4000/health
curl http://localhost:4000/targets
```

## Scripts

| Script             | Purpose                                          |
| ------------------ | ------------------------------------------------ |
| `pnpm dev`         | Run the server with hot reload (tsx)             |
| `pnpm build`       | Type-check and emit JS to `dist/`                |
| `pnpm start`       | Run compiled output (`dist/server.js`)           |
| `pnpm typecheck`   | Type-check without emitting                      |
| `pnpm db:generate` | Diff `src/db/schema.ts` and emit SQL to `drizzle/` |
| `pnpm db:migrate`  | Apply pending migrations against `DATABASE_URL`  |
| `pnpm db:studio`   | Launch Drizzle Studio UI for the DB              |
| `pnpm test`        | Run vitest suite                                 |

## Database

Schema is declared in [`src/db/schema.ts`](./src/db/schema.ts). The six
tables — `targets`, `attack_cases`, `campaigns`, `runs`, `verdicts`,
`findings` — implement the lineage envelope defined in
[`../ARCHITECTURE.md`](../ARCHITECTURE.md#communication-model).

Workflow for schema changes:

1. Edit `src/db/schema.ts`.
2. `pnpm db:generate` — produces a new SQL file under `drizzle/`.
3. Commit both the schema change and the generated migration.
4. `pnpm db:migrate` to apply.

## API surface (current)

| Method | Path             | Purpose                                  |
| ------ | ---------------- | ---------------------------------------- |
| GET    | `/health`        | Liveness                                 |
| POST   | `/targets`       | Register an allowlisted system under test |
| GET    | `/targets`       | List registered targets                  |
| GET    | `/targets/:id`   | Fetch one target by id                   |

## Status

Durable layer + targets registry. Attack execution, the agents themselves,
the queue, and the operator UI are not yet wired up.
