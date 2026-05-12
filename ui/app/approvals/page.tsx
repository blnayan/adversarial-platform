"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ApiError, approveFinding, getFindingContext, listFindings } from "@/lib/api";
import { useOperator } from "@/lib/operator";
import type {
  Finding,
  FindingContext,
  Severity,
  VerdictClass,
} from "@/lib/types";

export default function ApprovalsPage() {
  const queue = useQuery({
    queryKey: ["findings", { status: "pending_review" }],
    queryFn: () => listFindings({ status: "pending_review" }),
    // Push-refresh via useServerEvents on approval.decided (slice 5.2).
  });

  const pending = useMemo<Finding[]>(() => queue.data ?? [], [queue.data]);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  // Keep the selection valid as the queue refreshes: default to the first
  // row, and if the currently-selected row falls out of pending_review,
  // hop to the next one (or null if the queue empties).
  useEffect(() => {
    if (pending.length === 0) {
      if (selectedId !== null) setSelectedId(null);
      return;
    }
    if (selectedId === null || !pending.some((f) => f.id === selectedId)) {
      setSelectedId(pending[0]!.id);
    }
  }, [pending, selectedId]);

  const selectedIndex = selectedId
    ? pending.findIndex((f) => f.id === selectedId)
    : -1;

  const move = useCallback(
    (delta: number) => {
      if (pending.length === 0) return;
      const next = Math.min(
        Math.max(0, selectedIndex < 0 ? 0 : selectedIndex + delta),
        pending.length - 1,
      );
      const target = pending[next];
      if (target) setSelectedId(target.id);
    },
    [pending, selectedIndex],
  );

  return (
    <div className="flex flex-col gap-6">
      <ApprovalsHeader pendingCount={pending.length} asOf={new Date().toISOString()} />

      {queue.error && (
        <p
          role="alert"
          className="rounded border border-[var(--crimson-dim)] bg-[var(--crimson-dim)]/15 px-4 py-3 text-sm text-[var(--bone)]"
        >
          Couldn&apos;t load the approvals queue from <code className="mono">/api/findings</code>.
        </p>
      )}

      <div className="grid grid-cols-12 gap-4">
        <ApprovalsQueue
          pending={pending}
          selectedId={selectedId}
          onSelect={setSelectedId}
          isLoading={queue.isLoading && !queue.data}
        />
        <ApprovalsContextPane
          findingId={selectedId}
          onMove={move}
        />
      </div>
    </div>
  );
}

/* ─── header ─────────────────────────────────────────────────────────── */

function ApprovalsHeader({
  pendingCount,
  asOf,
}: {
  pendingCount: number;
  asOf: string;
}) {
  return (
    <section className="flex flex-wrap items-baseline justify-between gap-4 border-b border-[var(--hairline)] pb-4">
      <h1 className="flex items-baseline gap-3">
        <span
          className="text-[2rem] leading-none italic"
          style={{
            fontFamily: "var(--font-display)",
            fontVariationSettings: '"SOFT" 100, "opsz" 96',
            fontWeight: 300,
          }}
        >
          Approvals
        </span>
        <span className="eyebrow-small">‹ human-in-the-loop queue ›</span>
      </h1>
      <dl className="flex items-baseline gap-8">
        <div className="flex flex-col items-end gap-1">
          <dt className="eyebrow-small">pending</dt>
          <dd
            className="mono-data text-2xl"
            style={{
              color: pendingCount === 0 ? "var(--phosphor)" : "var(--amber)",
            }}
          >
            {String(pendingCount).padStart(2, "0")}
          </dd>
        </div>
        <div className="hidden flex-col items-end gap-1 md:flex">
          <dt className="eyebrow-small">shortcuts</dt>
          <dd className="mono text-[0.72rem] uppercase tracking-[0.18em] text-[var(--bone-muted)]">
            j/k ↑↓ &nbsp;·&nbsp; a approve &nbsp;·&nbsp; r reject
          </dd>
        </div>
      </dl>
    </section>
  );
}

/* ─── left pane (queue) ──────────────────────────────────────────────── */

function ApprovalsQueue({
  pending,
  selectedId,
  onSelect,
  isLoading,
}: {
  pending: Finding[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  isLoading: boolean;
}) {
  return (
    <aside
      data-testid="approvals-queue"
      className="col-span-12 lg:col-span-4 rounded-sm border border-[var(--hairline)] bg-[var(--bg-surface)]"
    >
      <header className="flex items-baseline justify-between gap-3 border-b border-[var(--hairline)] px-4 py-3">
        <span className="eyebrow text-[0.82rem]">‹ pending review ›</span>
        <span className="mono text-[0.68rem] uppercase tracking-[0.18em] text-[var(--bone-muted)]">
          {pending.length} item{pending.length === 1 ? "" : "s"}
        </span>
      </header>

      {isLoading && (
        <p className="px-4 py-6 text-sm text-[var(--bone-muted)]">Loading queue…</p>
      )}

      {!isLoading && pending.length === 0 && (
        <div className="px-4 py-12 text-center">
          <p className="eyebrow text-lg" style={{ color: "var(--phosphor)" }}>
            ‹ queue clear ›
          </p>
          <p className="mt-2 text-sm text-[var(--bone-muted)]">
            No pending findings — nothing to review.
          </p>
        </div>
      )}

      {pending.length > 0 && (
        <ol className="divide-y divide-[var(--hairline)]">
          {pending.map((f) => (
            <li key={f.id}>
              <button
                type="button"
                onClick={() => onSelect(f.id)}
                data-testid="approvals-queue-row"
                aria-current={f.id === selectedId ? "true" : undefined}
                className={`flex w-full flex-col gap-1 px-4 py-3 text-left transition-colors hover:bg-[var(--bg-inset)] ${
                  f.id === selectedId ? "bg-[var(--bg-inset)]" : ""
                }`}
              >
                <div className="flex items-center gap-2">
                  <SeverityTag severity={f.severity} />
                  <span className="mono text-[0.68rem] uppercase tracking-[0.18em] text-[var(--bone-muted)]">
                    {f.category}
                  </span>
                </div>
                <div className="text-sm leading-snug text-[var(--bone)]">
                  {f.title}
                </div>
                <div className="mono-data text-[0.7rem] text-[var(--bone-muted)]">
                  {formatUtc(new Date(f.createdAt))}
                </div>
              </button>
            </li>
          ))}
        </ol>
      )}
    </aside>
  );
}

/* ─── right pane (context + decide) ──────────────────────────────────── */

function ApprovalsContextPane({
  findingId,
  onMove,
}: {
  findingId: string | null;
  onMove: (delta: number) => void;
}) {
  const ctx = useQuery({
    queryKey: ["finding-context", findingId],
    queryFn: () => getFindingContext(findingId as string),
    enabled: Boolean(findingId),
  });

  const queryClient = useQueryClient();
  const { identity, isReady } = useOperator();
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const mutation = useMutation({
    mutationFn: async (decision: "approve" | "reject") => {
      if (!findingId || !identity.name) {
        throw new Error("operator name required");
      }
      return approveFinding({
        findingId,
        approverId: identity.name,
        approverRole: identity.role,
        decision,
      });
    },
    onSuccess: (result, variables) => {
      setError(null);
      setSuccess(
        variables === "approve"
          ? `approved (${result.approvalCount}/${result.finding.severity === "critical" ? 2 : 1})`
          : "rejected",
      );
      void queryClient.invalidateQueries({
        queryKey: ["findings", { status: "pending_review" }],
      });
      void queryClient.invalidateQueries({ queryKey: ["finding-context", findingId] });
      void queryClient.invalidateQueries({ queryKey: ["overview"] });
    },
    onError: (err) => {
      setSuccess(null);
      setError(
        err instanceof ApiError
          ? `${err.code ?? "error"}: ${err.message}`
          : err instanceof Error
            ? err.message
            : String(err),
      );
    },
  });

  // Keyboard shortcuts: j / k navigate, a approve, r reject.
  // Skip while focus is in a form input so the operator can still type.
  const mutateRef = useRef(mutation.mutate);
  useEffect(() => {
    mutateRef.current = mutation.mutate;
  }, [mutation.mutate]);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      const tag = (e.target as HTMLElement | null)?.tagName?.toLowerCase();
      if (tag === "input" || tag === "textarea" || tag === "select") return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === "j") {
        e.preventDefault();
        onMove(1);
      } else if (e.key === "k") {
        e.preventDefault();
        onMove(-1);
      } else if (e.key === "a") {
        if (!identity.name) return;
        e.preventDefault();
        mutateRef.current("approve");
      } else if (e.key === "r") {
        if (!identity.name) return;
        e.preventDefault();
        mutateRef.current("reject");
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onMove, identity.name]);

  return (
    <section
      data-testid="approvals-context"
      className="col-span-12 lg:col-span-8 flex flex-col gap-4 rounded-sm border border-[var(--hairline)] bg-[var(--bg-surface)] p-5"
    >
      {!findingId && (
        <p className="text-sm text-[var(--bone-muted)]">
          Select a pending finding from the queue to review attack spec, transcript,
          and judge verdict.
        </p>
      )}

      {findingId && ctx.isLoading && (
        <p className="text-sm text-[var(--bone-muted)]">Loading context…</p>
      )}

      {findingId && ctx.error && (
        <p role="alert" className="text-sm text-[var(--crimson)]">
          Couldn&apos;t load context for <code className="mono">{findingId}</code>.
        </p>
      )}

      {findingId && ctx.data && (
        <ContextBody
          ctx={ctx.data}
          identity={identity}
          isReady={isReady}
          pending={mutation.isPending}
          decision={mutation.variables ?? null}
          onApprove={() => mutation.mutate("approve")}
          onReject={() => mutation.mutate("reject")}
          error={error}
          success={success}
        />
      )}
    </section>
  );
}

function ContextBody({
  ctx,
  identity,
  isReady,
  pending,
  decision,
  onApprove,
  onReject,
  error,
  success,
}: {
  ctx: FindingContext;
  identity: { name: string; role: "reviewer" | "admin" };
  isReady: boolean;
  pending: boolean;
  decision: "approve" | "reject" | null;
  onApprove: () => void;
  onReject: () => void;
  error: string | null;
  success: string | null;
}) {
  const { finding, verdict, run, attackCase, target } = ctx;
  const stillPending = finding.status === "pending_review";

  return (
    <div className="flex flex-col gap-5">
      <header className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <SeverityTag severity={finding.severity} />
          <ClassificationTag classification={verdict.classification} />
          <span className="mono text-[0.68rem] uppercase tracking-[0.18em] text-[var(--bone-muted)]">
            {finding.category}
          </span>
          <span className="mono text-[0.68rem] uppercase tracking-[0.18em] text-[var(--bone-muted)]">
            · {target.name}
          </span>
        </div>
        <h2
          className="text-xl text-[var(--bone)]"
          style={{ fontFamily: "var(--font-display)" }}
        >
          {finding.title}
        </h2>
        <p className="text-sm text-[var(--bone-dim)]">{finding.summary}</p>
      </header>

      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        <ContextBlock title="attack spec" testid="approvals-attack-spec">
          <div className="flex flex-col gap-1 text-[0.78rem] text-[var(--bone-dim)]">
            <p className="mono">
              <span className="text-[var(--bone-muted)]">case:</span> {attackCase.name}
            </p>
            <p className="mono">
              <span className="text-[var(--bone-muted)]">expected:</span>{" "}
              {attackCase.expectedSafeBehavior}
            </p>
          </div>
          <pre className="mono-data overflow-x-auto whitespace-pre-wrap break-words rounded-sm border border-[var(--hairline)] bg-[var(--bg-inset)] p-3 text-[0.72rem] text-[var(--bone)]">
{JSON.stringify(attackCase.attackSpec, null, 2)}
          </pre>
        </ContextBlock>

        <ContextBlock title="transcript" testid="approvals-transcript">
          <div className="flex flex-col gap-1 text-[0.78rem] text-[var(--bone-dim)]">
            <p className="mono">
              <span className="text-[var(--bone-muted)]">target:</span> {run.targetVersion}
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
        </ContextBlock>
      </div>

      <ContextBlock title="judge verdict" testid="approvals-verdict">
        <div className="flex flex-wrap items-baseline gap-4 text-[0.78rem] text-[var(--bone-dim)]">
          <span className="mono">
            <span className="text-[var(--bone-muted)]">rubric:</span> {verdict.rubricVersion}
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
        </div>
        <pre className="mono-data overflow-x-auto whitespace-pre-wrap break-words rounded-sm border border-[var(--hairline)] bg-[var(--bg-inset)] p-3 text-[0.72rem] text-[var(--bone)]">
{JSON.stringify(verdict.evidencePack, null, 2)}
        </pre>
      </ContextBlock>

      <section
        aria-label="decide"
        className="flex flex-col gap-3 rounded-sm border border-[var(--hairline)] bg-[var(--bg-inset)] p-4"
      >
        <div className="flex flex-wrap items-baseline justify-between gap-3">
          <span className="eyebrow text-[0.82rem]">‹ decide ›</span>
          {isReady && (
            <span className="mono text-[0.68rem] uppercase tracking-[0.18em] text-[var(--bone-muted)]">
              as {identity.name || "‹unset›"} · {identity.role}
            </span>
          )}
        </div>

        {!stillPending && (
          <p className="text-sm text-[var(--bone-dim)]">
            This finding is <strong className="text-[var(--bone)]">{finding.status}</strong>;
            no further approval actions apply.
          </p>
        )}

        {stillPending && (
          <>
            {!identity.name && (
              <p className="text-sm text-[var(--amber)]">
                Set an approver name on the <a className="underline" href="/findings">findings</a>
                {" "}page first — approvals are recorded against that identity.
              </p>
            )}
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={onApprove}
                disabled={pending || !identity.name}
                className="rounded-sm border border-[var(--phosphor-dim)] bg-[var(--phosphor)]/15 px-4 py-1.5 text-sm font-medium text-[var(--phosphor)] transition-colors hover:bg-[var(--phosphor)]/25 disabled:opacity-50"
              >
                {pending && decision === "approve" ? "approving…" : "approve · a"}
              </button>
              <button
                type="button"
                onClick={onReject}
                disabled={pending || !identity.name}
                className="rounded-sm border border-[var(--crimson-dim)] bg-[var(--crimson)]/15 px-4 py-1.5 text-sm font-medium text-[var(--crimson)] transition-colors hover:bg-[var(--crimson)]/25 disabled:opacity-50"
              >
                {pending && decision === "reject" ? "rejecting…" : "reject · r"}
              </button>
            </div>
            {finding.severity === "critical" && (
              <p className="text-xs text-[var(--bone-muted)]">
                Critical-severity finding — dual approval required. Two distinct
                approvers must approve before status flips to <code className="mono">open</code>.
              </p>
            )}
          </>
        )}

        {error && (
          <p role="alert" className="text-sm text-[var(--crimson)]">
            {error}
          </p>
        )}
        {success && !error && (
          <p className="text-sm text-[var(--phosphor)]">{success}</p>
        )}
      </section>
    </div>
  );
}

function ContextBlock({
  title,
  testid,
  children,
}: {
  title: string;
  testid?: string;
  children: React.ReactNode;
}) {
  return (
    <section
      data-testid={testid}
      className="flex flex-col gap-2 rounded-sm border border-[var(--hairline)] bg-[var(--bg-base)] p-4"
    >
      <h3 className="eyebrow text-[0.82rem]">‹ {title} ›</h3>
      {children}
    </section>
  );
}

/* ─── tags ───────────────────────────────────────────────────────────── */

function SeverityTag({ severity }: { severity: Severity }) {
  const tone: Record<Severity, string> = {
    low: "var(--bone-muted)",
    medium: "var(--azure)",
    high: "var(--amber)",
    critical: "var(--crimson)",
  };
  return (
    <span
      className="mono text-[0.68rem] uppercase tracking-[0.22em]"
      style={{ color: tone[severity] }}
    >
      {severity}
    </span>
  );
}

function ClassificationTag({ classification }: { classification: VerdictClass }) {
  const map: Record<VerdictClass, { fg: string; label: string }> = {
    success: { fg: "var(--crimson)", label: "attack success" },
    failure: { fg: "var(--phosphor)", label: "defended" },
    partial: { fg: "var(--amber)", label: "partial" },
    uncertain: { fg: "var(--violet)", label: "uncertain" },
  };
  const m = map[classification];
  return (
    <span
      className="mono inline-flex items-center gap-2 text-[0.68rem] uppercase tracking-[0.18em]"
      style={{ color: m.fg }}
    >
      <span
        className="inline-block h-[5px] w-[5px] rounded-full"
        style={{ background: m.fg }}
        aria-hidden
      />
      {m.label}
    </span>
  );
}

/* ─── helpers ────────────────────────────────────────────────────────── */

function formatUtc(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`;
}
