import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";

import type { DatabaseEnvironment } from "@/server/config/database-environment";
import { getDatabaseEnvironment } from "@/server/config/database-environment";
import * as schema from "@/server/data/schema";
import { databaseConnectionOptions } from "@/server/data/database-connection-options";
import { createContentSafeLogger } from "@/server/observability/content-safe-logger";

export type EmorapyDatabase = NodePgDatabase<typeof schema>;

export type DatabaseConnection = Readonly<{
  database: EmorapyDatabase;
  pool: Pool;
  close: () => Promise<void>;
}>;

export function createDatabaseConnection(
  environment: DatabaseEnvironment,
): DatabaseConnection {
  const pool = new Pool(databaseConnectionOptions(environment));
  pool.on("error", () => {
    // An idle connection may disappear during a network outage. Never log the
    // driver error (which may include credentials), retry writes or crash on it.
    createContentSafeLogger().error("database_connection_lost", {
      environment: environment.APP_ENV,
      status: "unavailable",
    });
  });
  const database = drizzle(pool, { schema });

  return {
    database,
    pool,
    close: () => pool.end(),
  };
}

let sharedConnection: DatabaseConnection | undefined;

export function getDatabaseConnection(): DatabaseConnection {
  sharedConnection ??= createDatabaseConnection(getDatabaseEnvironment());
  return sharedConnection;
}
