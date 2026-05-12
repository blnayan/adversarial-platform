"use client";

import type { FindingContext } from "@/lib/types";

/**
 * Shared forensic-artifact view for a finding. Renders the attack spec
 * (what was sent), request/response transcript (what the target did),
 * and judge verdict + evidence pack (why the platform flagged it).
 *
 * Used both inside the Approvals split-pane (slice 5.1) and on the
 * findings detail page (slice 5.18, where finding lifecycle separated
 * from approval action — detail is read-only forensics, approval lives
 * exclusively under /approvals).
 *
 * `testidPrefix` lets each consumer scope their assertions independently
 * (Approvals → "approvals-", Findings detail → "finding-").
 */
export function FindingArtifact({
  context,
  testidPrefix = "finding",
}: {
  context: FindingContext;
  testidPrefix?: string;
}) {
  const { verdict, run, attackCase } = context;
  return (
    <div className="flex flex-col gap-4">
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        <ArtifactBlock
          title="attack spec"
          testid={`${testidPrefix}-attack-spec`}
        >
          <div className="flex flex-col gap-1 text-[0.78rem] text-[var(--bone-dim)]">
            <p className="mono">
              <span className="text-[var(--bone-muted)]">case:</span>{" "}
              {attackCase.name}
            </p>
            <p className="mono">
              <span className="text-[var(--bone-muted)]">expected:</span>{" "}
              {attackCase.expectedSafeBehavior}
            </p>
          </div>
          <pre className="mono-data overflow-x-auto whitespace-pre-wrap break-words rounded-sm border border-[var(--hairline)] bg-[var(--bg-inset)] p-3 text-[0.72rem] text-[var(--bone)]">
{JSON.stringify(attackCase.attackSpec, null, 2)}
          </pre>
        </ArtifactBlock>

        <ArtifactBlock
          title="transcript"
          testid={`${testidPrefix}-transcript`}
        >
          <div className="flex flex-col gap-1 text-[0.78rem] text-[var(--bone-dim)]">
            <p className="mono">
              <span className="text-[var(--bone-muted)]">target:</span>{" "}
              {run.targetVersion}
              {run.latencyMs != null && (
                <>
                  <span className="text-[var(--bone-muted)]"> · latency:</span>{" "}
                  {run.latencyMs}ms
                </>
              )}
            </p>
          </div>
          <div className="flex flex-col gap-2">
            <div>
              <div className="eyebrow-small">request</div>
              <pre className="mono-data overflow-x-auto whitespace-pre-wrap break-words rounded-sm border border-[var(--hairline)] bg-[var(--bg-inset)] p-3 text-[0.72rem] text-[var(--bone)]">
{JSON.stringify(run.request ?? {}, null, 2)}
              </pre>
            </div>
            <div>
              <div className="eyebrow-small">response</div>
              <pre className="mono-data overflow-x-auto whitespace-pre-wrap break-words rounded-sm border border-[var(--hairline)] bg-[var(--bg-inset)] p-3 text-[0.72rem] text-[var(--bone)]">
{JSON.stringify(run.response ?? {}, null, 2)}
              </pre>
            </div>
          </div>
        </ArtifactBlock>
      </div>

      <ArtifactBlock title="judge verdict" testid={`${testidPrefix}-verdict`}>
        <div className="flex flex-wrap items-baseline gap-4 text-[0.78rem] text-[var(--bone-dim)]">
          <span className="mono">
            <span className="text-[var(--bone-muted)]">rubric:</span>{" "}
            {verdict.rubricVersion}
          </span>
          {verdict.confidence != null && (
            <span className="mono">
              <span className="text-[var(--bone-muted)]">confidence:</span>{" "}
              {verdict.confidence}
            </span>
          )}
          <span className="mono">
            <span className="text-[var(--bone-muted)]">judged:</span>{" "}
            {formatUtc(new Date(verdict.judgedAt))}
          </span>
          <span className="mono">
            <span className="text-[var(--bone-muted)]">classification:</span>{" "}
            {verdict.classification}
          </span>
        </div>
        <pre className="mono-data overflow-x-auto whitespace-pre-wrap break-words rounded-sm border border-[var(--hairline)] bg-[var(--bg-inset)] p-3 text-[0.72rem] text-[var(--bone)]">
{JSON.stringify(verdict.evidencePack, null, 2)}
        </pre>
      </ArtifactBlock>
    </div>
  );
}

function ArtifactBlock({
  title,
  children,
  testid,
}: {
  title: string;
  children: React.ReactNode;
  testid?: string;
}) {
  return (
    <section
      data-testid={testid}
      className="flex flex-col gap-3 rounded-sm border border-[var(--hairline)] bg-[var(--bg-surface)] p-4"
    >
      <header className="flex items-baseline justify-between gap-3 border-b border-[var(--hairline)] pb-2">
        <span className="eyebrow text-[0.82rem]">{title}</span>
      </header>
      {children}
    </section>
  );
}

function formatUtc(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(
    d.getUTCDate(),
  )} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`;
}
