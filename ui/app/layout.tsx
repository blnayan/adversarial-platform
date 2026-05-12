import "./globals.css";
import type { Metadata } from "next";
import Link from "next/link";
import { DemoBanner } from "@/components/Banner";
import { QueryProvider } from "@/components/QueryProvider";

export const metadata: Metadata = {
  title: "AgentForge Operator Console",
  description: "Operator UI for the AgentForge adversarial platform.",
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en">
      <body>
        <QueryProvider>
          <DemoBanner />
          <header className="border-b border-zinc-200 bg-white px-4 py-3 dark:border-zinc-800 dark:bg-zinc-950">
            <nav className="mx-auto flex max-w-5xl items-center gap-4">
              <Link href="/" className="text-base font-semibold">
                AgentForge
              </Link>
              <Link
                href="/findings"
                className="text-sm text-zinc-600 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100"
              >
                Findings
              </Link>
            </nav>
          </header>
          <main className="mx-auto max-w-5xl px-4 py-6">{children}</main>
        </QueryProvider>
      </body>
    </html>
  );
}
