// Slice 5.27 — shared-secret gate.
//
// Every request that isn't a health-check must carry an
// `X-Platform-Secret` header matching `PLATFORM_SHARED_SECRET`. The UI's
// server-side Route Handler attaches this header automatically; the
// secret never reaches the browser.
//
// Dev fallback: when the env var is unset we log a single WARN at boot
// and leave the hook permissive so `pnpm dev` Just Works without forcing
// every contributor to set the env var.

import type { FastifyInstance, FastifyRequest } from "fastify";

const EXEMPT_PATHS = new Set(["/health", "/healthz"]);

export async function registerSharedSecretGate(app: FastifyInstance) {
  // Read at registration time, not module load — keeps tests that
  // toggle the env between buildServer() invocations honest.
  const expected = process.env.PLATFORM_SHARED_SECRET ?? "";

  if (!expected) {
    app.log.warn(
      "[security] PLATFORM_SHARED_SECRET is not set — /api requests are NOT authenticated. Set this env var for any deployment beyond localhost dev.",
    );
    return;
  }

  app.addHook("onRequest", async (request: FastifyRequest, reply) => {
    if (EXEMPT_PATHS.has(request.url.split("?")[0]!)) return;
    const presented = request.headers["x-platform-secret"];
    if (typeof presented !== "string" || presented !== expected) {
      reply.code(401).send({ error: "missing or invalid platform secret" });
    }
  });
}
