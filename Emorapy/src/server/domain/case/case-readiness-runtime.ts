import { getApplicationRuntimeEnvironment } from "@/server/config/application-runtime-environment";
import { getDatabaseConnection } from "@/server/data/database";
import { createCaseReadinessService } from "@/server/domain/case/case-readiness-service";

export function getCaseReadinessRuntime() {
  const environment = getApplicationRuntimeEnvironment();
  return {
    service: createCaseReadinessService({
      database: getDatabaseConnection().database,
      fixtureNamespace: environment.DEMO_FIXTURE_NAMESPACE,
    }),
  };
}
