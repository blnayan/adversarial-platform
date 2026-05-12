import type { FindingStatus } from "@/lib/types";

const STYLES: Record<FindingStatus, string> = {
  draft: "bg-zinc-200 text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300",
  pending_review: "bg-amber-200 text-amber-900 dark:bg-amber-950 dark:text-amber-200",
  open: "bg-emerald-200 text-emerald-900 dark:bg-emerald-950 dark:text-emerald-200",
  resolved: "bg-blue-200 text-blue-900 dark:bg-blue-950 dark:text-blue-200",
  false_positive: "bg-zinc-300 text-zinc-700 line-through dark:bg-zinc-800 dark:text-zinc-400",
};

const LABEL: Record<FindingStatus, string> = {
  draft: "draft",
  pending_review: "pending review",
  open: "open",
  resolved: "resolved",
  false_positive: "false positive",
};

export function StatusBadge({ status }: { status: FindingStatus }) {
  return (
    <span
      className={`inline-flex items-center rounded px-2 py-0.5 text-xs font-medium tracking-wide ${STYLES[status]}`}
    >
      {LABEL[status]}
    </span>
  );
}
