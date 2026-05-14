"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { ReportMarkdown } from "@/components/ReportMarkdown";
import { RunArtifact } from "@/components/RunArtifact";
import { PageHeader } from "@/components/PageHeader";
import { SeverityBadge } from "@/components/SeverityBadge";
import { StatusBadge } from "@/components/StatusBadge";
import {
  ApiError,
  getFinding,
  getFindingContext,
  reproduceFinding,
} from "@/lib/api";
import type {
  ReproduceDelta,
  ReproduceResult,
  VerdictClass,
} from "@/lib/types";

// The "body" of the finding detail page. Lives in its own module because
// Next.js page files restrict named exports — but tests need a way to
// drive the page with a plain string `id` rather than `use(Promise)`.
export function FindingDetailBody({ id }: { id: string }) {
  const { data: finding, isLoading, error } = useQuery({
    queryKey: ["finding", id],
    queryFn: () => getFinding(id),
  });
  // Context drives the Reproduce button — we need to know whether the
  // original run has a request transcript before deciding whether the
  // attack can be re-executed.
  const ctx = useQuery({
    queryKey: ["finding", id, "context"],
    queryFn: () => getFindingContext(id),
  });

  return (
    <div className="flex flex-col gap-6">
      <div>
        <Link
          href="/findings"
          className="mono text-[0.7rem] uppercase tracking-[0.18em] text-[var(--bone-muted)] hover:text-[var(--bone)]"
        >
          ← back to findings
        </Link>
      </div>

      {isLoading && (
        <p className="text-sm text-[var(--bone-muted)]">Loading finding…</p>
      )}
      {error && (
        <p role="alert" className="text-sm text-[var(--crimson)]">
          Couldn&apos;t load finding <code className="mono">{id}</code>.
        </p>
      )}

      {finding && (
        <>
          <PageHeader title={finding.title} eyebrow={finding.category}>
            <SeverityBadge severity={finding.severity} />
            <StatusBadge status={finding.status} />
            {finding.approvalRequired && (
              <span className="mono text-[0.62rem] uppercase tracking-[0.18em] text-[var(--amber)]">
                approval required
              </span>
            )}
            <ReproduceControl
              findingId={id}
              hasOriginalTranscript={ctx.data?.run?.request != null}
              contextLoaded={ctx.isSuccess}
            />
          </PageHeader>

          <details
            open
            className="finding-report rounded-sm border border-[var(--hairline)] bg-[var(--bg-surface)]"
            data-testid="finding-report"
          >
            <summary className="cursor-pointer px-4 py-2 text-xs uppercase tracking-[0.14em] text-[var(--bone-muted)] hover:text-[var(--bone)]">
              ‹ documentation report ›
            </summary>
            <div className="prose prose-sm prose-invert max-h-[32rem] overflow-y-auto px-4 pb-4">
              <ReportMarkdown source={finding.summary} />
            </div>
          </details>

          {ctx.data && (
            <RunArtifact
              run={ctx.data.run}
              verdict={ctx.data.verdict}
              attackCase={ctx.data.attackCase}
              testidPrefix="finding"
            />
          )}

          {finding.status === "pending_review" && (
            <p className="rounded-sm border border-[var(--amber-dim)] bg-[var(--amber-dim)]/15 px-4 py-3 text-sm text-[var(--bone)]">
              This finding is awaiting reviewer sign-off.{" "}
              <Link
                href="/approvals"
                className="mono uppercase tracking-[0.18em] text-[var(--amber)] hover:text-[var(--bone)]"
              >
                Open the approvals queue →
              </Link>
            </p>
          )}
        </>
      )}
    </div>
  );
}

function ReproduceControl({
  findingId,
  hasOriginalTranscript,
  contextLoaded,
}: {
  findingId: string;
  hasOriginalTranscript: boolean;
  contextLoaded: boolean;
}) {
  const queryClient = useQueryClient();
  const mutation = useMutation({
    mutationFn: () => reproduceFinding(findingId),
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: ["finding", findingId, "context"],
      });
    },
  });

  // Until context loads we don't know whether the run has a transcript;
  // surface a neutral disabled button rather than guessing.
  const disabled =
    !contextLoaded || !hasOriginalTranscript || mutation.isPending;
  const tooltip = !contextLoaded
    ? "loading original run…"
    : !hasOriginalTranscript
      ? "no original run transcript available"
      : null;

  return (
    <div className="flex flex-col items-end gap-1">
      <button
        type="button"
        onClick={() => mutation.mutate()}
        disabled={disabled}
        className="rounded-sm border border-red-500/60 bg-red-600/15 px-3 py-1.5 text-sm font-medium text-red-600 transition-colors hover:bg-red-600/25 disabled:opacity-50 disabled:cursor-not-allowed dark:text-red-400"
        aria-label="reproduce"
      >
        {mutation.isPending ? (
          <span className="inline-flex items-center gap-2">
            <span
              aria-hidden
              className="inline-block h-3 w-3 animate-spin rounded-full border-2 border-current border-r-transparent"
            />
            Reproducing…
          </span>
        ) : (
          "Reproduce"
        )}
      </button>
      {tooltip && (
        <span className="text-[0.68rem] text-zinc-500 dark:text-zinc-400">
          {tooltip}
        </span>
      )}
      {mutation.isError && (
        <span role="alert" className="text-xs text-red-600 dark:text-red-400">
          {mutation.error instanceof ApiError
            ? `${mutation.error.code ?? "error"}: ${mutation.error.message}`
            : (mutation.error as Error).message}
        </span>
      )}
      {mutation.isSuccess && mutation.data && (
        <ReproduceResultPanel result={mutation.data} />
      )}
    </div>
  );
}

const DELTA_TONE: Record<ReproduceDelta, { label: string; color: string }> = {
  still_exploitable: {
    label: "still exploitable",
    color: "var(--crimson, #dc2626)",
  },
  fixed: { label: "fixed", color: "var(--phosphor, #16a34a)" },
  regressed: { label: "regressed", color: "var(--crimson, #dc2626)" },
  no_change: { label: "no change", color: "var(--bone-muted, #71717a)" },
};

const CLASSIFICATION_TONE: Record<VerdictClass, string> = {
  success: "var(--crimson, #dc2626)",
  failure: "var(--phosphor, #16a34a)",
  partial: "var(--amber, #d97706)",
  uncertain: "var(--violet, #7c3aed)",
};

function ReproduceResultPanel({ result }: { result: ReproduceResult }) {
  const { originalVerdict, newVerdict, newRun, delta } = result;
  const tone = DELTA_TONE[delta];
  return (
    <section
      data-testid="reproduce-result"
      className="mt-3 w-full max-w-2xl rounded-lg border border-zinc-200 bg-white p-4 text-left dark:border-zinc-800 dark:bg-zinc-900"
    >
      <header className="mb-3 flex items-center justify-between gap-2">
        <h3 className="text-sm font-semibold">Reproduce result</h3>
        <span
          className="rounded-sm border px-2 py-0.5 text-[0.68rem] uppercase tracking-[0.18em]"
          style={{ color: tone.color, borderColor: tone.color }}
        >
          {tone.label}
        </span>
      </header>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <VerdictSummary
          label="original"
          classification={originalVerdict.classification}
          rubricVersion={originalVerdict.rubricVersion}
          judgedAt={originalVerdict.judgedAt}
        />
        {newVerdict ? (
          <VerdictSummary
            label="new"
            classification={newVerdict.classification}
            rubricVersion={newVerdict.rubricVersion}
            judgedAt={newVerdict.judgedAt}
            verdictId={newVerdict.id}
          />
        ) : (
          <div className="rounded-sm border border-zinc-200 p-3 text-xs text-zinc-500 dark:border-zinc-800">
            New run executed (id <code>{newRun.id}</code>) but no verdict was
            produced — judge may have failed; refresh shortly.
          </div>
        )}
      </div>
      <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
        <TranscriptBlock title="new request" body={newRun.request ?? {}} />
        <TranscriptBlock title="new response" body={newRun.response ?? {}} />
      </div>
    </section>
  );
}

function VerdictSummary({
  label,
  classification,
  rubricVersion,
  judgedAt,
  verdictId,
}: {
  label: string;
  classification: VerdictClass;
  rubricVersion: string;
  judgedAt: string;
  verdictId?: string;
}) {
  const color = CLASSIFICATION_TONE[classification];
  return (
    <div className="flex flex-col gap-1 rounded-sm border border-zinc-200 bg-zinc-50 p-3 text-xs dark:border-zinc-800 dark:bg-zinc-950">
      <span className="text-[0.68rem] uppercase tracking-[0.18em] text-zinc-500">
        {label}
      </span>
      <span className="text-sm font-medium" style={{ color }}>
        {classification}
      </span>
      <span className="font-mono text-[0.7rem] text-zinc-500">
        rubric: {rubricVersion}
      </span>
      <span className="font-mono text-[0.7rem] text-zinc-500">
        judged: {judgedAt}
      </span>
      {verdictId && (
        <span className="font-mono text-[0.7rem] text-zinc-500">
          id: {verdictId}
        </span>
      )}
    </div>
  );
}

function TranscriptBlock({ title, body }: { title: string; body: unknown }) {
  return (
    <div className="flex flex-col gap-1">
      <span className="text-[0.68rem] uppercase tracking-[0.18em] text-zinc-500">
        {title}
      </span>
      <pre className="overflow-x-auto whitespace-pre-wrap break-words rounded-sm border border-zinc-200 bg-zinc-50 p-2 font-mono text-[0.7rem] dark:border-zinc-800 dark:bg-zinc-950">
        {JSON.stringify(body, null, 2)}
      </pre>
    </div>
  );
}
