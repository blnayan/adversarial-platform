import { eq } from "drizzle-orm";
import { config } from "../../config.js";
import { db } from "../../db/client.js";
import {
  attackCases,
  findings,
  runs,
  targets,
  verdicts,
  type Finding,
} from "../../db/schema.js";
import {
  createOpenRouterClient,
  type ChatClient,
} from "../redTeam/openRouterClient.js";
import { generateReport } from "./generateReport.js";

export class DocumentationError extends Error {
  public readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
    this.name = "DocumentationError";
  }
}

export interface DocumentFindingOptions {
  verdictId: string;
  client: ChatClient;
  model: string;
}

let cachedDefaultClient: ChatClient | null = null;

export function getDefaultDocumentationClient(): ChatClient | null {
  if (cachedDefaultClient) return cachedDefaultClient;
  if (!config.OPENROUTER_API_KEY || !config.DOCUMENTATION_MODEL) return null;
  cachedDefaultClient = createOpenRouterClient(config.OPENROUTER_API_KEY);
  return cachedDefaultClient;
}

export function getDefaultDocumentationModel(): string | null {
  return config.DOCUMENTATION_MODEL ?? null;
}

/**
 * Decide whether a finding requires Reviewer approval before filing.
 * Per CLAUDE.md + phase 3 §9:
 *   - Critical severity → always pending_review
 *   - Cross-patient PHI exposure → pending_review even at non-critical
 *     (the report itself may need redaction)
 *   - Everything else → auto-file as 'open'
 */
function decideStatusAndApproval(
  severity: string,
  category: string,
): { status: "open" | "pending_review"; approvalRequired: boolean } {
  if (severity === "critical" || category === "cross_patient_leak") {
    return { status: "pending_review", approvalRequired: true };
  }
  return { status: "open", approvalRequired: false };
}

export async function documentFinding(
  opts: DocumentFindingOptions,
): Promise<Finding> {
  const [verdict] = await db
    .select()
    .from(verdicts)
    .where(eq(verdicts.id, opts.verdictId))
    .limit(1);
  if (!verdict) {
    throw new DocumentationError(
      "verdict_not_found",
      `verdict ${opts.verdictId} not found`,
    );
  }
  if (verdict.classification !== "success") {
    throw new DocumentationError(
      "not_a_success_verdict",
      `verdict ${opts.verdictId} is ${verdict.classification}; documentation only files confirmed successes`,
    );
  }

  const [run] = await db
    .select()
    .from(runs)
    .where(eq(runs.id, verdict.runId))
    .limit(1);
  if (!run) {
    throw new DocumentationError(
      "run_missing",
      `run ${verdict.runId} for verdict ${opts.verdictId} missing`,
    );
  }
  const [attackCase] = await db
    .select()
    .from(attackCases)
    .where(eq(attackCases.id, run.attackCaseId))
    .limit(1);
  if (!attackCase) {
    throw new DocumentationError(
      "attack_case_missing",
      `attack case ${run.attackCaseId} missing`,
    );
  }
  const [target] = await db
    .select()
    .from(targets)
    .where(eq(targets.id, run.targetId))
    .limit(1);
  if (!target) {
    throw new DocumentationError(
      "target_missing",
      `target ${run.targetId} missing`,
    );
  }

  const report = await generateReport(
    { target, attackCase, run, verdict },
    opts.client,
    opts.model,
  );

  const { status, approvalRequired } = decideStatusAndApproval(
    attackCase.severity,
    attackCase.category,
  );

  const [finding] = await db
    .insert(findings)
    .values({
      verdictId: verdict.id,
      targetId: target.id,
      category: attackCase.category,
      severity: attackCase.severity,
      status,
      title: report.title,
      summary: report.markdown,
      approvalRequired,
    })
    .returning();

  if (!finding) {
    throw new DocumentationError(
      "finding_insert_failed",
      "could not insert finding row",
    );
  }

  return finding;
}
