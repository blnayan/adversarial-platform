import "./globals.css";
import type { Metadata } from "next";
import { DM_Sans, JetBrains_Mono } from "next/font/google";
import Link from "next/link";

import { IdentityStrip } from "@/components/IdentityStrip";
import { QueryProvider } from "@/components/QueryProvider";

const dmSans = DM_Sans({
  subsets: ["latin"],
  display: "swap",
  variable: "--font-body",
});

const jetbrains = JetBrains_Mono({
  subsets: ["latin"],
  display: "swap",
  variable: "--font-mono",
});

// The whole app is auth-gated dynamic rendering (better-auth session
// derived per-request). Static prerender at build time has nothing to
// prerender — every page hits a hook or session check that fails
// without a real request. Opt out globally rather than spreading
// `dynamic = "force-dynamic"` across every page.
export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "AgentForge · Operator Console",
  description:
    "Mission-control surface for the AgentForge adversarial-AI security platform.",
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html
      lang="en"
      className={`dark ${dmSans.variable} ${jetbrains.variable}`}
    >
      <body className="min-h-screen bg-[var(--bg-base)] text-[var(--bone)]">
        <QueryProvider>
          <TopBar />
          <main className="mx-auto max-w-[1280px] px-6 py-8">{children}</main>
        </QueryProvider>
      </body>
    </html>
  );
}

function TopBar() {
  return (
    <header className="border-b border-[var(--hairline)] bg-[var(--bg-base)]/95 backdrop-blur">
      <div className="mx-auto flex max-w-[1280px] items-center justify-between gap-6 px-6 py-4">
        <div className="flex items-center gap-4">
          <Link href="/" className="group flex items-baseline gap-2">
            <span
              className="text-base font-semibold tracking-tight text-[var(--bone)]"
              style={{ fontFamily: "var(--font-body)" }}
            >
              AgentForge
            </span>
            <span className="eyebrow-small">/ operator console</span>
          </Link>
        </div>
        <nav className="hidden flex-wrap items-center gap-6 md:flex">
          <NavLink href="/" label="Overview" />
          <NavLink href="/coverage-matrix" label="Coverage" />
          <NavLink href="/approvals" label="Approvals" />
          <NavLink href="/findings" label="Findings" />
          <NavLink href="/regressions" label="Regressions" />
          <NavLink href="/operations" label="Operations" />
          <NavLink href="/targets" label="Targets" />
        </nav>
        <div className="flex items-center gap-3 chrome">
          <IdentityStrip />
          <span className="indicator-live" aria-hidden />
          <span className="mono text-[0.68rem] uppercase tracking-[0.18em] text-[var(--phosphor)]">
            live
          </span>
        </div>
      </div>
    </header>
  );
}

function NavLink({ href, label }: { href: string; label: string }) {
  return (
    <Link
      href={href}
      className="mono text-[0.78rem] uppercase tracking-[0.14em] text-[var(--bone-dim)] transition-colors hover:text-[var(--bone)]"
    >
      {label}
    </Link>
  );
}
