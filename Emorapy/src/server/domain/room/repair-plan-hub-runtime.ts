import { getApplicationRuntimeEnvironment } from "@/server/config/application-runtime-environment";
import { getDatabaseConnection } from "@/server/data/database";
import { createRepairPlanHubService } from "@/server/domain/room/repair-plan-hub-service";

let cachedRuntime: ReturnType<typeof createRuntime> | null = null;

function createRuntime() {
  const environment = getApplicationRuntimeEnvironment();
  return {
    service: createRepairPlanHubService({
      database: getDatabaseConnection().database,
      fixtureNamespace: environment.DEMO_FIXTURE_NAMESPACE,
      cursorSecret: environment.SESSION_SIGNING_SECRET,
    }),
  };
}

export function getRepairPlanHubRuntime() {
  cachedRuntime ??= createRuntime();
  return cachedRuntime;
}
