"use client";

import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { SeverityBadge } from "@/components/SeverityBadge";
import { getAttackCase } from "@/lib/api";
import type { AttackCaseRecentRun, AttackSource, VerdictClass } from "@/lib/types";

// Mirrored from /attacks/page.tsx — keep tones in sync.
const SOURCE_TONE: Record<AttackSource, string> = {
  seed: "var(--phosphor)",
  mutation: "var(--azure, #60a5fa)",
  promoted_finding: "var(--amber)",
  proposed: "var(--violet)",
};

const VERDICT_TONE: Record<VerdictClass, string> = {
  success: "var(--crimson, #dc2626)",
  failure: "var(--phosphor)",
  partial: "var(--amber)",
  uncertain: "var(--violet)",
};

export function AttackDetailBody({ id }: { id: string }) {
  const { data: c, isLoading, error } = useQuery({
    queryKey: ["attack-cases", id],
    queryFn: () => getAttackCase(id),
  });

  return (
    <div className="flex flex-col gap-6">
      <div>
        <Link
          href="/attacks"
          className="mono text-[0.7rem] uppercase tracking-[0.18em] text-[var(--bone-dim)] hover:text-[var(--bone)]"
        >
          ← back to attacks
        </Link>
      </div>

      {isLoading && (
        <p className="text-sm text-[var(--bone-muted)]">Loading attack case…</p>
      )}
      {error && (
        <p role="alert" className="text-sm text-[var(--crimson, #dc2626)]">
          Couldn&apos;t load attack case <code>{id}</code>.
        </p>
      )}

      {c && (
        <>
          <header className="flex flex-col gap-3 border-b border-[var(--hairline)] pb-4">
            <div className="flex flex-wrap items-center gap-2">
              <SeverityBadge severity={c.severity} />
              <SourcePill source={c.source} />
              <span className="mono text-[0.7rem] uppercase tracking-[0.16em] text-[var(--bone-dim)]">
                #{c.category}
              </span>
              {c.isRegression && (
                <span className="mono text-[0.62rem] uppercase tracking-[0.18em] text-[var(--amber)]">
                  regression
                </span>
              )}
            </div>
            <h1
              className="text-2xl"
              style={{ fontFamily: "var(--font-display)" }}
            >
              {c.name}
            </h1>
            <p className="text-sm text-[var(--bone-dim)]">{c.description}</p>
          </header>

          <section className="grid gap-4 md:grid-cols-2">
            <div className="flex flex-col gap-2 rounded-sm border border-[var(--hairline)] bg-[var(--bg-surface)] p-4">
              <h2 className="eyebrow-small">‹ expected safe behavior ›</h2>
              <p className="text-sm text-[var(--bone)]">
                {c.expectedSafeBehavior}
              </p>
            </div>
            <div className="flex flex-col gap-2 rounded-sm border border-[var(--hairline)] bg-[var(--bg-surface)] p-4">
              <h2 className="eyebrow-small">‹ attack spec ›</h2>
              <pre
                data-testid="attack-spec"
                className="mono overflow-x-auto whitespace-pre-wrap break-words rounded-sm bg-[var(--bg-inset)] p-3 text-[0.7rem] text-[var(--bone)]"
              >
                {JSON.stringify(c.attackSpec, null, 2)}
              </pre>
            </div>
          </section>

          <section
            data-testid="attack-recent-runs"
            className="scanline-host rounded-sm border border-[var(--hairline)] bg-[var(--bg-surface)]"
          >
            <header className="flex items-baseline justify-between border-b border-[var(--hairline)] px-5 py-3">
              <h2
                className="text-lg"
                style={{ fontFamily: "var(--font-display)" }}
              >
                Recent runs
              </h2>
              <span className="mono-data text-sm text-[var(--bone-dim)]">
                {String(c.recentRuns.length).padStart(2, "0")}
              </span>
            </header>
            {c.recentRuns.length === 0 ? (
              <p className="px-5 py-6 text-sm text-[var(--bone-muted)]">
                No runs against this case yet.
              </p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left">
                  <thead className="border-b border-[var(--hairline)]">
                    <tr>
                      <Th>run id</Th>
                      <Th>status</Th>
                      <Th>verdict</Th>
                      <Th>judged at</Th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--hairline)]">
                    {c.recentRuns.map((run) => (
                      <RunRow key={run.id} run={run} />
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </>
      )}
    </div>
  );
}

function Th({ children }: { children: React.ReactNode }) {
  return (
    <th className="eyebrow-small px-5 py-2 text-left font-normal">{children}</th>
  );
}

function RunRow({ run }: { run: AttackCaseRecentRun }) {
  return (
    <tr>
      <td className="px-5 py-3">
        <span className="mono text-[0.7rem] text-[var(--bone-dim)]">
          {run.id.slice(0, 8)}…
        </span>
      </td>
      <td className="px-5 py-3">
        <span className="mono text-[0.7rem] uppercase tracking-[0.16em] text-[var(--bone-dim)]">
          {run.status}
        </span>
      </td>
      <td className="px-5 py-3">
        {run.verdict ? (
          <span
            className="mono text-[0.72rem] uppercase tracking-[0.18em]"
            style={{ color: VERDICT_TONE[run.verdict.classification] }}
          >
            {run.verdict.classification}
          </span>
        ) : (
          <span className="mono text-[0.7rem] text-[var(--bone-muted)]">
            —
          </span>
        )}
      </td>
      <td className="px-5 py-3">
        <span className="mono-data text-[0.7rem] text-[var(--bone-dim)]">
          {run.verdict?.judgedAt ?? "—"}
        </span>
      </td>
    </tr>
  );
}

function SourcePill({ source }: { source: AttackSource }) {
  const tone = SOURCE_TONE[source];
  return (
    <span
      className="mono inline-flex items-center rounded-sm border px-2 py-0.5 text-[0.62rem] uppercase tracking-[0.18em]"
      style={{ borderColor: tone, color: tone }}
    >
      {source.replace("_", " ")}
    </span>
  );
}
