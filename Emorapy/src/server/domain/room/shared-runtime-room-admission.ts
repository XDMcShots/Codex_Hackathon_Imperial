import { and, eq, isNotNull, isNull, or, sql } from "drizzle-orm";
import { z } from "zod";

import type { SharedRolloutRoomReference } from "@/server/ai/provider-control/shared-scoped-rollout-contract";
import type { SharedConversationRuntimeStartupConfiguration } from "@/server/config/shared-conversation-runtime-environment";
import type { SharedAiSourceTimeEnvironment } from "@/server/config/shared-ai-source-time-environment";
import type { EmorapyDatabase } from "@/server/data/database";
import { relationshipRooms } from "@/server/data/schema/relationship-room";
import { roomMessages } from "@/server/data/schema/room";
import { aiInterventions } from "@/server/data/schema/shared-ai";
import { sharedRuntimeRoomHeads } from "@/server/data/schema/shared-runtime";
import { isSharedAiSourceTimeSelectionEnabledUsing } from "@/server/domain/room/shared-ai-source-time-authority";
import { sharedRuntimeHistoryPolicyRevision } from "@/server/domain/room/shared-runtime-history-policy-store";
import type { SharedConversationRuntime } from "@/server/domain/room/shared-conversation-runtime";
import type { SharedConversationRuntimeDeployment } from "@/server/domain/room/shared-conversation-runtime-deployment";
import { isConversationRuntimeProviderProfileReadyUsing } from "@/server/runtime/conversation-runtime-product-provider-planner";
import { lockRelationshipAuthorityForCaseUsing } from "@/server/domain/relationship/relationship-authority-lock";
import { ApplicationError } from "@/shared/contracts/application-error";

type SharedRuntimeRoomAdmissionTransaction = Parameters<
  Parameters<EmorapyDatabase["transaction"]>[0]
>[0];

export type SharedRuntimeRoomAdmissionDatabase =
  EmorapyDatabase | SharedRuntimeRoomAdmissionTransaction;

export type SharedRuntimeRoomAdmissionContext = Readonly<{
  configuration: SharedConversationRuntimeStartupConfiguration;
  runtime: SharedConversationRuntime | null;
  deployment?: SharedConversationRuntimeDeployment;
}>;

export type SharedRuntimeRoomLane = Readonly<{
  sharedHistoryEnabled: boolean;
  blockNewLegacyDirectMention: boolean;
  canAdmitNativeDirectMention: boolean;
  nativeAdmission: SharedConversationRuntime["admission"] | null;
}>;

const roomAdmissionPauseInputSchema = z
  .object({
    fixtureNamespace: z.string().min(1).max(64),
    roomId: z.uuid(),
    caseId: z.uuid(),
    paused: z.boolean(),
  })
  .strict();

export type SharedRuntimeRoomAdmissionPauseResult = Readonly<{
  fixtureNamespace: string;
  roomId: string;
  caseId: string;
  paused: boolean;
  changed: boolean;
}>;

/** Updates only the local Room flag while following the sender's lock order. */
export async function setSharedRuntimeRoomAdmissionPausedUsing(
  database: EmorapyDatabase,
  untrustedInput: unknown,
): Promise<SharedRuntimeRoomAdmissionPauseResult> {
  const parsed = roomAdmissionPauseInputSchema.safeParse(untrustedInput);
  if (!parsed.success) throw new ApplicationError("invalid_request");
  const input = {
    ...parsed.data,
    roomId: parsed.data.roomId.toLowerCase(),
    caseId: parsed.data.caseId.toLowerCase(),
  };

  return database.transaction(async (transaction) => {
    const relationshipId = await lockRelationshipAuthorityForCaseUsing(
      transaction,
      input.fixtureNamespace,
      input.caseId,
    );
    await transaction.execute(sql`
      select id from repair_cases
      where id = ${input.caseId}
        and fixture_namespace = ${input.fixtureNamespace}
        and relationship_id = ${relationshipId}
      for update
    `);
    const [room] = await transaction
      .select({
        sharedRuntimeAdmissionPaused:
          relationshipRooms.sharedRuntimeAdmissionPaused,
      })
      .from(relationshipRooms)
      .where(
        and(
          eq(relationshipRooms.fixtureNamespace, input.fixtureNamespace),
          eq(relationshipRooms.id, input.roomId),
          eq(relationshipRooms.caseId, input.caseId),
          eq(relationshipRooms.relationshipId, relationshipId),
        ),
      )
      .for("update")
      .limit(1);
    if (!room) throw new ApplicationError("not_found");

    const changed = room.sharedRuntimeAdmissionPaused !== input.paused;
    if (changed) {
      await transaction
        .update(relationshipRooms)
        .set({
          sharedRuntimeAdmissionPaused: input.paused,
        })
        .where(
          and(
            eq(relationshipRooms.fixtureNamespace, input.fixtureNamespace),
            eq(relationshipRooms.id, input.roomId),
            eq(relationshipRooms.caseId, input.caseId),
            eq(relationshipRooms.relationshipId, relationshipId),
          ),
        );
    }

    return Object.freeze({
      fixtureNamespace: input.fixtureNamespace,
      roomId: input.roomId,
      caseId: input.caseId,
      paused: input.paused,
      changed,
    });
  });
}

export function createSharedRuntimeRoomAdmissionContext(input: {
  configuration: SharedConversationRuntimeStartupConfiguration;
  runtime: SharedConversationRuntime | null;
  deployment?: SharedConversationRuntimeDeployment;
}): SharedRuntimeRoomAdmissionContext {
  return Object.freeze({
    configuration: input.configuration,
    runtime: input.runtime,
    ...(input.deployment === undefined ? {} : { deployment: input.deployment }),
  });
}

function roomScopesInclude(
  roomScopes: SharedConversationRuntimeDeployment["allocations"][number]["roomScopes"],
  room: SharedRolloutRoomReference,
): boolean {
  return (
    roomScopes === "namespace" ||
    roomScopes.some(
      (scope) =>
        scope.roomId === room.roomId.toLowerCase() &&
        scope.caseId === room.caseId.toLowerCase(),
    )
  );
}

function runtimeForRoom(
  context: SharedRuntimeRoomAdmissionContext,
  room: SharedRolloutRoomReference,
): SharedConversationRuntime | null {
  if (context.deployment !== undefined) {
    return (
      context.deployment.allocations.find((allocation) =>
        roomScopesInclude(allocation.roomScopes, room),
      )?.runtime ?? null
    );
  }
  return context.runtime;
}

function isSelectedRoom(
  configuration: SharedConversationRuntimeStartupConfiguration,
  room: SharedRolloutRoomReference,
): boolean {
  if (
    configuration.mode !== "ecr_v1" &&
    configuration.mode !== "ecr_v1_recovery"
  ) {
    return false;
  }
  if (configuration.roomScopes === null) return false;
  return roomScopesInclude(configuration.roomScopes, room);
}

function scopeSelectionUnknown(
  configuration: SharedConversationRuntimeStartupConfiguration,
): boolean {
  return (
    configuration.mode === "unavailable" ||
    (configuration.mode === "ecr_v1_recovery" &&
      configuration.roomScopes === null)
  );
}

export async function readSharedRuntimeRoomLaneUsing(
  database: SharedRuntimeRoomAdmissionDatabase,
  input: Readonly<{
    context: SharedRuntimeRoomAdmissionContext;
    fixtureNamespace: string;
    room: SharedRolloutRoomReference & Readonly<{ relationshipId: string }>;
    sourceTimeEnvironment: SharedAiSourceTimeEnvironment;
    evaluateNativeAdmission: boolean;
  }>,
): Promise<SharedRuntimeRoomLane> {
  const [room] = await database
    .select({
      caseId: relationshipRooms.caseId,
      relationshipId: relationshipRooms.relationshipId,
      sharedRuntimeAdmissionPaused:
        relationshipRooms.sharedRuntimeAdmissionPaused,
    })
    .from(relationshipRooms)
    .where(
      and(
        eq(relationshipRooms.fixtureNamespace, input.fixtureNamespace),
        eq(relationshipRooms.id, input.room.roomId),
        eq(relationshipRooms.caseId, input.room.caseId),
        eq(relationshipRooms.relationshipId, input.room.relationshipId),
      ),
    )
    .limit(1);
  if (!room) throw new ApplicationError("internal_failure");

  const [head] = await database
    .select({
      caseId: sharedRuntimeRoomHeads.caseId,
      relationshipId: sharedRuntimeRoomHeads.relationshipId,
      historyPolicyRevision: sharedRuntimeRoomHeads.historyPolicyRevision,
    })
    .from(sharedRuntimeRoomHeads)
    .where(
      and(
        eq(sharedRuntimeRoomHeads.fixtureNamespace, input.fixtureNamespace),
        eq(sharedRuntimeRoomHeads.roomId, input.room.roomId),
      ),
    )
    .limit(1);
  if (
    head &&
    (head.caseId !== input.room.caseId ||
      head.relationshipId !== input.room.relationshipId ||
      head.historyPolicyRevision !== sharedRuntimeHistoryPolicyRevision)
  ) {
    throw new ApplicationError("internal_failure");
  }

  const hasNativeHistoryHead = head !== undefined;
  const selected = isSelectedRoom(input.context.configuration, input.room);
  let legacyDirectMentionPending = false;
  if (selected) {
    const [pending] = await database
      .select({ id: aiInterventions.id })
      .from(aiInterventions)
      .innerJoin(
        roomMessages,
        and(
          eq(roomMessages.id, aiInterventions.directMentionMessageId),
          eq(roomMessages.fixtureNamespace, aiInterventions.fixtureNamespace),
          eq(roomMessages.caseId, aiInterventions.caseId),
          eq(roomMessages.roomId, input.room.roomId),
          eq(roomMessages.facilitatorRequested, true),
          eq(roomMessages.authorType, "human"),
          eq(roomMessages.messageType, "human"),
          eq(roomMessages.status, "saved"),
        ),
      )
      .where(
        and(
          eq(aiInterventions.fixtureNamespace, input.fixtureNamespace),
          eq(aiInterventions.caseId, input.room.caseId),
          eq(aiInterventions.triggerType, "direct_mention"),
          or(
            and(
              eq(aiInterventions.executionKind, "single_model"),
              eq(aiInterventions.taskId, "AI-SHR-CONVERSE-001"),
            ),
            and(
              eq(aiInterventions.executionKind, "living_memory_two_stage"),
              isNull(aiInterventions.taskId),
            ),
          ),
          eq(aiInterventions.status, "pending"),
          isNotNull(aiInterventions.directMentionMessageId),
        ),
      )
      .limit(1);
    legacyDirectMentionPending = pending !== undefined;
  }

  const configuration = input.context.configuration;
  const unknownSelection = scopeSelectionUnknown(configuration);
  const runtime = selected ? runtimeForRoom(input.context, input.room) : null;
  const nativeAdmissionCandidate =
    configuration.mode === "ecr_v1" &&
    configuration.admissionMode === "enabled" &&
    selected &&
    runtime !== null &&
    !room.sharedRuntimeAdmissionPaused &&
    !legacyDirectMentionPending;
  const canAdmitNativeDirectMention =
    nativeAdmissionCandidate &&
    input.evaluateNativeAdmission &&
    (await isSharedRuntimeRoomReadyUsing({
      database,
      fixtureNamespace: input.fixtureNamespace,
      configuration,
      runtime,
      sourceTimeEnvironment: input.sourceTimeEnvironment,
    }));
  const nativeAdmission =
    canAdmitNativeDirectMention && runtime !== null ? runtime.admission : null;
  return Object.freeze({
    sharedHistoryEnabled: hasNativeHistoryHead || nativeAdmissionCandidate,
    blockNewLegacyDirectMention:
      hasNativeHistoryHead || selected || unknownSelection,
    canAdmitNativeDirectMention,
    nativeAdmission,
  });
}

export async function isSharedRuntimeRoomReadyUsing(
  input: Readonly<{
    database: SharedRuntimeRoomAdmissionDatabase;
    fixtureNamespace: string;
    configuration: SharedConversationRuntimeStartupConfiguration;
    runtime: SharedConversationRuntime | null;
    sourceTimeEnvironment: SharedAiSourceTimeEnvironment;
  }>,
): Promise<boolean> {
  const runtime = input.runtime;
  if (
    input.configuration.mode !== "ecr_v1" ||
    runtime === null ||
    input.sourceTimeEnvironment.mode !== "enforced"
  ) {
    return false;
  }
  try {
    if (
      !(await isSharedAiSourceTimeSelectionEnabledUsing(input.database, {
        fixtureNamespace: input.fixtureNamespace,
        runtime: input.sourceTimeEnvironment,
      }))
    ) {
      return false;
    }
    const profiles = runtime.descriptor.providerProfiles;
    for (const profile of [profiles.reply, profiles.summary]) {
      if (
        !(await isConversationRuntimeProviderProfileReadyUsing({
          database: input.database,
          fixtureNamespace: input.fixtureNamespace,
          profile,
        }))
      ) {
        return false;
      }
    }
    return true;
  } catch {
    return false;
  }
}
