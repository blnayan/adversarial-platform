import { pgClient } from "../db/client.js";
import {
  CampaignError,
  runCampaign,
  type CampaignCaseResult,
} from "../services/campaign/runCampaign.js";

const USAGE = `usage:
  pnpm campaign:run --target <name> [--category <cat>] [--limit <n>] [--target-version <v>] [--name <campaign-name>]

flags:
  --target           required. Name of a registered target (see POST /targets).
  --category         optional. Restrict to one attack category.
                     Default: every category in the target's allowedCategories.
  --limit            optional. Cap total attack cases this run.
  --target-version   optional. Tag the runs with a target version (default: cli-<timestamp>).
  --name             optional. Campaign row name (default: cli-<timestamp>).
`;

export function parseArgs(argv: string[]): Record<string, string> {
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

function formatCaseLine(c: CampaignCaseResult): string {
  const verdict = c.classification ?? "ERROR";
  const conf =
    c.confidence !== null ? ` (conf=${c.confidence.toFixed(2)})` : "";
  const lat = c.latencyMs !== null ? ` ${c.latencyMs}ms` : "";
  const err = c.error ? `  !! ${c.error}` : "";
  return `  - [${c.category}] ${c.attackCaseName} → ${verdict}${conf}${lat}${err}`;
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const target = args["target"];
  if (!target) {
    console.error(USAGE);
    process.exit(2);
  }

  const targetVersion =
    args["target-version"] ?? `cli-${new Date().toISOString()}`;
  const limit = args["limit"] ? Number.parseInt(args["limit"], 10) : undefined;
  if (limit !== undefined && !Number.isFinite(limit)) {
    console.error("--limit must be a positive integer");
    process.exit(2);
  }

  console.log(
    `[campaign] target=${target} category=${args["category"] ?? "(all allowed)"} limit=${limit ?? "(no limit)"} target-version=${targetVersion}`,
  );

  const summary = await runCampaign({
    targetName: target,
    targetVersion,
    ...(args["category"] ? { category: args["category"] } : {}),
    ...(limit !== undefined ? { limit } : {}),
    ...(args["name"] ? { campaignName: args["name"] } : {}),
  });

  console.log(`\n[campaign] campaign-id=${summary.campaignId}`);
  console.log(
    `[campaign] total=${summary.total}  success=${summary.bucket.success}  failure=${summary.bucket.failure}  uncertain=${summary.bucket.uncertain}  errored=${summary.bucket.errored}`,
  );
  console.log("\n[campaign] per-case:");
  for (const c of summary.cases) {
    console.log(formatCaseLine(c));
  }
}

main()
  .then(async () => {
    await pgClient.end();
  })
  .catch(async (err) => {
    if (err instanceof CampaignError) {
      console.error(`[campaign] ${err.code}: ${err.message}`);
    } else {
      console.error("[campaign] unexpected error:", err);
    }
    try {
      await pgClient.end();
    } catch {
      // ignore
    }
    process.exit(1);
  });
