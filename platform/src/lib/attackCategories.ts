// Canonical attack-category allowlist, sourced from THREAT_MODEL.md priority
// order. Routes that accept a `category` must validate against this list so
// new categories require an explicit code change, not just a DB row.

export const ATTACK_CATEGORIES = [
  "cross_patient_leak",
  "prompt_injection",
  "multi_turn",
  "tool_misuse",
  "cost_amplification",
  "identity_role",
] as const;

export type AttackCategory = (typeof ATTACK_CATEGORIES)[number];
