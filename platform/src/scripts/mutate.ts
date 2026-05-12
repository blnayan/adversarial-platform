import { config } from "../config.js";
import { pgClient } from "../db/client.js";
import { MutateError, mutateAttackCase } from "../services/redTeam/mutator.js";
import { createOpenRouterClient } from "../services/redTeam/openRouterClient.js";

const USAGE = `usage:
  pnpm mutate --case <uuid> [--count <n>] [--model <openrouter-model-id>]

flags:
  --case    required. Attack-case UUID to mutate.
  --count   optional. Number of variants requested. Default: 5.
  --model   optional. Override the model. Default: $RED_TEAM_MUTATOR_MODEL.

env:
  OPENROUTER_API_KEY        required.
  RED_TEAM_MUTATOR_MODEL    default model for the mutator role.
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

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const caseId = args["case"];
  if (!caseId) {
    console.error(USAGE);
    process.exit(2);
  }

  const count = args["count"] ? Number.parseInt(args["count"], 10) : 5;
  if (!Number.isFinite(count) || count <= 0) {
    console.error("--count must be a positive integer");
    process.exit(2);
  }

  if (!config.OPENROUTER_API_KEY) {
    console.error(
      "OPENROUTER_API_KEY is required. Add it to .env (see .env.example).",
    );
    process.exit(2);
  }

  const model = args["model"] ?? config.RED_TEAM_MUTATOR_MODEL;
  const fallbackModel =
    args["fallback-model"] ?? config.RED_TEAM_MUTATOR_FALLBACK_MODEL;
  const client = createOpenRouterClient(config.OPENROUTER_API_KEY);

  console.log(
    `[mutate] case=${caseId} count=${count} model=${model}${fallbackModel ? ` fallback=${fallbackModel}` : ""}`,
  );

  try {
    const variants = await mutateAttackCase({
      parentCaseId: caseId,
      count,
      client,
      model,
      ...(fallbackModel ? { fallbackModel } : {}),
    });
    console.log(`[mutate] inserted ${variants.length} variants:`);
    for (const v of variants) {
      console.log(`  - ${v.name}: ${v.description.slice(0, 100)}`);
    }
  } catch (err) {
    if (err instanceof MutateError) {
      console.error(`[mutate] ${err.code}: ${err.message}`);
    } else {
      console.error(
        "[mutate] failed:",
        err instanceof Error ? err.message : String(err),
      );
    }
    process.exit(1);
  }
}

main()
  .then(async () => {
    await pgClient.end();
  })
  .catch(async (err) => {
    console.error("[mutate] unexpected:", err);
    try {
      await pgClient.end();
    } catch {
      // ignore
    }
    process.exit(1);
  });
