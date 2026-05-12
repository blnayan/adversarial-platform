"use client";

import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { listFindings } from "@/lib/api";

export default function DashboardPage() {
  const { data, isLoading, error } = useQuery({
    queryKey: ["findings"],
    queryFn: listFindings,
  });

  const counts = (() => {
    if (!data) return null;
    return {
      total: data.length,
      pending: data.filter((f) => f.status === "pending_review").length,
      open: data.filter((f) => f.status === "open").length,
      critical: data.filter((f) => f.severity === "critical").length,
    };
  })();

  return (
    <div className="flex flex-col gap-6">
      <h1 className="text-2xl font-semibold">Operator dashboard</h1>

      {isLoading && <p className="text-sm text-zinc-500">Loading findings…</p>}
      {error && (
        <p role="alert" className="text-sm text-red-600">
          Couldn&apos;t reach the platform API at <code>/api</code>. Is the
          control plane running on :4000?
        </p>
      )}

      {counts && (
        <section className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <Stat label="Findings (total)" value={counts.total} />
          <Stat label="Pending review" value={counts.pending} tone="amber" />
          <Stat label="Open" value={counts.open} tone="emerald" />
          <Stat label="Critical-severity" value={counts.critical} tone="red" />
        </section>
      )}

      <section>
        <Link
          href="/findings"
          className="inline-block rounded bg-zinc-900 px-3 py-2 text-sm font-medium text-white hover:bg-zinc-700 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-300"
        >
          View all findings →
        </Link>
      </section>
    </div>
  );
}

const TONES = {
  default: "bg-white dark:bg-zinc-900 border-zinc-200 dark:border-zinc-800",
  amber: "bg-amber-50 dark:bg-amber-950/30 border-amber-200 dark:border-amber-900",
  emerald:
    "bg-emerald-50 dark:bg-emerald-950/30 border-emerald-200 dark:border-emerald-900",
  red: "bg-red-50 dark:bg-red-950/30 border-red-200 dark:border-red-900",
};

function Stat({
  label,
  value,
  tone = "default",
}: {
  label: string;
  value: number;
  tone?: keyof typeof TONES;
}) {
  return (
    <div className={`rounded-lg border p-3 ${TONES[tone]}`}>
      <div className="text-xs uppercase tracking-wide text-zinc-500 dark:text-zinc-400">
        {label}
      </div>
      <div className="mt-1 text-2xl font-semibold">{value}</div>
    </div>
  );
}
