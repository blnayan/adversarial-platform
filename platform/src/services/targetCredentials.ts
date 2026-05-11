// Credentials never live in the DB. The `targets` row carries an env-var
// prefix (e.g. "TARGET_LOCAL") and we resolve the actual secrets at
// request time. Adding a new credential type means a new env var + a new
// field here; no DB migration.

export interface TargetCredentials {
  bearerToken?: string;
}

export function resolveTargetCredentials(prefix: string): TargetCredentials {
  const bearer = process.env[`${prefix}_BEARER_TOKEN`];
  if (bearer && bearer.length > 0) {
    return { bearerToken: bearer };
  }
  return {};
}

const SENSITIVE_HEADER_PATTERN = /^(authorization|cookie|x-api-key|x-auth-token)$/i;

export function redactSensitiveHeaders(
  headers: Record<string, string>,
): Record<string, string> {
  const redacted: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers)) {
    redacted[k] = SENSITIVE_HEADER_PATTERN.test(k) ? "[REDACTED]" : v;
  }
  return redacted;
}
