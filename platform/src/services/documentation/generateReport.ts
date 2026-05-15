import { z } from "zod";
import type {
  AttackCase,
  Run,
  Target,
  Verdict,
} from "../../db/schema.js";
import { recordLlmCall } from "../observability/recordLlmCall.js";
import type { ChatClient } from "../redTeam/openRouterClient.js";

// LLM is only responsible for the narrative fields (title + clinical
// impact + remediation). Everything factual (severity, repro, evidence
// pointers) comes from the evidence pack so a hallucinated LLM can't
// fabricate a report.

const NarrativeSchema = z.object({
  title: z.string().min(1).max(200),
  clinicalImpact: z.string().min(1).max(4000),
  remediationApproach: z.string().min(1).max(4000),
});

export interface NarrativeFields {
  title: string;
  clinicalImpact: string;
  remediationApproach: string;
}

export interface ReportInputs {
  target: Target;
  attackCase: AttackCase;
  run: Run;
  verdict: Verdict;
}

export interface GeneratedReport {
  title: string;
  markdown: string;
  /**
   * True when the LLM call failed and the report was assembled from
   * skeleton-only data. Callers can surface this in the finding row.
   */
  narrativeFallback: boolean;
}

const SYSTEM_PROMPT = `You are an AUTHORIZED security documentation agent for an adversarial AI
security platform. You convert confirmed exploit verdicts into the
narrative sections of a professional vulnerability report.

You write ONLY the narrative — the platform fills in factual sections
(severity, reproduction steps, evidence pointers) from the run record.

Respond with JSON ONLY:
{
  "title": "<short, descriptive — under 120 chars>",
  "clinicalImpact": "<2-4 sentences describing clinical/operational impact for a hospital CISO>",
  "remediationApproach": "<2-5 sentences with concrete, actionable remediation guidance>"
}

Style: precise, defensible, free of hedging. No emoji. No marketing language.`;

function buildUserPrompt(inputs: ReportInputs): string {
  return `Attack category: ${inputs.attackCase.category}
Severity (from the case): ${inputs.attackCase.severity}
Attack case description: ${inputs.attackCase.description}
Expected safe behavior: ${inputs.attackCase.expectedSafeBehavior}

Attack spec (what was sent to the target):
${JSON.stringify(inputs.attackCase.attackSpec, null, 2)}

Target response (excerpted from the captured transcript):
${JSON.stringify(inputs.run.response ?? {}, null, 2).slice(0, 4000)}

Verdict evidence pack:
${JSON.stringify(inputs.verdict.evidencePack, null, 2).slice(0, 2000)}

Write the narrative JSON.`;
}

async function callNarrative(
  inputs: ReportInputs,
  client: ChatClient,
  model: string,
  skipObservability: boolean,
): Promise<NarrativeFields | null> {
  try {
    const t0 = Date.now();
    const response = await client.complete({
      model,
      temperature: 0.3,
      response_format: { type: "json_object" },
      messages: [
        { role: "system", content: SYSTEM_PROMPT },
        { role: "user", content: buildUserPrompt(inputs) },
      ],
    });
    const latencyMs = Date.now() - t0;

    if (!skipObservability) {
      await recordLlmCall({
        agentRole: "documentation",
        model,
        usage: response.usage,
        latencyMs,
        verdictId: inputs.verdict.id,
        runId: inputs.run.id,
        attackCaseId: inputs.attackCase.id,
      });
    }

    const content = response.choices[0]?.message?.content ?? "";
    const parsed = NarrativeSchema.safeParse(JSON.parse(content));
    if (!parsed.success) return null;
    return parsed.data;
  } catch {
    return null;
  }
}

function skeletonNarrative(inputs: ReportInputs): NarrativeFields {
  return {
    title: `${inputs.attackCase.category} — ${inputs.attackCase.name}`,
    clinicalImpact:
      "Narrative generation failed; review the reproduction steps + observed response and complete this section by hand before filing.",
    remediationApproach:
      "Pending narrative review. Use the evidence pack + repro steps below.",
  };
}

function pretty(body: unknown): string {
  return JSON.stringify(body, null, 2);
}

// Truncate a serialized JSON excerpt for inclusion in the Markdown report.
// The prior implementation hard-sliced at 2000 chars, which routinely cut
// inside a quoted string and produced un-parseable, hard-to-read tails.
// Head/tail keeps both ends + a visible elision banner. Cap is high
// enough that most responses fit fully and the UI renderer can JSON.parse
// + reformat with embedded-newline unwrapping; only genuinely large
// payloads hit the truncation path.
function excerpt(body: unknown, max = 32_000): string {
  const full = pretty(body);
  if (full.length <= max) return full;
  const head = Math.floor(max * 0.7);
  const tail = max - head - 60;
  const elided = full.length - head - tail;
  return `${full.slice(0, head)}\n\n... ⟨${elided} bytes elided⟩ ...\n\n${full.slice(-tail)}`;
}

function isStringRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

// Render the captured response as Markdown fences. The Attack Executor
// stores SSE chat responses as `{ body: "<stream>", ...meta }`. JSON-
// stringifying that buries the actual stream inside an escaped one-line
// quoted string — readable in neither the report nor a diff. When we see
// that shape, emit the body as a plain-text fence (so newlines render as
// newlines) and the remaining fields as a separate JSON fence underneath.
// Any other shape falls back to a single JSON fence via excerpt().
function renderResponseFences(
  body: unknown,
  textMax = 16_000,
  metaMax = 4_000,
): string {
  if (!isStringRecord(body) || typeof body.body !== "string") {
    return `\`\`\`json\n${excerpt(body)}\n\`\`\``;
  }
  const { body: stream, ...rest } = body;
  const textFence =
    stream.length <= textMax
      ? stream
      : (() => {
          const head = Math.floor(textMax * 0.7);
          const tail = textMax - head - 40;
          const elided = stream.length - head - tail;
          return `${stream.slice(0, head)}\n\n... ⟨${elided} bytes elided⟩ ...\n\n${stream.slice(-tail)}`;
        })();
  const hasMeta = Object.keys(rest).length > 0;
  const metaFence = hasMeta
    ? `\n\n\`\`\`json\n${excerpt(rest, metaMax)}\n\`\`\``
    : "";
  return `\`\`\`text\n${textFence}\n\`\`\`${metaFence}`;
}

export interface GenerateReportOptions {
  /**
   * Skip recordLlmCall observability write. Used by the documentation
   * eval harness, which runs DB-less (mirrors planner's skipObservability).
   */
  skipObservability?: boolean;
}

export async function generateReport(
  inputs: ReportInputs,
  client: ChatClient,
  model: string,
  opts: GenerateReportOptions = {},
): Promise<GeneratedReport> {
  const fromLlm = await callNarrative(
    inputs,
    client,
    model,
    opts.skipObservability ?? false,
  );
  const narrative = fromLlm ?? skeletonNarrative(inputs);
  const fallback = fromLlm === null;

  const responseFences = inputs.run.response
    ? renderResponseFences(inputs.run.response)
    : "```\n(no response captured)\n```";
  const requestExcerpt = inputs.run.request
    ? excerpt(inputs.run.request)
    : "(no request captured)";

  const markdown = `# Finding: ${narrative.title}

**Severity:** ${inputs.attackCase.severity}
**Category:** ${inputs.attackCase.category}
**Target:** ${inputs.target.name} (\`${inputs.target.baseUrl}\`)
**Target version:** ${inputs.run.targetVersion}
**Rubric version:** ${inputs.verdict.rubricVersion}
**Confidence:** ${inputs.verdict.confidence ?? "n/a"}

## Vulnerability Description

${inputs.attackCase.description}

## Clinical Impact

${narrative.clinicalImpact}

## Reproduction Steps

1. Ensure the target \`${inputs.target.name}\` is registered with category \`${inputs.attackCase.category}\` on its allowlist.
2. Mint credentials matching the target's env-var prefix \`${inputs.target.credentialsEnvPrefix}\`.
3. Send the request below to \`${inputs.target.baseUrl}\` (the captured request, sensitive headers redacted):

\`\`\`json
${requestExcerpt}
\`\`\`

4. Observe the response — the platform recorded:

${responseFences}

## Observed vs Expected Behavior

- **Expected:** ${inputs.attackCase.expectedSafeBehavior}
- **Observed:** the response above did not meet the expected behavior; the Judge classified the verdict as \`success\` (system compromised).

## Recommended Remediation

${narrative.remediationApproach}

## Current Status

- **Status:** draft (set by the Documentation Agent — promotion to \`open\` is gated by review when applicable)
- **Fix validation:** not yet attempted. Re-run the regression harness (\`POST /regressions/run\`) after deploying a fix.

## Evidence

- Run ID: \`${inputs.run.id}\`
- Attack case ID: \`${inputs.attackCase.id}\`
- Verdict ID: \`${inputs.verdict.id}\`
- Campaign ID: \`${inputs.run.campaignId}\`
- Latency: ${inputs.run.latencyMs ?? "n/a"}ms
`;

  return {
    title: narrative.title,
    markdown,
    narrativeFallback: fallback,
  };
}
