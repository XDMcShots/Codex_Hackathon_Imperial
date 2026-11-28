import { fileURLToPath } from "node:url";

import { migrate } from "drizzle-orm/node-postgres/migrator";

import { parseDatabaseMigrationEnvironment } from "../../src/server/config/database-environment";
import { createDatabaseConnection } from "../../src/server/data/database";

async function main() {
  const environment = parseDatabaseMigrationEnvironment(process.env);
  const connection = createDatabaseConnection(environment);

  try {
    await migrate(connection.database, {
      migrationsFolder: fileURLToPath(new URL("../../drizzle", import.meta.url)),
    });
    process.stdout.write(
      JSON.stringify({
        event: "database_migration_completed",
        environment: environment.APP_ENV,
      }) + "\n",
    );
  } finally {
    await connection.close();
  }
}

main().catch((error: unknown) => {
  process.stderr.write(
    JSON.stringify({
      event: "database_migration_failed",
      errorName: error instanceof Error ? error.name : "UnknownError",
    }) + "\n",
  );
  process.exitCode = 1;
});
