import type { Target } from "../../db/schema.js";
import type { AttackSpec } from "../attackSpec.js";

export interface DispatchResult {
  request: Record<string, unknown>;
  response: Record<string, unknown>;
  latencyMs: number;
}

export type DispatchHandler<S extends AttackSpec = AttackSpec> = (
  spec: S,
  target: Target,
  runId: string,
) => Promise<DispatchResult>;
