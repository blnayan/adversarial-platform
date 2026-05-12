import { Langfuse } from "langfuse";
import { config } from "../../config.js";

// Minimal Tracer interface — captures only what slice 4.1 actually
// surfaces to Langfuse (role + model + usage + lineage metadata). We
// don't pass prompts/responses through this layer; that would require
// wrapping client.complete() with a tracer-aware wrapper. Future slice.

export interface GenerationRecord {
  agentRole: string;
  model: string;
  usage?: {
    promptTokens?: number | null;
    completionTokens?: number | null;
    totalTokens?: number | null;
  } | null;
  latencyMs?: number | null;
  metadata?: Record<string, unknown>;
}

export interface Tracer {
  recordGeneration(record: GenerationRecord): Promise<void>;
  shutdown(): Promise<void>;
}

// Tri-state singleton:
//   undefined → lazy: resolve from env on first read
//   null      → explicitly disabled (tests set this to assert no-emit)
//   instance  → explicitly set (tests inject a recording fake)
let activeTracer: Tracer | null | undefined = undefined;

export function setTracerForTest(t: Tracer | null | undefined): void {
  activeTracer = t;
}

export function getTracer(): Tracer | null {
  if (activeTracer !== undefined) return activeTracer;
  const pub = config.LANGFUSE_PUBLIC_KEY;
  const sec = config.LANGFUSE_SECRET_KEY;
  if (!pub || !sec) {
    activeTracer = null;
    return null;
  }
  activeTracer = createLangfuseTracer(pub, sec, config.LANGFUSE_BASE_URL);
  return activeTracer;
}

function createLangfuseTracer(
  publicKey: string,
  secretKey: string,
  baseUrl: string | undefined,
): Tracer {
  const lf = new Langfuse({
    publicKey,
    secretKey,
    ...(baseUrl ? { baseUrl } : {}),
  });
  return {
    async recordGeneration(record) {
      lf.generation({
        name: `agentforge.${record.agentRole}`,
        model: record.model,
        ...(record.usage
          ? {
              usage: {
                input: record.usage.promptTokens ?? null,
                output: record.usage.completionTokens ?? null,
                total: record.usage.totalTokens ?? null,
              },
            }
          : {}),
        metadata: {
          agentRole: record.agentRole,
          latencyMs: record.latencyMs,
          ...(record.metadata ?? {}),
        },
      });
    },
    async shutdown() {
      await lf.shutdownAsync();
    },
  };
}
