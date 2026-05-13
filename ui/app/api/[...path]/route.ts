// Slice 5.27 — server-side proxy from the UI to the platform Fastify
// control plane. Replaces the next.config.mjs `rewrites()` entry; the
// shared secret only exists on this side of the wire and is attached
// here so the browser never sees it.
//
// Carve-out for /api/auth/*: better-auth's catch-all lives at the more
// specific `app/api/auth/[...all]/route.ts`, so by Next.js's
// "more-specific-route-wins" rule it will handle those requests before
// this handler is even invoked. We still defensively return a 404 if
// somehow an /api/auth/* request lands here.

import { headers } from "next/headers";
import { NextResponse } from "next/server";

import { auth } from "@/lib/auth";

const HOP_BY_HOP = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailers",
  "transfer-encoding",
  "upgrade",
  // These belong to the proxy hop, not the application response.
  "content-encoding",
  "content-length",
]);

type RouteContext = { params: Promise<{ path: string[] }> };

async function proxy(req: Request, ctx: RouteContext): Promise<Response> {
  const { path } = await ctx.params;

  // Defensive: app/api/auth/[...all] should win on specificity, but we
  // never want the catch-all to silently shadow auth.
  if (path[0] === "auth") {
    return new NextResponse("not found", { status: 404 });
  }

  const session = await auth.api.getSession({ headers: await headers() });

  const base = process.env.PLATFORM_BASE_URL ?? "http://localhost:4000";
  const url = new URL(req.url);
  const upstream = `${base}/${path.join("/")}${url.search}`;

  // Build the outbound header set. Drop the cookie header (the platform
  // is a separate trust domain) and never forward host/connection-style
  // headers that the runtime will set on the new request itself.
  const out = new Headers();
  for (const [k, v] of req.headers) {
    const lower = k.toLowerCase();
    if (HOP_BY_HOP.has(lower)) continue;
    if (lower === "host" || lower === "cookie") continue;
    out.set(k, v);
  }
  const secret = process.env.PLATFORM_SHARED_SECRET;
  if (secret) out.set("x-platform-secret", secret);

  const user = session?.user;
  const operatorId = user?.id ?? "";
  const operatorEmail = user?.email ?? "";
  const operatorName =
    user?.name && user.name.trim().length > 0
      ? user.name
      : operatorEmail.split("@")[0] ?? "";
  out.set("x-operator-id", operatorId);
  out.set("x-operator-email", operatorEmail);
  out.set("x-operator-name", operatorName);
  // Slice 5.28 — single-admin model from slice 5.26: every authenticated
  // operator is an admin. When a real users.role column lands, derive
  // this from `session.user.role` instead of hardcoding.
  out.set("x-operator-role", "admin");

  // Body handling: GET/HEAD have no body. For everything else forward
  // the request body as a stream so SSE (and large uploads) don't get
  // buffered. The `duplex: "half"` option is required when streaming a
  // request body in Node's undici-based fetch.
  const method = req.method.toUpperCase();
  const hasBody = method !== "GET" && method !== "HEAD";
  const init: RequestInit & { duplex?: "half" } = {
    method,
    headers: out,
    redirect: "manual",
  };
  if (hasBody) {
    init.body = req.body;
    init.duplex = "half";
  }

  let upstreamRes: Response;
  try {
    upstreamRes = await fetch(upstream, init);
  } catch (err) {
    return NextResponse.json(
      {
        error: "upstream_unreachable",
        detail: err instanceof Error ? err.message : String(err),
      },
      { status: 502 },
    );
  }

  // Echo the upstream response headers minus hop-by-hop. Strip the
  // shared-secret header defensively — the platform never sets it, but
  // we don't want to ever leak it to the browser even if a future
  // middleware accidentally echoes the request header.
  const respHeaders = new Headers();
  upstreamRes.headers.forEach((v, k) => {
    const lower = k.toLowerCase();
    if (HOP_BY_HOP.has(lower)) return;
    if (lower === "x-platform-secret") return;
    respHeaders.set(k, v);
  });

  return new Response(upstreamRes.body, {
    status: upstreamRes.status,
    statusText: upstreamRes.statusText,
    headers: respHeaders,
  });
}

export async function GET(req: Request, ctx: RouteContext) {
  return proxy(req, ctx);
}
export async function POST(req: Request, ctx: RouteContext) {
  return proxy(req, ctx);
}
export async function PUT(req: Request, ctx: RouteContext) {
  return proxy(req, ctx);
}
export async function PATCH(req: Request, ctx: RouteContext) {
  return proxy(req, ctx);
}
export async function DELETE(req: Request, ctx: RouteContext) {
  return proxy(req, ctx);
}
export async function HEAD(req: Request, ctx: RouteContext) {
  return proxy(req, ctx);
}
export async function OPTIONS(req: Request, ctx: RouteContext) {
  return proxy(req, ctx);
}

// Force Node runtime — we need `auth.api.getSession({ headers })` and
// streaming `fetch` bodies, neither of which run in the edge runtime.
export const runtime = "nodejs";
