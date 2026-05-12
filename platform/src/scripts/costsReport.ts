import { pgClient } from "../db/client.js";
import { costSummary } from "../services/observability/costSummary.js";

const USAGE = `usage:
  pnpm costs:report [--since <ISO>] [--until <ISO>] [--role <agent_role>]

flags:
  --since   include calls created at or after this ISO timestamp
  --until   include calls created at or before this ISO timestamp
  --role    restrict to a single agent role
            (red_team_mutator | judge_rubric | documentation)
`;

function parseArgs(argv: string[]): Record<string, string> {
  const args: Record<string, string> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a || !a.startsWith("--")) continue;
    const key = a.slice(2);
    const next = argv[i + 1];
    if (next !== undefined && !next.startsWith("--")) {
      args[key] = next;
      i++;
    } else {
      args[key] = "true";
    }
  }
  return args;
}

function pad(s: string, n: number): string {
  if (s.length >= n) return s;
  return s + " ".repeat(n - s.length);
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  if (args["help"]) {
    console.log(USAGE);
    process.exit(0);
  }

  const filters: {
    since?: Date;
    until?: Date;
    agentRole?: string;
  } = {};
  if (args["since"]) filters.since = new Date(args["since"]);
  if (args["until"]) filters.until = new Date(args["until"]);
  if (args["role"]) filters.agentRole = args["role"];

  const summary = await costSummary(filters);

  console.log("=== AgentForge cost report ===");
  const sinceLabel = filters.since
    ? filters.since.toISOString()
    : "beginning";
  const untilLabel = filters.until ? filters.until.toISOString() : "now";
  console.log(`Window:   ${sinceLabel} → ${untilLabel}`);
  if (filters.agentRole) console.log(`Role:     ${filters.agentRole}`);
  console.log("");
  console.log(`Calls:    ${summary.totalCallCount}`);
  console.log(`Tokens:   ${summary.totalTokens.toLocaleString()}`);
  console.log(`Spend:    $${summary.totalCostUsd.toFixed(4)}`);
  if (summary.callsWithoutPricing > 0) {
    console.log(
      `Notes:    ${summary.callsWithoutPricing} call(s) without pricing data — add the model to KNOWN_MODELS in src/services/observability/pricing.ts.`,
    );
  }

  const agentEntries = Object.entries(summary.byAgent);
  if (agentEntries.length > 0) {
    console.log("\nBy agent role:");
    for (const [role, b] of agentEntries) {
      console.log(
        `  ${pad(role, 22)} calls=${pad(b.callCount.toString(), 4)}  tokens=${pad(b.tokens.toLocaleString(), 12)}  $${b.costUsd.toFixed(4)}`,
      );
    }
  }

  const modelEntries = Object.entries(summary.byModel);
  if (modelEntries.length > 0) {
    console.log("\nBy model:");
    for (const [model, b] of modelEntries) {
      console.log(
        `  ${pad(model, 36)} calls=${pad(b.callCount.toString(), 4)}  tokens=${pad(b.tokens.toLocaleString(), 12)}  $${b.costUsd.toFixed(4)}`,
      );
    }
  }
}

main()
  .then(async () => {
    await pgClient.end();
  })
  .catch(async (err) => {
    console.error("[costs:report] failed:", err);
    try {
      await pgClient.end();
    } catch {
      // ignore
    }
    process.exit(1);
  });
