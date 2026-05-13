/** @type {import('next').NextConfig} */
const nextConfig = {
  // Node-only deps used by better-auth + drizzle in server-side code
  // (lib/auth.ts, lib/db.ts, instrumentation.ts). Keeping these external
  // prevents webpack from trying to bundle `net`, `tls`, etc. into a
  // client chunk (slice 5.26).
  serverExternalPackages: ["postgres", "better-auth", "drizzle-orm"],

  // Slice 5.27 — the /api/* rewrite to the Fastify control plane is gone.
  // It's been replaced by a server-side Route Handler at
  // `app/api/[...path]/route.ts` which forwards requests with the
  // `PLATFORM_SHARED_SECRET` + session-derived `X-Operator-*` headers
  // attached. The secret never reaches the browser this way, and the
  // platform Fastify can bind to 127.0.0.1 only.
  //
  // The /api/auth/* carve-out moved into the handler itself (it returns
  // 404 for that prefix so the more-specific
  // `app/api/auth/[...all]/route.ts` keeps winning).

  // Legacy paths from before the Operations route group landed (slice 5.16).
  // 302s keep bookmarks + external links alive while the consolidation
  // settles; flip to permanent when the shape stabilises.
  async redirects() {
    return [
      { source: "/campaigns", destination: "/operations/campaigns", permanent: false },
      { source: "/campaigns/new", destination: "/operations/campaigns/new", permanent: false },
      { source: "/coverage", destination: "/operations/campaigns", permanent: false },
      { source: "/attacks", destination: "/operations/attacks", permanent: false },
      { source: "/cost", destination: "/", permanent: false },
    ];
  },
};

export default nextConfig;
