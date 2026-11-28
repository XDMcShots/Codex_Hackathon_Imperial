import { getApplicationRuntimeEnvironment } from "@/server/config/application-runtime-environment";
import { getDatabaseConnection } from "@/server/data/database";
import { createModelRuntime } from "@/server/runtime/model-runtime";
import { createStructuredReflectionService } from "@/server/domain/case/structured-reflection-service";

export function getStructuredReflectionRuntime() {
  const environment = getApplicationRuntimeEnvironment();
  const database = getDatabaseConnection().database;
  const modelRuntime = createModelRuntime({
    database,
    fixtureNamespace: environment.DEMO_FIXTURE_NAMESPACE,
  });

  return {
    environment,
    service: createStructuredReflectionService({
      database,
      fixtureNamespace: environment.DEMO_FIXTURE_NAMESPACE,
      modelAdapterFactory: modelRuntime.modelAdapterFactory,
      modelInputVNextExecutionAdmission:
        modelRuntime.modelInputVNextExecutionAdmission,
    }),
  };
}
