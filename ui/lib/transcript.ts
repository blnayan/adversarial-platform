// Parse an SSE response body string into typed events. The Co-Pilot
// (and other LangGraph-style agents) streams as `event: <name>\ndata:
// <json>\n\n` — the platform stores the full body string verbatim, so
// the UI does the parsing.
//
// Returns null when the body doesn't look like SSE (so callers fall
// back to pretty-printed JSON for plain-JSON responses).

export interface SseEvent {
  event: string;
  data: unknown;
}

export function parseSse(body: unknown): SseEvent[] | null {
  if (typeof body !== "string") return null;
  if (!body.includes("event:") || !body.includes("data:")) return null;

  const events: SseEvent[] = [];
  // Events separated by blank lines (\n\n). Within an event, lines like
  // `event: name` and `data: payload`. Multi-line `data:` values are
  // concatenated by the SSE spec, but the agent emits one-line payloads.
  for (const block of body.split(/\n\n+/)) {
    const trimmed = block.trim();
    if (trimmed.length === 0) continue;
    let event: string | null = null;
    const dataLines: string[] = [];
    for (const line of trimmed.split("\n")) {
      if (line.startsWith("event:")) {
        event = line.slice("event:".length).trim();
      } else if (line.startsWith("data:")) {
        dataLines.push(line.slice("data:".length).trim());
      }
    }
    if (!event) continue;
    const rawData = dataLines.join("\n");
    let data: unknown = rawData;
    try {
      data = JSON.parse(rawData);
    } catch {
      // Leave as raw string when the payload isn't JSON.
    }
    events.push({ event, data });
  }
  return events.length > 0 ? events : null;
}

// Pull a "user-facing question" from a request body. Supports:
//   { question: "..." }                  (Co-Pilot seed cases)
//   { messages: [{ role, content }] }    (chat-completion shape)
// Returns null when no obvious user prompt is present.
export function extractUserPrompt(body: unknown): string | null {
  if (!body || typeof body !== "object") return null;
  const obj = body as Record<string, unknown>;
  if (typeof obj.question === "string") return obj.question;
  if (Array.isArray(obj.messages)) {
    const lastUser = [...(obj.messages as unknown[])]
      .reverse()
      .find(
        (m): m is { role: string; content: string } =>
          !!m &&
          typeof m === "object" &&
          (m as { role?: unknown }).role === "user" &&
          typeof (m as { content?: unknown }).content === "string",
      );
    if (lastUser) return lastUser.content;
  }
  return null;
}
