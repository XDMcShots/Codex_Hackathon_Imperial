import { createHash } from "node:crypto";

import { and, asc, eq, isNull } from "drizzle-orm";

import type { EmorapyDatabase } from "@/server/data/database";
import {
  aiInterventions,
  relationshipParticipants,
  relationshipRooms,
  relationships,
  repairCases,
  roomCharterVersions,
  roomMessages,
} from "@/server/data/schema";
import { compileSharedMemoryForCaseUsing } from "@/server/domain/memory/shared-memory-compiler";
import { compileDirectMentionConversationCore } from "@/server/domain/room/decision-core-compiler";
import { selectEligibleConversationMessagesUsing } from "@/server/domain/room/shared-ai-source-time-authority";
import { ApplicationError } from "@/shared/contracts/application-error";

import { hashLivingMemoryContent } from "./living-memory-policy";
import {
  livingMemorySharedSemanticPlanContractVersion,
  prepareLivingMemorySharedSemanticPlan,
  type LivingMemorySharedSemanticPlanSourceBundle,
} from "./living-memory-shared-semantic-plan-contract";
import { livingMemoryPublicRealizerContractVersion } from "./living-memory-public-realizer-contract";

type Database =
  | EmorapyDatabase
  | Parameters<Parameters<EmorapyDatabase["transaction"]>[0]>[0];

export const livingMemoryPublicResponseRunContractVersion =
  "living_memory_public_response_run.v1" as const;

export const livingMemoryPublicResponseRequiredAtoms = Object.freeze({
  currentRequest: Object.freeze({
    atomId: "emorapy.current_request_boundary",
    atomVersion: 1,
    kind: "current_request" as const,
    exactText:
      "Address the current participant request using only the bound Shared evidence.",
  }),
  capabilityBoundary: Object.freeze({
    atomId: "emorapy.shared_support_capability_boundary",
    atomVersion: 1,
    kind: "capability_boundary" as const,
    exactText:
      "Support understanding without deciding facts, responsibility, diagnosis, consent, or relationship decisions.",
  }),
});

type SourcePersistence = Readonly<{
  sourceAlias: string;
  sourceId: string;
  sourceVersion: number;
  sourceContentHash: string;
  lane: "visible_transcript" | "governed_shared";
  speakerSlot:
    "participant_01" | "participant_02" | "joint" | "shared_facilitator";
  authority:
    | "shared_human_message"
    | "shared_ai_message_context"
    | "shared_fact"
    | "shared_perspective"
    | "shared_dispute"
    | "shared_agreement"
    | "shared_unknown";
  sourceOrder: number;
  currentReplyTarget: boolean;
  roomMessageId: string | null;
  sharedMemoryItemId: string | null;
}>;

type RequiredAtomPersistence = Readonly<{
  atomAlias: string;
  atomId: string;
  atomVersion: number;
  atomContentHash: string;
  kind:
    | "current_request"
    | "safety_boundary"
    | "governed_state"
    | "capability_boundary"
    | "required_action";
  atomOrder: number;
  sourceAliases: readonly string[];
  sourceSetDigest: string;
}>;

export type LivingMemoryPublicResponsePreparationCompilation = Readonly<{
  scope: Readonly<{
    interventionId: string;
    relationshipId: string;
    relationshipVersion: number;
    caseId: string;
    caseVersionAtTarget: number;
    roomId: string;
    directMentionMessageId: string;
    directMentionMessageVersion: number;
    directMentionMessageSequence: number;
    directMentionContentHash: string;
    charterVersionId: string;
    charterVersion: number;
  }>;
  semanticPreparation: ReturnType<typeof prepareLivingMemorySharedSemanticPlan>;
  semanticRequestDigest: string;
  sourceSetDigest: string;
  requiredAtomSetDigest: string;
  sources: readonly SourcePersistence[];
  requiredAtoms: readonly RequiredAtomPersistence[];
}>;

function unavailable(): never {
  throw new ApplicationError("invalid_transition");
}

function hashExactText(value: string) {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

export async function compileLivingMemoryPublicResponsePreparationUsing(
  database: Database,
  input: Readonly<{
    fixtureNamespace: string;
    interventionId: string;
    currentTime: Date;
  }>,
): Promise<LivingMemoryPublicResponsePreparationCompilation> {
  const [scope] = await database
    .select({
      interventionId: aiInterventions.id,
      executionKind: aiInterventions.executionKind,
      taskId: aiInterventions.taskId,
      interventionStatus: aiInterventions.status,
      output: aiInterventions.output,
      displayMessageId: aiInterventions.displayMessageId,
      directMentionMessageId: aiInterventions.directMentionMessageId,
      charterVersionId: aiInterventions.charterVersionId,
      charterVersion: aiInterventions.charterVersion,
      relationshipId: relationships.id,
      relationshipVersion: relationships.version,
      relationshipStatus: relationships.status,
      caseId: repairCases.id,
      caseStatus: repairCases.status,
      roomId: relationshipRooms.id,
      directMentionMessageVersion: roomMessages.version,
      directMentionMessageSequence: roomMessages.messageSequence,
      directMentionRoomVersion: roomMessages.roomVersion,
      directMentionContent: roomMessages.displayContent,
      directMentionAuthorType: roomMessages.authorType,
      directMentionAuthorUserId: roomMessages.authorUserId,
      directMentionFacilitatorRequested: roomMessages.facilitatorRequested,
      directMentionInvalidatedAt: roomMessages.invalidatedAt,
      charterStatus: roomCharterVersions.status,
      charterMode: roomCharterVersions.mode,
      canonicalCharterVersion: roomCharterVersions.version,
    })
    .from(aiInterventions)
    .innerJoin(
      repairCases,
      and(
        eq(repairCases.id, aiInterventions.caseId),
        eq(repairCases.fixtureNamespace, input.fixtureNamespace),
      ),
    )
    .innerJoin(
      relationships,
      and(
        eq(relationships.id, repairCases.relationshipId),
        eq(relationships.fixtureNamespace, input.fixtureNamespace),
      ),
    )
    .innerJoin(
      roomMessages,
      and(
        eq(roomMessages.id, aiInterventions.directMentionMessageId),
        eq(roomMessages.caseId, repairCases.id),
        eq(roomMessages.fixtureNamespace, input.fixtureNamespace),
      ),
    )
    .innerJoin(
      relationshipRooms,
      and(
        eq(relationshipRooms.id, roomMessages.roomId),
        eq(relationshipRooms.caseId, repairCases.id),
        eq(relationshipRooms.relationshipId, relationships.id),
        eq(relationshipRooms.fixtureNamespace, input.fixtureNamespace),
      ),
    )
    .innerJoin(
      roomCharterVersions,
      and(
        eq(roomCharterVersions.id, aiInterventions.charterVersionId),
        eq(roomCharterVersions.caseId, repairCases.id),
        eq(roomCharterVersions.roomId, relationshipRooms.id),
        eq(roomCharterVersions.fixtureNamespace, input.fixtureNamespace),
      ),
    )
    .where(
      and(
        eq(aiInterventions.id, input.interventionId),
        eq(aiInterventions.fixtureNamespace, input.fixtureNamespace),
      ),
    )
    .limit(1);

  if (
    !scope ||
    scope.interventionStatus !== "pending" ||
    scope.output !== null ||
    scope.displayMessageId !== null ||
    scope.directMentionMessageId === null ||
    scope.directMentionMessageSequence === null ||
    scope.directMentionAuthorType !== "human" ||
    scope.directMentionAuthorUserId === null ||
    !scope.directMentionFacilitatorRequested ||
    scope.directMentionInvalidatedAt !== null ||
    scope.relationshipStatus !== "linked" ||
    scope.caseStatus !== "room_active" ||
    scope.charterStatus !== "effective" ||
    scope.charterMode === "listen" ||
    scope.canonicalCharterVersion !== scope.charterVersion ||
    !(
      (scope.executionKind === "single_model" &&
        scope.taskId === "AI-SHR-CONVERSE-001") ||
      (scope.executionKind === "living_memory_two_stage" &&
        scope.taskId === null)
    )
  ) {
    unavailable();
  }

  const participants = await database
    .select({ userId: relationshipParticipants.userId })
    .from(relationshipParticipants)
    .where(
      and(
        eq(relationshipParticipants.fixtureNamespace, input.fixtureNamespace),
        eq(relationshipParticipants.relationshipId, scope.relationshipId),
        isNull(relationshipParticipants.accessEndedAt),
      ),
    )
    .orderBy(asc(relationshipParticipants.userId));
  if (
    participants.length !== 2 ||
    !participants.some(
      (participant) => participant.userId === scope.directMentionAuthorUserId,
    )
  ) {
    unavailable();
  }
  const participantSlot = new Map([
    [participants[0]!.userId, "participant_01" as const],
    [participants[1]!.userId, "participant_02" as const],
  ]);

  const selection = await selectEligibleConversationMessagesUsing(database, {
    fixtureNamespace: input.fixtureNamespace,
    caseId: scope.caseId,
    roomId: scope.roomId,
    purpose: "shared_conversation",
    participantUserIds: participants.map((participant) => participant.userId),
    throughMessageSequence: scope.directMentionMessageSequence,
    mandatoryMessageId: scope.directMentionMessageId,
    now: input.currentTime,
  });
  const transcript = compileDirectMentionConversationCore({
    operationId: scope.interventionId,
    caseId: scope.caseId,
    roomVersion: scope.directMentionRoomVersion,
    charterVersion: scope.charterVersion,
    charterMode: scope.charterMode,
    participantUserIds: participants.map((participant) => participant.userId),
    directMentionMessageId: scope.directMentionMessageId,
    messages: selection.messages,
  });
  const messagesById = new Map(
    selection.messages.map((message) => [message.messageId, message]),
  );
  const transcriptSources = transcript.items.map((item) => {
    const message = messagesById.get(item.roomMessageId);
    if (!message) return unavailable();
    const speakerSlot =
      item.authority === "shared_ai_message_context"
        ? ("shared_facilitator" as const)
        : participantSlot.get(item.sourceUserId!);
    if (!speakerSlot) return unavailable();
    return {
      sourceId: item.sourceId,
      sourceVersion: item.sourceVersion,
      sourceContentHash: item.contentHash,
      lane: "visible_transcript" as const,
      speakerSlot,
      authority: item.authority,
      order: item.ordinal,
      exactText: message.exactText,
      currentReplyTarget: item.roomMessageId === scope.directMentionMessageId,
      roomMessageId: item.roomMessageId,
      sharedMemoryItemId: null,
    };
  });

  const governedMemory = await compileSharedMemoryForCaseUsing(
    database,
    input.fixtureNamespace,
    scope.relationshipId,
    scope.caseId,
    input.currentTime,
    8,
  );
  const governedSources = governedMemory.map((memory, order) => {
    const speakerSlot = participantSlot.get(memory.sourceUserId);
    if (!speakerSlot) return unavailable();
    return {
      sourceId: `shared_memory:${memory.itemId}:v${memory.itemVersion}`,
      sourceVersion: memory.itemVersion,
      sourceContentHash: hashExactText(memory.exactText),
      lane: "governed_shared" as const,
      speakerSlot,
      authority: memory.authority,
      order,
      exactText: memory.exactText,
      currentReplyTarget: false,
      roomMessageId: null,
      sharedMemoryItemId: memory.itemId,
    };
  });
  const targetSource = transcriptSources.find(
    (source) => source.currentReplyTarget,
  );
  if (!targetSource) return unavailable();
  const requiredAtoms = Object.values(
    livingMemoryPublicResponseRequiredAtoms,
  ).map((atom, order) => ({
    ...atom,
    atomContentHash: hashExactText(atom.exactText),
    order,
    sourceIds: [targetSource.sourceId],
  }));
  const sourceBundle = {
    sources: [...transcriptSources, ...governedSources].map((source) => ({
      sourceId: source.sourceId,
      sourceVersion: source.sourceVersion,
      sourceContentHash: source.sourceContentHash,
      lane: source.lane,
      speakerSlot: source.speakerSlot,
      authority: source.authority,
      order: source.order,
      exactText: source.exactText,
      currentReplyTarget: source.currentReplyTarget,
    })),
    requiredAtoms,
  } satisfies LivingMemorySharedSemanticPlanSourceBundle;
  const semanticPreparation =
    prepareLivingMemorySharedSemanticPlan(sourceBundle);
  const persistedSourceById = new Map(
    [...transcriptSources, ...governedSources].map((source) => [
      source.sourceId,
      source,
    ]),
  );
  const sources = semanticPreparation.sourceBindings.map((binding, ordinal) => {
    const preparedSource = semanticPreparation.request.sources[ordinal];
    const source = persistedSourceById.get(binding.sourceId);
    if (!preparedSource || !source) return unavailable();
    return Object.freeze({
      ...binding,
      lane: source.lane,
      speakerSlot: source.speakerSlot,
      authority: source.authority,
      sourceOrder: source.order,
      currentReplyTarget: source.currentReplyTarget,
      roomMessageId: source.roomMessageId,
      sharedMemoryItemId: source.sharedMemoryItemId,
    });
  });
  const atomById = new Map<string, (typeof requiredAtoms)[number]>(
    requiredAtoms.map((atom) => [atom.atomId, atom]),
  );
  const requiredAtomPersistence = semanticPreparation.requiredAtomBindings.map(
    (binding) => {
      const atom = atomById.get(binding.atomId);
      if (!atom) return unavailable();
      const sourceAliases = atom.sourceIds.map((sourceId) => {
        const source = sources.find(
          (candidate) => candidate.sourceId === sourceId,
        );
        if (!source) return unavailable();
        return source.sourceAlias;
      });
      return Object.freeze({
        ...binding,
        kind: atom.kind,
        atomOrder: atom.order,
        sourceAliases,
        sourceSetDigest: hashLivingMemoryContent(sourceAliases),
      });
    },
  );

  return Object.freeze({
    scope: Object.freeze({
      interventionId: scope.interventionId,
      relationshipId: scope.relationshipId,
      relationshipVersion: scope.relationshipVersion,
      caseId: scope.caseId,
      caseVersionAtTarget: scope.directMentionRoomVersion,
      roomId: scope.roomId,
      directMentionMessageId: scope.directMentionMessageId,
      directMentionMessageVersion: scope.directMentionMessageVersion,
      directMentionMessageSequence: scope.directMentionMessageSequence,
      directMentionContentHash: hashExactText(scope.directMentionContent),
      charterVersionId: scope.charterVersionId,
      charterVersion: scope.charterVersion,
    }),
    semanticPreparation,
    semanticRequestDigest: hashLivingMemoryContent(semanticPreparation.request),
    sourceSetDigest: hashLivingMemoryContent(
      semanticPreparation.sourceBindings,
    ),
    requiredAtomSetDigest: hashLivingMemoryContent({
      bindings: semanticPreparation.requiredAtomBindings,
      closures: requiredAtomPersistence.map((atom) => ({
        atomAlias: atom.atomAlias,
        sourceAliases: atom.sourceAliases,
      })),
    }),
    sources,
    requiredAtoms: requiredAtomPersistence,
  });
}

export const livingMemoryPublicResponseContractVersions = Object.freeze({
  run: livingMemoryPublicResponseRunContractVersion,
  semanticPlan: livingMemorySharedSemanticPlanContractVersion,
  publicRealizer: livingMemoryPublicRealizerContractVersion,
});
