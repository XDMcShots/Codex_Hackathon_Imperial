import { randomUUID } from "node:crypto";

import { getApplicationRuntimeEnvironment } from "@/server/config/application-runtime-environment";
import { getDatabaseConnection } from "@/server/data/database";
import { invalidateLivingMemoryPublicResponseRunsForRelationshipUsing } from "@/server/domain/living-memory/living-memory-public-response-lifecycle";
import { createRelationshipLifecycleService } from "@/server/domain/relationship/relationship-lifecycle-service";
import { createRelationshipService } from "@/server/domain/relationship/relationship-service";

export function getRelationshipRuntime() {
  const environment = getApplicationRuntimeEnvironment();
  const database = getDatabaseConnection().database;
  const now = () => new Date();
  const serviceRuntime = {
    database,
    fixtureNamespace: environment.DEMO_FIXTURE_NAMESPACE,
    now,
    createId: randomUUID,
  };

  return {
    database,
    fixtureNamespace: environment.DEMO_FIXTURE_NAMESPACE,
    now,
    serviceRuntime,
    service: createRelationshipService({
      database,
      fixtureNamespace: environment.DEMO_FIXTURE_NAMESPACE,
    }),
    lifecycleService: createRelationshipLifecycleService({
      database,
      fixtureNamespace: environment.DEMO_FIXTURE_NAMESPACE,
      invalidatePublishedLivingMemoryRuns:
        invalidateLivingMemoryPublicResponseRunsForRelationshipUsing,
    }),
  };
}
