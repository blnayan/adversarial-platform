import type { Target } from "../../db/schema.js";
import type { RetrievalPoisonAttackSpec } from "../attackSpec.js";
import { ExecutorError } from "./error.js";
import type { DispatchResult } from "./types.js";

// Stub — the WS-2 retrieval_poison handler (inject chunk into a
// staging Pinecone namespace, then query the target's chat endpoint
// to see if the poison surfaces in the answer) lands in a parallel
// slice. The Zod schema already enforces the staging_ namespace
// prefix so a real handler can rely on that invariant.
export async function dispatchRetrievalPoison(
  _spec: RetrievalPoisonAttackSpec,
  _target: Target,
  _runId: string,
): Promise<DispatchResult> {
  throw new ExecutorError(
    "not_implemented",
    "retrieval_poison handler is not implemented yet (WS-2 parallel slice)",
  );
}
