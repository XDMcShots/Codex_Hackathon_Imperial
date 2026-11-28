import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";

import {
  contentFreeCanonicalDigest,
} from "../../src/server/ai/provider-control/provider-execution-profile";
import {
  ProviderOperationInvariantError,
} from "../../src/server/runtime/provider-operation-service";
import type {
  ProductionRuntimeQualificationSetup,
} from "./production-runtime-preflight";
import {
  deriveProductionRuntimeQualificationRegistrationPlan,
  parseProductionRuntimeQualificationSourceSha,
  type ProductionRuntimeQualificationInventory,
  type ProductionRuntimeQualificationRegistrationPlan,
} from "./production-runtime-qualification-inventory";

const digestSchema = /^[a-f0-9]{64}$/;

type AvailabilityScopeTarget =
  ProductionRuntimeQualificationRegistrationPlan["availabilityScopes"][number];

type ProviderOperationService = ReturnType<
  typeof import("../../src/server/runtime/provider-operation-service").createProviderOperationService
>;
type ConversationRuntimeAttemptService = ReturnType<
  typeof import("../../src/server/runtime/conversation-runtime-attempt-service").createConversationRuntimeAttemptService
>;
type AvailabilityRegistrar = ProviderOperationService["registerAvailabilityGate"];
type AvailabilityRegistrationInput = Parameters<AvailabilityRegistrar>[0];
type AvailabilityRegistrationReceipt = Awaited<
  ReturnType<AvailabilityRegistrar>
>;
type SemanticRegistrar = ConversationRuntimeAttemptService["registerProfileGate"];
type SemanticRegistrationReceipt = Awaited<ReturnType<SemanticRegistrar>>;
type SemanticRegistrationSuccess = Extract<
  SemanticRegistrationReceipt,
  { status: "registered" | "existing" }
>;

type RegistrationRead = (
  sourceSha: string,
) => Promise<ProductionRuntimeQualificationInventory>;

export type QualificationApplyItemResult = Readonly<{
  kind: "availability" | "semantic";
  itemDigest: string;
  outcome:
    | "registered"
    | "existing"
    | "conflict"
    | "invalid_input"
    | "unknown";
  readback: "verified" | "mismatch" | "unavailable" | "not_accepted";
  gateId?: string;
  breakerId?: string;
  revision?: number;
  fingerprint?: string;
}>;

export type ProductionRuntimeQualificationApplyResult = Readonly<{
  schemaVersion: "ecr_r6_qualification_apply/1";
  status: "ready" | "stopped";
  sourceSha: string;
  targetDigest: string;
  inventoryFingerprintBefore: string;
  inventoryFingerprintAfter?: string;
  items: readonly QualificationApplyItemResult[];
  stopReason?:
    | "snapshot_read_failed"
    | "source_mismatch"
    | "target_mismatch"
    | "inventory_fingerprint_mismatch"
    | "inventory_plan_mismatch"
    | "blocked"
    | "no_native_lanes"
    | "availability_not_usable"
    | "registration_invalid_input"
    | "registration_conflict"
    | "registration_unknown"
    | "readback_unavailable"
    | "readback_mismatch"
    | "unexpected_drift";
}>;

type ApplyInput = Readonly<{
  setup: ProductionRuntimeQualificationSetup;
  sourceSha: string;
  targetDigest: string;
  inventoryFingerprint: string;
  readInventory: RegistrationRead;
  registerAvailabilityGate: AvailabilityRegistrar;
  registerProfileGate: SemanticRegistrar;
  createId?: () => string;
}>;

function isUuid(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      value,
    )
  );
}

function isSemanticRegistrationSuccess(
  receipt: SemanticRegistrationReceipt,
): receipt is SemanticRegistrationSuccess {
  return receipt.status === "registered" || receipt.status === "existing";
}

function profileStaticIdentity(
  profile: ProductionRuntimeQualificationInventory["profiles"][number],
) {
  return {
    lane: profile.lane,
    purpose: profile.purpose,
    runtimeRevision: profile.runtimeRevision,
    policyRevision: profile.policyRevision,
    configDigest: profile.configDigest,
    profileDigest: profile.profileDigest,
    availabilityScopeDigest: profile.availabilityScopeDigest,
  };
}

function scopeFor(
  inventory: ProductionRuntimeQualificationInventory,
  scopeDigest: string,
) {
  return inventory.availabilityScopes.find(
    (scope) => scope.scopeDigest === scopeDigest,
  );
}

function profileFor(
  inventory: ProductionRuntimeQualificationInventory,
  profileDigest: string,
) {
  return inventory.profiles.find(
    (profile) => profile.profileDigest === profileDigest,
  );
}

function stableInventoryProjection(
  inventory: ProductionRuntimeQualificationInventory,
) {
  return {
    schemaVersion: inventory.schemaVersion,
    sourceSha: inventory.sourceSha,
    targetDigest: inventory.targetDigest,
    fixtureNamespace: inventory.fixtureNamespace,
    personal: inventory.personal,
    shared: inventory.shared,
    availabilityScopes: inventory.availabilityScopes,
    profiles: inventory.profiles,
  };
}

function sameInventoryExcept(
  before: ProductionRuntimeQualificationInventory,
  after: ProductionRuntimeQualificationInventory,
  change:
    | Readonly<{ kind: "availability"; scopeDigest: string }>
    | Readonly<{ kind: "semantic"; profileDigest: string }>,
) {
  if (
    before.availabilityScopes.length !== after.availabilityScopes.length ||
    before.profiles.length !== after.profiles.length
  ) {
    return false;
  }

  const afterScopes = new Map(
    after.availabilityScopes.map((scope) => [scope.scopeDigest, scope]),
  );
  const afterProfiles = new Map(
    after.profiles.map((profile) => [profile.profileDigest, profile]),
  );
  const expected: ProductionRuntimeQualificationInventory = {
    ...before,
    availabilityScopes: before.availabilityScopes.map((scope) =>
      change.kind === "availability" && scope.scopeDigest === change.scopeDigest
        ? (afterScopes.get(scope.scopeDigest) ?? scope)
        : scope,
    ),
    profiles: before.profiles.map((profile) => {
      const current = afterProfiles.get(profile.profileDigest);
      if (!current) return profile;
      if (
        change.kind === "availability" &&
        profile.availabilityScopeDigest === change.scopeDigest
      ) {
        return { ...profile, availability: current.availability };
      }
      if (
        change.kind === "semantic" &&
        profile.profileDigest === change.profileDigest
      ) {
        return { ...profile, semantic: current.semantic };
      }
      return profile;
    }),
  };

  return (
    (after.state === "registrations_needed" || after.state === "qualified") &&
    isDeepStrictEqual(
      stableInventoryProjection(expected),
      stableInventoryProjection(after),
    )
  );
}

function matchesAvailabilityTransition(
  before: ProductionRuntimeQualificationInventory,
  after: ProductionRuntimeQualificationInventory,
  scope: AvailabilityScopeTarget,
  expected: Readonly<{ gateId?: string; revision?: number }>,
) {
  const oldScope = scopeFor(before, scope.scopeDigest);
  const newScope = scopeFor(after, scope.scopeDigest);
  return (
    oldScope?.status === "absent" &&
    newScope?.status === "available" &&
    (expected.gateId === undefined || newScope.gateId === expected.gateId) &&
    (expected.revision === undefined || newScope.revision === expected.revision) &&
    sameInventoryExcept(before, after, {
      kind: "availability",
      scopeDigest: scope.scopeDigest,
    })
  );
}

function matchesSemanticTransition(
  before: ProductionRuntimeQualificationInventory,
  after: ProductionRuntimeQualificationInventory,
  profileDigest: string,
  expected: Readonly<{ breakerId: string; revision: number }>,
) {
  const oldProfile = profileFor(before, profileDigest);
  const newProfile = profileFor(after, profileDigest);
  return (
    oldProfile?.semantic.status === "absent" &&
    newProfile?.semantic.status === "closed" &&
    newProfile.semantic.breakerId === expected.breakerId &&
    newProfile.semantic.revision === expected.revision &&
    sameInventoryExcept(before, after, {
      kind: "semantic",
      profileDigest,
    })
  );
}

function decisionDigest(domain: string, input: unknown) {
  return contentFreeCanonicalDigest(domain, input);
}

function isQualificationReady(
  inventory: ProductionRuntimeQualificationInventory,
) {
  return inventory.state === "qualified";
}

function baseResult(input: {
  sourceSha: string;
  targetDigest: string;
  inventoryFingerprint: string;
  items: QualificationApplyItemResult[];
}) {
  return {
    schemaVersion: "ecr_r6_qualification_apply/1" as const,
    sourceSha: input.sourceSha,
    targetDigest: input.targetDigest,
    inventoryFingerprintBefore: input.inventoryFingerprint,
    items: input.items,
  };
}

function stopped(
  input: ReturnType<typeof baseResult> & {
    inventoryFingerprintAfter?: string;
  },
  stopReason: NonNullable<ProductionRuntimeQualificationApplyResult["stopReason"]>,
): ProductionRuntimeQualificationApplyResult {
  return {
    ...input,
    status: "stopped",
    ...(input.inventoryFingerprintAfter === undefined
      ? {}
      : { inventoryFingerprintAfter: input.inventoryFingerprintAfter }),
    stopReason,
  };
}

export async function applyProductionRuntimeQualificationUsing(
  input: ApplyInput,
): Promise<ProductionRuntimeQualificationApplyResult> {
  const sourceSha = parseProductionRuntimeQualificationSourceSha(
    input.sourceSha,
  );
  if (!digestSchema.test(input.targetDigest)) {
    throw new Error("qualification_target_digest_invalid");
  }
  if (!digestSchema.test(input.inventoryFingerprint)) {
    throw new Error("qualification_inventory_fingerprint_invalid");
  }

  const items: QualificationApplyItemResult[] = [];
  const base = baseResult({
    sourceSha,
    targetDigest: input.targetDigest,
    inventoryFingerprint: input.inventoryFingerprint,
    items,
  });
  let current: ProductionRuntimeQualificationInventory;
  try {
    current = await input.readInventory(sourceSha);
  } catch {
    return stopped(base, "snapshot_read_failed");
  }

  if (current.sourceSha !== sourceSha) {
    return stopped(
      { ...base, inventoryFingerprintAfter: current.fingerprint },
      "source_mismatch",
    );
  }
  if (current.targetDigest !== input.targetDigest) {
    return stopped(
      { ...base, inventoryFingerprintAfter: current.fingerprint },
      "target_mismatch",
    );
  }
  if (current.fingerprint !== input.inventoryFingerprint) {
    return stopped(
      { ...base, inventoryFingerprintAfter: current.fingerprint },
      "inventory_fingerprint_mismatch",
    );
  }

  const plan = deriveProductionRuntimeQualificationRegistrationPlan(input.setup);
  if (
    current.profiles.length !== plan.profiles.length ||
    current.availabilityScopes.length !== plan.availabilityScopes.length ||
    !isDeepStrictEqual(
      current.profiles.map(profileStaticIdentity),
      plan.profiles.map((profile) => ({
        lane: profile.lane,
        purpose: profile.purpose,
        runtimeRevision: profile.runtimeRevision,
        policyRevision: profile.policyRevision,
        configDigest: profile.configDigest,
        profileDigest: profile.profileDigest,
        availabilityScopeDigest: profile.availabilityScopeDigest,
      })),
    ) ||
    !isDeepStrictEqual(
      current.availabilityScopes.map((scope) => scope.scopeDigest).sort(),
      plan.availabilityScopes.map((scope) => scope.scopeDigest).sort(),
    )
  ) {
    return stopped(
      { ...base, inventoryFingerprintAfter: current.fingerprint },
      "inventory_plan_mismatch",
    );
  }

  if (current.state === "blocked") {
    return stopped(
      { ...base, inventoryFingerprintAfter: current.fingerprint },
      "blocked",
    );
  }
  if (current.state === "no_native_lanes") {
    return stopped(
      { ...base, inventoryFingerprintAfter: current.fingerprint },
      "no_native_lanes",
    );
  }
  if (current.state === "qualified") {
    return {
      ...base,
      status: "ready",
      inventoryFingerprintAfter: current.fingerprint,
    };
  }
  if (current.state !== "registrations_needed") {
    return stopped(
      { ...base, inventoryFingerprintAfter: current.fingerprint },
      "blocked",
    );
  }

  const initial = current;
  const missingScopes = plan.availabilityScopes.filter(
    (scope) => scopeFor(initial, scope.scopeDigest)?.status === "absent",
  );
  const missingProfiles = plan.profiles.filter(
    (profile) =>
      profileFor(initial, profile.profileDigest)?.semantic.status === "absent",
  );

  async function readAfterAttempt(
    action: Omit<QualificationApplyItemResult, "readback" | "fingerprint">,
    transitionMatches: (
      after: ProductionRuntimeQualificationInventory,
    ) => boolean,
    stopReason:
      | "registration_conflict"
      | "registration_invalid_input"
      | "registration_unknown"
      | null,
    verifiedFields?: (
      after: ProductionRuntimeQualificationInventory,
    ) => Partial<Pick<QualificationApplyItemResult, "gateId" | "revision">>,
  ): Promise<ProductionRuntimeQualificationApplyResult | null> {
    let after: ProductionRuntimeQualificationInventory;
    try {
      after = await input.readInventory(sourceSha);
    } catch {
      items.push({ ...action, readback: "unavailable" });
      return stopped(
        { ...base, inventoryFingerprintAfter: current.fingerprint },
        "readback_unavailable",
      );
    }
    if (
      after.sourceSha !== sourceSha ||
      after.targetDigest !== input.targetDigest
    ) {
      items.push({
        ...action,
        readback: "mismatch",
        fingerprint: after.fingerprint,
      });
      return stopped(
        { ...base, inventoryFingerprintAfter: after.fingerprint },
        after.sourceSha !== sourceSha ? "source_mismatch" : "target_mismatch",
      );
    }
    if (stopReason !== null) {
      items.push({
        ...action,
        readback: "not_accepted",
        fingerprint: after.fingerprint,
      });
      return stopped(
        { ...base, inventoryFingerprintAfter: after.fingerprint },
        stopReason,
      );
    }
    if (!transitionMatches(after)) {
      items.push({
        ...action,
        readback: "mismatch",
        fingerprint: after.fingerprint,
      });
      return stopped(
        { ...base, inventoryFingerprintAfter: after.fingerprint },
        "unexpected_drift",
      );
    }
    items.push({
      ...action,
      ...verifiedFields?.(after),
      readback: "verified",
      fingerprint: after.fingerprint,
    });
    current = after;
    return null;
  }

  for (const scope of missingScopes) {
    const scopeState = scopeFor(current, scope.scopeDigest);
    if (scopeState?.status !== "absent") {
      return stopped(
        { ...base, inventoryFingerprintAfter: current.fingerprint },
        "unexpected_drift",
      );
    }
    const expectedDecisionDigest = decisionDigest(
      "emorapy.r6_qualification_apply_availability.v1",
      {
        sourceSha,
        targetDigest: input.targetDigest,
        inventoryFingerprint: input.inventoryFingerprint,
        availabilityScopeDigest: scope.scopeDigest,
      },
    );
    const expectedGateId = (input.createId ?? randomUUID)();
    const registration: AvailabilityRegistrationInput = {
      gateId: expectedGateId,
      credentialProfileKey: scope.credentialProfileKey,
      projectKeyDigest: scope.projectKeyDigest,
      endpointClass: "responses",
      state: "available",
      revision: 1,
      notBefore: null,
      reasonCode: "r6_approved_registration",
      decisionDigest: expectedDecisionDigest,
    };

    let receipt: AvailabilityRegistrationReceipt | undefined;
    let stopReason: "registration_conflict" | "registration_invalid_input" | "registration_unknown" | null = null;
    try {
      const rawReceipt = await input.registerAvailabilityGate(registration);
      if (
        rawReceipt.gateId === expectedGateId &&
        rawReceipt.decisionDigest === expectedDecisionDigest &&
        rawReceipt.revision === 1
      ) {
        receipt = rawReceipt;
      } else {
        stopReason = "registration_unknown";
      }
    } catch (error) {
      if (error instanceof ProviderOperationInvariantError) {
        if (error.code === "availability_gate_registration_conflict") {
          stopReason = null;
        } else if (error.code === "availability_gate_registration_invalid") {
          stopReason = "registration_invalid_input";
        } else {
          stopReason = "registration_unknown";
        }
      } else {
        stopReason = "registration_unknown";
      }
    }

    const conflictOutcome = stopReason === null && receipt === undefined;
    const expected = receipt
      ? { gateId: receipt.gateId, revision: receipt.revision }
      : {};
    const outcome: QualificationApplyItemResult["outcome"] = receipt
      ? "registered"
      : conflictOutcome
        ? "existing"
        : stopReason === "registration_invalid_input"
          ? "invalid_input"
          : "unknown";
    const result = await readAfterAttempt(
      {
        kind: "availability",
        itemDigest: scope.scopeDigest,
        outcome,
        ...(receipt
          ? { gateId: receipt.gateId, revision: receipt.revision }
          : {}),
      },
      (after) => matchesAvailabilityTransition(current, after, scope, expected),
      stopReason,
      (after) => {
        const readbackScope = scopeFor(after, scope.scopeDigest);
        return readbackScope?.status === "available"
          ? {
              gateId: readbackScope.gateId,
              revision: readbackScope.revision,
            }
          : {};
      },
    );
    if (result) return result;
  }

  for (const target of missingProfiles) {
    const targetBefore = profileFor(current, target.profileDigest);
    if (
      targetBefore?.semantic.status !== "absent" ||
      scopeFor(current, target.availabilityScopeDigest)?.status !== "available"
    ) {
      return stopped(
        { ...base, inventoryFingerprintAfter: current.fingerprint },
        "availability_not_usable",
      );
    }
    const expectedDecisionDigest = decisionDigest(
      "emorapy.r6_qualification_apply_profile.v1",
      {
        sourceSha,
        targetDigest: input.targetDigest,
        inventoryFingerprint: input.inventoryFingerprint,
        profileDigest: target.profileDigest,
      },
    );
    let receipt: SemanticRegistrationReceipt;
    try {
      receipt = await input.registerProfileGate({
        profile: target.providerProfile,
        decision: {
          reasonCode: "r6_approved_registration",
          decisionDigest: expectedDecisionDigest,
        },
      });
    } catch {
      receipt = { status: "unavailable" };
    }
    let stopReason: "registration_conflict" | "registration_invalid_input" | "registration_unknown" | null;
    if (receipt.status === "conflict") {
      stopReason = "registration_conflict";
    } else if (receipt.status === "invalid_input") {
      stopReason = "registration_invalid_input";
    } else if (receipt.status === "unavailable") {
      stopReason = "registration_unknown";
    } else if (
      !isSemanticRegistrationSuccess(receipt) ||
      receipt.profileDigest !== target.profileDigest ||
      receipt.state !== "closed" ||
      !isUuid(receipt.breakerId) ||
      !Number.isSafeInteger(receipt.revision) ||
      receipt.revision < 1 ||
      (receipt.status === "registered" && receipt.revision !== 1)
    ) {
      stopReason = "registration_unknown";
    } else {
      stopReason = null;
    }
    const successfulReceipt = isSemanticRegistrationSuccess(receipt)
      ? receipt
      : undefined;
    const acceptedReceipt = stopReason === null ? successfulReceipt : undefined;
    const expected = acceptedReceipt
      ? {
          breakerId: acceptedReceipt.breakerId,
          revision: acceptedReceipt.revision,
        }
      : { breakerId: "", revision: -1 };
    const result = await readAfterAttempt(
      {
        kind: "semantic",
        itemDigest: target.profileDigest,
        outcome: acceptedReceipt
          ? acceptedReceipt.status
          : receipt.status === "conflict" || receipt.status === "invalid_input"
            ? receipt.status
            : "unknown",
        ...(acceptedReceipt
          ? { breakerId: acceptedReceipt.breakerId }
          : {}),
        ...(acceptedReceipt ? { revision: acceptedReceipt.revision } : {}),
      },
      (after) =>
        matchesSemanticTransition(current, after, target.profileDigest, expected),
      stopReason,
    );
    if (result) return result;
  }

  if (!isQualificationReady(current)) {
    return stopped(
      { ...base, inventoryFingerprintAfter: current.fingerprint },
      "unexpected_drift",
    );
  }
  return {
    ...base,
    status: "ready",
    inventoryFingerprintAfter: current.fingerprint,
  };
}
