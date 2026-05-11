import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { config } from "../config.js";
import * as schema from "./schema.js";

const client = postgres(config.DATABASE_URL, {
  max: 10,
  prepare: false,
});

export const db = drizzle(client, { schema, casing: "snake_case" });
export type DB = typeof db;
export { client as pgClient };
