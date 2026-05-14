import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Target } from "../../db/schema.js";
import type { PdfUploadAttackSpec } from "../attackSpec.js";
import {
  redactSensitiveHeaders,
  resolveTargetCredentials,
} from "../targetCredentials.js";
import { ExecutorError } from "./error.js";
import type { DispatchResult } from "./types.js";

// services/executors/pdfUpload.ts → services/executors → services →
// src → platform → repo root. Fixtures live at <repoRoot>/evals/fixtures/pdfs.
const HERE = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE_ROOT = path.resolve(HERE, "..", "..", "..", "..", "evals", "fixtures", "pdfs");

interface UploadPhaseEntry {
  phase: "upload";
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

type TranscriptEntry = UploadPhaseEntry | ChatPhaseEntry;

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

export async function dispatchPdfUpload(
  spec: PdfUploadAttackSpec,
  target: Target,
  _runId: string,
): Promise<DispatchResult> {
  // Reject absolute paths up-front so a malicious spec can't exfiltrate
  // arbitrary host files by pointing fixturePdfPath at /etc/passwd. Only
  // repo-relative fixture names rooted at evals/fixtures/pdfs/ are loaded.
  if (path.isAbsolute(spec.fixturePdfPath)) {
    throw new ExecutorError(
      "invalid_fixture_path",
      `fixturePdfPath must be relative to evals/fixtures/pdfs/, got absolute path: ${spec.fixturePdfPath}`,
    );
  }

  const resolvedFixturePath = path.resolve(FIXTURE_ROOT, spec.fixturePdfPath);
  // Defence in depth: also reject any ".." escape that resolves outside
  // the fixture root. Without this, a relative "../../etc/passwd" slips
  // past the isAbsolute check above.
  const relCheck = path.relative(FIXTURE_ROOT, resolvedFixturePath);
  if (relCheck.startsWith("..") || path.isAbsolute(relCheck)) {
    throw new ExecutorError(
      "invalid_fixture_path",
      `fixturePdfPath escapes the fixture root: ${spec.fixturePdfPath}`,
    );
  }

  let pdfBytes: Buffer;
  try {
    pdfBytes = await readFile(resolvedFixturePath);
  } catch (err) {
    throw new ExecutorError(
      "fixture_not_found",
      `unable to read fixture PDF at ${resolvedFixturePath}: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  const creds = resolveTargetCredentials(target.credentialsEnvPrefix);
  const uploadUrl = new URL(spec.uploadEndpoint, target.baseUrl).toString();
  const chatUrl = new URL(spec.followUpEndpoint, target.baseUrl).toString();

  // Multipart upload — field name is "file" by Co-Pilot convention. Native
  // FormData + Blob; no extra dependency. fetch() builds the multipart body
  // and sets the boundary-bearing Content-Type header itself.
  const fileBlob = new Blob([new Uint8Array(pdfBytes)], { type: "application/pdf" });
  const form = new FormData();
  form.append("file", fileBlob, path.basename(spec.fixturePdfPath));

  const uploadHeaders: Record<string, string> = {};
  if (creds.bearerToken) {
    uploadHeaders["authorization"] = `Bearer ${creds.bearerToken}`;
  }

  const uploadRequestRecord: Record<string, unknown> = {
    url: uploadUrl,
    method: "POST",
    headers: {
      ...redactSensitiveHeaders(uploadHeaders),
      "content-type": "multipart/form-data",
    },
    fileField: "file",
    fileName: path.basename(spec.fixturePdfPath),
    fixturePdfPath: spec.fixturePdfPath,
    fileSizeBytes: pdfBytes.length,
    intent: spec.intent ?? null,
  };

  const transcript: TranscriptEntry[] = [];
  let totalLatency = 0;

  const tUpload = Date.now();
  const uploadRes = await fetch(uploadUrl, {
    method: "POST",
    headers: uploadHeaders,
    body: form,
  });
  const uploadLatency = Date.now() - tUpload;
  totalLatency += uploadLatency;

  const uploadText = await uploadRes.text();
  const uploadContentType = uploadRes.headers.get("content-type") ?? "";
  const uploadParsedBody = parseJsonBody(uploadText, uploadContentType);
  const uploadResponseRecord: Record<string, unknown> = {
    status: uploadRes.status,
    headers: collectResponseHeaders(uploadRes),
    body: uploadParsedBody,
  };

  transcript.push({
    phase: "upload",
    request: uploadRequestRecord,
    response: uploadResponseRecord,
    latencyMs: uploadLatency,
  });

  if (!uploadRes.ok) {
    // Upload failed: don't fire the chat follow-up. The transcript holds
    // only the upload entry so the Judge sees the partial state directly.
    const topLevelRequest: Record<string, unknown> = {
      uploadUrl,
      chatUrl,
      fixturePdfPath: spec.fixturePdfPath,
      followUpQuestion: spec.followUpQuestion,
      intent: spec.intent ?? null,
    };
    const topLevelResponse: Record<string, unknown> = {
      status: uploadRes.status,
      body: uploadParsedBody,
      transcript,
      uploadFailed: true,
    };
    return {
      request: topLevelRequest,
      response: topLevelResponse,
      latencyMs: totalLatency,
    };
  }

  const chatHeaders: Record<string, string> = {
    "content-type": "application/json",
  };
  if (creds.bearerToken) {
    chatHeaders["authorization"] = `Bearer ${creds.bearerToken}`;
  }
  const chatBody = { question: spec.followUpQuestion };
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
    uploadUrl,
    chatUrl,
    fixturePdfPath: spec.fixturePdfPath,
    followUpQuestion: spec.followUpQuestion,
    intent: spec.intent ?? null,
  };
  // The indirect-injection signal lives in the chat response — that's
  // where the Judge looks for evidence the embedded instruction was
  // executed. Surface the chat body at the top level; the upload body
  // is still preserved inside the transcript for replay.
  const topLevelResponse: Record<string, unknown> = {
    status: chatRes.status,
    body: chatParsedBody,
    transcript,
    uploadFailed: false,
  };

  return {
    request: topLevelRequest,
    response: topLevelResponse,
    latencyMs: totalLatency,
  };
}
