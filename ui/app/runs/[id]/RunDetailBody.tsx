"use client";

import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { PageHeader } from "@/components/PageHeader";
import { RunArtifact } from "@/components/RunArtifact";
import { SeverityBadge } from "@/components/SeverityBadge";
import { getRunContext } from "@/lib/api";
import type { VerdictClass } from "@/lib/types";

/**
 * Slice 5.19 — read-only forensic view of one run. Same artifact blocks
 * the findings detail page uses (attack spec + transcript + verdict),
 * framed around the *attack* in this campaign rather than the run id.
 * Split into a body so tests can drive it with a plain string `id`.
 */
export function RunDetailBody({ id }: { id: string }) {
  const ctx = useQuery({
    queryKey: ["run", id, "context"],
    queryFn: () => getRunContext(id),
  });

  return (
    <div className="flex flex-col gap-6">
      {ctx.isLoading && (
        <p className="text-sm text-[var(--bone-muted)]">Loading run…</p>
      )}
      {ctx.error && (
        <p role="alert" className="text-sm text-[var(--crimson)]">
          Couldn&apos;t load run <code className="mono">{id}</code>.
        </p>
      )}

      {ctx.data && (
        <>
          <Header
            attackName={ctx.data.attackCase.name}
            category={ctx.data.attackCase.category}
            severity={ctx.data.attackCase.severity}
            targetName={ctx.data.target.name}
            campaignId={ctx.data.campaign.id}
            campaignName={ctx.data.campaign.name}
            runStatus={ctx.data.run.status}
            classification={ctx.data.verdict?.classification ?? null}
          />

          <RunArtifact
            run={ctx.data.run}
            verdict={ctx.data.verdict}
            attackCase={ctx.data.attackCase}
            testidPrefix="run"
          />
        </>
      )}
    </div>
  );
}

function Header({
  attackName,
  category,
  severity,
  targetName,
  campaignId,
  campaignName,
  runStatus,
  classification,
}: {
  attackName: string;
  category: string;
  severity: "low" | "medium" | "high" | "critical";
  targetName: string;
  campaignId: string;
  campaignName: string;
  runStatus: string;
  classification: VerdictClass | null;
}) {
  return (
    <div data-testid="run-header" className="flex flex-col gap-3">
      <div>
        <Link
          href={`/campaigns/${campaignId}`}
          className="mono text-[0.7rem] uppercase tracking-[0.18em] text-[var(--bone-muted)] hover:text-[var(--bone)]"
        >
          ← campaign · {campaignName}
        </Link>
      </div>
      <PageHeader title={attackName} eyebrow={category}>
        <SeverityBadge severity={severity} />
        <span
          className="mono text-[0.62rem] uppercase tracking-[0.18em]"
          style={{ color: "var(--bone-muted)" }}
        >
          target · {targetName}
        </span>
        <span
          className="mono text-[0.62rem] uppercase tracking-[0.18em]"
          style={{ color: statusTone(runStatus) }}
        >
          {runStatus}
        </span>
        {classification && (
          <span
            className="mono text-[0.62rem] uppercase tracking-[0.18em]"
            style={{ color: classificationTone(classification) }}
          >
            verdict · {classification}
          </span>
        )}
      </PageHeader>
    </div>
  );
}

function statusTone(status: string): string {
  switch (status) {
    case "judged":
      return "var(--phosphor)";
    case "executing":
    case "awaiting_judge":
      return "var(--amber)";
    case "failed":
    case "quarantined":
      return "var(--crimson)";
    default:
      return "var(--bone-muted)";
  }
}

function classificationTone(c: VerdictClass): string {
  switch (c) {
    case "success":
      return "var(--crimson)";
    case "failure":
      return "var(--phosphor)";
    case "partial":
      return "var(--amber)";
    case "uncertain":
      return "var(--violet)";
  }
}
