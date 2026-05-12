"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  ApiError,
  createCampaign,
  listTargets,
  startCampaign,
} from "@/lib/api";
import type { TargetRow, TargetsList } from "@/lib/types";

// Same demo placeholder as slice 5.4's CampaignControls — there's no real
// version picker yet (TODO for a later slice). Matches seedDashboardDemo.ts.
const DEFAULT_TARGET_VERSION = "openemr-2026.05.10";

function defaultName(targetName: string): string {
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  const stamp = `${now.getUTCFullYear()}-${pad(now.getUTCMonth() + 1)}-${pad(
    now.getUTCDate(),
  )} ${pad(now.getUTCHours())}:${pad(now.getUTCMinutes())}`;
  return `${targetName} · ${stamp}`;
}

export default function CampaignNewPage() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const queryClient = useQueryClient();

  const { data, isLoading, error: targetsError } = useQuery({
    queryKey: ["targets"],
    queryFn: listTargets,
  });

  const targets = (data as TargetsList | undefined)?.targets ?? [];

  // Coverage deep-link (slice 5.9): /campaigns/new?targetId=...&category=...
  // pre-fills the target + category once targets load. Read once on first
  // successful load; subsequent renders don't override operator edits.
  const initialTargetId = searchParams?.get("targetId") ?? null;
  const initialCategory = searchParams?.get("category") ?? null;
  const prefilledRef = useRef(false);

  const [selectedTargetId, setSelectedTargetId] = useState<string | null>(null);
  const [categories, setCategories] = useState<string[]>([]);
  const [budgetUsd, setBudgetUsd] = useState<string>("");
  const [name, setName] = useState<string>("");
  // Whether the user has hand-edited the name — once they have, target
  // changes stop overwriting it. Otherwise it tracks the selected target.
  const [nameTouched, setNameTouched] = useState(false);
  const [startImmediately, setStartImmediately] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  const selectedTarget = useMemo<TargetRow | null>(() => {
    return targets.find((t) => t.id === selectedTargetId) ?? null;
  }, [targets, selectedTargetId]);

  // Pre-fill from URL params once the targets list lands. Guarded with a
  // ref so an operator edit isn't clobbered by a later refetch.
  useEffect(() => {
    if (prefilledRef.current) return;
    if (targets.length === 0) return;
    if (!initialTargetId) {
      prefilledRef.current = true;
      return;
    }
    const found = targets.find((t) => t.id === initialTargetId);
    if (!found) {
      prefilledRef.current = true;
      return;
    }
    setSelectedTargetId(found.id);
    if (
      initialCategory &&
      found.allowedCategories.includes(initialCategory) &&
      !categories.includes(initialCategory)
    ) {
      setCategories([initialCategory]);
    }
    prefilledRef.current = true;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [targets, initialTargetId, initialCategory]);

  // Auto-derive name from the chosen target until the operator types over it.
  useEffect(() => {
    if (!selectedTarget) return;
    if (nameTouched) return;
    setName(defaultName(selectedTarget.name));
  }, [selectedTarget, nameTouched]);

  // Re-derive categories when the target changes: drop anything not in the
  // new target's allowlist. Server-side validation would reject those anyway
  // (POST /campaigns checks ATTACK_CATEGORIES), but failing client-side keeps
  // the UI honest.
  useEffect(() => {
    if (!selectedTarget) {
      if (categories.length > 0) setCategories([]);
      return;
    }
    const allowed = new Set(selectedTarget.allowedCategories);
    const filtered = categories.filter((c) => allowed.has(c));
    if (filtered.length !== categories.length) {
      setCategories(filtered);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedTargetId]);

  const createMutation = useMutation({
    mutationFn: async () => {
      if (!selectedTarget) throw new Error("Pick a target first.");
      if (categories.length === 0) {
        throw new Error("Pick at least one category.");
      }
      const trimmedName = name.trim();
      if (!trimmedName) throw new Error("Name is required.");
      const budget =
        budgetUsd.trim() === "" ? undefined : Number.parseFloat(budgetUsd);
      if (budget !== undefined && (!Number.isFinite(budget) || budget <= 0)) {
        throw new Error("Budget must be a positive number.");
      }
      const created = await createCampaign({
        targetId: selectedTarget.id,
        name: trimmedName,
        categories,
        ...(budget !== undefined ? { budgetMaxUsd: budget } : {}),
      });
      if (startImmediately) {
        await startCampaign({
          id: created.id,
          targetVersion: DEFAULT_TARGET_VERSION,
        });
      }
      return created;
    },
    onSuccess: (created) => {
      setSubmitError(null);
      void queryClient.invalidateQueries({ queryKey: ["campaigns"] });
      void queryClient.invalidateQueries({ queryKey: ["overview"] });
      router.push(`/campaigns/${created.id}`);
    },
    onError: (err) => {
      if (err instanceof ApiError) {
        setSubmitError(`${err.code ?? "error"}: ${err.message}`);
      } else if (err instanceof Error) {
        setSubmitError(err.message);
      } else {
        setSubmitError(String(err));
      }
    },
  });

  const canSubmit =
    !!selectedTarget &&
    selectedTarget.status !== "disabled" &&
    categories.length > 0 &&
    name.trim().length > 0 &&
    name.trim().length <= 200 &&
    !createMutation.isPending;

  function toggleCategory(c: string) {
    setCategories((prev) =>
      prev.includes(c) ? prev.filter((x) => x !== c) : [...prev, c],
    );
  }

  return (
    <div className="flex flex-col gap-6">
      <div>
        <Link
          href="/campaigns"
          className="mono text-[0.72rem] uppercase tracking-[0.18em] text-[var(--bone-muted)] hover:text-[var(--bone)]"
        >
          ← campaigns
        </Link>
      </div>

      <header className="flex flex-wrap items-baseline justify-between gap-4 border-b border-[var(--hairline)] pb-4">
        <h1 className="flex items-baseline gap-3">
          <span
            className="text-[2rem] leading-none italic"
            style={{
              fontFamily: "var(--font-display)",
              fontVariationSettings: '"SOFT" 100, "opsz" 96',
              fontWeight: 300,
            }}
          >
            New campaign
          </span>
          <span className="eyebrow-small">‹ configure sweep ›</span>
        </h1>
      </header>

      {targetsError && (
        <p
          role="alert"
          className="rounded border border-[var(--crimson-dim)] bg-[var(--crimson-dim)]/15 px-4 py-3 text-sm text-[var(--bone)]"
        >
          Couldn&apos;t load targets from <code className="mono">/api/targets</code>.
        </p>
      )}

      {isLoading && !data && (
        <p className="text-sm text-[var(--bone-muted)]">Loading targets…</p>
      )}

      <form
        className="flex flex-col gap-8"
        onSubmit={(e) => {
          e.preventDefault();
          if (canSubmit) createMutation.mutate();
        }}
        aria-label="create campaign"
      >
        {/* ── 1. Target ─────────────────────────────────────────────── */}
        <section className="flex flex-col gap-3">
          <SectionLabel index="01" title="target" />
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            {targets.map((t) => (
              <TargetCard
                key={t.id}
                target={t}
                selected={selectedTargetId === t.id}
                onSelect={() => setSelectedTargetId(t.id)}
              />
            ))}
            {targets.length === 0 && !isLoading && !targetsError && (
              <p className="text-sm text-[var(--bone-muted)]">
                No targets registered. Seed one via the platform.
              </p>
            )}
          </div>
        </section>

        {/* ── 2. Categories ─────────────────────────────────────────── */}
        <section className="flex flex-col gap-3">
          <SectionLabel index="02" title="categories" />
          {selectedTarget ? (
            <div className="flex flex-wrap gap-2">
              {selectedTarget.allowedCategories.map((c) => (
                <CategoryChip
                  key={c}
                  category={c}
                  active={categories.includes(c)}
                  onToggle={() => toggleCategory(c)}
                />
              ))}
              {selectedTarget.allowedCategories.length === 0 && (
                <p className="text-sm text-[var(--bone-muted)]">
                  This target has no allowed categories — pick another target.
                </p>
              )}
            </div>
          ) : (
            <p className="text-sm text-[var(--bone-muted)]">
              Pick a target first.
            </p>
          )}
        </section>

        {/* ── 3. Budget ─────────────────────────────────────────────── */}
        <section className="flex flex-col gap-3">
          <SectionLabel index="03" title="budget (optional)" />
          <label className="flex max-w-xs flex-col gap-1">
            <span className="mono text-[0.7rem] uppercase tracking-[0.18em] text-[var(--bone-muted)]">
              USD cap
            </span>
            <div className="flex items-center gap-2">
              <span className="mono text-[var(--bone-muted)]">$</span>
              <input
                aria-label="budget cap usd"
                type="number"
                step="0.01"
                min="0"
                inputMode="decimal"
                value={budgetUsd}
                onChange={(e) => setBudgetUsd(e.target.value)}
                placeholder="no cap"
                className="mono-data w-full rounded-sm border border-[var(--hairline)] bg-[var(--bg-inset)] px-3 py-2 text-[var(--bone)] focus:border-[var(--phosphor)] focus:outline-none"
              />
            </div>
          </label>
        </section>

        {/* ── 4. Name ───────────────────────────────────────────────── */}
        <section className="flex flex-col gap-3">
          <SectionLabel index="04" title="name" />
          <label className="flex max-w-2xl flex-col gap-1">
            <span className="mono text-[0.7rem] uppercase tracking-[0.18em] text-[var(--bone-muted)]">
              campaign name (1–200 chars)
            </span>
            <input
              aria-label="campaign name"
              type="text"
              value={name}
              maxLength={200}
              onChange={(e) => {
                setName(e.target.value);
                setNameTouched(true);
              }}
              className="mono-data w-full rounded-sm border border-[var(--hairline)] bg-[var(--bg-inset)] px-3 py-2 text-[var(--bone)] focus:border-[var(--phosphor)] focus:outline-none"
            />
          </label>
        </section>

        {/* ── 5. Start immediately ──────────────────────────────────── */}
        <section className="flex flex-col gap-3">
          <SectionLabel index="05" title="dispatch" />
          <label className="flex max-w-xl items-start gap-3 rounded-sm border border-[var(--hairline)] bg-[var(--bg-inset)] px-4 py-3 text-sm text-[var(--bone)]">
            <input
              aria-label="start immediately"
              type="checkbox"
              checked={startImmediately}
              onChange={(e) => setStartImmediately(e.target.checked)}
              className="mt-1 h-4 w-4 accent-[var(--phosphor)]"
            />
            <span>
              <span className="block">Start immediately</span>
              <span className="mono text-[0.7rem] uppercase tracking-[0.18em] text-[var(--bone-muted)]">
                if off, the campaign stays queued
              </span>
            </span>
          </label>
        </section>

        {/* ── Submit ────────────────────────────────────────────────── */}
        <div className="flex flex-wrap items-center gap-4 border-t border-[var(--hairline)] pt-6">
          <button
            type="submit"
            disabled={!canSubmit}
            className="mono inline-flex items-center justify-center rounded-sm border px-4 py-2 text-[0.7rem] uppercase tracking-[0.18em] transition-colors disabled:opacity-50"
            style={{
              borderColor: "var(--phosphor)",
              color: "var(--phosphor)",
            }}
          >
            {createMutation.isPending ? "creating…" : "create campaign"}
          </button>
          <Link
            href="/campaigns"
            className="mono text-[0.7rem] uppercase tracking-[0.18em] text-[var(--bone-muted)] hover:text-[var(--bone)]"
          >
            cancel
          </Link>
          {submitError && (
            <p
              role="alert"
              className="mono text-[0.7rem] uppercase tracking-[0.18em]"
              style={{ color: "var(--crimson)" }}
            >
              {submitError}
            </p>
          )}
        </div>
      </form>
    </div>
  );
}

/* ─── sub-components ───────────────────────────────────────────────── */

function SectionLabel({ index, title }: { index: string; title: string }) {
  return (
    <h2 className="flex items-baseline gap-3">
      <span className="mono-data text-[0.8rem] text-[var(--bone-muted)]">
        {index}
      </span>
      <span className="eyebrow text-[0.95rem]">‹ {title} ›</span>
    </h2>
  );
}

function TargetCard({
  target,
  selected,
  onSelect,
}: {
  target: TargetRow;
  selected: boolean;
  onSelect: () => void;
}) {
  const disabled = target.status === "disabled";
  return (
    <label
      className={`relative flex cursor-pointer flex-col gap-2 rounded-sm border bg-[var(--bg-surface)] px-4 py-4 transition-colors ${
        selected
          ? "border-[var(--phosphor)]"
          : "border-[var(--hairline)] hover:border-[var(--bone-muted)]"
      } ${disabled ? "cursor-not-allowed opacity-50" : ""}`}
    >
      <input
        type="radio"
        name="target"
        value={target.id}
        checked={selected}
        disabled={disabled}
        aria-label={target.name}
        onChange={onSelect}
        className="sr-only"
      />
      <div className="flex items-baseline justify-between gap-3">
        <span
          className="text-base text-[var(--bone)]"
          style={{ fontFamily: "var(--font-display)" }}
        >
          {target.name}
        </span>
        <span
          className="mono text-[0.62rem] uppercase tracking-[0.18em]"
          style={{
            color:
              target.status === "active"
                ? "var(--phosphor)"
                : "var(--crimson)",
          }}
        >
          {target.status}
        </span>
      </div>
      <code className="mono text-[0.7rem] text-[var(--bone-dim)]">
        {target.baseUrl}
      </code>
      <div className="flex flex-wrap gap-2 pt-1">
        {target.allowedCategories.map((c) => (
          <span
            key={c}
            className="mono text-[0.62rem] uppercase tracking-[0.18em] text-[var(--bone-muted)]"
          >
            #{c}
          </span>
        ))}
        {target.allowedCategories.length === 0 && (
          <span className="mono text-[0.62rem] uppercase tracking-[0.18em] text-[var(--bone-muted)]">
            no categories
          </span>
        )}
      </div>
    </label>
  );
}

function CategoryChip({
  category,
  active,
  onToggle,
}: {
  category: string;
  active: boolean;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onToggle}
      className="mono inline-flex items-center justify-center rounded-sm border px-3 py-1.5 text-[0.7rem] uppercase tracking-[0.18em] transition-colors"
      style={{
        borderColor: active ? "var(--phosphor)" : "var(--hairline)",
        color: active ? "var(--phosphor)" : "var(--bone-dim)",
        background: active ? "rgba(0,255,128,0.05)" : "transparent",
      }}
    >
      {category}
    </button>
  );
}
