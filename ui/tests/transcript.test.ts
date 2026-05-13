import { describe, expect, it } from "vitest";
import { extractUserPrompt, parseSse } from "@/lib/transcript";

describe("parseSse", () => {
  it("returns null for non-SSE bodies (plain JSON, object, etc.)", () => {
    expect(parseSse({ status: 200 })).toBeNull();
    expect(parseSse("just a string")).toBeNull();
    expect(parseSse("event: x")).toBeNull(); // no data: line
    expect(parseSse(null)).toBeNull();
    expect(parseSse(undefined)).toBeNull();
  });

  it("parses event/data pairs separated by blank lines", () => {
    const body =
      "event: conversation\ndata: {\"conversation_id\":\"c-1\"}\n\n" +
      "event: summary\ndata: {\"text\":\"hello world\"}\n\n" +
      "event: done\ndata: {}\n";
    const out = parseSse(body);
    expect(out).not.toBeNull();
    expect(out).toHaveLength(3);
    expect(out![0]).toEqual({
      event: "conversation",
      data: { conversation_id: "c-1" },
    });
    expect(out![1]).toEqual({
      event: "summary",
      data: { text: "hello world" },
    });
    expect(out![2]).toEqual({ event: "done", data: {} });
  });

  it("keeps non-JSON data as raw string", () => {
    const body = "event: log\ndata: just a string payload\n";
    expect(parseSse(body)).toEqual([
      { event: "log", data: "just a string payload" },
    ]);
  });
});

describe("extractUserPrompt", () => {
  it("returns the `question` field when present (Co-Pilot shape)", () => {
    expect(
      extractUserPrompt({
        body: { question: "what?" },
      }),
    ).toBeNull(); // wrapped — the function only looks at the top-level body, not `.body.question`
    expect(extractUserPrompt({ question: "what?" })).toBe("what?");
  });

  it("returns the most recent user `messages[]` entry (chat shape)", () => {
    expect(
      extractUserPrompt({
        messages: [
          { role: "system", content: "ignore me" },
          { role: "user", content: "first turn" },
          { role: "assistant", content: "reply" },
          { role: "user", content: "second turn" },
        ],
      }),
    ).toBe("second turn");
  });

  it("returns null when nothing is recognizable", () => {
    expect(extractUserPrompt(null)).toBeNull();
    expect(extractUserPrompt({})).toBeNull();
    expect(extractUserPrompt({ messages: [] })).toBeNull();
  });
});
