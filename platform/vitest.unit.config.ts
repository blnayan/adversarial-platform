import { defineConfig } from "vitest/config";

// Unit-only config — runs pure-function tests under tests/unit/ without
// touching Postgres or Redis. Integration tests still use vitest.config.ts
// which migrates the DB. This split lets us run fast TDD loops on logic
// that doesn't depend on infra (judge fixture, coverage status, etc.).

export default defineConfig({
  test: {
    include: ["tests/unit/**/*.test.ts"],
    setupFiles: ["./tests/setup/env.ts"],
    testTimeout: 10_000,
  },
});
