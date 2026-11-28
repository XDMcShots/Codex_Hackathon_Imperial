import { Client } from "pg";

import { parseUsageSettlementDatabaseEnvironment } from "../../src/server/config/database-environment";
import { EnvironmentConfigurationError } from "../../src/server/config/environment";
import { databaseConnectionOptions } from "../../src/server/data/database-connection-options";
import {
  assertUsageSettlementRoleDatabase,
  type UsageSettlementRolePreflightMode,
} from "./usage-settlement-role-preflight";

const readerGeneration = 2;

async function main() {
  const arguments_ = process.argv.slice(2);
  const mode: UsageSettlementRolePreflightMode | null =
    arguments_.length === 0
      ? "single-operation"
      : arguments_.length === 1 && arguments_[0] === "--reply-worker"
        ? "reply-worker"
        : null;
  if (mode === null) throw new Error("Invalid preflight mode");

  const environment = parseUsageSettlementDatabaseEnvironment(process.env);
  const configuredGeneration = process.env.USAGE_SETTLEMENT_WRITER_GENERATION;
  const writerGeneration = Number(configuredGeneration);
  if (
    !configuredGeneration ||
    !/^[1-9][0-9]*$/.test(configuredGeneration) ||
    !Number.isSafeInteger(writerGeneration)
  ) {
    throw new EnvironmentConfigurationError([
      "USAGE_SETTLEMENT_WRITER_GENERATION",
    ]);
  }

  const client = new Client(databaseConnectionOptions(environment));
  let state: Awaited<ReturnType<typeof assertUsageSettlementRoleDatabase>>;
  try {
    await client.connect();
    state = await assertUsageSettlementRoleDatabase(
      client,
      environment.DATABASE_TARGET,
      { readerGeneration, writerGeneration },
      mode,
    );
  } finally {
    await client.end();
  }

  process.stdout.write(
    JSON.stringify({
      event: "usage_settlement_role_preflight_passed",
      target: environment.DATABASE_TARGET,
      ...state,
    }) + "\n",
  );
}

main().catch(() => {
  process.stderr.write('{"event":"usage_settlement_role_preflight_failed"}\n');
  process.exitCode = 1;
});
