// Standalone admin-seeding entrypoint. Run once after installing the
// UI (or whenever ADMIN_EMAIL changes):
//
//   pnpm seed:admin
//
// Idempotent — re-running with an existing admin email is a no-op.
//
// We can't run this from Next.js's `instrumentation.ts` because the
// postgres driver imports node:net/tls/crypto and webpack's edge-runtime
// bundler (which Next compiles instrumentation through whenever
// middleware is also present) refuses to resolve those.
//
// Environment is loaded by pnpm's runner via `node --env-file=.env.local`
// — see the matching script entry in package.json.

import { seedAdmin } from "../lib/auth-seed";

await seedAdmin();
process.exit(0);
