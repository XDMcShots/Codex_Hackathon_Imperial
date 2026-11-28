import { parseTestDatabaseEnvironment } from "../../src/server/config/database-environment";
import { attestTestDatabaseTarget } from "./postgresql-major-attestation";

async function main() {
  const environment = parseTestDatabaseEnvironment(process.env);
  const attestation = await attestTestDatabaseTarget(environment.DATABASE_URL);

  process.stdout.write(
    JSON.stringify({
      event: "test_database_target_verified",
      environment: environment.APP_ENV,
      fixtureNamespace: environment.DEMO_FIXTURE_NAMESPACE,
      databaseMajor: attestation.databaseMajor,
    }) + "\n",
  );
}

void main().catch((error: unknown) => {
  process.stderr.write(
    JSON.stringify({
      event: "test_database_target_rejected",
      errorName: error instanceof Error ? error.name : "UnknownError",
    }) + "\n",
  );
  process.exitCode = 1;
});
