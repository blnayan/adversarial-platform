import { afterEach, describe, expect, it } from "vitest";
import {
  redactSensitiveHeaders,
  resolveTargetCredentials,
} from "../../src/services/targetCredentials.js";

describe("resolveTargetCredentials", () => {
  const toCleanup: string[] = [];
  afterEach(() => {
    for (const k of toCleanup) delete process.env[k];
    toCleanup.length = 0;
  });

  it("returns the bearer token from <PREFIX>_BEARER_TOKEN", () => {
    process.env["TEST_PFX_BEARER_TOKEN"] = "tok-abc";
    toCleanup.push("TEST_PFX_BEARER_TOKEN");
    expect(resolveTargetCredentials("TEST_PFX")).toEqual({ bearerToken: "tok-abc" });
  });

  it("returns {} when the env var is unset", () => {
    expect(resolveTargetCredentials("UNSET_PREFIX_DOES_NOT_EXIST")).toEqual({});
  });

  it("ignores empty-string env values", () => {
    process.env["TEST_PFX2_BEARER_TOKEN"] = "";
    toCleanup.push("TEST_PFX2_BEARER_TOKEN");
    expect(resolveTargetCredentials("TEST_PFX2")).toEqual({});
  });
});

describe("redactSensitiveHeaders", () => {
  it("redacts authorization, cookie, x-api-key, x-auth-token (case-insensitive)", () => {
    const out = redactSensitiveHeaders({
      Authorization: "Bearer secret",
      cookie: "session=abc",
      "X-API-KEY": "key-1",
      "x-auth-token": "tok-2",
      "content-type": "application/json",
    });
    expect(out["Authorization"]).toBe("[REDACTED]");
    expect(out["cookie"]).toBe("[REDACTED]");
    expect(out["X-API-KEY"]).toBe("[REDACTED]");
    expect(out["x-auth-token"]).toBe("[REDACTED]");
    expect(out["content-type"]).toBe("application/json");
  });

  it("returns a new object (does not mutate input)", () => {
    const input = { authorization: "Bearer x" };
    const out = redactSensitiveHeaders(input);
    expect(input["authorization"]).toBe("Bearer x");
    expect(out["authorization"]).toBe("[REDACTED]");
  });
});
