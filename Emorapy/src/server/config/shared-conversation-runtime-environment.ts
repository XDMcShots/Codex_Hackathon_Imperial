import { z } from "zod";

import {
  sharedRolloutRoomReferenceSchema,
  type SharedRolloutRoomReference,
} from "@/server/ai/provider-control/shared-scoped-rollout-contract";
import { parseSharedConversationRuntimeDeploymentPolicy } from "@/server/config/shared-conversation-runtime-policy";

type EnvironmentSource = Readonly<Record<string, string | undefined>>;

const roomScopesSchema = z
  .array(sharedRolloutRoomReferenceSchema)
  .min(1)
  .superRefine((scopes, context) => {
    const roomIds = new Set<string>();
    scopes.forEach((scope, index) => {
      const roomId = scope.roomId.toLowerCase();
      if (roomIds.has(roomId)) {
        context.addIssue({
          code: "custom",
          path: [index, "roomId"],
          message: "Room scopes must use each Room ID once.",
        });
      }
      roomIds.add(roomId);
    });
  });
const positiveSafeIntegerSchema = z
  .number()
  .int()
  .positive()
  .refine(Number.isSafeInteger);
const publishedIntakePreparationVersionSchema = z.enum([
  "ecr_case_maintenance_issue_index_v2",
  "ecr_case_maintenance_issue_group_v3",
]);
const publishedIntakeScopeSchema = z
  .object({
    roomId: z.uuid(),
    caseId: z.uuid(),
    epoch: z.string().regex(/^[1-9][0-9]*$/),
    afterOutputSeq: z.string().regex(/^(0|[1-9][0-9]*)$/),
    preparationVersion: publishedIntakePreparationVersionSchema.optional(),
    rebuildAfterAuthorWithdrawal: z.boolean().optional(),
  })
  .strict();
const publishedIntakeScopesSchema = z
  .array(publishedIntakeScopeSchema)
  .superRefine((scopes, context) => {
    const roomIds = new Set<string>();
    scopes.forEach((scope, index) => {
      const roomId = scope.roomId.toLowerCase();
      if (roomIds.has(roomId)) {
        context.addIssue({
          code: "custom",
          path: [index, "roomId"],
          message: "Published intake must use each Room ID once.",
        });
      }
      roomIds.add(roomId);
    });
  });
const caseMaintenanceConfigurationSchema = z
  .object({
    roomScopes: roomScopesSchema,
    operationDurationMs: positiveSafeIntegerSchema,
    maxInputTokens: positiveSafeIntegerSchema,
    publishedIntake: publishedIntakeScopesSchema.optional(),
  })
  .strict();
const namespaceRoomSelectionSchema = z
  .object({ mode: z.literal("namespace") })
  .strict();
const relationshipSupportProjectionSchema = z.enum([
  "approved_style_v1",
  "fixed_preferences_v1",
]);

export type SharedConversationRuntimeRoomScope =
  Readonly<SharedRolloutRoomReference>;
export type SharedConversationRuntimePublishedIntakeScope = Readonly<{
  roomId: string;
  caseId: string;
  epoch: string;
  afterOutputSeq: string;
  preparationVersion?:
    | "ecr_case_maintenance_issue_index_v2"
    | "ecr_case_maintenance_issue_group_v3";
  rebuildAfterAuthorWithdrawal?: boolean;
}>;
export type SharedConversationRuntimeRoomSelection =
  readonly SharedConversationRuntimeRoomScope[] | "namespace";
export type SharedConversationRuntimeRoomPolicyAllocation = Readonly<{
  roomScopes: readonly SharedConversationRuntimeRoomScope[];
  deploymentPolicy: unknown;
}>;
export type SharedConversationRuntimeRoomPolicyAllocations = Readonly<{
  original: SharedConversationRuntimeRoomPolicyAllocation;
  relationshipSupport?: SharedConversationRuntimeRoomPolicyAllocation;
  caseBrief?: SharedConversationRuntimeRoomPolicyAllocation;
  caseBriefAndRelationshipSupport?: SharedConversationRuntimeRoomPolicyAllocation;
}>;
export type SharedConversationRuntimeCaseMaintenanceConfiguration = Readonly<{
  roomScopes: readonly SharedConversationRuntimeRoomScope[];
  operationDurationMs: number;
  maxInputTokens: number;
  publishedIntake?: readonly SharedConversationRuntimePublishedIntakeScope[];
}>;

export type SharedConversationRuntimeStartupConfiguration =
  | Readonly<{ mode: "legacy" }>
  | Readonly<{ mode: "drain" }>
  | Readonly<{
      mode: "ecr_v1";
      admissionMode: "enabled" | "paused";
      deploymentPolicy: unknown;
      roomScopes: SharedConversationRuntimeRoomSelection;
      caseMaintenance?: SharedConversationRuntimeCaseMaintenanceConfiguration | null;
      roomPolicyAllocations?: SharedConversationRuntimeRoomPolicyAllocations;
    }>
  | Readonly<{
      mode: "ecr_v1_recovery";
      roomScopes: SharedConversationRuntimeRoomSelection | null;
    }>
  | Readonly<{
      mode: "unavailable";
      reason: "invalid_mode";
    }>;

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    for (const nested of Object.values(value as Record<string, unknown>)) {
      deepFreeze(nested);
    }
    Object.freeze(value);
  }
  return value;
}

function roomScopeKey(scope: SharedConversationRuntimeRoomScope) {
  return `${scope.roomId}:${scope.caseId}`;
}

export function captureSharedConversationRuntimeRoomScopes(
  value: unknown,
): readonly SharedConversationRuntimeRoomScope[] | null {
  let parsed: ReturnType<typeof roomScopesSchema.safeParse>;
  try {
    parsed = roomScopesSchema.safeParse(value);
  } catch {
    return null;
  }
  if (!parsed.success) return null;

  return Object.freeze(
    parsed.data.map((scope) =>
      Object.freeze({
        roomId: scope.roomId.toLowerCase(),
        caseId: scope.caseId.toLowerCase(),
      }),
    ),
  );
}

export function parseSharedConversationRuntimeCaseMaintenanceConfiguration(
  source: EnvironmentSource,
): SharedConversationRuntimeCaseMaintenanceConfiguration | null {
  const serialized = source.SHARED_CONVERSATION_RUNTIME_CASE_MAINTENANCE_JSON;
  if (serialized === undefined) return null;

  let value: unknown;
  try {
    value = JSON.parse(serialized);
  } catch {
    return null;
  }

  let parsed: ReturnType<typeof caseMaintenanceConfigurationSchema.safeParse>;
  try {
    parsed = caseMaintenanceConfigurationSchema.safeParse(value);
  } catch {
    return null;
  }
  if (!parsed.success) return null;

  const roomScopes = captureSharedConversationRuntimeRoomScopes(
    parsed.data.roomScopes,
  );
  if (roomScopes === null) return null;
  const publishedIntake = parsed.data.publishedIntake?.map((scope) => ({
    roomId: scope.roomId.toLowerCase(),
    caseId: scope.caseId.toLowerCase(),
    epoch: scope.epoch,
    afterOutputSeq: scope.afterOutputSeq,
    ...(scope.preparationVersion === undefined
      ? {}
      : { preparationVersion: scope.preparationVersion }),
    ...(scope.rebuildAfterAuthorWithdrawal === undefined
      ? {}
      : { rebuildAfterAuthorWithdrawal: scope.rebuildAfterAuthorWithdrawal }),
  }));
  if (publishedIntake !== undefined) {
    const allowedRoomScopes = new Set(
      roomScopes.map(({ roomId, caseId }) => `${roomId}:${caseId}`),
    );
    const maximumPostgresBigint = 9_223_372_036_854_775_807n;
    for (const scope of publishedIntake) {
      try {
        if (
          !allowedRoomScopes.has(`${scope.roomId}:${scope.caseId}`) ||
          BigInt(scope.epoch) > maximumPostgresBigint ||
          BigInt(scope.afterOutputSeq) > maximumPostgresBigint
        ) {
          return null;
        }
      } catch {
        return null;
      }
    }
  }
  return deepFreeze({
    roomScopes,
    operationDurationMs: parsed.data.operationDurationMs,
    maxInputTokens: parsed.data.maxInputTokens,
    ...(publishedIntake === undefined ? {} : { publishedIntake }),
  });
}

function parseRoomSelection(
  source: EnvironmentSource,
): SharedConversationRuntimeRoomSelection | null {
  let value: unknown;
  try {
    value = JSON.parse(source.SHARED_CONVERSATION_RUNTIME_ROOMS_JSON ?? "");
  } catch {
    return null;
  }
  if (Array.isArray(value)) {
    return captureSharedConversationRuntimeRoomScopes(value);
  }
  let namespaceSelection: ReturnType<
    typeof namespaceRoomSelectionSchema.safeParse
  >;
  try {
    namespaceSelection = namespaceRoomSelectionSchema.safeParse(value);
  } catch {
    return null;
  }
  return namespaceSelection.success ? "namespace" : null;
}

function parseDeploymentPolicy(source: EnvironmentSource): unknown | null {
  try {
    return deepFreeze(
      JSON.parse(source.SHARED_CONVERSATION_RUNTIME_POLICY_JSON ?? ""),
    );
  } catch {
    return null;
  }
}

function parseScopedRoomPolicyAllocations(
  source: EnvironmentSource,
  roomScopes: SharedConversationRuntimeRoomSelection,
  deploymentPolicy: unknown,
): SharedConversationRuntimeRoomPolicyAllocations | null | undefined {
  const caseBriefSerialized =
    source.SHARED_CONVERSATION_RUNTIME_CASE_BRIEF_ROOMS_JSON;
  const relationshipSupportSerialized =
    source.SHARED_CONVERSATION_RUNTIME_RELATIONSHIP_SUPPORT_ROOMS_JSON;
  const relationshipSupportProjectionValue =
    source.SHARED_CONVERSATION_RUNTIME_RELATIONSHIP_SUPPORT_PROJECTION;
  if (
    caseBriefSerialized === undefined &&
    relationshipSupportSerialized === undefined &&
    relationshipSupportProjectionValue === undefined
  ) {
    return undefined;
  }
  if (roomScopes === "namespace") return null;
  if (
    relationshipSupportProjectionValue !== undefined &&
    relationshipSupportSerialized === undefined
  ) {
    return null;
  }

  const relationshipSupportProjection =
    relationshipSupportSerialized === undefined
      ? undefined
      : relationshipSupportProjectionSchema.safeParse(
          relationshipSupportProjectionValue ?? "approved_style_v1",
        );
  if (
    relationshipSupportProjection !== undefined &&
    !relationshipSupportProjection.success
  ) {
    return null;
  }
  const relationshipSupportProjectionMode = relationshipSupportProjection?.data;

  const parseSelectedScopes = (
    serialized: string | undefined,
  ): readonly SharedConversationRuntimeRoomScope[] | null | undefined => {
    if (serialized === undefined) return undefined;
    let value: unknown;
    try {
      value = JSON.parse(serialized);
    } catch {
      return null;
    }
    const selectedScopes = captureSharedConversationRuntimeRoomScopes(value);
    if (selectedScopes === null) return null;
    const nativeScopeKeys = new Set(roomScopes.map(roomScopeKey));
    if (
      selectedScopes.some((scope) => !nativeScopeKeys.has(roomScopeKey(scope)))
    )
      return null;
    return selectedScopes;
  };
  const caseBriefRoomScopes = parseSelectedScopes(caseBriefSerialized);
  const relationshipSupportRoomScopes = parseSelectedScopes(
    relationshipSupportSerialized,
  );
  if (caseBriefRoomScopes === null || relationshipSupportRoomScopes === null) {
    return null;
  }

  let originalPolicy: ReturnType<
    typeof parseSharedConversationRuntimeDeploymentPolicy
  >;
  try {
    originalPolicy =
      parseSharedConversationRuntimeDeploymentPolicy(deploymentPolicy);
  } catch {
    return null;
  }
  if (
    (caseBriefRoomScopes !== undefined &&
      originalPolicy.sharedCaseBriefProjection !== undefined) ||
    (relationshipSupportRoomScopes !== undefined &&
      originalPolicy.sharedRelationshipSupportProjection !== undefined)
  ) {
    return null;
  }

  const derivePolicy = (options: {
    caseBrief: boolean;
    relationshipSupportProjection?:
      "approved_style_v1" | "fixed_preferences_v1";
  }) => {
    try {
      return parseSharedConversationRuntimeDeploymentPolicy({
        ...originalPolicy,
        sharedSpeakerProjection: "room_participant_v1",
        ...(options.caseBrief
          ? { sharedCaseBriefProjection: "case_brief_room_participants_v1" }
          : {}),
        ...(options.relationshipSupportProjection === undefined
          ? {}
          : {
              sharedRelationshipSupportProjection:
                options.relationshipSupportProjection,
            }),
      });
    } catch {
      return null;
    }
  };

  const caseBriefScopeKeys = new Set(
    (caseBriefRoomScopes ?? []).map(roomScopeKey),
  );
  const relationshipSupportScopeKeys = new Set(
    (relationshipSupportRoomScopes ?? []).map(roomScopeKey),
  );
  const originalRoomScopes = roomScopes.filter(
    (scope) =>
      !caseBriefScopeKeys.has(roomScopeKey(scope)) &&
      !relationshipSupportScopeKeys.has(roomScopeKey(scope)),
  );
  const orderedRelationshipSupportOnlyRoomScopes = (
    relationshipSupportRoomScopes ?? []
  ).filter((scope) => !caseBriefScopeKeys.has(roomScopeKey(scope)));
  const orderedCaseBriefOnlyRoomScopes = (caseBriefRoomScopes ?? []).filter(
    (scope) => !relationshipSupportScopeKeys.has(roomScopeKey(scope)),
  );
  const combinedRoomScopes = (caseBriefRoomScopes ?? []).filter((scope) =>
    relationshipSupportScopeKeys.has(roomScopeKey(scope)),
  );

  const relationshipSupportPolicy =
    orderedRelationshipSupportOnlyRoomScopes.length > 0
      ? derivePolicy({
          caseBrief: false,
          ...(relationshipSupportProjectionMode === undefined
            ? {}
            : {
                relationshipSupportProjection:
                  relationshipSupportProjectionMode,
              }),
        })
      : undefined;
  const caseBriefPolicy =
    orderedCaseBriefOnlyRoomScopes.length > 0
      ? derivePolicy({ caseBrief: true })
      : undefined;
  const combinedPolicy =
    combinedRoomScopes.length > 0
      ? derivePolicy({
          caseBrief: true,
          ...(relationshipSupportProjectionMode === undefined
            ? {}
            : {
                relationshipSupportProjection:
                  relationshipSupportProjectionMode,
              }),
        })
      : undefined;
  if (
    relationshipSupportPolicy === null ||
    caseBriefPolicy === null ||
    combinedPolicy === null
  ) {
    return null;
  }

  return deepFreeze({
    original: {
      roomScopes: originalRoomScopes,
      deploymentPolicy,
    },
    ...(orderedRelationshipSupportOnlyRoomScopes.length === 0
      ? {}
      : {
          relationshipSupport: {
            roomScopes: orderedRelationshipSupportOnlyRoomScopes,
            deploymentPolicy: relationshipSupportPolicy,
          },
        }),
    ...(orderedCaseBriefOnlyRoomScopes.length === 0
      ? {}
      : {
          caseBrief: {
            roomScopes: orderedCaseBriefOnlyRoomScopes,
            deploymentPolicy: caseBriefPolicy,
          },
        }),
    ...(combinedRoomScopes.length === 0
      ? {}
      : {
          caseBriefAndRelationshipSupport: {
            roomScopes: combinedRoomScopes,
            deploymentPolicy: combinedPolicy,
          },
        }),
  });
}

export function parseSharedConversationRuntimeEnvironment(
  source: EnvironmentSource,
): SharedConversationRuntimeStartupConfiguration {
  const mode = source.SHARED_CONVERSATION_RUNTIME_MODE;
  if (mode === undefined || mode === "legacy") {
    return Object.freeze({ mode: "legacy" });
  }
  if (mode === "drain") return Object.freeze({ mode: "drain" });
  if (mode !== "ecr_v1") {
    return Object.freeze({ mode: "unavailable", reason: "invalid_mode" });
  }

  const roomScopes = parseRoomSelection(source);
  if (roomScopes === null) {
    return Object.freeze({ mode: "ecr_v1_recovery", roomScopes: null });
  }

  const admissionModeValue = source.SHARED_CONVERSATION_RUNTIME_ADMISSION_MODE;
  const admissionMode =
    admissionModeValue === undefined || admissionModeValue === "enabled"
      ? "enabled"
      : admissionModeValue === "paused"
        ? "paused"
        : null;
  if (admissionMode === null) {
    return Object.freeze({ mode: "ecr_v1_recovery", roomScopes });
  }

  const deploymentPolicy = parseDeploymentPolicy(source);
  if (deploymentPolicy === null) {
    return Object.freeze({ mode: "ecr_v1_recovery", roomScopes });
  }

  const caseMaintenance =
    parseSharedConversationRuntimeCaseMaintenanceConfiguration(source);
  const roomPolicyAllocations =
    source.SHARED_CONVERSATION_RUNTIME_CASE_BRIEF_ROOMS_JSON !== undefined ||
    source.SHARED_CONVERSATION_RUNTIME_RELATIONSHIP_SUPPORT_ROOMS_JSON !==
      undefined ||
    source.SHARED_CONVERSATION_RUNTIME_RELATIONSHIP_SUPPORT_PROJECTION !==
      undefined
      ? parseScopedRoomPolicyAllocations(source, roomScopes, deploymentPolicy)
      : undefined;
  if (roomPolicyAllocations === null) {
    return Object.freeze({ mode: "ecr_v1_recovery", roomScopes });
  }
  return Object.freeze({
    mode: "ecr_v1",
    admissionMode,
    deploymentPolicy,
    roomScopes,
    ...(source.SHARED_CONVERSATION_RUNTIME_CASE_MAINTENANCE_JSON === undefined
      ? {}
      : { caseMaintenance }),
    ...(roomPolicyAllocations === undefined ? {} : { roomPolicyAllocations }),
  });
}
