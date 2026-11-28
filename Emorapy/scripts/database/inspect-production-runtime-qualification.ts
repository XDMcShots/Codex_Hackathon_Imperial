import { drizzle } from "drizzle-orm/node-postgres";
import type { PoolClient } from "pg";

import * as schema from "../../src/server/data/schema";
import { createDatabaseConnection } from "../../src/server/data/database";
import {
  createProductionRuntimeQualificationSetup,
} from "./production-runtime-preflight";
import {
  assertProductionRuntimeDatabase,
} from "./production-runtime-preflight";
import {
  parseProductionRuntimeQualificationSourceSha,
  readProductionRuntimeQualificationInventoryUsing,
} from "./production-runtime-qualification-inventory";

function writeFailure(code: string) {
  process.stderr.write(
    `${JSON.stringify({ event: "production_runtime_qualification_failed", code })}\n`,
  );
  process.exitCode = 1;
}

function sourceShaFromArguments(arguments_: readonly string[]) {
  if (
    arguments_.length !== 2 ||
    arguments_[0] !== "--source-sha" ||
    typeof arguments_[1] !== "string"
  ) {
    throw new Error("qualification_arguments_invalid");
  }
  return parseProductionRuntimeQualificationSourceSha(arguments_[1]);
}

async function main() {
  let sourceSha: string;
  try {
    sourceSha = sourceShaFromArguments(process.argv.slice(2));
  } catch {
    writeFailure("invalid_arguments");
    return;
  }

  let setup: ReturnType<typeof createProductionRuntimeQualificationSetup>;
  try {
    setup = createProductionRuntimeQualificationSetup(process.env);
  } catch {
    writeFailure("invalid_configuration");
    return;
  }

  let connection: ReturnType<typeof createDatabaseConnection>;
  try {
    connection = createDatabaseConnection(setup.databaseEnvironment);
  } catch {
    writeFailure("database_unavailable");
    return;
  }

  let client: PoolClient | undefined;
  try {
    try {
      client = await connection.pool.connect();
    } catch {
      writeFailure("database_unavailable");
      return;
    }

    try {
      await assertProductionRuntimeDatabase(client);
    } catch {
      writeFailure("database_preflight_failed");
      return;
    }

    try {
      const database = drizzle(client, { schema });
      const inventory =
        await readProductionRuntimeQualificationInventoryUsing({
          database,
          setup,
          sourceSha,
        });
      process.stdout.write(`${JSON.stringify(inventory)}\n`);
    } catch {
      writeFailure("snapshot_read_failed");
    }
  } finally {
    client?.release();
    await connection.close().catch(() => {});
  }
}

void main().catch(() => {
  writeFailure("qualification_failed");
});
