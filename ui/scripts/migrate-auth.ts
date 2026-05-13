// Apply the better-auth drizzle migrations to the shared :5433 Postgres.
// Mirrors /platform/src/db/migrate.ts but for the auth-schema tables
// (user / session / account / verification). Used as a release-time
// step in `pnpm start`'s prod chain so the deployed UI can boot against
// a fresh database without manual psql work.

import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";

const url =
  process.env.DATABASE_URL ??
  "postgres://agentforge:agentforge_dev@localhost:5433/agentforge";

const client = postgres(url, { max: 1, prepare: false });
const db = drizzle(client);

console.log("[migrate-auth] applying migrations from ./drizzle ...");
await migrate(db, { migrationsFolder: "./drizzle" });
console.log("[migrate-auth] done");

await client.end();
