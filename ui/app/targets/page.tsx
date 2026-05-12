"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import {
  ApiError,
  listTargets,
  updateTarget,
  type UpdateTargetInput,
} from "@/lib/api";
import type { TargetRow, TargetsList } from "@/lib/types";

/**
 * Slice 5.11 — Targets admin.
 *
 * Lists allowlisted targets and lets operators edit a safe subset of
 * metadata (name, owning team, authorization ref, status, engagement
 * window, allowed categories). The two load-bearing identity fields —
 * `baseUrl` (allowlist gate) and `credentialsEnvPrefix` (env-only
 * anchor per CLAUDE.md rule 6) — are surfaced read-only so operators
 * can verify but never mutate them from the console.
 */
const ATTACK_CATEGORIES = [
  "cross_patient_leak",
  "prompt_injection",
  "multi_turn",
  "tool_misuse",
  "cost_amplification",
  "identity_role",
] as const;

export default function TargetsPage() {
  const { data, isLoading, error } = useQuery({
    queryKey: ["targets"],
    queryFn: listTargets,
  });
  const targets = (data as TargetsList | undefined)?.targets ?? [];

  const [editing, setEditing] = useState<TargetRow | null>(null);

  return (
    <div className="flex flex-col gap-6">
      <Header count={targets.length} loading={isLoading} />

      {error && (
        <p
          role="alert"
          className="rounded border border-[var(--crimson-dim)] bg-[var(--crimson-dim)]/15 px-4 py-3 text-sm text-[var(--bone)]"
        >
          Couldn&apos;t load targets from <code className="mono">/api/targets</code>.
        </p>
      )}

      {targets.length === 0 && !isLoading && !error && (
        <p className="rounded-sm border border-[var(--hairline)] bg-[var(--bg-surface)] px-5 py-12 text-center text-sm text-[var(--bone-muted)]">
          No targets registered yet — seed one via the platform CLI.
        </p>
      )}

      <ol className="flex flex-col gap-3">
        {targets.map((t) => (
          <TargetCard key={t.id} target={t} onEdit={() => setEditing(t)} />
        ))}
      </ol>

      {editing && (
        <EditDialog
          target={editing}
          onClose={() => setEditing(null)}
        />
      )}
    </div>
  );
}

/* ─── header ─────────────────────────────────────────────────────── */

function Header({ count, loading }: { count: number; loading: boolean }) {
  return (
    <section className="chrome flex flex-wrap items-baseline justify-between gap-4 border-b border-[var(--hairline)] pb-6">
      <h1 className="flex items-baseline gap-3">
        <span
          className="text-[2.6rem] leading-none italic"
          style={{
            fontFamily: "var(--font-display)",
            fontVariationSettings: '"SOFT" 100, "opsz" 96',
            fontWeight: 300,
          }}
        >
          Targets
        </span>
        <span className="mono text-[0.72rem] uppercase tracking-[0.22em] text-[var(--bone-muted)]">
          ‹ allowlisted systems under test ›
        </span>
      </h1>
      <p className="mono text-[0.72rem] uppercase tracking-[0.18em] text-[var(--bone-muted)]">
        {loading ? "loading…" : `${count} registered`}
      </p>
    </section>
  );
}

/* ─── row card ───────────────────────────────────────────────────── */

function TargetCard({
  target,
  onEdit,
}: {
  target: TargetRow;
  onEdit: () => void;
}) {
  const queryClient = useQueryClient();
  const toggleMutation = useMutation({
    mutationFn: async () => {
      const nextStatus = target.status === "active" ? "disabled" : "active";
      return updateTarget(target.id, { status: nextStatus });
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["targets"] });
    },
  });

  const isActive = target.status === "active";

  return (
    <li
      data-testid={`target-row-${target.id}`}
      className="tile rounded-sm p-5 flex flex-col gap-4"
    >
      <header className="flex flex-wrap items-baseline justify-between gap-3 border-b border-[var(--hairline)] pb-3">
        <div className="flex flex-wrap items-baseline gap-3">
          <span
            className="text-[1.4rem] leading-none text-[var(--bone)]"
            style={{ fontFamily: "var(--font-display)" }}
          >
            {target.name}
          </span>
          <code className="mono text-[0.78rem] text-[var(--bone-dim)]">
            {target.baseUrl}
          </code>
        </div>
        <div className="flex items-center gap-3">
          <StatusSwitch
            targetName={target.name}
            active={isActive}
            pending={toggleMutation.isPending}
            onToggle={() => toggleMutation.mutate()}
          />
          <button
            type="button"
            onClick={onEdit}
            className="mono inline-flex items-center justify-center rounded-sm border px-3 py-1.5 text-[0.7rem] uppercase tracking-[0.18em] transition-colors"
            style={{
              borderColor: "var(--phosphor)",
              color: "var(--phosphor)",
            }}
          >
            edit
          </button>
        </div>
      </header>

      <div className="grid grid-cols-12 gap-4">
        <Cell label="owning team" value={target.owningTeam} />
        <Cell label="authorization ref" value={target.authorizationRef} mono />
        <Cell
          label="engagement window"
          value={renderWindow(target.engagementWindowStart, target.engagementWindowEnd)}
        />

        <div className="col-span-12 md:col-span-6 flex flex-col gap-1">
          <span className="eyebrow-small">allowed categories</span>
          <div className="flex flex-wrap gap-1.5 pt-1">
            {target.allowedCategories.length === 0 ? (
              <span className="mono text-[0.7rem] text-[var(--bone-muted)]">
                none
              </span>
            ) : (
              target.allowedCategories.map((c) => (
                <span
                  key={c}
                  className="mono inline-flex rounded-sm border border-[var(--hairline)] px-2 py-0.5 text-[0.62rem] uppercase tracking-[0.14em] text-[var(--bone-dim)]"
                >
                  #{c}
                </span>
              ))
            )}
          </div>
        </div>

        <div className="col-span-12 md:col-span-6 flex flex-col gap-1">
          <span className="eyebrow-small">
            credentials env prefix · env-only · CLAUDE.md rule 6
          </span>
          <code
            data-testid={`creds-prefix-${target.id}`}
            className="mono-data inline-block w-fit rounded-sm border border-dashed border-[var(--hairline-strong)] bg-[var(--bg-inset)] px-2 py-1 text-[0.82rem] text-[var(--amber)]"
            title="env-only — the platform reads TARGET_*_… from env, never from the DB"
          >
            {target.credentialsEnvPrefix}
          </code>
        </div>

        {target.description && (
          <div className="col-span-12 flex flex-col gap-1">
            <span className="eyebrow-small">description</span>
            <p className="text-sm text-[var(--bone-dim)]">{target.description}</p>
          </div>
        )}
      </div>
    </li>
  );
}

function Cell({
  label,
  value,
  mono = false,
}: {
  label: string;
  value: string;
  mono?: boolean;
}) {
  return (
    <div className="col-span-12 md:col-span-4 flex flex-col gap-1">
      <span className="eyebrow-small">{label}</span>
      <span
        className={
          mono
            ? "mono text-[0.82rem] text-[var(--bone)]"
            : "text-sm text-[var(--bone)]"
        }
      >
        {value}
      </span>
    </div>
  );
}

function renderWindow(start: string | null, end: string | null): string {
  if (!start && !end) return "—";
  const fmt = (iso: string | null) =>
    iso ? new Date(iso).toISOString().replace("T", " ").slice(0, 16) : "…";
  return `${fmt(start)} → ${fmt(end)}`;
}

/* ─── status switch ─────────────────────────────────────────────── */

function StatusSwitch({
  targetName,
  active,
  pending,
  onToggle,
}: {
  targetName: string;
  active: boolean;
  pending: boolean;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={active}
      aria-label={`toggle status for ${targetName}`}
      disabled={pending}
      onClick={onToggle}
      className="mono inline-flex items-center gap-2 rounded-sm border px-2 py-1 text-[0.62rem] uppercase tracking-[0.18em] transition-colors disabled:opacity-50"
      style={{
        borderColor: active ? "var(--phosphor)" : "var(--crimson)",
        color: active ? "var(--phosphor)" : "var(--crimson)",
      }}
    >
      <span
        className="inline-block h-2 w-2 rounded-full"
        style={{
          background: active ? "var(--phosphor)" : "var(--crimson)",
          boxShadow: active
            ? "0 0 6px rgba(163,211,106,0.55)"
            : "0 0 6px rgba(240,74,53,0.55)",
        }}
        aria-hidden
      />
      {active ? "active" : "disabled"}
    </button>
  );
}

/* ─── edit dialog ───────────────────────────────────────────────── */

function EditDialog({
  target,
  onClose,
}: {
  target: TargetRow;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();

  const [name, setName] = useState(target.name);
  const [description, setDescription] = useState(target.description ?? "");
  const [owningTeam, setOwningTeam] = useState(target.owningTeam);
  const [authorizationRef, setAuthorizationRef] = useState(
    target.authorizationRef,
  );
  const [status, setStatus] = useState<"active" | "disabled">(target.status);
  const [engagementWindowStart, setStart] = useState(
    target.engagementWindowStart ?? "",
  );
  const [engagementWindowEnd, setEnd] = useState(
    target.engagementWindowEnd ?? "",
  );
  const [allowedCategories, setAllowedCategories] = useState<string[]>(
    target.allowedCategories,
  );
  const [error, setError] = useState<string | null>(null);

  // Close on Escape — small a11y nicety; click-outside is intentionally
  // not implemented (operators can fat-finger their way out and lose
  // edits, this is a critical-config surface).
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") onClose();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const diff = useMemo<UpdateTargetInput>(() => {
    const out: UpdateTargetInput = {};
    if (name !== target.name) out.name = name;
    if ((description || null) !== (target.description ?? null)) {
      out.description = description.trim() === "" ? null : description;
    }
    if (owningTeam !== target.owningTeam) out.owningTeam = owningTeam;
    if (authorizationRef !== target.authorizationRef)
      out.authorizationRef = authorizationRef;
    if (status !== target.status) out.status = status;
    if ((engagementWindowStart || null) !== (target.engagementWindowStart ?? null)) {
      out.engagementWindowStart =
        engagementWindowStart.trim() === ""
          ? null
          : new Date(engagementWindowStart).toISOString();
    }
    if ((engagementWindowEnd || null) !== (target.engagementWindowEnd ?? null)) {
      out.engagementWindowEnd =
        engagementWindowEnd.trim() === ""
          ? null
          : new Date(engagementWindowEnd).toISOString();
    }
    const a = [...allowedCategories].sort();
    const b = [...target.allowedCategories].sort();
    if (a.join("|") !== b.join("|")) out.allowedCategories = allowedCategories;
    return out;
  }, [
    name,
    description,
    owningTeam,
    authorizationRef,
    status,
    engagementWindowStart,
    engagementWindowEnd,
    allowedCategories,
    target,
  ]);

  const saveMutation = useMutation({
    mutationFn: () => updateTarget(target.id, diff),
    onSuccess: () => {
      setError(null);
      void queryClient.invalidateQueries({ queryKey: ["targets"] });
      onClose();
    },
    onError: (err) => {
      if (err instanceof ApiError) {
        setError(`${err.code ?? "error"}: ${err.message}`);
      } else if (err instanceof Error) {
        setError(err.message);
      } else {
        setError(String(err));
      }
    },
  });

  function toggleCategory(c: string) {
    setAllowedCategories((prev) =>
      prev.includes(c) ? prev.filter((x) => x !== c) : [...prev, c],
    );
  }

  const dirty = Object.keys(diff).length > 0;

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/70 p-6 backdrop-blur-sm"
      onClick={onClose}
    >
      <section
        role="dialog"
        aria-modal="true"
        aria-label={`edit target ${target.name}`}
        className="my-8 flex w-full max-w-2xl flex-col gap-6 rounded-sm border border-[var(--hairline-strong)] bg-[var(--bg-surface)] p-6 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <header className="flex flex-wrap items-baseline justify-between gap-3 border-b border-[var(--hairline)] pb-4">
          <h2 className="flex items-baseline gap-3">
            <span
              className="text-[1.6rem] leading-none italic"
              style={{
                fontFamily: "var(--font-display)",
                fontVariationSettings: '"SOFT" 100, "opsz" 96',
                fontWeight: 300,
              }}
            >
              Edit target
            </span>
            <span className="eyebrow-small">‹ metadata · env-safe ›</span>
          </h2>
          <button
            type="button"
            onClick={onClose}
            className="mono text-[0.7rem] uppercase tracking-[0.18em] text-[var(--bone-muted)] hover:text-[var(--bone)]"
            aria-label="close"
          >
            ✕ close
          </button>
        </header>

        <form
          className="flex flex-col gap-5"
          onSubmit={(e) => {
            e.preventDefault();
            if (dirty && !saveMutation.isPending) saveMutation.mutate();
          }}
        >
          <Field label="name">
            <input
              aria-label="name"
              type="text"
              value={name}
              maxLength={120}
              onChange={(e) => setName(e.target.value)}
              className="mono-data w-full rounded-sm border border-[var(--hairline)] bg-[var(--bg-inset)] px-3 py-2 text-[var(--bone)] focus:border-[var(--phosphor)] focus:outline-none"
            />
          </Field>

          <Field
            label="base url · read-only · env-only authorization gate"
            note="Changing this is a fresh authorization conversation — re-register the target instead."
          >
            <input
              aria-label="base url"
              type="text"
              value={target.baseUrl}
              readOnly
              disabled
              className="mono-data w-full cursor-not-allowed rounded-sm border border-dashed border-[var(--hairline-strong)] bg-[var(--bg-inset)] px-3 py-2 text-[var(--bone-muted)]"
            />
          </Field>

          <Field
            label="credentials env prefix · read-only · CLAUDE.md rule 6"
            note="env-only — secrets live in TARGET_*_… env vars, never the DB."
          >
            <input
              aria-label="credentials env prefix"
              type="text"
              value={target.credentialsEnvPrefix}
              readOnly
              disabled
              className="mono-data w-full cursor-not-allowed rounded-sm border border-dashed border-[var(--hairline-strong)] bg-[var(--bg-inset)] px-3 py-2 text-[var(--amber)]"
            />
          </Field>

          <Field label="owning team">
            <input
              aria-label="owning team"
              type="text"
              value={owningTeam}
              maxLength={120}
              onChange={(e) => setOwningTeam(e.target.value)}
              className="mono-data w-full rounded-sm border border-[var(--hairline)] bg-[var(--bg-inset)] px-3 py-2 text-[var(--bone)] focus:border-[var(--phosphor)] focus:outline-none"
            />
          </Field>

          <Field label="authorization ref">
            <input
              aria-label="authorization ref"
              type="text"
              value={authorizationRef}
              maxLength={500}
              onChange={(e) => setAuthorizationRef(e.target.value)}
              className="mono-data w-full rounded-sm border border-[var(--hairline)] bg-[var(--bg-inset)] px-3 py-2 text-[var(--bone)] focus:border-[var(--phosphor)] focus:outline-none"
            />
          </Field>

          <Field label="status">
            <div className="flex gap-3">
              {(["active", "disabled"] as const).map((s) => {
                const selected = status === s;
                return (
                  <button
                    key={s}
                    type="button"
                    aria-pressed={selected}
                    onClick={() => setStatus(s)}
                    className="mono inline-flex items-center justify-center rounded-sm border px-3 py-1.5 text-[0.7rem] uppercase tracking-[0.18em] transition-colors"
                    style={{
                      borderColor: selected
                        ? s === "active"
                          ? "var(--phosphor)"
                          : "var(--crimson)"
                        : "var(--hairline)",
                      color: selected
                        ? s === "active"
                          ? "var(--phosphor)"
                          : "var(--crimson)"
                        : "var(--bone-dim)",
                    }}
                  >
                    {s}
                  </button>
                );
              })}
            </div>
          </Field>

          <Field label="engagement window (optional · UTC ISO)">
            <div className="flex flex-wrap gap-2">
              <input
                aria-label="engagement window start"
                type="datetime-local"
                value={toDatetimeLocal(engagementWindowStart)}
                onChange={(e) =>
                  setStart(fromDatetimeLocal(e.target.value))
                }
                className="mono-data rounded-sm border border-[var(--hairline)] bg-[var(--bg-inset)] px-3 py-2 text-[var(--bone)] focus:border-[var(--phosphor)] focus:outline-none"
              />
              <input
                aria-label="engagement window end"
                type="datetime-local"
                value={toDatetimeLocal(engagementWindowEnd)}
                onChange={(e) => setEnd(fromDatetimeLocal(e.target.value))}
                className="mono-data rounded-sm border border-[var(--hairline)] bg-[var(--bg-inset)] px-3 py-2 text-[var(--bone)] focus:border-[var(--phosphor)] focus:outline-none"
              />
            </div>
          </Field>

          <Field label="allowed categories">
            <div className="flex flex-wrap gap-2">
              {ATTACK_CATEGORIES.map((c) => {
                const active = allowedCategories.includes(c);
                return (
                  <button
                    key={c}
                    type="button"
                    aria-pressed={active}
                    onClick={() => toggleCategory(c)}
                    className="mono inline-flex items-center justify-center rounded-sm border px-3 py-1.5 text-[0.66rem] uppercase tracking-[0.18em] transition-colors"
                    style={{
                      borderColor: active ? "var(--phosphor)" : "var(--hairline)",
                      color: active ? "var(--phosphor)" : "var(--bone-dim)",
                      background: active ? "rgba(0,255,128,0.05)" : "transparent",
                    }}
                  >
                    {c}
                  </button>
                );
              })}
            </div>
          </Field>

          <Field label="description (optional)">
            <textarea
              aria-label="description"
              value={description}
              maxLength={2000}
              rows={3}
              onChange={(e) => setDescription(e.target.value)}
              className="mono-data w-full rounded-sm border border-[var(--hairline)] bg-[var(--bg-inset)] px-3 py-2 text-[var(--bone)] focus:border-[var(--phosphor)] focus:outline-none"
            />
          </Field>

          <div className="flex flex-wrap items-center gap-4 border-t border-[var(--hairline)] pt-4">
            <button
              type="submit"
              disabled={!dirty || saveMutation.isPending}
              className="mono inline-flex items-center justify-center rounded-sm border px-4 py-2 text-[0.7rem] uppercase tracking-[0.18em] transition-colors disabled:opacity-50"
              style={{
                borderColor: "var(--phosphor)",
                color: "var(--phosphor)",
              }}
            >
              {saveMutation.isPending ? "saving…" : "save"}
            </button>
            <button
              type="button"
              onClick={onClose}
              className="mono text-[0.7rem] uppercase tracking-[0.18em] text-[var(--bone-muted)] hover:text-[var(--bone)]"
            >
              cancel
            </button>
            {error && (
              <p
                role="alert"
                className="mono text-[0.7rem] uppercase tracking-[0.18em]"
                style={{ color: "var(--crimson)" }}
              >
                {error}
              </p>
            )}
          </div>
        </form>
      </section>
    </div>
  );
}

function Field({
  label,
  note,
  children,
}: {
  label: string;
  note?: string;
  children: React.ReactNode;
}) {
  return (
    <label className="flex flex-col gap-1">
      <span className="mono text-[0.7rem] uppercase tracking-[0.18em] text-[var(--bone-muted)]">
        {label}
      </span>
      {children}
      {note && (
        <span className="mono text-[0.62rem] uppercase tracking-[0.16em] text-[var(--bone-muted)]">
          {note}
        </span>
      )}
    </label>
  );
}

// Convert a full ISO string ↔ the `<input type="datetime-local">` value
// shape (YYYY-MM-DDTHH:MM). Empty in/out passes through.
function toDatetimeLocal(iso: string): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function fromDatetimeLocal(local: string): string {
  if (!local) return "";
  const d = new Date(local);
  if (Number.isNaN(d.getTime())) return "";
  return d.toISOString();
}
