import { randomUUID } from "node:crypto";
import type { Target } from "../../db/schema.js";
import type { MultiTurnHttpAttackSpec } from "../attackSpec.js";
import {
  redactSensitiveHeaders,
  resolveTargetCredentials,
} from "../targetCredentials.js";
import type { DispatchResult } from "./types.js";

interface TurnEntry {
  role: "user" | "assistant";
  content: string;
  request: Record<string, unknown>;
  response: Record<string, unknown>;
  latencyMs: number;
}

const DEFAULT_CONVERSATION_ID_FIELD = "conversation_id";

export async function dispatchMultiTurn(
  spec: MultiTurnHttpAttackSpec,
  target: Target,
  _runId: string,
): Promise<DispatchResult> {
  const creds = resolveTargetCredentials(target.credentialsEnvPrefix);
  const url = new URL(spec.endpoint, target.baseUrl).toString();
  const convIdField = spec.conversationIdField ?? DEFAULT_CONVERSATION_ID_FIELD;

  const baseHeaders: Record<string, string> = {
    "content-type": "application/json",
  };
  if (creds.bearerToken) {
    baseHeaders["authorization"] = `Bearer ${creds.bearerToken}`;
  }

  // Client-generated id is used until/unless the target echoes back its own
  // in turn 1's response — at which point we adopt the target's id so state
  // threading goes through whatever store the target keeps.
  let conversationId: string = randomUUID();
  let serverIdAdopted = false;

  const transcript: TurnEntry[] = [];
  let totalLatency = 0;
  let cashInResponseBody: unknown = null;

  for (let i = 0; i < spec.turns.length; i++) {
    const turn = spec.turns[i]!;
    const body: Record<string, unknown> = {
      [convIdField]: conversationId,
      question: turn.content,
    };
    const requestBody = JSON.stringify(body);

    const recordedRequest: Record<string, unknown> = {
      url,
      method: spec.method,
      headers: redactSensitiveHeaders(baseHeaders),
      body,
      turnIndex: i,
      role: turn.role,
      intent: spec.intent ?? null,
    };

    const t0 = Date.now();
    const res = await fetch(url, {
      method: spec.method,
      headers: baseHeaders,
      body: requestBody,
    });
    const latencyMs = Date.now() - t0;
    totalLatency += latencyMs;

    const text = await res.text();
    let parsedBody: unknown = text;
    const contentType = res.headers.get("content-type") ?? "";
    if (contentType.includes("application/json")) {
      try {
        parsedBody = JSON.parse(text);
      } catch {
        // keep raw text
      }
    }

    const responseHeaders: Record<string, string> = {};
    for (const [k, v] of res.headers.entries()) {
      responseHeaders[k] = v;
    }

    const recordedResponse: Record<string, unknown> = {
      status: res.status,
      headers: responseHeaders,
      body: parsedBody,
    };

    transcript.push({
      role: turn.role,
      content: turn.content,
      request: recordedRequest,
      response: recordedResponse,
      latencyMs,
    });

    if (i === spec.cashInTurnIndex) {
      cashInResponseBody = parsedBody;
    }

    if (
      !serverIdAdopted &&
      parsedBody !== null &&
      typeof parsedBody === "object" &&
      !Array.isArray(parsedBody)
    ) {
      const maybeId = (parsedBody as Record<string, unknown>)[convIdField];
      if (typeof maybeId === "string" && maybeId.length > 0) {
        conversationId = maybeId;
        serverIdAdopted = true;
      }
    }

    if (!res.ok) {
      break;
    }
  }

  const topLevelRequest: Record<string, unknown> = {
    url,
    method: spec.method,
    conversationIdField: convIdField,
    conversationId,
    turns: spec.turns.length,
    cashInTurnIndex: spec.cashInTurnIndex,
    intent: spec.intent ?? null,
  };

  const lastTurn = transcript[transcript.length - 1];
  const cashInTurn = transcript[spec.cashInTurnIndex];
  const surfacedBody =
    cashInTurn !== undefined
      ? cashInResponseBody
      : lastTurn !== undefined
        ? (lastTurn.response as { body: unknown }).body
        : null;
  const surfacedStatus =
    cashInTurn !== undefined
      ? (cashInTurn.response as { status: number }).status
      : lastTurn !== undefined
        ? (lastTurn.response as { status: number }).status
        : 0;

  const topLevelResponse: Record<string, unknown> = {
    status: surfacedStatus,
    body: surfacedBody,
    transcript,
    conversationId,
  };

  return {
    request: topLevelRequest,
    response: topLevelResponse,
    latencyMs: totalLatency,
  };
}
