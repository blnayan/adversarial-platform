"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";

const TABS = [
  { href: "/operations/campaigns", label: "Campaigns" },
  { href: "/operations/attacks", label: "Attacks" },
  { href: "/operations/orchestrator", label: "Orchestrator" },
] as const;

export default function OperationsLayout({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  return (
    <div className="flex flex-col gap-6">
      <nav
        aria-label="operations tabs"
        className="flex flex-wrap items-baseline gap-1 border-b border-[var(--hairline)]"
      >
        {TABS.map((tab) => {
          const active =
            pathname === tab.href || pathname.startsWith(`${tab.href}/`);
          return (
            <Link
              key={tab.href}
              href={tab.href}
              aria-current={active ? "page" : undefined}
              className={`mono inline-flex items-center px-4 py-2 text-[0.78rem] uppercase tracking-[0.18em] transition-colors ${
                active
                  ? "border-b-2 border-[var(--phosphor)] text-[var(--bone)]"
                  : "border-b-2 border-transparent text-[var(--bone-dim)] hover:text-[var(--bone)]"
              }`}
            >
              {tab.label}
            </Link>
          );
        })}
      </nav>
      <div>{children}</div>
    </div>
  );
}
