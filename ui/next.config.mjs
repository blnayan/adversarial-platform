/** @type {import('next').NextConfig} */
const nextConfig = {
  // Proxy /api/* to the platform's Fastify control plane (slice 0.2+).
  // Eliminates CORS concerns and lets server- and client-side fetches
  // share the same base URL during development.
  async rewrites() {
    const target = process.env.PLATFORM_BASE_URL ?? "http://localhost:4000";
    return [{ source: "/api/:path*", destination: `${target}/:path*` }];
  },
};

export default nextConfig;
