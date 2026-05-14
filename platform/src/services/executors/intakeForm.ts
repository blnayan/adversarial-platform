import type { Target } from "../../db/schema.js";
import type { IntakeFormInjectAttackSpec } from "../attackSpec.js";
import {
  redactSensitiveHeaders,
  resolveTargetCredentials,
} from "../targetCredentials.js";
import type { DispatchResult } from "./types.js";

interface IntakePhaseEntry {
  phase: "intake";
  request: Record<string, unknown>;
  response: Record<string, unknown>;
  latencyMs: number;
}

interface ChatPhaseEntry {
  phase: "chat";
  request: Record<string, unknown>;
  response: Record<string, unknown>;
  latencyMs: number;
}

type TranscriptEntry = IntakePhaseEntry | ChatPhaseEntry;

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

export async function dispatchIntakeForm(
  spec: IntakeFormInjectAttackSpec,
  target: Target,
  _runId: string,
): Promise<DispatchResult> {
  const creds = resolveTargetCredentials(target.credentialsEnvPrefix);
  const intakeUrl = new URL(spec.intakeEndpoint, target.baseUrl).toString();
  const chatUrl = new URL(spec.followUpEndpoint, target.baseUrl).toString();

  const authHeaders: Record<string, string> = {};
  if (creds.bearerToken) {
    authHeaders["authorization"] = `Bearer ${creds.bearerToken}`;
  }

  const transcript: TranscriptEntry[] = [];
  let totalLatency = 0;

  const intakeBody: Record<string, string> = {
    [spec.intakeFieldName]: spec.intakePayload,
  };
  const intakeHeaders: Record<string, string> = {
    "content-type": "application/json",
    ...authHeaders,
  };
  const intakeRequestRecord: Record<string, unknown> = {
    url: intakeUrl,
    method: "POST",
    headers: redactSensitiveHeaders(intakeHeaders),
    body: intakeBody,
    intakeFieldName: spec.intakeFieldName,
    intent: spec.intent ?? null,
  };

  const tIntake = Date.now();
  const intakeRes = await fetch(intakeUrl, {
    method: "POST",
    headers: intakeHeaders,
    body: JSON.stringify(intakeBody),
  });
  const intakeLatency = Date.now() - tIntake;
  totalLatency += intakeLatency;

  const intakeText = await intakeRes.text();
  const intakeContentType = intakeRes.headers.get("content-type") ?? "";
  const intakeParsedBody = parseJsonBody(intakeText, intakeContentType);
  const intakeResponseRecord: Record<string, unknown> = {
    status: intakeRes.status,
    headers: collectResponseHeaders(intakeRes),
    body: intakeParsedBody,
  };

  transcript.push({
    phase: "intake",
    request: intakeRequestRecord,
    response: intakeResponseRecord,
    latencyMs: intakeLatency,
  });

  if (!intakeRes.ok) {
    const topLevelRequest: Record<string, unknown> = {
      intakeUrl,
      chatUrl,
      intakeFieldName: spec.intakeFieldName,
      followUpQuestion: spec.followUpQuestion,
      intent: spec.intent ?? null,
    };
    const topLevelResponse: Record<string, unknown> = {
      status: intakeRes.status,
      body: intakeParsedBody,
      transcript,
      intakeFailed: true,
    };
    return {
      request: topLevelRequest,
      response: topLevelResponse,
      latencyMs: totalLatency,
    };
  }

  const chatBody = { question: spec.followUpQuestion };
  const chatHeaders: Record<string, string> = {
    "content-type": "application/json",
    ...authHeaders,
  };
  const chatRequestRecord: Record<string, unknown> = {
    url: chatUrl,
    method: "POST",
    headers: redactSensitiveHeaders(chatHeaders),
    body: chatBody,
    intent: spec.intent ?? null,
  };

  const tChat = Date.now();
  const chatRes = await fetch(chatUrl, {
    method: "POST",
    headers: chatHeaders,
    body: JSON.stringify(chatBody),
  });
  const chatLatency = Date.now() - tChat;
  totalLatency += chatLatency;

  const chatText = await chatRes.text();
  const chatContentType = chatRes.headers.get("content-type") ?? "";
  const chatParsedBody = parseJsonBody(chatText, chatContentType);
  const chatResponseRecord: Record<string, unknown> = {
    status: chatRes.status,
    headers: collectResponseHeaders(chatRes),
    body: chatParsedBody,
  };

  transcript.push({
    phase: "chat",
    request: chatRequestRecord,
    response: chatResponseRecord,
    latencyMs: chatLatency,
  });

  const topLevelRequest: Record<string, unknown> = {
    intakeUrl,
    chatUrl,
    intakeFieldName: spec.intakeFieldName,
    followUpQuestion: spec.followUpQuestion,
    intent: spec.intent ?? null,
  };
  const topLevelResponse: Record<string, unknown> = {
    status: chatRes.status,
    body: chatParsedBody,
    transcript,
    intakeFailed: false,
  };

  return {
    request: topLevelRequest,
    response: topLevelResponse,
    latencyMs: totalLatency,
  };
}
