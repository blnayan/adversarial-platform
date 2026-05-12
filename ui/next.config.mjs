/** @type {import('next').NextConfig} */
const nextConfig = {
  // Proxy /api/* to the platform's Fastify control plane (slice 0.2+).
  // Eliminates CORS concerns and lets server- and client-side fetches
  // share the same base URL during development.
  async rewrites() {
    const target = process.env.PLATFORM_BASE_URL ?? "http://localhost:4000";
    return [{ source: "/api/:path*", destination: `${target}/:path*` }];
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
