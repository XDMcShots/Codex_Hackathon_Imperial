import {
  type CountAssistedRecoveryProjection,
  type FrozenCountAssistedRecoveryAuthoritySnapshot,
  type FrozenCountAssistedRecoverySource,
  projectCountAssistedAttemptRecovery,
  projectCountAssistedParentRunRecovery,
} from "@/server/ai/provider-control/count-assisted-recovery-projection";
import {
  ApplicationError,
  type ProviderRecoveryDisposition,
  type ProviderRecoveryScope,
} from "@/shared/contracts/application-error";

class CanonicalProviderRecoveryApplicationError extends ApplicationError {
  override readonly recoveryScope: ProviderRecoveryScope;
  override readonly recoveryDisposition: ProviderRecoveryDisposition;
  override readonly mayCauseAdditionalProviderExposure: boolean;

  constructor(
    projection: CountAssistedRecoveryProjection &
      Readonly<{
        applicationErrorClass: Exclude<
          CountAssistedRecoveryProjection["applicationErrorClass"],
          null
        >;
      }>,
  ) {
    super(projection.applicationErrorClass);
    this.recoveryScope = projection.scope;
    this.recoveryDisposition = projection.recoveryDisposition;
    this.mayCauseAdditionalProviderExposure =
      projection.mayCauseAdditionalProviderExposure;
  }
}

function toApplicationError(
  projection: CountAssistedRecoveryProjection,
): ApplicationError | null {
  if (projection.applicationErrorClass === null) return null;
  return new CanonicalProviderRecoveryApplicationError({
    ...projection,
    applicationErrorClass: projection.applicationErrorClass,
  });
}

export function applicationErrorForCountAssistedAttemptRecovery(
  source: FrozenCountAssistedRecoverySource,
): ApplicationError | null {
  return toApplicationError(projectCountAssistedAttemptRecovery(source));
}

export function applicationErrorForCountAssistedParentRunRecovery(
  source: FrozenCountAssistedRecoverySource,
  authoritySnapshot: FrozenCountAssistedRecoveryAuthoritySnapshot,
): ApplicationError | null {
  return toApplicationError(
    projectCountAssistedParentRunRecovery(source, authoritySnapshot),
  );
}
