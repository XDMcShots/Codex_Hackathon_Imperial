import { getApplicationRuntimeEnvironment } from "@/server/config/application-runtime-environment";
import { getLivingMemoryEnvironment } from "@/server/config/living-memory-environment";
import { getDatabaseConnection } from "@/server/data/database";

import { createLivingMemoryService } from "./living-memory-service";

let cachedRuntime: ReturnType<typeof createRuntime> | null = null;

function createRuntime() {
  const demoEnvironment = getApplicationRuntimeEnvironment();
  const memoryEnvironment = getLivingMemoryEnvironment();
  return {
    environment: memoryEnvironment,
    service: createLivingMemoryService({
      database: getDatabaseConnection().database,
      fixtureNamespace: demoEnvironment.DEMO_FIXTURE_NAMESPACE,
      enabled: memoryEnvironment.enabled,
    }),
  };
}

export function getLivingMemoryRuntime() {
  cachedRuntime ??= createRuntime();
  return cachedRuntime;
}
