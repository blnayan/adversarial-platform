import type { ReactNode } from "react";

/**
 * Single inline header used by every page in the operator console.
 *
 *   ┌───────────────────────────────────────────────┐
 *   │ Title  · eyebrow                  ┃ children… │
 *   └───────────────────────────────────────────────┘
 *
 * Title + eyebrow share a baseline on the same row; the optional `children`
 * slot floats right (clock readouts, action buttons, totals, etc.).
 */
export function PageHeader({
  title,
  eyebrow,
  children,
}: {
  title: string;
  eyebrow?: string;
  children?: ReactNode;
}) {
  return (
    <section className="chrome flex flex-wrap items-baseline justify-between gap-4 border-b border-[var(--hairline)] pb-6">
      <h1 className="flex flex-wrap items-baseline gap-3">
        <span className="text-[2rem] font-semibold leading-none tracking-tight text-[var(--bone)]">
          {title}
        </span>
        {eyebrow && (
          <span className="mono text-[0.72rem] uppercase tracking-[0.22em] text-[var(--bone-muted)]">
            {eyebrow}
          </span>
        )}
      </h1>
      {children && (
        <div className="flex flex-wrap items-baseline gap-6">{children}</div>
      )}
    </section>
  );
}
