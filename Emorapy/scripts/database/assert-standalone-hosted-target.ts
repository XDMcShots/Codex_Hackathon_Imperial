import { parseStandaloneHostedMigrationEnvironment } from "../../src/server/config/database-environment";

function main() {
  const environment = parseStandaloneHostedMigrationEnvironment(process.env);

  process.stdout.write(
    JSON.stringify({
      event: "standalone_hosted_database_target_verified",
      environment: environment.APP_ENV,
      target: "emorapy-v2-postgres",
    }) + "\n",
  );
}

try {
  main();
} catch (error) {
  process.stderr.write(
    JSON.stringify({
      event: "standalone_hosted_database_target_rejected",
      errorName: error instanceof Error ? error.name : "UnknownError",
    }) + "\n",
  );
  process.exitCode = 1;
}
