import type { CampaignStatus } from "@/lib/types";

const MAP: Record<CampaignStatus, { fg: string; label: string }> = {
  queued: { fg: "var(--azure)", label: "queued" },
  running: { fg: "var(--amber)", label: "running" },
  paused: { fg: "var(--bone-muted)", label: "paused" },
  completed: { fg: "var(--phosphor)", label: "completed" },
  aborted: { fg: "var(--crimson)", label: "aborted" },
};

export function CampaignStatusPill({
  status,
}: {
  status: CampaignStatus | string;
}) {
  const entry =
    (MAP as Record<string, { fg: string; label: string }>)[status] ?? {
      fg: "var(--bone)",
      label: status,
    };
  return (
    <span
      className="mono inline-flex items-center gap-2 text-[0.72rem] uppercase tracking-[0.18em]"
      style={{ color: entry.fg }}
    >
      <span
        className="inline-block h-[5px] w-[5px] rounded-full"
        style={{ background: entry.fg }}
        aria-hidden
      />
      {entry.label}
    </span>
  );
}
