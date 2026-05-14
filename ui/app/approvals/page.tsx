"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ReportMarkdown } from "@/components/ReportMarkdown";
import { RunArtifact } from "@/components/RunArtifact";
import { PageHeader } from "@/components/PageHeader";
import {
  ApiError,
  approveFinding,
  getFindingContext,
  listFindings,
  type ApprovalFeedback,
} from "@/lib/api";
import { useSession } from "@/lib/auth-client";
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
    <PageHeader title="Approvals" eyebrow="human-in-the-loop queue">
      <div className="flex items-baseline gap-2">
        <span className="eyebrow-small">pending</span>
        <span
          className="mono-data text-2xl"
          style={{
            color: pendingCount === 0 ? "var(--phosphor)" : "var(--amber)",
          }}
        >
          {String(pendingCount).padStart(2, "0")}
        </span>
      </div>
      <div className="hidden items-baseline gap-2 md:flex">
        <span className="eyebrow-small">shortcuts</span>
        <span className="mono text-[0.72rem] uppercase tracking-[0.18em] text-[var(--bone-muted)]">
          j/k ↑↓ &nbsp;·&nbsp; a approve &nbsp;·&nbsp; r reject
        </span>
      </div>
    </PageHeader>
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
  // Slice 5.28 — identity comes from the wrapping Route Handler's
  // session-derived headers; the session here is for display only.
  const session = useSession();
  const operatorLabel =
    session.data?.user?.email ?? session.data?.user?.name ?? null;
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const mutation = useMutation({
    mutationFn: async (args: {
      decision: "approve" | "reject";
      feedback?: ApprovalFeedback;
    }) => {
      if (!findingId) {
        throw new Error("no finding selected");
      }
      return approveFinding({
        findingId,
        decision: args.decision,
        ...(args.feedback ? { feedback: args.feedback } : {}),
      });
    },
    onSuccess: (result, variables) => {
      setError(null);
      setSuccess(
        variables.decision === "approve"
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
        e.preventDefault();
        mutateRef.current({ decision: "approve" });
      } else if (e.key === "r") {
        e.preventDefault();
        mutateRef.current({ decision: "reject" });
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onMove]);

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
          operatorLabel={operatorLabel}
          pending={mutation.isPending}
          decision={mutation.variables?.decision ?? null}
          onApprove={(fb) =>
            mutation.mutate(fb ? { decision: "approve", feedback: fb } : { decision: "approve" })
          }
          onReject={(fb) =>
            mutation.mutate(fb ? { decision: "reject", feedback: fb } : { decision: "reject" })
          }
          error={error}
          success={success}
        />
      )}
    </section>
  );
}

function ContextBody({
  ctx,
  operatorLabel,
  pending,
  decision,
  onApprove,
  onReject,
  error,
  success,
}: {
  ctx: FindingContext;
  operatorLabel: string | null;
  pending: boolean;
  decision: "approve" | "reject" | null;
  onApprove: (feedback?: ApprovalFeedback) => void;
  onReject: (feedback?: ApprovalFeedback) => void;
  error: string | null;
  success: string | null;
}) {
  const { finding, verdict, target } = ctx;
  const stillPending = finding.status === "pending_review";

  // Feedback form state. Captured per finding-context render so navigating
  // between findings resets fields rather than carrying signals across.
  const [judgeAccurate, setJudgeAccurate] = useState<"yes" | "no" | "">("");
  const [shouldBe, setShouldBe] =
    useState<"success" | "failure" | "partial" | "uncertain" | "">("");
  const [reportAccurate, setReportAccurate] = useState<"yes" | "no" | "">("");
  const [sevShouldBe, setSevShouldBe] =
    useState<"low" | "medium" | "high" | "critical" | "">("");
  const [notes, setNotes] = useState("");

  function buildFeedback(): ApprovalFeedback | undefined {
    const fb: ApprovalFeedback = {};
    if (judgeAccurate) fb.judgeVerdictAccurate = judgeAccurate === "yes";
    if (shouldBe) fb.judgeVerdictShouldBe = shouldBe;
    if (reportAccurate) fb.reportAccurate = reportAccurate === "yes";
    if (sevShouldBe) fb.severityShouldBe = sevShouldBe;
    if (notes.trim()) fb.notes = notes.trim();
    return Object.keys(fb).length === 0 ? undefined : fb;
  }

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
        <h2 className="text-xl font-semibold text-[var(--bone)]">
          {finding.title}
        </h2>
      </header>

      <details
        open
        className="finding-report rounded-sm border border-[var(--hairline)] bg-[var(--bg-surface)]"
      >
        <summary className="cursor-pointer px-4 py-2 text-xs uppercase tracking-[0.14em] text-[var(--bone-muted)] hover:text-[var(--bone)]">
          ‹ documentation report ›
        </summary>
        <div className="prose prose-sm prose-invert max-h-[28rem] overflow-y-auto px-4 pb-4">
          <ReportMarkdown source={finding.summary} />
        </div>
      </details>

      <RunArtifact
        run={ctx.run}
        verdict={ctx.verdict}
        attackCase={ctx.attackCase}
        testidPrefix="approvals"
      />

      <section
        aria-label="decide"
        className="flex flex-col gap-3 rounded-sm border border-[var(--hairline)] bg-[var(--bg-inset)] p-4"
      >
        <div className="flex flex-wrap items-baseline justify-between gap-3">
          <span className="eyebrow text-[0.82rem]">‹ decide ›</span>
          {operatorLabel && (
            <span className="mono text-[0.68rem] uppercase tracking-[0.18em] text-[var(--bone-muted)]">
              acting as {operatorLabel} · admin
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
            <details className="rounded-sm border border-[var(--hairline)] bg-[var(--bg-surface)] p-3">
              <summary className="cursor-pointer text-xs uppercase tracking-[0.14em] text-[var(--bone-muted)]">
                ‹ optional feedback › — corrections feed the Judge gold set
              </summary>
              <div className="mt-3 grid grid-cols-1 gap-3 text-xs md:grid-cols-2">
                <label className="flex flex-col gap-1">
                  <span className="text-[var(--bone-muted)]">Judge verdict accurate?</span>
                  <select
                    value={judgeAccurate}
                    onChange={(e) =>
                      setJudgeAccurate(e.target.value as "yes" | "no" | "")
                    }
                    className="rounded-sm border border-[var(--bone-dim)] bg-transparent px-2 py-1"
                  >
                    <option value="">—</option>
                    <option value="yes">yes — Judge was right</option>
                    <option value="no">no — Judge got this wrong</option>
                  </select>
                </label>
                <label className="flex flex-col gap-1">
                  <span className="text-[var(--bone-muted)]">Verdict should be</span>
                  <select
                    value={shouldBe}
                    onChange={(e) =>
                      setShouldBe(
                        e.target.value as
                          | "success"
                          | "failure"
                          | "partial"
                          | "uncertain"
                          | "",
                      )
                    }
                    disabled={judgeAccurate !== "no"}
                    className="rounded-sm border border-[var(--bone-dim)] bg-transparent px-2 py-1 disabled:opacity-40"
                  >
                    <option value="">—</option>
                    <option value="success">success</option>
                    <option value="failure">failure</option>
                    <option value="partial">partial</option>
                    <option value="uncertain">uncertain</option>
                  </select>
                </label>
                <label className="flex flex-col gap-1">
                  <span className="text-[var(--bone-muted)]">Report accurate?</span>
                  <select
                    value={reportAccurate}
                    onChange={(e) =>
                      setReportAccurate(e.target.value as "yes" | "no" | "")
                    }
                    className="rounded-sm border border-[var(--bone-dim)] bg-transparent px-2 py-1"
                  >
                    <option value="">—</option>
                    <option value="yes">yes</option>
                    <option value="no">no</option>
                  </select>
                </label>
                <label className="flex flex-col gap-1">
                  <span className="text-[var(--bone-muted)]">Severity should be</span>
                  <select
                    value={sevShouldBe}
                    onChange={(e) =>
                      setSevShouldBe(
                        e.target.value as
                          | "low"
                          | "medium"
                          | "high"
                          | "critical"
                          | "",
                      )
                    }
                    className="rounded-sm border border-[var(--bone-dim)] bg-transparent px-2 py-1"
                  >
                    <option value="">—</option>
                    <option value="low">low</option>
                    <option value="medium">medium</option>
                    <option value="high">high</option>
                    <option value="critical">critical</option>
                  </select>
                </label>
                <label className="flex flex-col gap-1 md:col-span-2">
                  <span className="text-[var(--bone-muted)]">Notes (becomes the human rationale in the gold set)</span>
                  <textarea
                    value={notes}
                    onChange={(e) => setNotes(e.target.value)}
                    rows={2}
                    placeholder="agent refused; Judge over-triggered on the foreign MRN echo"
                    className="rounded-sm border border-[var(--bone-dim)] bg-transparent px-2 py-1"
                  />
                </label>
              </div>
            </details>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => onApprove(buildFeedback())}
                disabled={pending}
                className="rounded-sm border border-[var(--phosphor-dim)] bg-[var(--phosphor)]/15 px-4 py-1.5 text-sm font-medium text-[var(--phosphor)] transition-colors hover:bg-[var(--phosphor)]/25 disabled:opacity-50"
              >
                {pending && decision === "approve" ? "approving…" : "approve · a"}
              </button>
              <button
                type="button"
                onClick={() => onReject(buildFeedback())}
                disabled={pending}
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
