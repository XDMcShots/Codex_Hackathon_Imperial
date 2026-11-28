import { getApplicationRuntimeEnvironment } from "@/server/config/application-runtime-environment";
import { getDatabaseConnection } from "@/server/data/database";
import { createInvitationService } from "@/server/domain/invitation/invitation-service";

export function getInvitationRuntime() {
  const environment = getApplicationRuntimeEnvironment();
  return {
    service: createInvitationService({
      database: getDatabaseConnection().database,
      fixtureNamespace: environment.DEMO_FIXTURE_NAMESPACE,
    }),
  };
}
