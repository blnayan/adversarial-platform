// Auth boundary for the entire UI. Slice 5.26: single-admin login.
//
// We use better-auth's session-cookie helper (edge-runtime friendly) for
// the redirect-on-unauth fast path. Full session validation lives in
// server components / route handlers via `auth.api.getSession({ headers })`
// — slice 5.27 will use that to forward `X-Operator-*` headers to the
// platform.

import { NextRequest, NextResponse } from "next/server";
import { getSessionCookie } from "better-auth/cookies";

const PUBLIC_PATHS = ["/login"];

export function middleware(request: NextRequest) {
  const { pathname } = request.nextUrl;

  // Public assets, Next internals, and the auth endpoints themselves are
  // always allowed.
  if (
    pathname.startsWith("/_next") ||
    pathname.startsWith("/api/auth") ||
    pathname === "/favicon.ico" ||
    PUBLIC_PATHS.includes(pathname)
  ) {
    return NextResponse.next();
  }

  const sessionCookie = getSessionCookie(request);
  if (!sessionCookie) {
    const loginUrl = new URL("/login", request.url);
    // Preserve deep-link so the login page can hop back after success.
    if (pathname !== "/") {
      loginUrl.searchParams.set("next", pathname);
    }
    return NextResponse.redirect(loginUrl);
  }

  return NextResponse.next();
}

export const config = {
  // Match everything except Next internals and static assets. We do the
  // /login + /api/auth allowlist *inside* the function above so the
  // matcher stays simple — the cost of the function call on those paths
  // is negligible.
  matcher: [
    "/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico)$).*)",
  ],
};
