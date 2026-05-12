import type { Severity } from "@/lib/types";

const STYLES: Record<Severity, string> = {
  low: "bg-zinc-200 text-zinc-800 dark:bg-zinc-800 dark:text-zinc-200",
  medium: "bg-blue-200 text-blue-900 dark:bg-blue-950 dark:text-blue-200",
  high: "bg-orange-200 text-orange-900 dark:bg-orange-950 dark:text-orange-200",
  critical: "bg-red-200 text-red-900 dark:bg-red-950 dark:text-red-200",
};

export function SeverityBadge({ severity }: { severity: Severity }) {
  return (
    <span
      className={`inline-flex items-center rounded px-2 py-0.5 text-xs font-medium uppercase tracking-wide ${STYLES[severity]}`}
    >
      {severity}
    </span>
  );
}
