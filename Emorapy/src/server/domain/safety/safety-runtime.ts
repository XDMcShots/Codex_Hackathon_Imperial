import { randomUUID } from "node:crypto";

import { getApplicationRuntimeEnvironment } from "@/server/config/application-runtime-environment";
import { getDatabaseConnection } from "@/server/data/database";
import { createSafetyService } from "@/server/domain/safety/safety-service";

export function getSafetyRuntime() {
  const environment = getApplicationRuntimeEnvironment();
  const database = getDatabaseConnection().database;
  return {
    database,
    fixtureNamespace: environment.DEMO_FIXTURE_NAMESPACE,
    service: createSafetyService({
      database,
      fixtureNamespace: environment.DEMO_FIXTURE_NAMESPACE,
      now: () => new Date(),
      createId: randomUUID,
    }),
  };
}
