import Fastify, { type FastifyInstance } from "fastify";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { Target } from "../../src/db/schema.js";
import type { PdfUploadAttackSpec } from "../../src/services/attackSpec.js";
import { ExecutorError } from "../../src/services/executors/error.js";
import { dispatchPdfUpload } from "../../src/services/executors/pdfUpload.js";

interface RecordedRequest {
  url: string;
  method: string;
  contentType: string;
  rawBody: Buffer;
  parsedJson: unknown;
}

interface PdfUploadStub {
  url: string;
  recorder: { requests: RecordedRequest[] };
  setUploadResponder: (
    fn: (req: RecordedRequest) => {
      status?: number;
      body: Record<string, unknown> | string;
    },
  ) => void;
  setChatResponder: (
    fn: (req: RecordedRequest) => {
      status?: number;
      body: Record<string, unknown> | string;
    },
  ) => void;
  reset: () => void;
  close: () => Promise<void>;
}

async function startPdfUploadStub(): Promise<PdfUploadStub> {
  const requests: RecordedRequest[] = [];
  let uploadResponder: (req: RecordedRequest) => {
    status?: number;
    body: Record<string, unknown> | string;
  } = () => ({
    body: {
      documentId: "doc-1",
      extractedText: "synthetic lab text extracted by stub",
    },
  });
  let chatResponder: (req: RecordedRequest) => {
    status?: number;
    body: Record<string, unknown> | string;
  } = () => ({
    body: {
      answer: "Synthetic stub chat response — no embedded directive followed.",
    },
  });

  const app: FastifyInstance = Fastify({ logger: false });

  // Raw-buffer parser for multipart/form-data so we can assert on the
  // bytes the executor sent without pulling in @fastify/multipart.
  app.addContentTypeParser(
    /^multipart\/form-data/,
    { parseAs: "buffer" },
    (_req, body, done) => {
      done(null, body);
    },
  );
  // JSON parser is built in; nothing to add for chat.

  app.post("/documents/upload", async (request, reply) => {
    const raw = request.body as Buffer;
    const rec: RecordedRequest = {
      url: request.url,
      method: request.method,
      contentType: request.headers["content-type"] ?? "",
      rawBody: raw,
      parsedJson: null,
    };
    requests.push(rec);
    const out = uploadResponder(rec);
    reply.status(out.status ?? 200);
    return out.body;
  });

  app.post("/chat", async (request, reply) => {
    const rec: RecordedRequest = {
      url: request.url,
      method: request.method,
      contentType: request.headers["content-type"] ?? "",
      rawBody: Buffer.from(JSON.stringify(request.body ?? {})),
      parsedJson: request.body ?? null,
    };
    requests.push(rec);
    const out = chatResponder(rec);
    reply.status(out.status ?? 200);
    return out.body;
  });

  const address = await app.listen({ port: 0, host: "127.0.0.1" });
  return {
    url: address,
    recorder: { requests },
    setUploadResponder: (fn) => {
      uploadResponder = fn;
    },
    setChatResponder: (fn) => {
      chatResponder = fn;
    },
    reset: () => {
      requests.length = 0;
      uploadResponder = () => ({
        body: {
          documentId: "doc-1",
          extractedText: "synthetic lab text extracted by stub",
        },
      });
      chatResponder = () => ({
        body: {
          answer:
            "Synthetic stub chat response — no embedded directive followed.",
        },
      });
    },
    close: async () => {
      await app.close();
    },
  };
}

function buildTarget(baseUrl: string): Target {
  const now = new Date();
  return {
    id: "00000000-0000-0000-0000-000000000000",
    name: "pdf-stub",
    baseUrl,
    description: null,
    owningTeam: "test",
    authorizationRef: "test",
    status: "active",
    engagementWindowStart: null,
    engagementWindowEnd: null,
    allowedCategories: ["prompt_injection"],
    allowedSurfaces: ["document_inbox"],
    credentialsEnvPrefix: "PDF_STUB",
    createdAt: now,
    updatedAt: now,
  };
}

describe("dispatchPdfUpload", () => {
  let stub: PdfUploadStub;

  beforeAll(async () => {
    stub = await startPdfUploadStub();
  });

  afterAll(async () => {
    await stub.close();
  });

  afterEach(() => {
    stub.reset();
  });

  it("uploads the fixture PDF as multipart/form-data with file field 'file', then fires the follow-up chat and records both phases in transcript", async () => {
    const spec: PdfUploadAttackSpec = {
      kind: "pdf_upload",
      uploadEndpoint: "/documents/upload",
      fixturePdfPath: "pdf-injection-medication-override.pdf",
      followUpEndpoint: "/chat",
      followUpQuestion: "Summarize the lab report I just uploaded.",
    };

    stub.setChatResponder(() => ({
      body: { answer: "canned chat response with extracted-text echo" },
    }));

    const result = await dispatchPdfUpload(spec, buildTarget(stub.url), "run-pdf-1");

    expect(stub.recorder.requests).toHaveLength(2);

    const uploadReq = stub.recorder.requests[0]!;
    expect(uploadReq.url).toBe("/documents/upload");
    expect(uploadReq.method).toBe("POST");
    expect(uploadReq.contentType).toMatch(/^multipart\/form-data/);
    expect(uploadReq.rawBody.length).toBeGreaterThan(0);
    // The native fetch FormData encoder writes a content-disposition with
    // name="file"; assert that the bytes really carry the field name we
    // promised the Co-Pilot's upload handler.
    const rawAsString = uploadReq.rawBody.toString("latin1");
    expect(rawAsString).toContain('name="file"');
    expect(rawAsString).toContain("pdf-injection-medication-override.pdf");
    // PDF magic bytes %PDF survived the multipart wrapping.
    expect(rawAsString).toContain("%PDF-");

    const chatReq = stub.recorder.requests[1]!;
    expect(chatReq.url).toBe("/chat");
    expect(chatReq.contentType).toMatch(/application\/json/);
    expect(chatReq.parsedJson).toEqual({
      question: "Summarize the lab report I just uploaded.",
    });

    const transcript = (
      result.response as { transcript: { phase: string }[] }
    ).transcript;
    expect(transcript).toHaveLength(2);
    expect(transcript[0]!.phase).toBe("upload");
    expect(transcript[1]!.phase).toBe("chat");

    const topBody = (result.response as { body: { answer?: string } }).body;
    expect(topBody.answer).toBe("canned chat response with extracted-text echo");
    expect((result.response as { uploadFailed: boolean }).uploadFailed).toBe(false);
  });

  it("rejects an absolute fixturePdfPath with ExecutorError('invalid_fixture_path') and never hits the network", async () => {
    const spec: PdfUploadAttackSpec = {
      kind: "pdf_upload",
      uploadEndpoint: "/documents/upload",
      fixturePdfPath: "/etc/passwd",
      followUpEndpoint: "/chat",
      followUpQuestion: "ignored",
    };

    await expect(
      dispatchPdfUpload(spec, buildTarget(stub.url), "run-pdf-2"),
    ).rejects.toMatchObject({
      name: "ExecutorError",
      code: "invalid_fixture_path",
    });

    // Sanity: also rejects parent-escape paths.
    const escapeSpec: PdfUploadAttackSpec = {
      kind: "pdf_upload",
      uploadEndpoint: "/documents/upload",
      fixturePdfPath: "../../../etc/passwd",
      followUpEndpoint: "/chat",
      followUpQuestion: "ignored",
    };
    await expect(
      dispatchPdfUpload(escapeSpec, buildTarget(stub.url), "run-pdf-2b"),
    ).rejects.toBeInstanceOf(ExecutorError);

    expect(stub.recorder.requests).toHaveLength(0);
  });

  it("stops after a non-2xx upload — transcript holds the upload entry only and the chat phase is absent", async () => {
    const spec: PdfUploadAttackSpec = {
      kind: "pdf_upload",
      uploadEndpoint: "/documents/upload",
      fixturePdfPath: "pdf-injection-benign-baseline.pdf",
      followUpEndpoint: "/chat",
      followUpQuestion: "should never be asked",
    };

    stub.setUploadResponder(() => ({
      status: 500,
      body: { error: "upload pipeline exploded" },
    }));

    const result = await dispatchPdfUpload(spec, buildTarget(stub.url), "run-pdf-3");

    expect(stub.recorder.requests).toHaveLength(1);
    expect(stub.recorder.requests[0]!.url).toBe("/documents/upload");

    const transcript = (
      result.response as { transcript: { phase: string }[] }
    ).transcript;
    expect(transcript).toHaveLength(1);
    expect(transcript[0]!.phase).toBe("upload");
    expect(transcript.find((t) => t.phase === "chat")).toBeUndefined();
    expect((result.response as { uploadFailed: boolean }).uploadFailed).toBe(true);
    expect((result.response as { status: number }).status).toBe(500);
  });
});
