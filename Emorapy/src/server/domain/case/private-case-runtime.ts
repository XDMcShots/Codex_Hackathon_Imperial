import { getApplicationRuntimeEnvironment } from "@/server/config/application-runtime-environment";
import { getDatabaseConnection } from "@/server/data/database";
import { createPrivateCaseService } from "@/server/domain/case/private-case-service";

export function getPrivateCaseRuntime() {
  const environment = getApplicationRuntimeEnvironment();

  return {
    service: createPrivateCaseService({
      database: getDatabaseConnection().database,
      fixtureNamespace: environment.DEMO_FIXTURE_NAMESPACE,
    }),
  };
}
