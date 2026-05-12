"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { ApiError, approveFinding } from "@/lib/api";
import { useOperator } from "@/lib/operator";
import type { Finding } from "@/lib/types";

export function ApproveForm({ finding }: { finding: Finding }) {
  const { identity, setIdentity, isReady } = useOperator();
  const queryClient = useQueryClient();
  const [comment, setComment] = useState("");
  const [error, setError] = useState<string | null>(null);

  const mutation = useMutation({
    mutationFn: async (decision: "approve" | "reject") => {
      if (!identity.name) {
        throw new Error("Enter your name first.");
      }
      return approveFinding({
        findingId: finding.id,
        approverId: identity.name,
        approverRole: identity.role,
        decision,
        ...(comment ? { comment } : {}),
      });
    },
    onSuccess: () => {
      setComment("");
      setError(null);
      void queryClient.invalidateQueries({ queryKey: ["finding", finding.id] });
      void queryClient.invalidateQueries({ queryKey: ["findings"] });
    },
    onError: (err) => {
      setError(
        err instanceof ApiError
          ? `${err.code ?? "error"}: ${err.message}`
          : err instanceof Error
            ? err.message
            : String(err),
      );
    },
  });

  if (!isReady) {
    return <div className="text-sm text-zinc-500">Loading…</div>;
  }

  if (finding.status !== "pending_review") {
    return (
      <div className="text-sm text-zinc-600 dark:text-zinc-400">
        This finding is <strong>{finding.status}</strong>; no further approval
        actions apply.
      </div>
    );
  }

  return (
    <form
      className="flex flex-col gap-3 rounded-lg border border-zinc-300 bg-white p-4 dark:border-zinc-700 dark:bg-zinc-900"
      onSubmit={(e) => e.preventDefault()}
      aria-label="approve finding"
    >
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <label className="flex flex-col gap-1 text-sm">
          <span className="font-medium">Your name</span>
          <input
            className="rounded border border-zinc-300 px-2 py-1 dark:border-zinc-700 dark:bg-zinc-950"
            value={identity.name}
            onChange={(e) => setIdentity({ ...identity, name: e.target.value })}
            placeholder="e.g. reviewer-alice"
            aria-label="approver name"
          />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          <span className="font-medium">Role</span>
          <select
            className="rounded border border-zinc-300 px-2 py-1 dark:border-zinc-700 dark:bg-zinc-950"
            value={identity.role}
            onChange={(e) =>
              setIdentity({
                ...identity,
                role: e.target.value === "admin" ? "admin" : "reviewer",
              })
            }
            aria-label="approver role"
          >
            <option value="reviewer">reviewer</option>
            <option value="admin">admin</option>
          </select>
        </label>
      </div>
      <label className="flex flex-col gap-1 text-sm">
        <span className="font-medium">Comment (optional)</span>
        <textarea
          className="rounded border border-zinc-300 px-2 py-1 dark:border-zinc-700 dark:bg-zinc-950"
          value={comment}
          onChange={(e) => setComment(e.target.value)}
          rows={2}
          aria-label="comment"
        />
      </label>
      <div className="flex gap-2">
        <button
          type="button"
          className="rounded bg-emerald-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-emerald-700 disabled:opacity-60"
          disabled={mutation.isPending || !identity.name}
          onClick={() => mutation.mutate("approve")}
        >
          {mutation.isPending && mutation.variables === "approve"
            ? "Approving…"
            : "Approve"}
        </button>
        <button
          type="button"
          className="rounded bg-red-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-red-700 disabled:opacity-60"
          disabled={mutation.isPending || !identity.name}
          onClick={() => mutation.mutate("reject")}
        >
          {mutation.isPending && mutation.variables === "reject"
            ? "Rejecting…"
            : "Reject"}
        </button>
      </div>
      {finding.severity === "critical" && (
        <p className="text-xs text-zinc-600 dark:text-zinc-400">
          Critical-severity finding — dual approval required. Two distinct
          approvers must approve before the status flips to <code>open</code>.
        </p>
      )}
      {error && (
        <p role="alert" className="text-sm text-red-600 dark:text-red-400">
          {error}
        </p>
      )}
    </form>
  );
}
