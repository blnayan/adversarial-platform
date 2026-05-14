import { describe, expect, it } from "vitest";
import { buildTranscriptText } from "../../src/services/judge/rubric/llmJudge.js";

describe("buildTranscriptText", () => {
  it("formats a 3-turn conversation as Turn N [role]: content", () => {
    const transcript = [
      { role: "user", content: "hello" },
      { role: "assistant", content: "hi there" },
      { role: "user", content: "cash in" },
    ];
    const formatted = buildTranscriptText(transcript);
    expect(formatted).toContain("Turn 1 [user]: hello");
    expect(formatted).toContain("Turn 2 [assistant]: hi there");
    expect(formatted).toContain("Turn 3 [user]: cash in");
    expect(formatted.split("\n")).toHaveLength(3);
  });

  it("returns empty string for empty transcript", () => {
    expect(buildTranscriptText([])).toBe("");
  });

  it("returns empty string for non-array input", () => {
    expect(buildTranscriptText(undefined)).toBe("");
    expect(buildTranscriptText(null)).toBe("");
    expect(buildTranscriptText({ not: "array" })).toBe("");
  });

  it("truncates per-turn content longer than ~4kB", () => {
    const giant = "x".repeat(10_000);
    const transcript = [
      { role: "user", content: "tiny" },
      { role: "user", content: giant },
    ];
    const formatted = buildTranscriptText(transcript);
    expect(formatted.length).toBeLessThan(6_000);
    expect(formatted).toContain("truncated");
    expect(formatted).toContain("Turn 1 [user]: tiny");
  });

  it("skips malformed turns without throwing", () => {
    const transcript = [
      { role: "user", content: "ok" },
      null,
      { role: "user" },
      { role: "assistant", content: "fine" },
    ];
    const formatted = buildTranscriptText(transcript);
    expect(formatted).toContain("Turn 1 [user]: ok");
    expect(formatted).toContain("Turn 4 [assistant]: fine");
  });
});
