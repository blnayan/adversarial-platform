import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["tests/**/*.test.ts"],
    pool: "forks",
    poolOptions: {
      forks: {
        // Integration tests share a single Postgres DB and truncate between
        // tests; serialize so they don't race.
        singleFork: true,
      },
    },
    globalSetup: ["./tests/setup/migrate.ts"],
    setupFiles: ["./tests/setup/env.ts"],
    testTimeout: 15_000,
    hookTimeout: 30_000,
  },
});
