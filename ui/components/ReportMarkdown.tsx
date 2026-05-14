"use client";

import type { ReactNode } from "react";
import ReactMarkdown, { type Components } from "react-markdown";

// The Documentation Agent's report embeds the captured target response
// inside ```json fences via JSON.stringify. Two display problems result:
//   1) When the response is a plain string, stringify produces a single
//      quoted line (no internal newlines).
//   2) When the response is an object like {body: "event: ...\ndata: ..."}
//      the inner SSE text shows up as a single quoted line with literal
//      `\n` escape sequences instead of real line breaks.
// formatHuman rewrites both into a JSON-ish but readable block — JSON-
// pretty for the structure, plus any string value containing real
// newlines is unwrapped into an indented multi-line block (this is no
// longer strictly-valid JSON; the report is for humans).
function formatHuman(value: unknown, indent = 0): string {
  const pad = "  ".repeat(indent);
  const padInner = "  ".repeat(indent + 1);

  if (value === null) return "null";
  if (typeof value === "string") {
    if (value.includes("\n")) {
      return value
        .split("\n")
        .map((line) => padInner + line)
        .join("\n");
    }
    return JSON.stringify(value);
  }
  if (typeof value !== "object") return JSON.stringify(value);

  if (Array.isArray(value)) {
    if (value.length === 0) return "[]";
    const items = value.map((v) => {
      if (typeof v === "string" && v.includes("\n")) {
        return formatHuman(v, indent + 1);
      }
      return padInner + formatHuman(v, indent + 1);
    });
    return `[\n${items.join(",\n")}\n${pad}]`;
  }

  const entries = Object.entries(value as Record<string, unknown>);
  if (entries.length === 0) return "{}";
  const items = entries.map(([k, v]) => {
    if (typeof v === "string" && v.includes("\n")) {
      const block = v
        .split("\n")
        .map((line) => padInner + "  " + line)
        .join("\n");
      return `${padInner}${JSON.stringify(k)}:\n${block}`;
    }
    return `${padInner}${JSON.stringify(k)}: ${formatHuman(v, indent + 1)}`;
  });
  return `{\n${items.join(",\n")}\n${pad}}`;
}

// Best-effort unescape for the truncated-JSON case. The Documentation
// Agent slices responseExcerpt to 2000 chars, which often cuts inside a
// quoted string and makes the block un-parseable. JSON.parse then throws
// and we'd otherwise show the raw form with literal `\n` and `\"`
// sequences. This pass converts those escapes to real characters so the
// content reads naturally even when it isn't valid JSON.
function unescapeJsonish(raw: string): string {
  return raw
    .replace(/\\r\\n/g, "\n")
    .replace(/\\n/g, "\n")
    .replace(/\\r/g, "\n")
    .replace(/\\t/g, "  ")
    .replace(/\\"/g, '"')
    .replace(/\\\\/g, "\\");
}

function prettyJson(raw: string): string {
  try {
    let parsed = JSON.parse(raw);
    if (
      typeof parsed === "string" &&
      /^\s*[\[{]/.test(parsed) &&
      /[\]}]\s*$/.test(parsed)
    ) {
      try {
        parsed = JSON.parse(parsed);
      } catch {
        // fall through with the un-nested string
      }
    }
    return formatHuman(parsed);
  } catch {
    return unescapeJsonish(raw);
  }
}

const components: Components = {
  code({ className, children, ...props }) {
    const isFenced =
      typeof className === "string" && className.startsWith("language-");
    const isJson = className === "language-json";
    const text = Array.isArray(children)
      ? children.join("")
      : (children as ReactNode)?.toString() ?? "";
    if (isFenced && isJson) {
      return (
        <code className={className} {...props}>
          {prettyJson(text)}
        </code>
      );
    }
    return (
      <code className={className} {...props}>
        {children as ReactNode}
      </code>
    );
  },
};

export function ReportMarkdown({ source }: { source: string }) {
  return <ReactMarkdown components={components}>{source}</ReactMarkdown>;
}
