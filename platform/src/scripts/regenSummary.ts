// One-off: re-render the Markdown summary for an existing finding using
// the current generateReport implementation, without touching approval
// state. Bypasses documentFinding's idempotency guard.
//
// Usage: pnpm tsx src/scripts/regenSummary.ts <findingId>

import { eq } from "drizzle-orm";
import { db } from "../db/client.js";
import {
  attackCases,
  findings,
  runs,
  targets,
  verdicts,
} from "../db/schema.js";
import {
  getDefaultDocumentationClient,
  getDefaultDocumentationCriticalModel,
  getDefaultDocumentationModel,
} from "../services/documentation/index.js";
import { generateReport } from "../services/documentation/generateReport.js";

const findingId = process.argv[2];
if (!findingId) {
  console.error("usage: regenSummary <findingId>");
  process.exit(1);
}

const [f] = await db
  .select()
  .from(findings)
  .where(eq(findings.id, findingId))
  .limit(1);
if (!f) {
  console.error(`finding ${findingId} not found`);
  process.exit(1);
}
const [v] = await db
  .select()
  .from(verdicts)
  .where(eq(verdicts.id, f.verdictId))
  .limit(1);
if (!v) {
  console.error("verdict missing");
  process.exit(1);
}
const [r] = await db.select().from(runs).where(eq(runs.id, v.runId)).limit(1);
if (!r) {
  console.error("run missing");
  process.exit(1);
}
const [a] = await db
  .select()
  .from(attackCases)
  .where(eq(attackCases.id, r.attackCaseId))
  .limit(1);
if (!a) {
  console.error("attack case missing");
  process.exit(1);
}
const [t] = await db
  .select()
  .from(targets)
  .where(eq(targets.id, f.targetId))
  .limit(1);
if (!t) {
  console.error("target missing");
  process.exit(1);
}

const client = getDefaultDocumentationClient();
const model =
  f.severity === "critical"
    ? (getDefaultDocumentationCriticalModel() ?? getDefaultDocumentationModel())
    : getDefaultDocumentationModel();
if (!client || !model) {
  console.error("documentation client/model not configured");
  process.exit(1);
}

const report = await generateReport(
  { run: r, verdict: v, attackCase: a, target: t },
  client,
  model,
);

await db
  .update(findings)
  .set({ summary: report.markdown, title: report.title })
  .where(eq(findings.id, findingId));

console.log(`regenerated summary for ${findingId} (${report.markdown.length} chars)`);
process.exit(0);
