"use client";

import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { SeverityBadge } from "@/components/SeverityBadge";
import { StatusBadge } from "@/components/StatusBadge";
import { listFindings } from "@/lib/api";

export default function FindingsListPage() {
  const { data, isLoading, error } = useQuery({
    queryKey: ["findings"],
    queryFn: () => listFindings(),
  });

  return (
    <div className="flex flex-col gap-4">
      <header className="flex items-baseline justify-between">
        <h1 className="text-2xl font-semibold">Findings</h1>
        <span className="text-sm text-zinc-500">
          {data ? `${data.length} total` : ""}
        </span>
      </header>

      {isLoading && (
        <p className="text-sm text-zinc-500">Loading findings…</p>
      )}
      {error && (
        <p role="alert" className="text-sm text-red-600">
          Couldn&apos;t reach the platform API at <code>/api/findings</code>.
        </p>
      )}

      {data && data.length === 0 && (
        <p className="text-sm text-zinc-500">
          No findings yet. Run <code>pnpm campaign:run</code> + the
          documentation tier to create some.
        </p>
      )}

      {data && data.length > 0 && (
        <ul className="flex flex-col divide-y divide-zinc-200 rounded-lg border border-zinc-200 bg-white dark:divide-zinc-800 dark:border-zinc-800 dark:bg-zinc-900">
          {data.map((f) => (
            <li key={f.id}>
              <Link
                href={`/findings/${f.id}`}
                className="flex items-start gap-3 px-4 py-3 hover:bg-zinc-50 dark:hover:bg-zinc-950"
                data-testid="finding-row"
              >
                <div className="flex flex-col gap-1">
                  <div className="flex items-center gap-2">
                    <SeverityBadge severity={f.severity} />
                    <StatusBadge status={f.status} />
                    <span className="text-xs text-zinc-500">{f.category}</span>
                  </div>
                  <div className="font-medium">{f.title}</div>
                  <div className="text-xs text-zinc-500">
                    Created {new Date(f.createdAt).toLocaleString()}
                  </div>
                </div>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
