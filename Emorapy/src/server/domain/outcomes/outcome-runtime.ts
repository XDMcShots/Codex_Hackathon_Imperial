import { getApplicationRuntimeEnvironment } from "@/server/config/application-runtime-environment";
import { getDatabaseConnection } from "@/server/data/database";
import { createOutcomeService } from "@/server/domain/outcomes/outcome-service";

export function getOutcomeRuntime() {
  const environment = getApplicationRuntimeEnvironment();
  return {
    service: createOutcomeService({
      database: getDatabaseConnection().database,
      fixtureNamespace: environment.DEMO_FIXTURE_NAMESPACE,
    }),
    environment,
  };
}
