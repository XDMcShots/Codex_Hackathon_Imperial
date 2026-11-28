import { drizzle } from "drizzle-orm/node-postgres";
import type { PoolClient } from "pg";

import * as schema from "../../src/server/data/schema";
import { createDatabaseConnection } from "../../src/server/data/database";
import { createConversationRuntimeAttemptService } from "../../src/server/runtime/conversation-runtime-attempt-service";
import { createProviderOperationService } from "../../src/server/runtime/provider-operation-service";
import {
  assertProductionRuntimeDatabase,
  createProductionRuntimeQualificationSetup,
} from "./production-runtime-preflight";
import {
  applyProductionRuntimeQualificationUsing,
} from "./production-runtime-qualification-apply";
import {
  parseProductionRuntimeQualificationSourceSha,
  readProductionRuntimeQualificationInventoryUsing,
} from "./production-runtime-qualification-inventory";

const digestSchema = /^[a-f0-9]{64}$/;

function writeFailure(code: string) {
  process.stderr.write(
    `${JSON.stringify({ event: "production_runtime_qualification_apply_failed", code })}\n`,
  );
  process.exitCode = 1;
}

function argumentsFrom(arguments_: readonly string[]) {
  if (
    arguments_.length !== 6 ||
    arguments_[0] !== "--source-sha" ||
    arguments_[2] !== "--target-digest" ||
    arguments_[4] !== "--inventory-fingerprint"
  ) {
    throw new Error("qualification_apply_arguments_invalid");
  }
  const sourceSha = parseProductionRuntimeQualificationSourceSha(
    arguments_[1] ?? "",
  );
  const targetDigest = arguments_[3] ?? "";
  const inventoryFingerprint = arguments_[5] ?? "";
  if (!digestSchema.test(targetDigest) || !digestSchema.test(inventoryFingerprint)) {
    throw new Error("qualification_apply_arguments_invalid");
  }
  return { sourceSha, targetDigest, inventoryFingerprint };
}

async function main() {
  let args: ReturnType<typeof argumentsFrom>;
  try {
    args = argumentsFrom(process.argv.slice(2));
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
      const providerOperations = createProviderOperationService({
        database,
        fixtureNamespace: setup.fixtureNamespace,
      });
      const attemptService = createConversationRuntimeAttemptService({
        database,
        fixtureNamespace: setup.fixtureNamespace,
      });
      const result = await applyProductionRuntimeQualificationUsing({
        setup,
        ...args,
        readInventory: (sourceSha) =>
          readProductionRuntimeQualificationInventoryUsing({
            database,
            setup,
            sourceSha,
          }),
        registerAvailabilityGate:
          providerOperations.registerAvailabilityGate,
        registerProfileGate: attemptService.registerProfileGate,
      });
      process.stdout.write(`${JSON.stringify(result)}\n`);
      if (result.status !== "ready") process.exitCode = 1;
    } catch {
      writeFailure("apply_failed");
    }
  } finally {
    client?.release();
    await connection.close().catch(() => {});
  }
}

void main().catch(() => {
  writeFailure("apply_failed");
});
