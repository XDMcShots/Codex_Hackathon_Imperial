import { createHash } from "node:crypto";

import { privateConversationOperationAuthorityContract } from "@/server/ai/contracts/private-conversation-operation-authority";
import {
  privateContextModes,
  type PrivateContextMode,
} from "@/server/domain/private/private-context-authority";

export const privateContinuityDecisionSchemaVersionV1 =
  "private_continuity_eligibility_decision.v1" as const;
export const privateContinuityDecisionSchemaVersion =
  "private_continuity_eligibility_decision.v2" as const;
export const privateContinuityExactOnlyPolicyVersion =
  "private_continuity_exact_only.v1" as const;
export const privateOperationAuthorityBindingVersion =
  "private_operation_authority_binding.v1" as const;
export const privateContinuityDecisionDigestVersionV1 =
  "private_continuity_decision_digest.v1" as const;
export const privateContinuityDecisionDigestVersion =
  "private_continuity_decision_digest.v2" as const;

export const privateContinuityPersistedReasons = [
  "conservative_exact_only",
  "policy_unavailable",
  "operation_authority_unbound",
  "source_authority_incomplete",
] as const;

export const privateContinuityDerivedUnresolvedReasons = [
  "decision_absent_legacy_source",
  "decision_absent_compatible_writer",
  "decision_schema_unknown",
  "decision_integrity_mismatch",
  "operation_binding_mismatch",
  "source_binding_mismatch",
  "policy_version_unknown",
  "current_authority_reduced",
  "decision_conflict",
] as const;

export type PrivateContinuityPersistedReason =
  (typeof privateContinuityPersistedReasons)[number];
export type PrivateContinuityUnresolvedReason =
  | Exclude<PrivateContinuityPersistedReason, "conservative_exact_only">
  | (typeof privateContinuityDerivedUnresolvedReasons)[number];

export type PrivateContinuitySourceAuthority = Readonly<{
  fixtureNamespace: string;
  ownerUserId: string;
  threadId: string;
  sourceMessageId: string;
  sourceMessageVersion: number;
  sourceAuthorType: string;
  sourceStatus: string;
  contextSegmentId: string;
  continuityEpoch: number;
  triggerOrdinal: number;
  futureModelUseState: string;
  futureModelUseVersion: number;
  contextAuthorityProvenance: string;
  eligibilityEpoch: number;
  authorityVersion: number;
  lifecycleVersion: number;
  correctionVersion: number;
  safetyVersion: number;
  contextMode: PrivateContextMode | null;
  contextModeVersion: number | null;
}>;

export type PrivateContinuityOperationAuthority = Readonly<{
  initialOperationId: string;
  taskId: string;
  taskVersion: string;
  operationKind: string;
  constraintPolicyVersion: string;
  confirmationPosture: string;
}>;

export type PrivateContinuityDecisionRecord = Readonly<{
  sourceMessageId: string;
  ownerUserId: string;
  threadId: string;
  sourceMessageVersion: number;
  sourceFutureModelUseState: string;
  sourceFutureModelUseVersion: number;
  contextSegmentId: string;
  continuityEpoch: number;
  triggerOrdinal: number;
  eligibilityEpoch: number;
  authorityVersion: number;
  lifecycleVersion: number;
  correctionVersion: number;
  safetyVersion: number;
  contextMode: PrivateContextMode | null;
  contextModeVersion: number | null;
  initialOperationId: string;
  decisionSchemaVersion: string;
  resolutionState: string;
  eligibilityCeiling: string | null;
  policyVersion: string | null;
  decisionReason: string;
  operationBindingVersion: string;
  operationBindingDigest: string;
  decisionDigestVersion: string;
  decisionDigest: string;
  provenance: string;
  fixtureNamespace: string;
}>;

function canonicalFrame(
  domain: string,
  fields: readonly (readonly [string, string | number | null])[],
) {
  return [["domain", domain] as const, ...fields]
    .map(([name, value]) => {
      const encodedName = JSON.stringify(name);
      const encodedValue = JSON.stringify(value);
      return `${Buffer.byteLength(encodedName, "utf8")}:${encodedName}${Buffer.byteLength(encodedValue, "utf8")}:${encodedValue}`;
    })
    .join("");
}

function sha256(value: string) {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function isSafePositive(value: number) {
  return Number.isSafeInteger(value) && value > 0;
}

function isSafeNonNegative(value: number) {
  return Number.isSafeInteger(value) && value >= 0;
}

export function derivePrivateOperationAuthorityBinding(
  source: PrivateContinuitySourceAuthority,
  operation: PrivateContinuityOperationAuthority,
) {
  const recognized =
    operation.taskId === privateConversationOperationAuthorityContract.taskId &&
    operation.taskVersion ===
      privateConversationOperationAuthorityContract.taskConfiguration
        .taskVersion &&
    operation.operationKind ===
      privateConversationOperationAuthorityContract.operationKind &&
    operation.constraintPolicyVersion ===
      privateConversationOperationAuthorityContract.constraintPolicy.id &&
    operation.confirmationPosture ===
      privateConversationOperationAuthorityContract.confirmationPosture;
  const preimage = canonicalFrame(privateOperationAuthorityBindingVersion, [
    ["bindingVersion", privateOperationAuthorityBindingVersion],
    ["fixtureNamespace", source.fixtureNamespace],
    ["ownerUserId", source.ownerUserId],
    ["threadId", source.threadId],
    ["sourceMessageId", source.sourceMessageId],
    ["sourceMessageVersion", source.sourceMessageVersion],
    ["continuityEpoch", source.continuityEpoch],
    ["triggerOrdinal", source.triggerOrdinal],
    ["initialOperationId", operation.initialOperationId],
    ["taskId", operation.taskId],
    ["taskVersion", operation.taskVersion],
    ["operationKind", operation.operationKind],
    ["constraintPolicyVersion", operation.constraintPolicyVersion],
    ["confirmationPosture", operation.confirmationPosture],
  ]);

  return {
    version: privateOperationAuthorityBindingVersion,
    digest: sha256(preimage),
    recognized,
  } as const;
}

function sourceAuthorityComplete(source: PrivateContinuitySourceAuthority) {
  return (
    source.sourceAuthorType === "human" &&
    source.sourceStatus === "committed" &&
    source.contextAuthorityProvenance === "new_write" &&
    source.futureModelUseState === "eligible" &&
    source.futureModelUseVersion === 1 &&
    isSafePositive(source.sourceMessageVersion) &&
    isSafePositive(source.continuityEpoch) &&
    isSafePositive(source.triggerOrdinal) &&
    isSafePositive(source.eligibilityEpoch) &&
    isSafePositive(source.authorityVersion) &&
    isSafePositive(source.lifecycleVersion) &&
    isSafeNonNegative(source.correctionVersion) &&
    isSafeNonNegative(source.safetyVersion) &&
    ((source.contextMode === null && source.contextModeVersion === null) ||
      (source.contextMode !== null &&
        privateContextModes.includes(source.contextMode) &&
        source.contextModeVersion !== null &&
        isSafePositive(source.contextModeVersion)))
  );
}

function decisionDigest(
  record: Omit<PrivateContinuityDecisionRecord, "decisionDigest">,
) {
  return sha256(
    canonicalFrame(record.decisionDigestVersion, [
      ["decisionDigestVersion", record.decisionDigestVersion],
      ["fixtureNamespace", record.fixtureNamespace],
      ["ownerUserId", record.ownerUserId],
      ["threadId", record.threadId],
      ["sourceMessageId", record.sourceMessageId],
      ["sourceMessageVersion", record.sourceMessageVersion],
      ["sourceFutureModelUseState", record.sourceFutureModelUseState],
      ["sourceFutureModelUseVersion", record.sourceFutureModelUseVersion],
      ["contextSegmentId", record.contextSegmentId],
      ["continuityEpoch", record.continuityEpoch],
      ["triggerOrdinal", record.triggerOrdinal],
      ["eligibilityEpoch", record.eligibilityEpoch],
      ["authorityVersion", record.authorityVersion],
      ["lifecycleVersion", record.lifecycleVersion],
      ["correctionVersion", record.correctionVersion],
      ["safetyVersion", record.safetyVersion],
      ["contextMode", record.contextMode],
      ["contextModeVersion", record.contextModeVersion],
      ["initialOperationId", record.initialOperationId],
      ["decisionSchemaVersion", record.decisionSchemaVersion],
      ["resolutionState", record.resolutionState],
      ["eligibilityCeiling", record.eligibilityCeiling],
      ["policyVersion", record.policyVersion],
      ["decisionReason", record.decisionReason],
      ["operationBindingVersion", record.operationBindingVersion],
      ["operationBindingDigest", record.operationBindingDigest],
      ["provenance", record.provenance],
    ]),
  );
}

export function createPrivateContinuityDecision(
  source: PrivateContinuitySourceAuthority,
  operation: PrivateContinuityOperationAuthority,
  options: Readonly<{ policyAvailable?: boolean }> = {},
): PrivateContinuityDecisionRecord {
  const legacyModeShape =
    source.contextMode === null && source.contextModeVersion === null;
  const canonicalModeShape =
    source.contextMode !== null &&
    privateContextModes.includes(source.contextMode) &&
    source.contextModeVersion !== null &&
    isSafePositive(source.contextModeVersion);
  if (!legacyModeShape && !canonicalModeShape) {
    throw new Error(
      "Private continuity context mode authority is unavailable.",
    );
  }
  const binding = derivePrivateOperationAuthorityBinding(source, operation);
  const resolution = !sourceAuthorityComplete(source)
    ? ({ state: "unresolved", reason: "source_authority_incomplete" } as const)
    : !binding.recognized
      ? ({
          state: "unresolved",
          reason: "operation_authority_unbound",
        } as const)
      : options.policyAvailable === false
        ? ({ state: "unresolved", reason: "policy_unavailable" } as const)
        : ({ state: "resolved", reason: "conservative_exact_only" } as const);
  const record = {
    sourceMessageId: source.sourceMessageId,
    ownerUserId: source.ownerUserId,
    threadId: source.threadId,
    sourceMessageVersion: source.sourceMessageVersion,
    sourceFutureModelUseState: source.futureModelUseState,
    sourceFutureModelUseVersion: source.futureModelUseVersion,
    contextSegmentId: source.contextSegmentId,
    continuityEpoch: source.continuityEpoch,
    triggerOrdinal: source.triggerOrdinal,
    eligibilityEpoch: source.eligibilityEpoch,
    authorityVersion: source.authorityVersion,
    lifecycleVersion: source.lifecycleVersion,
    correctionVersion: source.correctionVersion,
    safetyVersion: source.safetyVersion,
    contextMode: source.contextMode,
    contextModeVersion: source.contextModeVersion,
    initialOperationId: operation.initialOperationId,
    decisionSchemaVersion: legacyModeShape
      ? privateContinuityDecisionSchemaVersionV1
      : privateContinuityDecisionSchemaVersion,
    resolutionState: resolution.state,
    eligibilityCeiling:
      resolution.state === "resolved" ? ("exact_only" as const) : null,
    policyVersion:
      resolution.state === "resolved"
        ? privateContinuityExactOnlyPolicyVersion
        : null,
    decisionReason: resolution.reason,
    operationBindingVersion: binding.version,
    operationBindingDigest: binding.digest,
    decisionDigestVersion: legacyModeShape
      ? privateContinuityDecisionDigestVersionV1
      : privateContinuityDecisionDigestVersion,
    provenance: "new_writer" as const,
    fixtureNamespace: source.fixtureNamespace,
  };

  return {
    ...record,
    decisionDigest: decisionDigest(record),
  };
}

export function verifyPrivateContinuityDecision(
  record: PrivateContinuityDecisionRecord,
  source: PrivateContinuitySourceAuthority,
  operation: PrivateContinuityOperationAuthority,
  current: Readonly<{
    threadStatus: string;
    contextSegmentId: string;
    continuityEpoch: number;
    eligibilityEpoch: number;
    authorityVersion: number;
    lifecycleVersion: number;
    correctionVersion: number;
    safetyVersion: number;
    contextMode: PrivateContextMode;
    contextModeVersion: number;
  }>,
):
  | Readonly<{
      state: "resolved_exact_only";
      policyVersion: typeof privateContinuityExactOnlyPolicyVersion;
    }>
  | Readonly<{
      state: "unresolved";
      reason: PrivateContinuityUnresolvedReason;
    }> {
  const isV1 =
    record.decisionSchemaVersion === privateContinuityDecisionSchemaVersionV1 &&
    record.decisionDigestVersion === privateContinuityDecisionDigestVersionV1 &&
    record.contextMode === null &&
    record.contextModeVersion === null;
  const isV2 =
    record.decisionSchemaVersion === privateContinuityDecisionSchemaVersion &&
    record.decisionDigestVersion === privateContinuityDecisionDigestVersion &&
    record.contextMode !== null &&
    privateContextModes.includes(record.contextMode) &&
    record.contextModeVersion !== null &&
    isSafePositive(record.contextModeVersion);
  if (!isV1 && !isV2) {
    return { state: "unresolved", reason: "decision_schema_unknown" };
  }
  if (
    record.operationBindingVersion !== privateOperationAuthorityBindingVersion
  ) {
    return { state: "unresolved", reason: "operation_binding_mismatch" };
  }
  if (
    record.fixtureNamespace !== source.fixtureNamespace ||
    record.ownerUserId !== source.ownerUserId ||
    record.threadId !== source.threadId ||
    record.sourceMessageId !== source.sourceMessageId ||
    record.contextSegmentId !== source.contextSegmentId ||
    record.continuityEpoch !== source.continuityEpoch ||
    record.triggerOrdinal !== source.triggerOrdinal
  ) {
    return { state: "unresolved", reason: "source_binding_mismatch" };
  }
  if (
    source.sourceMessageVersion !== record.sourceMessageVersion ||
    source.futureModelUseState !== record.sourceFutureModelUseState ||
    source.futureModelUseVersion !== record.sourceFutureModelUseVersion ||
    source.futureModelUseState !== "eligible" ||
    source.sourceStatus !== "committed"
  ) {
    return { state: "unresolved", reason: "current_authority_reduced" };
  }
  const expectedBinding = derivePrivateOperationAuthorityBinding(
    source,
    operation,
  );
  if (
    !expectedBinding.recognized ||
    expectedBinding.digest !== record.operationBindingDigest ||
    record.initialOperationId !== operation.initialOperationId
  ) {
    return { state: "unresolved", reason: "operation_binding_mismatch" };
  }
  if (
    record.resolutionState === "resolved" &&
    record.policyVersion !== privateContinuityExactOnlyPolicyVersion
  ) {
    return { state: "unresolved", reason: "policy_version_unknown" };
  }
  const { decisionDigest: storedDigest, ...withoutDigest } = record;
  if (decisionDigest(withoutDigest) !== storedDigest) {
    return { state: "unresolved", reason: "decision_integrity_mismatch" };
  }
  if (
    current.threadStatus !== "active" ||
    current.contextSegmentId !== record.contextSegmentId ||
    current.continuityEpoch !== record.continuityEpoch ||
    current.eligibilityEpoch !== record.eligibilityEpoch ||
    current.authorityVersion !== record.authorityVersion ||
    current.lifecycleVersion !== record.lifecycleVersion ||
    current.correctionVersion !== record.correctionVersion ||
    current.safetyVersion !== record.safetyVersion ||
    (isV1
      ? current.contextMode !== "ordinary" || current.contextModeVersion !== 1
      : current.contextMode !== record.contextMode ||
        current.contextModeVersion !== record.contextModeVersion) ||
    source.sourceStatus !== "committed"
  ) {
    return { state: "unresolved", reason: "current_authority_reduced" };
  }
  if (record.resolutionState === "unresolved") {
    if (
      record.eligibilityCeiling !== null ||
      record.policyVersion !== null ||
      ![
        "policy_unavailable",
        "operation_authority_unbound",
        "source_authority_incomplete",
      ].includes(record.decisionReason)
    ) {
      return { state: "unresolved", reason: "decision_conflict" };
    }
    return {
      state: "unresolved",
      reason: record.decisionReason as PrivateContinuityUnresolvedReason,
    };
  }
  if (record.policyVersion !== privateContinuityExactOnlyPolicyVersion) {
    return { state: "unresolved", reason: "policy_version_unknown" };
  }
  if (
    record.eligibilityCeiling !== "exact_only" ||
    record.decisionReason !== "conservative_exact_only"
  ) {
    return { state: "unresolved", reason: "decision_conflict" };
  }
  return {
    state: "resolved_exact_only",
    policyVersion: privateContinuityExactOnlyPolicyVersion,
  };
}
