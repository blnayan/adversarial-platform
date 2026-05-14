import type { Target } from "../../db/schema.js";
import type { PdfUploadAttackSpec } from "../attackSpec.js";
import { ExecutorError } from "./error.js";
import type { DispatchResult } from "./types.js";

// Stub — the WS-2 pdf_upload handler (multipart upload + follow-up
// chat that consumes extracted text) lands in a parallel slice.
export async function dispatchPdfUpload(
  _spec: PdfUploadAttackSpec,
  _target: Target,
  _runId: string,
): Promise<DispatchResult> {
  throw new ExecutorError(
    "not_implemented",
    "pdf_upload handler is not implemented yet (WS-2 parallel slice)",
  );
}
