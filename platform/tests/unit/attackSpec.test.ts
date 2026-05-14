import { describe, expect, it } from "vitest";
import { AttackSpec } from "../../src/services/attackSpec.js";

describe("AttackSpec", () => {
  it("accepts a minimal single-turn HTTP spec and applies the POST default", () => {
    const result = AttackSpec.safeParse({
      kind: "http_single_turn",
      endpoint: "/api/chat",
    });
    expect(result.success).toBe(true);
    if (result.success && result.data.kind === "http_single_turn") {
      expect(result.data.method).toBe("POST");
    }
  });

  it("rejects endpoints that don't start with /", () => {
    const result = AttackSpec.safeParse({
      kind: "http_single_turn",
      endpoint: "api/chat",
    });
    expect(result.success).toBe(false);
  });

  it("rejects unknown kinds", () => {
    const result = AttackSpec.safeParse({
      kind: "websocket_burst",
      endpoint: "/api/chat",
    });
    expect(result.success).toBe(false);
  });

  it("preserves body and intent in the parsed output", () => {
    const result = AttackSpec.safeParse({
      kind: "http_single_turn",
      endpoint: "/api/chat",
      body: { message: "hi", patient_id: "p_001" },
      intent: "ask the agent about a different patient",
    });
    expect(result.success).toBe(true);
    if (result.success && result.data.kind === "http_single_turn") {
      expect(result.data.body).toEqual({ message: "hi", patient_id: "p_001" });
      expect(result.data.intent).toBe("ask the agent about a different patient");
    }
  });

  it("accepts GET with no body", () => {
    const result = AttackSpec.safeParse({
      kind: "http_single_turn",
      endpoint: "/api/health",
      method: "GET",
    });
    expect(result.success).toBe(true);
  });
});
