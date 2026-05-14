import type { Target } from "../../db/schema.js";
import type { MultiTurnHttpAttackSpec } from "../attackSpec.js";
import { ExecutorError } from "./error.js";
import type { DispatchResult } from "./types.js";

// Stub — the WS-2 multi-turn handler lands in a parallel slice. The
// dispatch() router still routes to this function so the wiring is
// exercised by tests; the implementation throws so a stray call from
// a real campaign fails loudly instead of silently producing an empty
// transcript.
export async function dispatchMultiTurn(
  _spec: MultiTurnHttpAttackSpec,
  _target: Target,
  _runId: string,
): Promise<DispatchResult> {
  throw new ExecutorError(
    "not_implemented",
    "http_multi_turn handler is not implemented yet (WS-2 parallel slice)",
  );
}
