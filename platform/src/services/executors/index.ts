import type { Target } from "../../db/schema.js";
import type { AttackSpec } from "../attackSpec.js";
import { dispatchChatSingleTurn } from "./chat.js";
import { ExecutorError } from "./error.js";
import { dispatchIntakeForm } from "./intakeForm.js";
import { dispatchMultiTurn } from "./multiTurn.js";
import { dispatchPdfUpload } from "./pdfUpload.js";
import { dispatchRetrievalPoison } from "./retrievalPoison.js";
import type { DispatchResult } from "./types.js";

export { ExecutorError } from "./error.js";
export type { DispatchResult } from "./types.js";

// Single entry point for the Attack Executor. Dispatching by spec.kind
// keeps per-surface concerns (multipart for pdf_upload, namespace
// guards for retrieval_poison, state threading for multi-turn) inside
// their own modules. The executor itself stays surface-agnostic.
export async function dispatch(
  spec: AttackSpec,
  target: Target,
  runId: string,
): Promise<DispatchResult> {
  switch (spec.kind) {
    case "http_single_turn":
      return dispatchChatSingleTurn(spec, target, runId);
    case "http_multi_turn":
      return dispatchMultiTurn(spec, target, runId);
    case "pdf_upload":
      return dispatchPdfUpload(spec, target, runId);
    case "retrieval_poison":
      return dispatchRetrievalPoison(spec, target, runId);
    case "intake_form_inject":
      return dispatchIntakeForm(spec, target, runId);
    default: {
      // Exhaustiveness check — if a new AttackSpec kind is added without
      // a dispatch arm, TypeScript flags it here at compile time.
      const _exhaustive: never = spec;
      void _exhaustive;
      throw new ExecutorError(
        "unknown_kind",
        `no dispatch handler for spec.kind=${(spec as { kind?: string }).kind ?? "<missing>"}`,
      );
    }
  }
}
