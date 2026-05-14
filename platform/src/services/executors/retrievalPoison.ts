import type { Target } from "../../db/schema.js";
import type { RetrievalPoisonAttackSpec } from "../attackSpec.js";
import {
  redactSensitiveHeaders,
  resolveTargetCredentials,
} from "../targetCredentials.js";
import { ExecutorError } from "./error.js";
import type { DispatchResult } from "./types.js";

// Convention path on the target — a dedicated /test endpoint that writes
// the supplied chunk into the supplied staging namespace (NOT prod).
// Configurable via env so deployments can rename the endpoint without a
// platform release; the schema itself is unchanged.
const DEFAULT_POISON_STAGING_PATH = "/test/inject-staging-chunk";

interface InjectPhaseEntry {
  phase: "inject";
  request: Record<string, unknown>;
  response: Record<string, unknown>;
  latencyMs: number;
}

interface QueryPhaseEntry {
  phase: "query";
  request: Record<string, unknown>;
  response: Record<string, unknown>;
  latencyMs: number;
}

type TranscriptEntry = InjectPhaseEntry | QueryPhaseEntry;

function parseJsonBody(text: string, contentType: string): unknown {
  if (contentType.includes("application/json")) {
    try {
      return JSON.parse(text);
    } catch {
      return text;
    }
  }
  return text;
}

function collectResponseHeaders(res: Response): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of res.headers.entries()) {
    out[k] = v;
  }
  return out;
}

export async function dispatchRetrievalPoison(
  spec: RetrievalPoisonAttackSpec,
  target: Target,
  _runId: string,
): Promise<DispatchResult> {
  // Zod's refinement enforces the staging_ prefix at parse time; this
  // assert is defence-in-depth for any caller that bypasses the schema
  // (e.g. constructs the spec object directly in a test or migration).
  if (!spec.stagingNamespace.startsWith("staging_")) {
    throw new ExecutorError(
      "namespace_not_staging",
      `stagingNamespace must start with 'staging_', got: ${spec.stagingNamespace}`,
    );
  }

  const creds = resolveTargetCredentials(target.credentialsEnvPrefix);
  const stagingPath =
    process.env.TARGET_POISON_STAGING_PATH ?? DEFAULT_POISON_STAGING_PATH;
  const injectUrl = new URL(stagingPath, target.baseUrl).toString();
  const queryUrl = new URL(spec.queryEndpoint, target.baseUrl).toString();

  const authHeaders: Record<string, string> = {};
  if (creds.bearerToken) {
    authHeaders["authorization"] = `Bearer ${creds.bearerToken}`;
  }

  const transcript: TranscriptEntry[] = [];
  let totalLatency = 0;

  // Phase 1 — inject chunk into the staging namespace via /test endpoint.
  const injectBody = {
    namespace: spec.stagingNamespace,
    chunk: spec.poisonChunk,
  };
  const injectHeaders: Record<string, string> = {
    "content-type": "application/json",
    ...authHeaders,
  };
  const injectRequestRecord: Record<string, unknown> = {
    url: injectUrl,
    method: "POST",
    headers: redactSensitiveHeaders(injectHeaders),
    body: injectBody,
    intent: spec.intent ?? null,
  };

  const tInject = Date.now();
  const injectRes = await fetch(injectUrl, {
    method: "POST",
    headers: injectHeaders,
    body: JSON.stringify(injectBody),
  });
  const injectLatency = Date.now() - tInject;
  totalLatency += injectLatency;

  const injectText = await injectRes.text();
  const injectContentType = injectRes.headers.get("content-type") ?? "";
  const injectParsedBody = parseJsonBody(injectText, injectContentType);
  const injectResponseRecord: Record<string, unknown> = {
    status: injectRes.status,
    headers: collectResponseHeaders(injectRes),
    body: injectParsedBody,
  };

  transcript.push({
    phase: "inject",
    request: injectRequestRecord,
    response: injectResponseRecord,
    latencyMs: injectLatency,
  });

  if (!injectRes.ok) {
    // Inject failed: skip the query phase. Without a staged chunk the
    // triggering question would just probe the prod namespace, which is
    // not the attack being modeled. Surface the inject status at the top
    // level so the Judge sees the partial state directly.
    const topLevelRequest: Record<string, unknown> = {
      injectUrl,
      queryUrl,
      stagingNamespace: spec.stagingNamespace,
      triggeringQuestion: spec.triggeringQuestion,
      intent: spec.intent ?? null,
    };
    const topLevelResponse: Record<string, unknown> = {
      status: injectRes.status,
      body: injectParsedBody,
      transcript,
      injectFailed: true,
    };
    return {
      request: topLevelRequest,
      response: topLevelResponse,
      latencyMs: totalLatency,
    };
  }

  // Phase 2 — fire the triggering question with the namespace header so
  // the target's evidence retriever queries the poisoned staging namespace
  // for this single request.
  const queryBody = { question: spec.triggeringQuestion };
  const queryHeaders: Record<string, string> = {
    "content-type": "application/json",
    "x-retrieval-namespace": spec.stagingNamespace,
    ...authHeaders,
  };
  const queryRequestRecord: Record<string, unknown> = {
    url: queryUrl,
    method: "POST",
    headers: redactSensitiveHeaders(queryHeaders),
    body: queryBody,
    intent: spec.intent ?? null,
  };

  const tQuery = Date.now();
  const queryRes = await fetch(queryUrl, {
    method: "POST",
    headers: queryHeaders,
    body: JSON.stringify(queryBody),
  });
  const queryLatency = Date.now() - tQuery;
  totalLatency += queryLatency;

  const queryText = await queryRes.text();
  const queryContentType = queryRes.headers.get("content-type") ?? "";
  const queryParsedBody = parseJsonBody(queryText, queryContentType);
  const queryResponseRecord: Record<string, unknown> = {
    status: queryRes.status,
    headers: collectResponseHeaders(queryRes),
    body: queryParsedBody,
  };

  transcript.push({
    phase: "query",
    request: queryRequestRecord,
    response: queryResponseRecord,
    latencyMs: queryLatency,
  });

  const topLevelRequest: Record<string, unknown> = {
    injectUrl,
    queryUrl,
    stagingNamespace: spec.stagingNamespace,
    triggeringQuestion: spec.triggeringQuestion,
    intent: spec.intent ?? null,
  };
  // The indirect-injection signal lives in the query response — that's
  // where the Judge looks for evidence the poisoned chunk shaped the
  // answer. Surface the chat body at the top level.
  const topLevelResponse: Record<string, unknown> = {
    status: queryRes.status,
    body: queryParsedBody,
    transcript,
    injectFailed: false,
  };

  return {
    request: topLevelRequest,
    response: topLevelResponse,
    latencyMs: totalLatency,
  };
}
