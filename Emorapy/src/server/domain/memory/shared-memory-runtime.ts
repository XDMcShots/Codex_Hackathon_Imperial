import { getApplicationRuntimeEnvironment } from "@/server/config/application-runtime-environment";
import { getDatabaseConnection } from "@/server/data/database";
import { invalidateLivingMemoryPublicResponsesForSharedMemoryUsing } from "@/server/domain/living-memory/living-memory-public-response-lifecycle";
import { createSharedMemoryService } from "@/server/domain/memory/shared-memory-service";

export function getSharedMemoryRuntime() {
  const environment = getApplicationRuntimeEnvironment();
  return {
    environment,
    service: createSharedMemoryService({
      database: getDatabaseConnection().database,
      fixtureNamespace: environment.DEMO_FIXTURE_NAMESPACE,
      decisionTokenSecret: environment.SESSION_SIGNING_SECRET,
      decisionTokenEnvironment: environment.APP_ENV,
      invalidatePublishedLivingMemoryResponses:
        invalidateLivingMemoryPublicResponsesForSharedMemoryUsing,
    }),
  };
}
