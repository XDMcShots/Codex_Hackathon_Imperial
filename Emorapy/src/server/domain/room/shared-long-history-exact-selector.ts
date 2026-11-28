import { and, asc, eq, isNotNull, lte } from "drizzle-orm";
import { z } from "zod";

import {
  buildSharedExactLongHistoryAuthorityEnvelope,
  buildSharedExactLongHistorySelectorBackedCandidate,
  type SharedExactLongHistorySelectorBackedCandidate,
  type SharedExactLongHistorySourceInput,
} from "@/server/ai/contracts/model-input-vnext-shared-long-history-candidate";
import {
  canonicalDigest,
  sha256Utf8,
} from "@/server/ai/contracts/model-input-vnext-primitives";
import {
  sharedAiSourceTimeCompatibilityRevision,
  sharedAiSourceTimeSelectorRevision,
} from "@/server/config/shared-ai-source-time-environment";
import type { EmorapyDatabase } from "@/server/data/database";
import {
  roomMessageExactContextDependencies,
  roomMessages,
} from "@/server/data/schema";
import { readEligibleRoomMessageUsing } from "@/server/domain/room/shared-ai-source-time-authority";
import { readCurrentSharedLongHistoryCharterUsing } from "@/server/domain/room/shared-long-history-charter-service";
import { selectSharedLongHistoryExactEligibleSet } from "@/server/domain/room/shared-long-history-exact-selection-policy";
import { authorizeRoomUsing } from "@/server/domain/room/room-service";
import { ApplicationError } from "@/shared/contracts/application-error";

type SelectorTransaction = Parameters<
  Parameters<EmorapyDatabase["transaction"]>[0]
>[0];

type Options = Readonly<{
  database: EmorapyDatabase;
  fixtureNamespace: string;
  now?: () => Date;
}>;

const selectorInputSchema = z
  .object({
    operationId: z
      .string()
      .min(1)
      .max(256)
      .regex(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/),
    currentMessageId: z.string().uuid(),
    requiredMessageIds: z.array(z.string().uuid()).max(15).default([]),
  })
  .strict()
  .superRefine((input, context) => {
    if (
      new Set(input.requiredMessageIds).size !== input.requiredMessageIds.length
    ) {
      context.addIssue({
        code: "custom",
        path: ["requiredMessageIds"],
        message: "Required Shared exact message IDs must be unique.",
      });
    }
    if (input.requiredMessageIds.includes(input.currentMessageId)) {
      context.addIssue({
        code: "custom",
        path: ["requiredMessageIds"],
        message: "The current Shared message is already mandatory.",
      });
    }
  });

type SelectorInput = z.infer<typeof selectorInputSchema>;

type MessageRow = Readonly<{
  messageId: string;
  messageVersion: number;
  messageSequence: number;
  roomVersion: number;
  authorType: "human" | "shared_facilitator";
  authorUserId: string | null;
  exactText: string;
  facilitatorRequested: boolean;
  charterVersionAtCreation: number | null;
  creationSharedAiUseClass:
    "ordinary_allowed" | "ordinary_prohibited" | "legacy_unknown" | null;
  sourceAuthorFutureUseVersion: number | null;
  sourceAuthorFutureUseState:
    | "eligible"
    | "withdrawn"
    | "deleted_or_ineligible"
    | "legacy_unknown"
    | null;
  retrospectiveGrantId: string | null;
  retrospectiveGrantVersion: number | null;
  futureSharedAiUseStatus: "eligible" | "prohibited" | "legacy_unknown" | null;
  sourceTimeCompatibilityRevision: number | null;
}>;

type DependencyEdge = typeof roomMessageExactContextDependencies.$inferSelect;

function deny(currentState: string): never {
  throw new ApplicationError("consent_required", { currentState });
}

function messageSourceId(messageId: string, version: number) {
  return `message:${messageId}:v${version}`;
}

function messageIdFromSourceId(sourceId: string) {
  const match = /^message:([0-9a-f-]{36}):v([1-9][0-9]*)$/i.exec(sourceId);
  return match?.[1] ?? null;
}

function isCoveredByCharter(
  sequence: number,
  charter: Readonly<{
    prospectiveStartSequence: number | null;
    retrospectiveGrant: Readonly<{
      fromSequence: number;
      throughSequence: number;
    }> | null;
  }>,
) {
  return (
    (charter.prospectiveStartSequence !== null &&
      sequence >= charter.prospectiveStartSequence) ||
    (charter.retrospectiveGrant !== null &&
      sequence >= charter.retrospectiveGrant.fromSequence &&
      sequence <= charter.retrospectiveGrant.throughSequence)
  );
}

function exactSourceSetDigest(
  messages: readonly MessageRow[],
  dependenciesByMessageId: ReadonlyMap<string, readonly DependencyEdge[]>,
) {
  return canonicalDigest(
    messages.map((message) => ({
      sourceId: messageSourceId(message.messageId, message.messageVersion),
      sourceVersion: message.messageVersion,
      messageSequence: message.messageSequence,
      contentHash: sha256Utf8(message.exactText),
      sourceAuthorFutureUseVersion: message.sourceAuthorFutureUseVersion,
      dependencyIdentities: (
        dependenciesByMessageId.get(message.messageId) ?? []
      ).map((edge) => ({
        messageId: edge.dependencyMessageId,
        version: edge.dependencyMessageVersion,
        sequence: edge.dependencyMessageSequence,
        kind: edge.dependencyKind,
      })),
    })),
  );
}

function assertEligibleSourceShape(message: MessageRow) {
  if (
    message.authorType !== "human" ||
    message.authorUserId === null ||
    message.charterVersionAtCreation === null ||
    (message.creationSharedAiUseClass !== "ordinary_allowed" &&
      message.creationSharedAiUseClass !== "ordinary_prohibited") ||
    message.sourceAuthorFutureUseVersion === null ||
    message.sourceAuthorFutureUseState !== "eligible" ||
    message.futureSharedAiUseStatus !== "eligible" ||
    message.sourceTimeCompatibilityRevision !==
      sharedAiSourceTimeCompatibilityRevision
  ) {
    deny("shared_exact_source_shape_invalid");
  }
}

function toCandidateSource(
  message: MessageRow,
  participantSlot: "participant_slot_1" | "participant_slot_2",
  requirement: "current_human" | "required_exact" | "optional_exact",
  dependencies: readonly DependencyEdge[],
): SharedExactLongHistorySourceInput {
  assertEligibleSourceShape(message);
  return {
    sourceId: messageSourceId(message.messageId, message.messageVersion),
    sourceVersion: message.messageVersion,
    participantSlot,
    requirement,
    messageSequence: message.messageSequence,
    text: message.exactText,
    sourceTime: {
      charterVersionAtCreation: message.charterVersionAtCreation!,
      creationSharedAiUseClass: message.creationSharedAiUseClass as
        "ordinary_allowed" | "ordinary_prohibited",
      sourceAuthorFutureUseVersion: message.sourceAuthorFutureUseVersion!,
      sourceAuthorFutureUseState: "eligible",
      futureSharedAiUseStatus: "eligible",
      retrospectiveGrantId: message.retrospectiveGrantId,
      retrospectiveGrantVersion: message.retrospectiveGrantVersion,
      sourceTimeCompatibilityRevision: sharedAiSourceTimeCompatibilityRevision,
    },
    dependencySourceIds: dependencies.map((edge) =>
      messageSourceId(edge.dependencyMessageId, edge.dependencyMessageVersion),
    ),
  };
}

function candidateBinding(
  candidate: SharedExactLongHistorySelectorBackedCandidate,
) {
  return canonicalDigest({
    currentSourceId: candidate.currentSourceId,
    authorityDigest: candidate.authority.authorityDigest,
    eligibleSourceSetDigest: candidate.authority.eligibleSourceSetDigest,
    selectedSourceSetDigest: candidate.selectionReceipt.selectedSourceSetDigest,
    selectionDigest: candidate.selectionReceipt.selectionDigest,
    sources: candidate.sources.map((source) => ({
      sourceId: source.sourceId,
      sourceVersion: source.sourceVersion,
      contentHash: source.contentHash,
      dependencyClosureDigest: source.dependencyClosure.closureDigest,
    })),
  });
}

async function selectCandidateUsing(
  transaction: EmorapyDatabase | SelectorTransaction,
  options: Options,
  actorUserId: string,
  caseId: string,
  input: SelectorInput,
  currentTime: Date,
) {
  const room = await authorizeRoomUsing(
    transaction,
    options.fixtureNamespace,
    actorUserId,
    caseId,
  );
  const charter = await readCurrentSharedLongHistoryCharterUsing(transaction, {
    fixtureNamespace: options.fixtureNamespace,
    actorUserId,
    caseId,
    now: currentTime,
  });
  if (
    !charter ||
    charter.authorityState !== "effective" ||
    charter.status !== "effective" ||
    charter.purpose !== "shared_conversation" ||
    charter.taskId !== "AI-SHR-CONVERSE-001" ||
    charter.operationClass !== "direct_mention" ||
    charter.prospectiveStartSequence === null ||
    charter.effectiveAt === null
  ) {
    deny("shared_long_history_charter_not_effective");
  }

  if (
    charter.participants.some(
      (participant) =>
        participant.participantSlot !== "participant_slot_1" &&
        participant.participantSlot !== "participant_slot_2",
    )
  ) {
    deny("shared_long_history_participant_slot_invalid");
  }
  const participantSlots = new Map<
    string,
    "participant_slot_1" | "participant_slot_2"
  >(
    charter.participants.map((participant) => [
      participant.participantUserId,
      participant.participantSlot as
        "participant_slot_1" | "participant_slot_2",
    ]),
  );
  if (participantSlots.size !== 2 || !participantSlots.has(actorUserId)) {
    deny("shared_long_history_participant_set_invalid");
  }

  const rawRows = await transaction
    .select({
      messageId: roomMessages.id,
      messageVersion: roomMessages.version,
      messageSequence: roomMessages.messageSequence,
      roomVersion: roomMessages.roomVersion,
      authorType: roomMessages.authorType,
      authorUserId: roomMessages.authorUserId,
      exactText: roomMessages.displayContent,
      facilitatorRequested: roomMessages.facilitatorRequested,
      charterVersionAtCreation: roomMessages.charterVersionAtCreation,
      creationSharedAiUseClass: roomMessages.creationSharedAiUseClass,
      sourceAuthorFutureUseVersion: roomMessages.sourceAuthorFutureUseVersion,
      sourceAuthorFutureUseState: roomMessages.sourceAuthorFutureUseState,
      retrospectiveGrantId: roomMessages.retrospectiveGrantId,
      retrospectiveGrantVersion: roomMessages.retrospectiveGrantVersion,
      futureSharedAiUseStatus: roomMessages.futureSharedAiUseStatus,
      sourceTimeCompatibilityRevision:
        roomMessages.sourceTimeCompatibilityRevision,
    })
    .from(roomMessages)
    .where(
      and(
        eq(roomMessages.fixtureNamespace, options.fixtureNamespace),
        eq(roomMessages.caseId, caseId),
        eq(roomMessages.roomId, room.roomId),
        eq(roomMessages.authorType, "human"),
        isNotNull(roomMessages.messageSequence),
      ),
    )
    .orderBy(asc(roomMessages.messageSequence), asc(roomMessages.id));
  const currentRaw = rawRows.find(
    (message) => message.messageId === input.currentMessageId,
  );
  if (
    !currentRaw ||
    currentRaw.messageSequence === null ||
    currentRaw.authorUserId !== actorUserId ||
    !currentRaw.facilitatorRequested ||
    currentRaw.messageSequence < charter.prospectiveStartSequence
  ) {
    deny("shared_exact_current_trigger_invalid");
  }
  const currentSequence = currentRaw.messageSequence;
  const allMessages = rawRows
    .filter(
      (message): message is typeof message & { messageSequence: number } =>
        message.messageSequence !== null &&
        message.messageSequence <= currentSequence,
    )
    .map((message) => message as MessageRow);
  const allMessageById = new Map(
    allMessages.map((message) => [message.messageId, message]),
  );
  const participantUserIds = [...participantSlots.keys()].sort();
  const eligibleMessages: MessageRow[] = [];
  for (const message of allMessages) {
    if (!isCoveredByCharter(message.messageSequence, charter)) continue;
    const eligible = await readEligibleRoomMessageUsing(transaction, {
      fixtureNamespace: options.fixtureNamespace,
      caseId,
      roomId: room.roomId,
      messageId: message.messageId,
      purpose: "shared_conversation",
      participantUserIds,
      now: currentTime,
    });
    if (eligible?.authorType === "human") eligibleMessages.push(message);
  }
  const edges = await transaction
    .select()
    .from(roomMessageExactContextDependencies)
    .where(
      and(
        eq(
          roomMessageExactContextDependencies.fixtureNamespace,
          options.fixtureNamespace,
        ),
        eq(roomMessageExactContextDependencies.caseId, caseId),
        eq(roomMessageExactContextDependencies.roomId, room.roomId),
        lte(
          roomMessageExactContextDependencies.dependentMessageSequence,
          currentSequence,
        ),
      ),
    )
    .orderBy(
      asc(roomMessageExactContextDependencies.dependentMessageSequence),
      asc(roomMessageExactContextDependencies.dependentMessageId),
      asc(roomMessageExactContextDependencies.dependencyMessageSequence),
      asc(roomMessageExactContextDependencies.dependencyMessageId),
      asc(roomMessageExactContextDependencies.dependencyKind),
    );
  const dependenciesByMessageId = new Map<string, DependencyEdge[]>();
  for (const edge of edges) {
    const dependent = allMessageById.get(edge.dependentMessageId);
    const dependency = allMessageById.get(edge.dependencyMessageId);
    if (
      !dependent ||
      !dependency ||
      dependent.messageVersion !== edge.dependentMessageVersion ||
      dependent.messageSequence !== edge.dependentMessageSequence ||
      dependency.messageVersion !== edge.dependencyMessageVersion ||
      dependency.messageSequence !== edge.dependencyMessageSequence ||
      dependency.messageSequence >= dependent.messageSequence
    ) {
      deny("shared_exact_dependency_identity_stale");
    }
    const bucket = dependenciesByMessageId.get(edge.dependentMessageId) ?? [];
    bucket.push(edge);
    dependenciesByMessageId.set(edge.dependentMessageId, bucket);
  }

  const {
    closedEligibleMessages,
    selectedMessages,
    optionalSelectedIds,
    optionalItemQuotaPerSlot,
    optionalUtf16CodeUnitQuotaPerSlot,
    optionalEstimatedTokenQuotaPerSlot,
  } = selectSharedLongHistoryExactEligibleSet({
    eligibleMessages,
    dependenciesByMessageId,
    participantSlots,
    currentMessageId: input.currentMessageId,
    requiredMessageIds: input.requiredMessageIds,
    deny,
  });
  const eligibleSourceSetDigest = exactSourceSetDigest(
    closedEligibleMessages,
    dependenciesByMessageId,
  );
  const authority = buildSharedExactLongHistoryAuthorityEnvelope({
    caseScopeDigest: canonicalDigest({
      fixtureNamespace: options.fixtureNamespace,
      caseId,
      roomId: room.roomId,
      purpose: charter.purpose,
      taskId: charter.taskId,
    }),
    roomAuthorityVersion: room.roomVersion,
    participantSetVersion: charter.participantSetVersion,
    participantSetDigest: charter.participantSetDigest,
    participantSlotAssignmentDigest: canonicalDigest(
      charter.participants.map((participant) => ({
        participantSlot: participant.participantSlot,
        participantUserId: participant.participantUserId,
        participantVersion: participant.participantVersion,
      })),
    ),
    sourceTimeCompatibilityRevision: sharedAiSourceTimeCompatibilityRevision,
    sourceTimeSelectorRevision: sharedAiSourceTimeSelectorRevision,
    charterId: charter.id,
    charterVersion: charter.version,
    proposalHash: charter.proposalHash,
    bilateralDecisionDigest: canonicalDigest(
      charter.decisions.map((decision) => ({
        participantUserId: decision.participantUserId,
        decision: decision.decision,
        proposalHash: decision.proposalHash,
        createdAt: decision.createdAt,
      })),
    ),
    purpose: "shared_conversation",
    taskId: "AI-SHR-CONVERSE-001",
    prospectiveStartSequence: charter.prospectiveStartSequence,
    retrospectiveRange: charter.retrospectiveGrant
      ? {
          fromSequence: charter.retrospectiveGrant.fromSequence,
          throughSequence: charter.retrospectiveGrant.throughSequence,
        }
      : null,
    eligibleSourceSetDigest,
    eligibleSourceCount: closedEligibleMessages.length,
    capabilityRevision: charter.capabilityRevision,
    effectiveAt: charter.effectiveAt,
    expiresAt: charter.expiresAt,
    state: "effective",
  });
  return buildSharedExactLongHistorySelectorBackedCandidate({
    operationId: input.operationId,
    evaluatedAt: currentTime.toISOString(),
    currentSourceId: messageSourceId(
      currentRaw.messageId,
      currentRaw.messageVersion,
    ),
    authority,
    sources: selectedMessages.map((message) =>
      toCandidateSource(
        message,
        participantSlots.get(message.authorUserId!)!,
        message.messageId === input.currentMessageId
          ? "current_human"
          : optionalSelectedIds.has(message.messageId)
            ? "optional_exact"
            : "required_exact",
        dependenciesByMessageId.get(message.messageId) ?? [],
      ),
    ),
    selection: {
      eligibleSourceCount: closedEligibleMessages.length,
      omittedSourceCount:
        closedEligibleMessages.length - selectedMessages.length,
      optionalItemQuotaPerSlot,
      optionalUtf16CodeUnitQuotaPerSlot,
      optionalEstimatedTokenQuotaPerSlot,
    },
  });
}

export function createSharedLongHistoryExactSelector(options: Options) {
  const now = options.now ?? (() => new Date());

  async function selectWithin(
    database: EmorapyDatabase | SelectorTransaction,
    actorUserId: string,
    caseId: string,
    rawInput: z.input<typeof selectorInputSchema>,
    currentTime = now(),
  ) {
    const parsed = selectorInputSchema.safeParse(rawInput);
    if (!parsed.success) throw new ApplicationError("invalid_request");
    return selectCandidateUsing(
      database,
      options,
      actorUserId,
      caseId,
      parsed.data,
      currentTime,
    );
  }

  async function select(
    actorUserId: string,
    caseId: string,
    rawInput: z.input<typeof selectorInputSchema>,
  ) {
    const currentTime = now();
    return options.database.transaction(
      (transaction) =>
        selectWithin(transaction, actorUserId, caseId, rawInput, currentTime),
      { isolationLevel: "repeatable read", accessMode: "read only" },
    );
  }

  async function revalidateWithin(
    database: EmorapyDatabase | SelectorTransaction,
    actorUserId: string,
    caseId: string,
    candidate: SharedExactLongHistorySelectorBackedCandidate,
    currentTime = now(),
  ) {
    const currentMessageId = messageIdFromSourceId(candidate.currentSourceId);
    const requiredMessageIds = candidate.sources
      .filter((source) => source.requirement === "required_exact")
      .map((source) => messageIdFromSourceId(source.sourceId));
    if (
      currentMessageId === null ||
      requiredMessageIds.some((messageId) => messageId === null)
    ) {
      deny("shared_exact_candidate_identity_invalid");
    }
    const refreshed = await selectWithin(
      database,
      actorUserId,
      caseId,
      {
        operationId: candidate.operationId,
        currentMessageId,
        requiredMessageIds: requiredMessageIds as string[],
      },
      currentTime,
    );
    if (candidateBinding(refreshed) !== candidateBinding(candidate)) {
      deny("shared_exact_candidate_binding_drifted");
    }
    return refreshed;
  }

  async function revalidate(
    actorUserId: string,
    caseId: string,
    candidate: SharedExactLongHistorySelectorBackedCandidate,
  ) {
    const currentTime = now();
    return options.database.transaction(
      (transaction) =>
        revalidateWithin(
          transaction,
          actorUserId,
          caseId,
          candidate,
          currentTime,
        ),
      { isolationLevel: "repeatable read", accessMode: "read only" },
    );
  }

  return { select, revalidate, selectWithin, revalidateWithin };
}
