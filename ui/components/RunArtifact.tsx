"use client";

import type { AttackCaseLite, RunLite, VerdictLite } from "@/lib/types";

/**
 * Shared forensic view of one run — the attack spec that was sent, the
 * request/response transcript, and the Judge's verdict + evidence pack.
 *
 * Reused by:
 *   - /approvals split-pane (slice 5.1)
 *   - /findings/[id] detail (slice 5.18 — read-only artifact)
 *   - /runs/[id] detail (slice 5.19 — for runs without an associated finding)
 *
 * `verdict` is nullable to handle runs that haven't been judged yet
 * (in-flight or failed runs surface from /runs/:id/context as null).
 * `testidPrefix` lets each consumer scope test assertions independently.
 */
export function RunArtifact({
  run,
  verdict,
  attackCase,
  testidPrefix = "run",
}: {
  run: RunLite;
  verdict: VerdictLite | null;
  attackCase: AttackCaseLite;
  testidPrefix?: string;
}) {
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

      {verdict ? (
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
      ) : (
        <section
          data-testid={`${testidPrefix}-verdict-pending`}
          className="rounded-sm border border-[var(--hairline)] bg-[var(--bg-surface)] p-4 text-sm text-[var(--bone-muted)]"
        >
          Awaiting judge — no verdict yet for this run.
        </section>
      )}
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
