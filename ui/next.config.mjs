/** @type {import('next').NextConfig} */
const nextConfig = {
  // Node-only deps used by better-auth + drizzle in server-side code
  // (lib/auth.ts, lib/db.ts, instrumentation.ts). Keeping these external
  // prevents webpack from trying to bundle `net`, `tls`, etc. into a
  // client chunk (slice 5.26).
  serverExternalPackages: ["postgres", "better-auth", "drizzle-orm"],

  // Proxy /api/* to the platform's Fastify control plane (slice 0.2+).
  // Eliminates CORS concerns and lets server- and client-side fetches
  // share the same base URL during development.
  //
  // Exception: /api/auth/* is served *locally* by better-auth's catch-all
  // route handler (slice 5.26). Using `afterFiles` (the default for plain
  // array form is `afterFiles` too, but we're explicit) means the
  // filesystem route at app/api/auth/[...all]/route.ts is matched first
  // and short-circuits the proxy.
  async rewrites() {
    const target = process.env.PLATFORM_BASE_URL ?? "http://localhost:4000";
    // Exclude /api/auth/* (better-auth's catch-all route handler) from
    // the platform proxy. We use a negative lookahead in the path
    // pattern because Next's rewrite-vs-route precedence ordering put
    // `/api/auth/...` requests into the proxy on dev.
    return {
      afterFiles: [
        {
          source: "/api/:path((?!auth(?:/|$)).*)",
          destination: `${target}/:path`,
        },
      ],
    };
  },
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
