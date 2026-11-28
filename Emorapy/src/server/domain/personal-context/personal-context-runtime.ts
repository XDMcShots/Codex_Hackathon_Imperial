import { getApplicationRuntimeEnvironment } from "@/server/config/application-runtime-environment";
import { parseSharedConversationRuntimeEnvironment } from "@/server/config/shared-conversation-runtime-environment";
import { getDatabaseConnection } from "@/server/data/database";
import { createPersonalContextService } from "@/server/domain/personal-context/personal-context-service";
import { createSharedFixedPreferencesAllocationReader } from "@/server/domain/personal-context/shared-fixed-preferences-rollout";
import { createSharedFixedPreferencesService } from "@/server/domain/personal-context/shared-fixed-preferences-service";

let cachedRuntime: ReturnType<typeof createRuntime> | null = null;

function createRuntime() {
  const environment = getApplicationRuntimeEnvironment();
  const database = getDatabaseConnection().database;
  const sharedRuntimeConfiguration = parseSharedConversationRuntimeEnvironment(
    Object.freeze({ ...process.env }),
  );
  return {
    environment,
    service: createPersonalContextService({
      database,
      fixtureNamespace: environment.DEMO_FIXTURE_NAMESPACE,
    }),
    sharedPreferences: createSharedFixedPreferencesService({
      database,
      fixtureNamespace: environment.DEMO_FIXTURE_NAMESPACE,
      allocationEnabledUsing: createSharedFixedPreferencesAllocationReader({
        fixtureNamespace: environment.DEMO_FIXTURE_NAMESPACE,
        configuration: sharedRuntimeConfiguration,
      }),
    }),
  };
}

export function getPersonalContextRuntime() {
  cachedRuntime ??= createRuntime();
  return cachedRuntime;
}
