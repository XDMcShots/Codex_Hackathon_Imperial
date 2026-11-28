import type { EmorapyDatabase } from "@/server/data/database";
import {
  createSharedConversationRuntime,
  type SharedConversationRuntime,
} from "@/server/domain/room/shared-conversation-runtime";
import type {
  SharedConversationRuntimeCaseMaintenanceConfiguration,
  SharedConversationRuntimeRoomScope,
  SharedConversationRuntimeRoomSelection,
  SharedConversationRuntimeStartupConfiguration,
} from "@/server/config/shared-conversation-runtime-environment";
import type { ConversationRuntimeReplyUsageDispatchPort } from "@/server/runtime/conversation-runtime-reply-usage-reservation";

type SharedEcrConfiguration = Extract<
  SharedConversationRuntimeStartupConfiguration,
  { mode: "ecr_v1" }
>;

export type SharedConversationRuntimeAllocationName =
  | "original"
  | "relationshipSupport"
  | "caseBrief"
  | "caseBriefAndRelationshipSupport";

export type SharedConversationRuntimeAllocation = Readonly<{
  name: SharedConversationRuntimeAllocationName;
  roomScopes: SharedConversationRuntimeRoomSelection;
  deploymentPolicy: unknown;
  runtime: SharedConversationRuntime;
  caseMaintenanceConfiguration: SharedConversationRuntimeCaseMaintenanceConfiguration | null;
}>;

export type SharedConversationRuntimeDeployment = Readonly<{
  split: boolean;
  allocations: readonly SharedConversationRuntimeAllocation[];
}>;

type CreateSharedConversationRuntimeDeploymentInput = Readonly<{
  configuration: SharedEcrConfiguration;
  database: EmorapyDatabase;
  environment: Readonly<Record<string, string | undefined>>;
  reserveReplyUsageWithin?: ConversationRuntimeReplyUsageDispatchPort;
  fetch?: typeof globalThis.fetch;
}>;

function roomScopeKey(scope: SharedConversationRuntimeRoomScope) {
  return `${scope.roomId}\u0000${scope.caseId}`;
}

function maintenanceForScopes(
  configuration:
    SharedConversationRuntimeCaseMaintenanceConfiguration | null | undefined,
  roomScopes: SharedConversationRuntimeRoomSelection,
): SharedConversationRuntimeCaseMaintenanceConfiguration | null {
  if (!configuration) return null;

  const allowedScopes =
    roomScopes === "namespace"
      ? configuration.roomScopes
      : configuration.roomScopes.filter((scope) =>
          roomScopes.some(
            (candidate) => roomScopeKey(candidate) === roomScopeKey(scope),
          ),
        );
  if (allowedScopes.length === 0) return null;

  const allowedKeys = new Set(allowedScopes.map(roomScopeKey));
  const publishedIntake = configuration.publishedIntake?.filter((scope) =>
    allowedKeys.has(roomScopeKey(scope)),
  );
  return Object.freeze({
    ...configuration,
    roomScopes: Object.freeze(allowedScopes),
    ...(publishedIntake === undefined
      ? {}
      : { publishedIntake: Object.freeze(publishedIntake) }),
  });
}

export function createSharedConversationRuntimeDeployment(
  input: CreateSharedConversationRuntimeDeploymentInput,
): SharedConversationRuntimeDeployment {
  const {
    configuration,
    database,
    environment,
    fetch,
    reserveReplyUsageWithin,
  } = input;
  const split = configuration.roomPolicyAllocations !== undefined;
  const definitions = split
    ? (
        [
          "original",
          "relationshipSupport",
          "caseBrief",
          "caseBriefAndRelationshipSupport",
        ] as const
      ).flatMap((name) => {
        const allocation = configuration.roomPolicyAllocations?.[name];
        if (!allocation || allocation.roomScopes.length === 0) return [];
        return [{ name, ...allocation }];
      })
    : [
        {
          name: "original" as const,
          roomScopes: configuration.roomScopes,
          deploymentPolicy: configuration.deploymentPolicy,
        },
      ];

  const allocations = definitions.map((definition) => {
    const caseMaintenanceConfiguration = maintenanceForScopes(
      configuration.caseMaintenance,
      definition.roomScopes,
    );
    const runtime = createSharedConversationRuntime({
      database,
      environment,
      deploymentPolicy: definition.deploymentPolicy,
      ...(reserveReplyUsageWithin === undefined
        ? {}
        : { reserveReplyUsageWithin }),
      caseMaintenance: caseMaintenanceConfiguration,
      ...(fetch === undefined ? {} : { fetch }),
    });
    if (split && caseMaintenanceConfiguration && !runtime.caseMaintenance) {
      throw new Error("shared_runtime_allocation_case_maintenance_unavailable");
    }
    return Object.freeze({
      ...definition,
      runtime,
      caseMaintenanceConfiguration,
    });
  });

  return Object.freeze({
    split,
    allocations: Object.freeze(allocations),
  });
}
