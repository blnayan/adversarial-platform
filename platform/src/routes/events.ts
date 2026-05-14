import type { FastifyInstance } from "fastify";
import {
  PLATFORM_EVENT_NAMES,
  eventBus,
  type PlatformEventName,
  type PlatformEventPayloads,
} from "../services/observability/eventBus.js";

const HEARTBEAT_MS = 25_000;

/**
 * SSE stream of platform-wide events. Clients (the operator console) use
 * this to invalidate React Query caches when something changes, removing
 * the need for polling.
 *
 * Wire format follows the standard SSE encoding: each frame is
 *
 *   event: <name>\n
 *   data: <json>\n\n
 *
 * Every {@link HEARTBEAT_MS} a comment line (`: ping\n\n`) keeps the
 * connection alive through intermediaries that close idle streams.
 */
export async function registerEventRoutes(app: FastifyInstance) {
  // Track open SSE sockets so we can force-close them during shutdown.
  // Without this, app.close() hangs forever — clients hold the response
  // socket open by design, and Fastify won't terminate them on its own.
  const openSockets = new Set<NodeJS.WritableStream>();
  app.addHook("onClose", async () => {
    for (const raw of openSockets) {
      try {
        (raw as { end?: () => void }).end?.();
      } catch {
        // best-effort
      }
    }
    openSockets.clear();
  });

  app.get("/events", (request, reply) => {
    // Detach from Fastify's reply lifecycle — we're writing to the raw
    // socket directly and don't want the framework to send a response.
    reply.hijack();
    const raw = reply.raw;
    raw.writeHead(200, {
      "content-type": "text/event-stream",
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive",
      "x-accel-buffering": "no",
    });
    // Initial comment flushes headers + signals "stream open" to the client.
    raw.write(": connected\n\n");
    openSockets.add(raw);

    const subscriptions: Array<{
      name: PlatformEventName;
      listener: (payload: unknown) => void;
    }> = [];

    function sendEvent(name: PlatformEventName, payload: unknown) {
      try {
        raw.write(`event: ${name}\n`);
        raw.write(`data: ${JSON.stringify(payload)}\n\n`);
      } catch (err) {
        request.log.warn({ err, name }, "sse write failed");
      }
    }

    for (const name of PLATFORM_EVENT_NAMES) {
      const listener = (payload: PlatformEventPayloads[typeof name]) => {
        sendEvent(name, payload);
      };
      eventBus.on(name, listener);
      subscriptions.push({
        name,
        listener: listener as (payload: unknown) => void,
      });
    }

    const heartbeat = setInterval(() => {
      try {
        raw.write(`: heartbeat ${Date.now()}\n\n`);
      } catch (err) {
        request.log.warn({ err }, "sse heartbeat failed");
      }
    }, HEARTBEAT_MS);
    // Don't block process shutdown waiting on this timer.
    heartbeat.unref?.();

    function cleanup() {
      clearInterval(heartbeat);
      openSockets.delete(raw);
      for (const sub of subscriptions) {
        eventBus.off(
          sub.name,
          sub.listener as Parameters<typeof eventBus.off>[1],
        );
      }
    }

    request.raw.on("close", cleanup);
    reply.raw.on("close", cleanup);
  });
}
