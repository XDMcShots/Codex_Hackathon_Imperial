import { parseDatabaseSeedEnvironment } from "../../src/server/config/database-environment";
import { createDatabaseConnection } from "../../src/server/data/database";
import { seedFictionalPrincipals } from "../../src/server/data/fixtures/fictional-principals";
import { setSharedAiSourceTimeControlUsing } from "../../src/server/domain/room/shared-ai-source-time-authority";

async function main() {
  const environment = parseDatabaseSeedEnvironment(process.env);
  const connection = createDatabaseConnection(environment);

  try {
    const principals = await seedFictionalPrincipals(
      connection.database,
      environment.DEMO_FIXTURE_NAMESPACE,
    );
    if (environment.APP_ENV === "test") {
      await setSharedAiSourceTimeControlUsing(
        connection.database,
        environment.DEMO_FIXTURE_NAMESPACE,
        { executionState: "enforced", now: new Date() },
      );
    }
    process.stdout.write(
      JSON.stringify({
        event: "database_seed_completed",
        environment: environment.APP_ENV,
        fixtureNamespace: environment.DEMO_FIXTURE_NAMESPACE,
        principalCount: principals.length,
        sharedAiSourceTimeControl:
          environment.APP_ENV === "test" ? "enforced" : "unchanged",
      }) + "\n",
    );
  } finally {
    await connection.close();
  }
}

main().catch((error: unknown) => {
  process.stderr.write(
    JSON.stringify({
      event: "database_seed_failed",
      errorName: error instanceof Error ? error.name : "UnknownError",
    }) + "\n",
  );
  process.exitCode = 1;
});
