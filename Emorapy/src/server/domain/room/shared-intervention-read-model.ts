import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";

import { and, asc, eq, inArray } from "drizzle-orm";

import {
  facilitatorInterventionOutputSchema,
  sharedConversationOutputSchema,
} from "@/server/ai/contracts/output/shared-task-outputs";
import type { EmorapyDatabase } from "@/server/data/database";
import {
  aiInterventions,
  decisionCoreManifestItems,
  roomCharterVersions,
  roomMessageExactContextDependencies,
  roomMessages,
  sharedRuntimePublications,
  sharedAiSourceTimeReceipts,
  users,
} from "@/server/data/schema";
import { readPublishedLivingMemoryRoomInterventionUsing } from "@/server/domain/living-memory/living-memory-public-response-room-read-model";
import {
  directMentionCharterRuleId,
  directMentionTriggerId,
  hasDirectEmorapyMention,
} from "@/server/domain/room/direct-mention-policy";
import {
  buildSelectedMessageGuideCandidate,
  detectGuideTriggerCandidate,
  guideCharterRuleId,
  selectedMessageGuideCharterRuleId,
} from "@/server/domain/room/guide-trigger-policy";
import { readCandidateSharedMemorySourcesUsing } from "@/server/domain/room/shared-relationship-context-source-read-model";
import {
  mapSharedRuntimePublicationRow,
  sharedRuntimePublicationNativeResultMatchesUsing,
} from "@/server/domain/room/shared-runtime-publication-read-model";
import {
  sharedRuntimePublicationProducerDigest,
  sharedRuntimeReplyEnvelopeSchema,
} from "@/server/domain/room/shared-runtime-publication-contract";
import { ApplicationError } from "@/shared/contracts/application-error";
import type {
  FacilitatorRoomMessageReadModel,
  SharedFrameReadModel,
} from "@/shared/contracts/room";

type InterventionReadDatabase =
  | EmorapyDatabase
  | Parameters<Parameters<EmorapyDatabase["transaction"]>[0]>[0];

function hash(value: string) {
  return createHash("sha256").update(value).digest("hex");
}

export async function readDisplayedInterventionUsing(
  database: InterventionReadDatabase,
  fixtureNamespace: string,
  caseId: string,
  displayMessageId: string,
  displayText: string,
  currentFrame: SharedFrameReadModel | null,
): Promise<FacilitatorRoomMessageReadModel["intervention"]> {
  const [intervention] = await database
    .select({
      id: aiInterventions.id,
      initiatorType: aiInterventions.initiatorType,
      actorUserId: aiInterventions.actorUserId,
      directMentionMessageId: aiInterventions.directMentionMessageId,
      triggerType: aiInterventions.triggerType,
      triggerCandidateKey: aiInterventions.triggerCandidateKey,
      boundaryMessageId: aiInterventions.boundaryMessageId,
      boundaryRoomVersion: aiInterventions.boundaryRoomVersion,
      boundaryEligibleAt: aiInterventions.boundaryEligibleAt,
      manifestId: aiInterventions.manifestId,
      output: aiInterventions.output,
      status: aiInterventions.status,
      executionKind: aiInterventions.executionKind,
      taskId: aiInterventions.taskId,
      promptVersion: aiInterventions.promptVersion,
      charterVersion: aiInterventions.charterVersion,
      charterRowVersion: roomCharterVersions.version,
      charterMode: roomCharterVersions.mode,
      charterTriggerSet: roomCharterVersions.triggerSet,
    })
    .from(aiInterventions)
    .innerJoin(
      roomCharterVersions,
      and(
        eq(roomCharterVersions.id, aiInterventions.charterVersionId),
        eq(roomCharterVersions.fixtureNamespace, fixtureNamespace),
      ),
    )
    .where(
      and(
        eq(aiInterventions.caseId, caseId),
        eq(aiInterventions.displayMessageId, displayMessageId),
        eq(aiInterventions.fixtureNamespace, fixtureNamespace),
      ),
    )
    .limit(1);
  if (
    !intervention ||
    intervention.status !== "displayed" ||
    intervention.charterRowVersion !== intervention.charterVersion ||
    intervention.charterMode === "listen"
  ) {
    throw new ApplicationError("internal_failure");
  }
  if (intervention.executionKind === "conversation_runtime") {
    if (
      intervention.taskId !== null ||
      intervention.manifestId !== null ||
      intervention.triggerType !== "direct_mention" ||
      intervention.initiatorType !== "participant" ||
      !intervention.actorUserId ||
      !intervention.directMentionMessageId ||
      (intervention.charterMode !== "mention" &&
        intervention.charterMode !== "guide")
    ) {
      throw new ApplicationError("internal_failure");
    }
    const [publicationRow] = await database
      .select()
      .from(sharedRuntimePublications)
      .where(
        and(
          eq(sharedRuntimePublications.fixtureNamespace, fixtureNamespace),
          eq(sharedRuntimePublications.caseId, caseId),
          eq(sharedRuntimePublications.operationId, intervention.id),
          eq(sharedRuntimePublications.outputMessageId, displayMessageId),
        ),
      )
      .limit(1);
    if (!publicationRow) throw new ApplicationError("internal_failure");

    let publication: ReturnType<typeof mapSharedRuntimePublicationRow>;
    try {
      publication = mapSharedRuntimePublicationRow(publicationRow);
    } catch {
      throw new ApplicationError("internal_failure");
    }
    if (
      publication.actorId !== intervention.actorUserId ||
      publication.trigger.sourceId !== intervention.directMentionMessageId ||
      publication.outputMessageId !== displayMessageId ||
      publication.outputContentHash !== hash(displayText)
    ) {
      throw new ApplicationError("internal_failure");
    }

    const [outputMessage] = await database
      .select({
        id: roomMessages.id,
        roomId: roomMessages.roomId,
        authorType: roomMessages.authorType,
        authorUserId: roomMessages.authorUserId,
        messageType: roomMessages.messageType,
        text: roomMessages.displayContent,
        status: roomMessages.status,
        version: roomMessages.version,
        sequence: roomMessages.messageSequence,
        eligibilityRevision: roomMessages.sourceAuthorFutureUseVersion,
        producingModelCompatibilityDigest:
          roomMessages.producingModelCompatibilityDigest,
      })
      .from(roomMessages)
      .where(
        and(
          eq(roomMessages.fixtureNamespace, fixtureNamespace),
          eq(roomMessages.caseId, caseId),
          eq(roomMessages.roomId, publication.roomId),
          eq(roomMessages.id, publication.outputMessageId),
        ),
      )
      .limit(1);
    if (
      !outputMessage ||
      outputMessage.id !== publication.outputMessageId ||
      outputMessage.roomId !== publication.roomId ||
      outputMessage.authorType !== "shared_facilitator" ||
      outputMessage.authorUserId !== null ||
      outputMessage.messageType !== "facilitator_intervention" ||
      outputMessage.status !== "saved" ||
      outputMessage.version.toString() !== publication.outputRevision ||
      outputMessage.sequence?.toString() !== publication.outputSequence ||
      outputMessage.eligibilityRevision?.toString() !==
        publication.outputEligibilityRevision ||
      outputMessage.producingModelCompatibilityDigest !==
        sharedRuntimePublicationProducerDigest(publication) ||
      outputMessage.text !== displayText ||
      hash(outputMessage.text) !== publication.outputContentHash
    ) {
      throw new ApplicationError("internal_failure");
    }

    const envelope = sharedRuntimeReplyEnvelopeSchema.safeParse(
      intervention.output,
    );
    if (
      !envelope.success ||
      envelope.data.receiptId !== publication.receiptId ||
      envelope.data.outcome.kind !== "reply" ||
      envelope.data.outcome.reply.operationId !== publication.operationId ||
      envelope.data.outcome.reply.snapshotId !== publication.snapshotId ||
      envelope.data.outcome.reply.replyToTriggerId !==
        publication.trigger.sourceId ||
      envelope.data.outcome.reply.text !== displayText
    ) {
      throw new ApplicationError("internal_failure");
    }
    if (
      !(await sharedRuntimePublicationNativeResultMatchesUsing(
        database,
        fixtureNamespace,
        publication,
        envelope.data.outcome,
      ))
    ) {
      throw new ApplicationError("internal_failure");
    }

    const declaredDependencies = new Map(
      publication.dependencies.map((reference) => [
        reference.sourceId,
        reference,
      ]),
    );
    const citedReferences = new Map<
      string,
      (typeof publication.dependencies)[number]
    >();
    for (const citation of envelope.data.outcome.reply.citedSourceRefs) {
      const dependency = declaredDependencies.get(citation.sourceId);
      if (!dependency || !isDeepStrictEqual(dependency, citation)) {
        throw new ApplicationError("internal_failure");
      }
      citedReferences.set(citation.sourceId, dependency);
    }
    const requestedSourceIds = new Set([
      publication.trigger.sourceId,
      ...citedReferences.keys(),
    ]);
    const selectedReferences = publication.dependencies.filter((reference) =>
      requestedSourceIds.has(reference.sourceId),
    );
    if (
      selectedReferences.length !== requestedSourceIds.size ||
      !selectedReferences.some(
        (reference) => reference.sourceId === publication.trigger.sourceId,
      )
    ) {
      throw new ApplicationError("internal_failure");
    }

    const sourceRows = [];
    for (let offset = 0; offset < selectedReferences.length; offset += 64) {
      const batch = selectedReferences.slice(offset, offset + 64);
      const rows = await database
        .select({
          id: roomMessages.id,
          roomId: roomMessages.roomId,
          authorType: roomMessages.authorType,
          authorUserId: roomMessages.authorUserId,
          messageType: roomMessages.messageType,
          text: roomMessages.displayContent,
          version: roomMessages.version,
          sequence: roomMessages.messageSequence,
          status: roomMessages.status,
          invalidatedAt: roomMessages.invalidatedAt,
          invalidatedByOperationId: roomMessages.invalidatedByOperationId,
          facilitatorRequested: roomMessages.facilitatorRequested,
          authorDisplayName: users.displayName,
        })
        .from(roomMessages)
        .leftJoin(
          users,
          and(
            eq(users.id, roomMessages.authorUserId),
            eq(users.fixtureNamespace, fixtureNamespace),
          ),
        )
        .where(
          and(
            inArray(
              roomMessages.id,
              batch.map((source) => source.sourceId),
            ),
            eq(roomMessages.fixtureNamespace, fixtureNamespace),
            eq(roomMessages.caseId, caseId),
            eq(roomMessages.roomId, publication.roomId),
          ),
        );
      sourceRows.push(...rows);
    }
    const sourceById = new Map(sourceRows.map((source) => [source.id, source]));
    const sources = selectedReferences.map((reference) => {
      const source = sourceById.get(reference.sourceId);
      if (
        !source ||
        source.roomId !== reference.threadId ||
        source.status !== "saved" ||
        source.invalidatedAt !== null ||
        source.invalidatedByOperationId !== null ||
        source.version.toString() !== reference.revision ||
        source.sequence?.toString() !== reference.seq ||
        hash(source.text) !== publication.dependencyContentHashes[source.id]
      ) {
        throw new ApplicationError("internal_failure");
      }
      if (reference.author.kind === "human") {
        if (
          source.authorType !== "human" ||
          source.messageType !== "human" ||
          !source.authorUserId ||
          source.authorUserId !== reference.author.actorId ||
          !source.authorDisplayName ||
          (source.id === publication.trigger.sourceId &&
            (!source.facilitatorRequested ||
              source.authorUserId !== publication.actorId))
        ) {
          throw new ApplicationError("internal_failure");
        }
        return {
          sourceId: `message:${source.id}:v${source.version}`,
          sourceVersion: source.version,
          sourceUserId: source.authorUserId,
          sourceDisplayName: source.authorDisplayName,
          authority: "shared_human_message" as const,
          label:
            source.id === publication.trigger.sourceId
              ? `Direct mention by ${source.authorDisplayName}`
              : `Room message by ${source.authorDisplayName}`,
          text: source.text,
          usedInResponse: citedReferences.has(source.id),
        };
      }
      if (
        source.authorType !== "shared_facilitator" ||
        source.authorUserId !== null ||
        source.messageType !== "facilitator_intervention" ||
        source.facilitatorRequested
      ) {
        throw new ApplicationError("internal_failure");
      }
      return {
        sourceId: `message:${source.id}:v${source.version}`,
        sourceVersion: source.version,
        sourceUserId: null,
        sourceDisplayName: "Shared Facilitator",
        authority: "shared_ai_message_context" as const,
        label: "Earlier Shared Facilitator reply",
        text: source.text,
        usedInResponse: citedReferences.has(source.id),
      };
    });

    const trigger = sourceById.get(publication.trigger.sourceId);
    if (!trigger?.authorDisplayName) {
      throw new ApplicationError("internal_failure");
    }
    return {
      id: intervention.id,
      triggerId: directMentionTriggerId,
      triggerLabel: "Direct mention",
      charterRuleId: directMentionCharterRuleId,
      charterVersion: intervention.charterVersion,
      charterMode: intervention.charterMode,
      timing: "direct_request",
      requestedByDisplayName: trigger.authorDisplayName,
      outputType: "conversation_reply",
      rationale: "A participant asked Emorapy to reply in this Room.",
      sources,
      contextBoundary:
        "Emorapy used the eligible history from this Room for this reply. It did not use either participant's private conversations.",
      uncertainties: [],
      proposedSummary: null,
      moduleOffer: null,
    };
  }
  if (intervention.manifestId === null) {
    throw new ApplicationError("internal_failure");
  }
  const [actor] = intervention.actorUserId
    ? await database
        .select({ displayName: users.displayName })
        .from(users)
        .where(
          and(
            eq(users.id, intervention.actorUserId),
            eq(users.fixtureNamespace, fixtureNamespace),
          ),
        )
        .limit(1)
    : [];
  if (intervention.actorUserId && !actor?.displayName) {
    throw new ApplicationError("internal_failure");
  }

  if (intervention.executionKind === "living_memory_two_stage") {
    if (
      intervention.taskId !== null ||
      intervention.triggerType !== "direct_mention" ||
      intervention.initiatorType !== "participant" ||
      !intervention.actorUserId ||
      !intervention.directMentionMessageId
    ) {
      throw new ApplicationError("internal_failure");
    }
    if (!actor?.displayName) throw new ApplicationError("internal_failure");
    return readPublishedLivingMemoryRoomInterventionUsing(database, {
      fixtureNamespace,
      caseId,
      interventionId: intervention.id,
      actorDisplayName: actor.displayName,
      directMentionMessageId: intervention.directMentionMessageId,
      interventionOutput: intervention.output,
      charterVersion: intervention.charterVersion,
      charterMode: intervention.charterMode,
      displayText,
    });
  }

  if (intervention.taskId === "AI-SHR-CONVERSE-001") {
    const parsedConversation = sharedConversationOutputSchema.safeParse(
      intervention.output,
    );
    if (
      !parsedConversation.success ||
      intervention.triggerType !== "direct_mention" ||
      intervention.initiatorType !== "participant" ||
      !intervention.actorUserId ||
      !intervention.directMentionMessageId
    ) {
      throw new ApplicationError("internal_failure");
    }
    const [selectionReceipt] = await database
      .select({ reasonCode: sharedAiSourceTimeReceipts.reasonCode })
      .from(sharedAiSourceTimeReceipts)
      .where(
        and(
          eq(sharedAiSourceTimeReceipts.operationId, intervention.id),
          eq(sharedAiSourceTimeReceipts.phase, "selection"),
          eq(sharedAiSourceTimeReceipts.fixtureNamespace, fixtureNamespace),
        ),
      )
      .limit(1);
    const usesSharedExactLongHistory =
      selectionReceipt?.reasonCode === "shared_exact_long_history_selected";
    const items = await database
      .select({
        sourceId: decisionCoreManifestItems.sourceId,
        sourceVersion: decisionCoreManifestItems.sourceVersion,
        sourceUserId: decisionCoreManifestItems.sourceUserId,
        roomMessageId: decisionCoreManifestItems.roomMessageId,
        authority: decisionCoreManifestItems.authority,
        contentHash: decisionCoreManifestItems.contentHash,
      })
      .from(decisionCoreManifestItems)
      .where(eq(decisionCoreManifestItems.manifestId, intervention.manifestId))
      .orderBy(asc(decisionCoreManifestItems.ordinal));
    const messageIds = items.map((item) => item.roomMessageId);
    if (
      messageIds.length < 1 ||
      messageIds.some((messageId) => messageId === null)
    ) {
      throw new ApplicationError("internal_failure");
    }
    const rows = await database
      .select({
        id: roomMessages.id,
        caseId: roomMessages.caseId,
        authorType: roomMessages.authorType,
        authorUserId: roomMessages.authorUserId,
        messageType: roomMessages.messageType,
        text: roomMessages.displayContent,
        version: roomMessages.version,
        invalidatedAt: roomMessages.invalidatedAt,
        facilitatorRequested: roomMessages.facilitatorRequested,
        authorDisplayName: users.displayName,
      })
      .from(roomMessages)
      .leftJoin(
        users,
        and(
          eq(users.id, roomMessages.authorUserId),
          eq(users.fixtureNamespace, fixtureNamespace),
        ),
      )
      .where(
        and(
          inArray(roomMessages.id, messageIds as string[]),
          eq(roomMessages.fixtureNamespace, fixtureNamespace),
        ),
      );
    const rowsById = new Map(rows.map((row) => [row.id, row]));
    const verified = items.map((item) => {
      const message = item.roomMessageId
        ? rowsById.get(item.roomMessageId)
        : null;
      const human = item.authority === "shared_human_message";
      if (
        !message ||
        message.caseId !== caseId ||
        message.invalidatedAt !== null ||
        message.version !== item.sourceVersion ||
        item.sourceId !== `message:${message.id}:v${message.version}` ||
        hash(message.text) !== item.contentHash ||
        (human
          ? message.authorType !== "human" ||
            message.messageType !== "human" ||
            !message.authorUserId ||
            !message.authorDisplayName ||
            item.sourceUserId !== message.authorUserId
          : item.authority !== "shared_ai_message_context" ||
            message.authorType !== "shared_facilitator" ||
            message.messageType !== "facilitator_intervention" ||
            message.authorUserId !== null ||
            item.sourceUserId !== null)
      ) {
        throw new ApplicationError("internal_failure");
      }
      return { item, message, human };
    });
    const mention = verified.find(
      ({ message }) => message.id === intervention.directMentionMessageId,
    );
    const output = parsedConversation.data;
    const candidateMemorySources =
      intervention.promptVersion === "p2"
        ? await readCandidateSharedMemorySourcesUsing(database, {
            fixtureNamespace,
            interventionId: intervention.id,
          })
        : [];
    const authorizedOutputSourceIds = new Set([
      ...verified.map(({ item }) => item.sourceId),
      ...candidateMemorySources.map((source) => source.sourceId),
    ]);
    if (
      !mention?.human ||
      !mention.message.facilitatorRequested ||
      !hasDirectEmorapyMention(mention.message.text) ||
      output.replyToSourceId !== mention.item.sourceId ||
      output.userVisibleText !== displayText ||
      output.sourceIds.some(
        (sourceId) => !authorizedOutputSourceIds.has(sourceId),
      )
    ) {
      throw new ApplicationError("internal_failure");
    }
    return {
      id: intervention.id,
      triggerId: directMentionTriggerId,
      triggerLabel: "Direct @Emorapy mention",
      charterRuleId: directMentionCharterRuleId,
      charterVersion: intervention.charterVersion,
      charterMode: intervention.charterMode,
      timing: "direct_request",
      outputType:
        output.responseKind === "reflection" ? "reflection" : "clarification",
      rationale: "A participant asked Emorapy to respond by writing @Emorapy.",
      sources: [
        ...verified
          .filter(({ human }) => human)
          .map(({ item, message }) => ({
            sourceId: item.sourceId,
            sourceVersion: item.sourceVersion,
            sourceUserId: item.sourceUserId!,
            sourceDisplayName: message.authorDisplayName!,
            authority: "shared_human_message" as const,
            label:
              message.id === intervention.directMentionMessageId
                ? `Direct mention by ${message.authorDisplayName}`
                : usesSharedExactLongHistory
                  ? `Selected exact message by ${message.authorDisplayName}`
                  : `Recent message by ${message.authorDisplayName}`,
            text: message.text,
            usedInResponse: output.sourceIds.includes(item.sourceId),
          })),
        ...candidateMemorySources.map((source) => ({
          ...source,
          usedInResponse: output.sourceIds.includes(source.sourceId),
        })),
      ],
      contextBoundary:
        intervention.promptVersion === "p2"
          ? "Only exact visible Room messages and selected governed Shared Memory were evidence. Bilaterally governed Relationship support could shape delivery but was not evidence and could not be quoted or cited."
          : usesSharedExactLongHistory
            ? "Emorapy could see only the Room messages both of you allowed it to use for this reply, never either person's private conversations. Its own earlier replies were not treated as evidence."
            : "Emorapy could see only this request and the Room's recent messages, never either person's private conversations. Its own earlier replies were not treated as evidence.",
      uncertainties: output.uncertainties,
      proposedSummary: null,
      moduleOffer: null,
      requestedByDisplayName: actor?.displayName ?? null,
    };
  }

  if (!currentFrame) throw new ApplicationError("internal_failure");

  const parsedOutput = facilitatorInterventionOutputSchema.safeParse(
    intervention.output,
  );
  if (!parsedOutput.success) throw new ApplicationError("internal_failure");
  const output = parsedOutput.data;
  const expectedTriggerId =
    intervention.triggerType === "direct_mention"
      ? directMentionTriggerId
      : intervention.triggerType;
  const isGuide = intervention.triggerType !== "direct_mention";
  const isSelectedMessageGuide =
    intervention.triggerType === "clarify_fact_perspective_boundary" &&
    intervention.initiatorType === "participant" &&
    intervention.actorUserId !== null &&
    intervention.boundaryEligibleAt === null;
  const isLegacyGuide =
    isGuide &&
    intervention.initiatorType === "server_policy" &&
    intervention.actorUserId === null &&
    intervention.directMentionMessageId === null &&
    intervention.boundaryEligibleAt !== null;
  const expectedCharterRuleId =
    intervention.triggerType === "direct_mention"
      ? directMentionCharterRuleId
      : isSelectedMessageGuide
        ? selectedMessageGuideCharterRuleId
        : guideCharterRuleId;
  if (
    output.intervention.triggerId !== expectedTriggerId ||
    output.intervention.charterRuleId !== expectedCharterRuleId ||
    output.intervention.userVisibleText !== displayText ||
    (intervention.triggerType === "offer_perspective_exchange"
      ? output.moduleOffer?.moduleId !== "perspective_exchange"
      : output.moduleOffer !== undefined) ||
    (isGuide && !isLegacyGuide && !isSelectedMessageGuide) ||
    (isGuide &&
      (intervention.charterMode !== "guide" ||
        !intervention.charterTriggerSet.includes(intervention.triggerType))) ||
    (!isGuide &&
      (intervention.initiatorType !== "participant" ||
        !intervention.actorUserId ||
        intervention.directMentionMessageId === null))
  ) {
    throw new ApplicationError("internal_failure");
  }

  const items = await database
    .select({
      subjectType: decisionCoreManifestItems.subjectType,
      sourceId: decisionCoreManifestItems.sourceId,
      sourceVersion: decisionCoreManifestItems.sourceVersion,
      sourceUserId: decisionCoreManifestItems.sourceUserId,
      claimId: decisionCoreManifestItems.claimId,
      claimVersion: decisionCoreManifestItems.claimVersion,
      roomMessageId: decisionCoreManifestItems.roomMessageId,
      authority: decisionCoreManifestItems.authority,
      contentHash: decisionCoreManifestItems.contentHash,
    })
    .from(decisionCoreManifestItems)
    .where(eq(decisionCoreManifestItems.manifestId, intervention.manifestId))
    .orderBy(asc(decisionCoreManifestItems.ordinal));
  const claimItems = items.filter(
    (item) => item.subjectType === "shared_claim",
  );
  const messageItems = items.filter(
    (item) => item.subjectType === "room_message",
  );
  if (
    claimItems.length !== currentFrame.sources.length ||
    messageItems.length !== (isLegacyGuide ? 2 : 1)
  ) {
    throw new ApplicationError("internal_failure");
  }

  const frameSourcesById = new Map(
    currentFrame.sources.map((source) => [source.sourceId, source]),
  );
  const claimSources = claimItems.map((item) => {
    const source = frameSourcesById.get(item.sourceId);
    if (
      !source ||
      item.claimId === null ||
      item.claimVersion === null ||
      item.sourceUserId === null ||
      item.roomMessageId !== null ||
      item.authority !== "shared_perspective" ||
      source.sourceVersion !== item.sourceVersion ||
      source.sourceUserId !== item.sourceUserId ||
      hash(source.text) !== item.contentHash
    ) {
      throw new ApplicationError("internal_failure");
    }
    return {
      sourceId: item.sourceId,
      sourceVersion: item.sourceVersion,
      sourceUserId: item.sourceUserId!,
      sourceDisplayName: source.sourceDisplayName,
      authority: "shared_perspective" as const,
      label: `${source.sourceDisplayName}'s source-approved perspective`,
      text: source.text,
    };
  });

  const messageIds = messageItems.map((item) => item.roomMessageId);
  if (messageIds.some((messageId) => messageId === null)) {
    throw new ApplicationError("internal_failure");
  }
  const messageRows = await database
    .select({
      id: roomMessages.id,
      caseId: roomMessages.caseId,
      authorType: roomMessages.authorType,
      authorUserId: roomMessages.authorUserId,
      messageType: roomMessages.messageType,
      text: roomMessages.displayContent,
      roomVersion: roomMessages.roomVersion,
      version: roomMessages.version,
      invalidatedAt: roomMessages.invalidatedAt,
      facilitatorRequested: roomMessages.facilitatorRequested,
      authorDisplayName: users.displayName,
    })
    .from(roomMessages)
    .leftJoin(
      users,
      and(
        eq(users.id, roomMessages.authorUserId),
        eq(users.fixtureNamespace, fixtureNamespace),
      ),
    )
    .where(
      and(
        inArray(roomMessages.id, messageIds as string[]),
        eq(roomMessages.fixtureNamespace, fixtureNamespace),
      ),
    );
  const messageRowsById = new Map(
    messageRows.map((message) => [message.id, message]),
  );
  const evidenceMessages = messageItems.map((item) => {
    const message = item.roomMessageId
      ? messageRowsById.get(item.roomMessageId)
      : null;
    if (
      !message ||
      message.caseId !== caseId ||
      message.authorType !== "human" ||
      !message.authorUserId ||
      !message.authorDisplayName ||
      message.messageType !== "human" ||
      message.invalidatedAt !== null ||
      item.claimId !== null ||
      item.claimVersion !== null ||
      item.sourceId !== `message:${message.id}:v${message.version}` ||
      item.sourceVersion !== message.version ||
      item.sourceUserId !== message.authorUserId ||
      item.sourceUserId === null ||
      item.authority !== "shared_human_message" ||
      hash(message.text) !== item.contentHash
    ) {
      throw new ApplicationError("internal_failure");
    }
    return { item, message };
  });

  if (isGuide) {
    const guideTriggerId =
      intervention.triggerType === "direct_mention"
        ? null
        : intervention.triggerType;
    const participantUserIds = [
      ...new Set(currentFrame.sources.map((source) => source.sourceUserId)),
    ];
    if (!guideTriggerId) throw new ApplicationError("internal_failure");
    const candidateMessages = evidenceMessages.map(({ message }) => ({
      id: message.id,
      version: message.version,
      authorUserId: message.authorUserId!,
      text: message.text,
      roomVersion: message.roomVersion,
    }));
    const derived = isSelectedMessageGuide
      ? intervention.boundaryRoomVersion
        ? buildSelectedMessageGuideCandidate({
            participantUserIds,
            message: candidateMessages[0]!,
            boundaryRoomVersion: intervention.boundaryRoomVersion,
          })
        : null
      : detectGuideTriggerCandidate({
          approvedTriggerIds: [guideTriggerId],
          participantUserIds,
          messages: candidateMessages,
        });
    let visibleInvocationIsValid =
      !isSelectedMessageGuide || intervention.directMentionMessageId === null;
    if (
      isSelectedMessageGuide &&
      intervention.directMentionMessageId !== null &&
      intervention.boundaryMessageId !== null
    ) {
      const [visibleInvocation] = await database
        .select({
          authorUserId: roomMessages.authorUserId,
          facilitatorRequested: roomMessages.facilitatorRequested,
          text: roomMessages.displayContent,
          version: roomMessages.version,
          invalidatedAt: roomMessages.invalidatedAt,
        })
        .from(roomMessages)
        .where(
          and(
            eq(roomMessages.fixtureNamespace, fixtureNamespace),
            eq(roomMessages.caseId, caseId),
            eq(roomMessages.id, intervention.directMentionMessageId),
          ),
        )
        .limit(1);
      const [replyDependency] = await database
        .select({
          dependentMessageId:
            roomMessageExactContextDependencies.dependentMessageId,
        })
        .from(roomMessageExactContextDependencies)
        .where(
          and(
            eq(
              roomMessageExactContextDependencies.fixtureNamespace,
              fixtureNamespace,
            ),
            eq(roomMessageExactContextDependencies.caseId, caseId),
            eq(
              roomMessageExactContextDependencies.dependentMessageId,
              intervention.directMentionMessageId,
            ),
            eq(
              roomMessageExactContextDependencies.dependentMessageVersion,
              visibleInvocation?.version ?? 0,
            ),
            eq(
              roomMessageExactContextDependencies.dependencyMessageId,
              intervention.boundaryMessageId,
            ),
            eq(
              roomMessageExactContextDependencies.dependencyMessageVersion,
              evidenceMessages[0]?.message.version ?? 0,
            ),
            eq(roomMessageExactContextDependencies.dependencyKind, "reply"),
          ),
        )
        .limit(1);
      visibleInvocationIsValid = Boolean(
        visibleInvocation &&
        visibleInvocation.authorUserId === intervention.actorUserId &&
        visibleInvocation.facilitatorRequested &&
        visibleInvocation.invalidatedAt === null &&
        hasDirectEmorapyMention(visibleInvocation.text) &&
        replyDependency,
      );
    }
    if (
      !derived ||
      derived.candidateKey !== intervention.triggerCandidateKey ||
      derived.boundaryMessageId !== intervention.boundaryMessageId ||
      derived.boundaryRoomVersion !== intervention.boundaryRoomVersion ||
      !visibleInvocationIsValid ||
      (isSelectedMessageGuide &&
        (!actor?.displayName ||
          !participantUserIds.includes(intervention.actorUserId!) ||
          evidenceMessages[0]?.message.facilitatorRequested))
    ) {
      throw new ApplicationError("internal_failure");
    }
  } else if (
    evidenceMessages[0]?.message.id !== intervention.directMentionMessageId ||
    !hasDirectEmorapyMention(evidenceMessages[0]?.message.text ?? "") ||
    intervention.triggerCandidateKey !== null ||
    intervention.boundaryMessageId !== null ||
    intervention.boundaryRoomVersion !== null
  ) {
    throw new ApplicationError("internal_failure");
  }

  const messageSources = evidenceMessages.map(({ item, message }) => ({
    sourceId: item.sourceId,
    sourceVersion: item.sourceVersion,
    sourceUserId: item.sourceUserId!,
    sourceDisplayName: message.authorDisplayName!,
    authority: "shared_human_message" as const,
    label: isSelectedMessageGuide
      ? `Selected message by ${message.authorDisplayName}`
      : isGuide
        ? `Trigger evidence by ${message.authorDisplayName}`
        : `Direct mention by ${message.authorDisplayName}`,
    text: message.text,
  }));
  if (
    messageSources.some(
      (source) => !output.intervention.sourceIds.includes(source.sourceId),
    ) ||
    !claimSources.some((source) =>
      output.intervention.sourceIds.includes(source.sourceId),
    )
  ) {
    throw new ApplicationError("internal_failure");
  }
  const usedSourceIds = new Set([
    ...output.sourceIds,
    ...output.intervention.sourceIds,
    ...(output.proposedSummary?.sourceIds ?? []),
  ]);

  return {
    id: intervention.id,
    triggerId: expectedTriggerId,
    triggerLabel:
      intervention.triggerType === "direct_mention"
        ? "Direct @Emorapy mention"
        : isSelectedMessageGuide
          ? "Selected message: separate observation from interpretation"
          : intervention.triggerType === "clarify_fact_perspective_boundary"
            ? "Repeated perspective presented as shared fact"
            : "Both participants requested a structured perspective exchange",
    charterRuleId: expectedCharterRuleId,
    charterVersion: intervention.charterVersion,
    charterMode: intervention.charterMode,
    timing: isSelectedMessageGuide
      ? "participant_request"
      : isGuide
        ? "conversational_boundary"
        : "direct_request",
    outputType: output.intervention.outputType,
    rationale: output.rationale,
    sources: [...claimSources, ...messageSources].map((source) => ({
      ...source,
      usedInResponse: usedSourceIds.has(source.sourceId),
    })),
    contextBoundary: isSelectedMessageGuide
      ? "Emorapy could see only the selected message and perspectives each person chose to share, never either person's private conversations."
      : isGuide
        ? "Emorapy could see only the messages that prompted it and perspectives each person chose to share, never either person's private conversations."
        : "Emorapy could see only this request and perspectives each person chose to share, never either person's private conversations.",
    uncertainties: output.uncertainties,
    proposedSummary: output.proposedSummary ?? null,
    moduleOffer: output.moduleOffer ?? null,
    requestedByDisplayName: actor?.displayName ?? null,
  };
}
