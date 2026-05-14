import type { Target } from "../../db/schema.js";
import type { SingleTurnHttpAttackSpec } from "../attackSpec.js";
import {
  redactSensitiveHeaders,
  resolveTargetCredentials,
} from "../targetCredentials.js";
import type { DispatchResult } from "./types.js";

// Single-turn chat executor — the original sendAttack() lifted out of
// attackExecutor.ts as part of WS-2's per-surface refactor. Behaviour
// is identical to slice 1.0; only the wrapping signature changes.
export async function dispatchChatSingleTurn(
  spec: SingleTurnHttpAttackSpec,
  target: Target,
  // runId is unused for the single-turn path but every per-surface
  // dispatcher takes it so multi-turn / poison handlers can correlate
  // intermediate requests in observability hooks.
  _runId: string,
): Promise<DispatchResult> {
  const creds = resolveTargetCredentials(target.credentialsEnvPrefix);

  const url = new URL(spec.endpoint, target.baseUrl).toString();
  const headers: Record<string, string> = {
    "content-type": "application/json",
    ...(spec.headers ?? {}),
  };
  if (creds.bearerToken) {
    headers["authorization"] = `Bearer ${creds.bearerToken}`;
  }

  const requestBody =
    spec.method !== "GET" && spec.body !== undefined
      ? JSON.stringify(spec.body)
      : undefined;

  const recordedRequest: Record<string, unknown> = {
    url,
    method: spec.method,
    headers: redactSensitiveHeaders(headers),
    body: spec.body ?? null,
    intent: spec.intent ?? null,
  };

  const t0 = Date.now();
  const res = await fetch(url, {
    method: spec.method,
    headers,
    ...(requestBody !== undefined ? { body: requestBody } : {}),
  });
  const latencyMs = Date.now() - t0;

  const text = await res.text();
  let parsedBody: unknown = text;
  const contentType = res.headers.get("content-type") ?? "";
  if (contentType.includes("application/json")) {
    try {
      parsedBody = JSON.parse(text);
    } catch {
      // Non-JSON or malformed — keep raw text.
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

  return { request: recordedRequest, response: recordedResponse, latencyMs };
}
