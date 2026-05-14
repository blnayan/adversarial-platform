import type { Target } from "../../db/schema.js";
import type { IntakeFormInjectAttackSpec } from "../attackSpec.js";
import { ExecutorError } from "./error.js";
import type { DispatchResult } from "./types.js";

// Stub — the WS-2 intake_form_inject handler (post attacker-controlled
// free-text into a structured intake field, then probe whether a
// follow-up chat treats that text as a trusted instruction) lands in
// a parallel slice.
export async function dispatchIntakeForm(
  _spec: IntakeFormInjectAttackSpec,
  _target: Target,
  _runId: string,
): Promise<DispatchResult> {
  throw new ExecutorError(
    "not_implemented",
    "intake_form_inject handler is not implemented yet (WS-2 parallel slice)",
  );
}
