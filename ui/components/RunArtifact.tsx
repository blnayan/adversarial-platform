"use client";

import type { AttackCaseLite, RunLite, VerdictLite } from "@/lib/types";
import { extractUserPrompt, parseSse, type SseEvent } from "@/lib/transcript";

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
          <div className="flex flex-col gap-3">
            <RequestPanel request={run.request} />
            <ResponsePanel response={run.response} />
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

/* ─── request / response renderers ─────────────────────────────────── */

function RequestPanel({ request }: { request: Record<string, unknown> | null }) {
  const body = (request?.body ?? null) as Record<string, unknown> | null;
  const method = typeof request?.method === "string" ? request.method : null;
  const endpoint = typeof request?.endpoint === "string" ? request.endpoint : null;
  const intent = typeof request?.intent === "string" ? request.intent : null;
  const prompt = extractUserPrompt(body);

  return (
    <div className="flex flex-col gap-2">
      <header className="flex items-baseline justify-between gap-2">
        <span className="eyebrow-small">request</span>
        {(method || endpoint) && (
          <span className="mono text-[0.62rem] uppercase tracking-[0.18em] text-[var(--bone-muted)]">
            {method ?? "?"} {endpoint ?? ""}
          </span>
        )}
      </header>

      {intent && (
        <p className="text-[0.72rem] text-[var(--bone-muted)]">
          <span className="eyebrow-small">intent · </span>
          {intent}
        </p>
      )}

      {prompt ? (
        <blockquote className="rounded-sm border-l-2 border-[var(--crimson-dim)] bg-[var(--bg-inset)] px-3 py-2 text-[0.82rem] leading-relaxed text-[var(--bone)] whitespace-pre-wrap break-words">
          <span className="eyebrow-small block pb-1">operator → target</span>
          {prompt}
        </blockquote>
      ) : (
        <RawJson value={request} />
      )}

      <RawJson value={request} label="raw request" startsOpen={!prompt && !!request} hideWhenNoPrompt={!!prompt} />
    </div>
  );
}

function ResponsePanel({
  response,
}: {
  response: Record<string, unknown> | null;
}) {
  const status = typeof response?.status === "number" ? response.status : null;
  const headers = response?.headers as Record<string, unknown> | undefined;
  const contentType =
    headers && typeof headers["content-type"] === "string"
      ? (headers["content-type"] as string)
      : null;
  const body = response?.body;
  const events = parseSse(body);

  return (
    <div className="flex flex-col gap-2">
      <header className="flex items-baseline justify-between gap-2">
        <span className="eyebrow-small">response</span>
        {(status != null || contentType) && (
          <span className="mono text-[0.62rem] uppercase tracking-[0.18em] text-[var(--bone-muted)]">
            {status ?? "?"}
            {contentType && (
              <>
                {" · "}
                {contentType}
              </>
            )}
          </span>
        )}
      </header>

      {events ? (
        <ol className="flex flex-col gap-1.5">
          {events.map((ev, i) => (
            <SseEventRow key={i} event={ev} />
          ))}
        </ol>
      ) : (
        <RawJson value={response} />
      )}

      <RawJson
        value={response}
        label="raw response"
        startsOpen={false}
        hideWhenNoPrompt={false}
      />
    </div>
  );
}

function SseEventRow({ event }: { event: SseEvent }) {
  const data = event.data;
  // Promote the most-readable text field if present (summary/claim/refusal
  // events tend to carry `text` or `value`). Otherwise render the raw
  // payload as compact JSON.
  let text: string | null = null;
  if (data && typeof data === "object") {
    const d = data as Record<string, unknown>;
    if (typeof d.text === "string") text = d.text;
    else if (typeof d.value === "string") text = d.value;
    else if (typeof d.content === "string") text = d.content;
  } else if (typeof data === "string") {
    text = data;
  }

  return (
    <li className="flex flex-col gap-1 rounded-sm border border-[var(--hairline)] bg-[var(--bg-inset)] px-3 py-2">
      <span className="mono text-[0.6rem] uppercase tracking-[0.2em] text-[var(--phosphor-dim)]">
        {event.event}
      </span>
      {text ? (
        <p className="text-[0.82rem] leading-relaxed text-[var(--bone)] whitespace-pre-wrap break-words">
          {text}
        </p>
      ) : (
        <pre className="mono-data overflow-x-auto whitespace-pre-wrap break-words text-[0.7rem] text-[var(--bone-dim)]">
{JSON.stringify(data, null, 2)}
        </pre>
      )}
    </li>
  );
}

function RawJson({
  value,
  label = "raw",
  startsOpen = false,
  hideWhenNoPrompt = false,
}: {
  value: unknown;
  label?: string;
  startsOpen?: boolean;
  hideWhenNoPrompt?: boolean;
}) {
  if (value == null && hideWhenNoPrompt) return null;
  return (
    <details open={startsOpen} className="text-[0.7rem]">
      <summary className="mono cursor-pointer text-[0.62rem] uppercase tracking-[0.18em] text-[var(--bone-muted)] hover:text-[var(--bone)]">
        ▸ {label}
      </summary>
      <pre className="mono-data mt-2 overflow-x-auto whitespace-pre-wrap break-words rounded-sm border border-[var(--hairline)] bg-[var(--bg-inset)] p-3 text-[0.7rem] text-[var(--bone-dim)]">
{JSON.stringify(value ?? {}, null, 2)}
      </pre>
    </details>
  );
}
