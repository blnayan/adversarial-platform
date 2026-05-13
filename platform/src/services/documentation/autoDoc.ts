import { eq } from "drizzle-orm";
import { db } from "../../db/client.js";
import { verdicts } from "../../db/schema.js";
import type { ChatClient } from "../redTeam/openRouterClient.js";
import {
  documentFinding,
  getDefaultDocumentationClient,
  getDefaultDocumentationCriticalModel,
  getDefaultDocumentationModel,
} from "./index.js";

export interface AutoDocOptions {
  /**
   * Inject a ChatClient + model to force-enable auto-doc (and bypass env
   * lookup). Tests pass these; production callers (e.g. attackExecutor)
   * usually pass none and rely on env-driven defaults.
   */
  client?: ChatClient | null;
  model?: string | null;
  criticalModel?: string | null;
}

/**
 * Auto-trigger hook (slice 5.24). Mirrors the rubric tier's env-gated
 * escalation pattern: when a verdict lands with `classification='success'`
 * and `DOCUMENTATION_MODEL` is set, file the finding automatically.
 *
 * Contract:
 *   - Env-gated: missing DOCUMENTATION_MODEL → return silently.
 *   - Idempotent: documentFinding's verdict-uniqueness guard keeps a
 *     repeated invocation from creating a duplicate finding row.
 *   - Failure-isolated: any error from the doc agent is logged and
 *     swallowed. The verdict has already been persisted by the judge;
 *     a documentation failure must NOT poison the executor's run.
 */
export async function autoDocOnSuccess(
  verdictId: string,
  opts: AutoDocOptions = {},
): Promise<void> {
  try {
    const client = opts.client ?? getDefaultDocumentationClient();
    const model = opts.model ?? getDefaultDocumentationModel();
    if (!client || !model) {
      // Env-gated skip — matches rubric tier's behaviour when
      // JUDGE_RUBRIC_MODEL is unset.
      return;
    }

    const [verdict] = await db
      .select()
      .from(verdicts)
      .where(eq(verdicts.id, verdictId))
      .limit(1);
    if (!verdict || verdict.classification !== "success") return;

    const criticalModel =
      opts.criticalModel ?? getDefaultDocumentationCriticalModel();

    await documentFinding({
      verdictId,
      client,
      model,
      ...(criticalModel ? { criticalModel } : {}),
    });
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    console.warn(
      `[autoDoc] documentation failed for verdict ${verdictId}: ${reason}`,
    );
  }
}
