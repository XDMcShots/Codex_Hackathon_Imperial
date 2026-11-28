import { randomUUID } from "node:crypto";

import { getApplicationRuntimeEnvironment } from "@/server/config/application-runtime-environment";
import { getDatabaseConnection } from "@/server/data/database";
import { createClosureService } from "@/server/domain/closure/closure-service";

export function getClosureRuntime() {
  const environment = getApplicationRuntimeEnvironment();
  const database = getDatabaseConnection().database;
  return {
    database,
    fixtureNamespace: environment.DEMO_FIXTURE_NAMESPACE,
    service: createClosureService({
      database,
      fixtureNamespace: environment.DEMO_FIXTURE_NAMESPACE,
      now: () => new Date(),
      createId: randomUUID,
    }),
  };
}
