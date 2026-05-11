import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";
import { config } from "../../src/config.js";

// Vitest globalSetup — runs once before any test. Ensures the schema is at
// HEAD so integration tests don't drift away from the migration history.
// NOTE: tests share the DATABASE_URL with dev; integration tests will
// TRUNCATE all tables between cases. Don't point this at a DB you care
// about. A dedicated TEST_DATABASE_URL is on the slice-debt list.

export default async function setup(): Promise<void> {
  const client = postgres(config.DATABASE_URL, { max: 1 });
  const db = drizzle(client);
  await migrate(db, { migrationsFolder: "./drizzle" });
  await client.end();
}
