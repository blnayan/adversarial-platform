// Runs as a vitest setupFile — before any test-file imports, including
// config.ts (which loads dotenv). Clearing the LLM-tier env vars here
// guarantees that tests never silently call live LLM APIs through the
// env-driven `getDefault*Client()` paths. Tests that DO want to exercise
// an LLM tier must inject a fake ChatClient explicitly.
//
// We set to "" (not delete) so dotenv's "don't override existing values"
// behavior leaves them empty even after .env loads.

process.env["JUDGE_RUBRIC_MODEL"] = "";
process.env["DOCUMENTATION_MODEL"] = "";
process.env["DOCUMENTATION_CRITICAL_MODEL"] = "";
process.env["LANGFUSE_PUBLIC_KEY"] = "";
process.env["LANGFUSE_SECRET_KEY"] = "";
process.env["LANGFUSE_BASE_URL"] = "";
// Auto-followup spawns an extra campaign + variant attack_cases when a
// parent campaign completes. In tests this races against truncateAll
// and leaks rows into adjacent test cases. Suite-level off; tests that
// want to exercise the followup path opt in by stubbing the env.
process.env["AUTO_FOLLOWUP_ENABLED"] = "false";
