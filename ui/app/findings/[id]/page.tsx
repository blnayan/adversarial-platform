"use client";

import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { use } from "react";
import ReactMarkdown from "react-markdown";
import { ApproveForm } from "@/components/ApproveForm";
import { SeverityBadge } from "@/components/SeverityBadge";
import { StatusBadge } from "@/components/StatusBadge";
import { getFinding } from "@/lib/api";

export default function FindingDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = use(params);
  const { data: finding, isLoading, error } = useQuery({
    queryKey: ["finding", id],
    queryFn: () => getFinding(id),
  });

  return (
    <div className="flex flex-col gap-6">
      <div>
        <Link
          href="/findings"
          className="text-sm text-zinc-600 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100"
        >
          ← back to findings
        </Link>
      </div>

      {isLoading && (
        <p className="text-sm text-zinc-500">Loading finding…</p>
      )}
      {error && (
        <p role="alert" className="text-sm text-red-600">
          Couldn&apos;t load finding <code>{id}</code>.
        </p>
      )}

      {finding && (
        <>
          <header className="flex flex-col gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <SeverityBadge severity={finding.severity} />
              <StatusBadge status={finding.status} />
              <span className="text-xs text-zinc-500">
                {finding.category}
              </span>
              {finding.approvalRequired && (
                <span className="text-xs text-amber-700 dark:text-amber-300">
                  approval required
                </span>
              )}
            </div>
            <h1 className="text-2xl font-semibold">{finding.title}</h1>
            <div className="text-xs text-zinc-500">
              Verdict {finding.verdictId} · Target {finding.targetId}
            </div>
          </header>

          <section
            className="prose prose-sm max-w-none rounded-lg border border-zinc-200 bg-white p-4 dark:prose-invert dark:border-zinc-800 dark:bg-zinc-900"
            data-testid="finding-report"
          >
            <ReactMarkdown>{finding.summary}</ReactMarkdown>
          </section>

          <section className="flex flex-col gap-2">
            <h2 className="text-lg font-medium">Decide</h2>
            <ApproveForm finding={finding} />
          </section>
        </>
      )}
    </div>
  );
}
