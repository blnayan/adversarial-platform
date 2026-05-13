import type { Config } from "drizzle-kit";

export default {
  schema: "./lib/auth-schema.ts",
  out: "./drizzle",
  dialect: "postgresql",
  dbCredentials: {
    url:
      process.env.DATABASE_URL ??
      "postgres://agentforge:agentforge_dev@localhost:5433/agentforge",
  },
  // We share the agentforge DB with the platform; we *only* manage
  // better-auth's four tables. Anything else (campaigns, runs, …) is
  // managed by /platform's drizzle config.
  tablesFilter: ["user", "session", "account", "verification"],
} satisfies Config;
