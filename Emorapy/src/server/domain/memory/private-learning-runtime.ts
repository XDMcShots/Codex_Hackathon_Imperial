import { getApplicationRuntimeEnvironment } from "@/server/config/application-runtime-environment";
import { getDatabaseConnection } from "@/server/data/database";
import { createModelRuntime } from "@/server/runtime/model-runtime";
import { createPrivateLearningService } from "@/server/domain/memory/private-learning-service";

export function getPrivateLearningRuntime() {
  const environment = getApplicationRuntimeEnvironment();
  const database = getDatabaseConnection().database;
  const modelRuntime = createModelRuntime({
    database,
    fixtureNamespace: environment.DEMO_FIXTURE_NAMESPACE,
  });
  return {
    environment,
    service: createPrivateLearningService({
      database,
      fixtureNamespace: environment.DEMO_FIXTURE_NAMESPACE,
      modelAdapterFactory: modelRuntime.modelAdapterFactory,
      modelInputVNextExecutionAdmission:
        modelRuntime.modelInputVNextExecutionAdmission,
    }),
  };
}
