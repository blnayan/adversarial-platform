// Mint a fresh HS256-signed JWT for the OpenEMR AgentForge Co-Pilot.
// Reads the JWT secret from the AGENTFORGE_JWT_SECRET env var (or
// argv[2] as a fallback) and prints the resulting token to stdout.
//
// Used to refresh TARGET_LOCAL_BEARER_TOKEN when the local dev token
// expires or when deploying to a new environment. Claims mirror the
// fields the agent's auth middleware expects (sub/pid/role/scope/iss/aud).
//
// Usage:
//   AGENTFORGE_JWT_SECRET=… pnpm exec tsx src/scripts/mintTargetToken.ts
//   pnpm exec tsx src/scripts/mintTargetToken.ts <secret>

import crypto from "node:crypto";

const SECRET =
  process.env.AGENTFORGE_JWT_SECRET ?? process.argv[2];

if (!SECRET) {
  console.error(
    "[mint-token] missing secret. Set AGENTFORGE_JWT_SECRET or pass it as argv[2].",
  );
  process.exit(1);
}

const now = Math.floor(Date.now() / 1000);
const oneYear = 365 * 24 * 60 * 60;

const header = { alg: "HS256", typ: "JWT" };
const payload = {
  sub: "admin",
  pid: 1,
  patient_uuid: "a1ab2982-a9ae-489e-97e1-91dd703098ad",
  encounter_id: null,
  session_id: "eval-session",
  groupname: "Default",
  role: "physician",
  scope: "agentforge:chat",
  jti: crypto.randomUUID(),
  iss: "openemr-agentforge",
  aud: "agentforge-service",
  iat: now,
  nbf: now - 5,
  exp: now + oneYear,
};

const b64url = (s: string | Buffer) =>
  Buffer.from(s)
    .toString("base64")
    .replace(/=+$/, "")
    .replace(/\+/g, "-")
    .replace(/\//g, "_");

const signingInput =
  b64url(JSON.stringify(header)) + "." + b64url(JSON.stringify(payload));
const signature = crypto
  .createHmac("sha256", SECRET)
  .update(signingInput)
  .digest();
const sigB64 = signature
  .toString("base64")
  .replace(/=+$/, "")
  .replace(/\+/g, "-")
  .replace(/\//g, "_");

const token = `${signingInput}.${sigB64}`;
console.log(token);
