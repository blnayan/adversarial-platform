"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import {
  ApiError,
  cancelCampaignRequest,
  pauseCampaign,
  startCampaign,
} from "@/lib/api";
import type { CampaignStatus } from "@/lib/types";

// Demo placeholder until slice 5.5 lands a version picker. Matches the seed
// data the platform's seedDashboardDemo.ts script produces.
const DEFAULT_TARGET_VERSION = "openemr-2026.05.10";

export type ControlAction = "start" | "pause" | "cancel";

const ALLOWED: Record<CampaignStatus, ControlAction[]> = {
  queued: ["start", "pause", "cancel"],
  running: ["pause", "cancel"],
  paused: ["start", "cancel"],
  completed: [],
  aborted: [],
};

export interface CampaignControlsProps {
  campaignId: string;
  status: CampaignStatus;
  // Layout knob — the row variant on the campaigns list uses compact
  // styling; the detail header uses default.
  size?: "default" | "compact";
}

export function CampaignControls({
  campaignId,
  status,
  size = "default",
}: CampaignControlsProps) {
  const queryClient = useQueryClient();
  const [error, setError] = useState<string | null>(null);

  function invalidate() {
    void queryClient.invalidateQueries({ queryKey: ["campaigns"] });
    void queryClient.invalidateQueries({ queryKey: ["campaigns", campaignId] });
    void queryClient.invalidateQueries({ queryKey: ["overview"] });
  }

  function handleError(err: unknown) {
    if (err instanceof ApiError) {
      setError(`${err.code ?? "error"}: ${err.message}`);
    } else if (err instanceof Error) {
      setError(err.message);
    } else {
      setError(String(err));
    }
  }

  const startMutation = useMutation({
    mutationFn: () =>
      startCampaign({
        id: campaignId,
        targetVersion: DEFAULT_TARGET_VERSION,
      }),
    onSuccess: () => {
      setError(null);
      invalidate();
    },
    onError: handleError,
  });

  const pauseMutation = useMutation({
    mutationFn: () => pauseCampaign(campaignId),
    onSuccess: () => {
      setError(null);
      invalidate();
    },
    onError: handleError,
  });

  const cancelMutation = useMutation({
    mutationFn: () => cancelCampaignRequest(campaignId),
    onSuccess: () => {
      setError(null);
      invalidate();
    },
    onError: handleError,
  });

  const allowed = ALLOWED[status];
  if (allowed.length === 0) return null;

  const pending =
    startMutation.isPending || pauseMutation.isPending || cancelMutation.isPending;

  // Use a stable button height. The shared bg-surface frame matches `.tile`
  // styling; tone via inline border-color so each action reads at a glance.
  const base =
    size === "compact"
      ? "mono inline-flex items-center justify-center rounded-sm border px-2 py-1 text-[0.62rem] uppercase tracking-[0.18em] transition-colors disabled:opacity-50"
      : "mono inline-flex items-center justify-center rounded-sm border px-3 py-1.5 text-[0.7rem] uppercase tracking-[0.18em] transition-colors disabled:opacity-50";

  function stopProp(e: React.MouseEvent<HTMLButtonElement>) {
    // The list-row variant is wrapped in a <Link>; without this, the
    // button click bubbles up and navigates.
    e.preventDefault();
    e.stopPropagation();
  }

  return (
    <div
      data-testid={`campaign-controls-${campaignId}`}
      className="flex flex-wrap items-center gap-2"
    >
      {allowed.includes("start") && (
        <button
          type="button"
          aria-label="start campaign"
          className={base}
          style={{
            borderColor: "var(--phosphor)",
            color: "var(--phosphor)",
          }}
          disabled={pending}
          onClick={(e) => {
            stopProp(e);
            startMutation.mutate();
          }}
        >
          {startMutation.isPending ? "starting…" : "start"}
        </button>
      )}
      {allowed.includes("pause") && (
        <button
          type="button"
          aria-label="pause campaign"
          className={base}
          style={{
            borderColor: "var(--amber)",
            color: "var(--amber)",
          }}
          disabled={pending}
          onClick={(e) => {
            stopProp(e);
            pauseMutation.mutate();
          }}
        >
          {pauseMutation.isPending ? "pausing…" : "pause"}
        </button>
      )}
      {allowed.includes("cancel") && (
        <button
          type="button"
          aria-label="cancel campaign"
          className={base}
          style={{
            borderColor: "var(--crimson)",
            color: "var(--crimson)",
          }}
          disabled={pending}
          onClick={(e) => {
            stopProp(e);
            cancelMutation.mutate();
          }}
        >
          {cancelMutation.isPending ? "cancelling…" : "cancel"}
        </button>
      )}
      {error && (
        <span
          role="alert"
          className="mono text-[0.62rem] uppercase tracking-[0.18em]"
          style={{ color: "var(--crimson)" }}
        >
          {error}
        </span>
      )}
    </div>
  );
}
