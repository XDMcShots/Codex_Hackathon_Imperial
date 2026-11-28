import { drizzle } from "drizzle-orm/node-postgres";

import { createDatabaseConnection } from "../../src/server/data/database";
import * as schema from "../../src/server/data/schema";
import {
  assertProductionRuntimeDatabase,
  createProductionRuntimeQualificationSetup,
} from "./production-runtime-preflight";
import { assertProductionRuntimeQualificationReadyUsing } from "./production-runtime-qualification-inventory";

async function main() {
  const setup = createProductionRuntimeQualificationSetup(process.env);
  const connection = createDatabaseConnection(setup.databaseEnvironment);
  try {
    const client = await connection.pool.connect();
    try {
      await assertProductionRuntimeDatabase(client);
      const database = drizzle(client, { schema });
      await assertProductionRuntimeQualificationReadyUsing({ database, setup });
    } finally {
      client.release();
    }
    process.stdout.write('{"event":"production_runtime_preflight_passed"}\n');
  } finally {
    await connection.close();
  }
}

main().catch(() => {
  // Driver messages, configuration values and server details are not receipts.
  process.stderr.write('{"event":"production_runtime_preflight_failed"}\n');
  process.exitCode = 1;
});
