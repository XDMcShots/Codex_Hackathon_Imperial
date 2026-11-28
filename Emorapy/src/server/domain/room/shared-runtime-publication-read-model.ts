import { and, eq, inArray, sql } from "drizzle-orm";
import {
  captureSharedRuntimePublicationReceipt,
  type SharedRuntimePublicationReceipt,
} from "@/server/domain/room/shared-runtime-publication-contract";
import { conversationRuntimeAttemptAdmissionEventSchema } from "@/server/ai/conversation-runtime/contracts/attempt-admission";
import { conversationRuntimeAttemptResultEventSchema } from "@/server/ai/conversation-runtime/contracts/attempt-result";
import type { ConversationProviderOutcome } from "@/server/ai/conversation-runtime/contracts/outcome";
import { contentFreeCanonicalDigest } from "@/server/ai/provider-control/provider-execution-profile";
import type { EmorapyDatabase } from "@/server/data/database";
import { providerExposureAttempts } from "@/server/data/schema/provider-operation";
import {
  providerRuntimeAttemptEvents,
  providerRuntimePublicationBindings,
} from "@/server/data/schema/provider-runtime";
import { sharedRuntimePublications } from "@/server/data/schema/shared-runtime";

type SharedRuntimePublicationRow =
  typeof sharedRuntimePublications.$inferSelect;
type PublicationReadDatabase =
  | EmorapyDatabase
  | Parameters<Parameters<EmorapyDatabase["transaction"]>[0]>[0];

export function mapSharedRuntimePublicationRow(
  row: SharedRuntimePublicationRow,
): SharedRuntimePublicationReceipt {
  if (
    !(row.createdAt instanceof Date) ||
    !Number.isFinite(row.createdAt.getTime())
  ) {
    throw new Error("Shared publication timestamp is invalid.");
  }

  return captureSharedRuntimePublicationReceipt({
    schemaVersion: "shared_runtime_publication/1",
    receiptId: row.receiptId,
    revision: "1",
    fixtureNamespace: row.fixtureNamespace,
    operationId: row.operationId,
    threadId: row.roomId,
    roomId: row.roomId,
    caseId: row.caseId,
    relationshipId: row.relationshipId,
    actorId: row.actorUserId,
    participantUserIds: row.participantUserIds,
    epoch: row.epoch.toString(),
    historyPolicyRevision: row.historyPolicyRevision,
    historyStartSequence: row.historyStartSequence.toString(),
    readThroughSeq: row.readThroughSeq.toString(),
    runtimeRevision: row.runtimeRevision,
    policyRevision: row.policyRevision,
    trigger: row.trigger,
    dependencies: row.dependencies,
    sourceManifestDigest: row.sourceManifestDigest,
    scopeDigest: row.scopeDigest,
    snapshotId: row.snapshotId,
    dependencyContentHashes: row.dependencyContentHashes,
    outputMessageId: row.outputMessageId,
    outputRevision: row.outputRevision.toString(),
    outputSequence: row.outputSequence.toString(),
    outputEligibilityRevision: row.outputEligibilityRevision.toString(),
    output: {
      threadId: row.roomId,
      sourceId: row.outputMessageId,
      revision: row.outputRevision.toString(),
      seq: row.outputSequence.toString(),
      author: { kind: "assistant", actorId: null },
      eligibilityRevision: row.outputEligibilityRevision.toString(),
    },
    outputContentHash: row.outputContentHash,
    graphId: row.graphId,
    nodeId: row.nodeId,
    attemptId: row.attemptId,
    admissionEventDigest: row.admissionEventDigest,
    resultEventDigest: row.resultEventDigest,
    resultDigest: row.resultDigest,
    dispatchAuthorityDigest: row.dispatchAuthorityDigest,
    runId: row.operationId,
    state: "published",
    createdAt: row.createdAt.toISOString(),
  });
}

/** Verifies the persisted native publication identity without reading reply text. */
export async function sharedRuntimePublicationNativeMetadataMatchesUsing(
  database: PublicationReadDatabase,
  fixtureNamespace: string,
  receipt: SharedRuntimePublicationReceipt,
): Promise<boolean> {
  try {
    const [attempt] = await database
      .select({
        attemptId: providerExposureAttempts.attemptId,
        graphId: providerExposureAttempts.graphId,
        nodeId: providerExposureAttempts.nodeId,
        providerOutcome: providerExposureAttempts.providerOutcome,
        validationOutcome: providerExposureAttempts.validationOutcome,
        validationOutcomeCode: providerExposureAttempts.validationOutcomeCode,
        publicationOutcome: providerExposureAttempts.publicationOutcome,
        failureClass: providerExposureAttempts.failureClass,
        providerTerminalAt: providerExposureAttempts.providerTerminalAt,
        validatedAt: providerExposureAttempts.validatedAt,
        publishedAt: providerExposureAttempts.publishedAt,
        actualInputTokens: providerExposureAttempts.actualInputTokens,
        actualOutputTokens: providerExposureAttempts.actualOutputTokens,
        actualNanoUsd: providerExposureAttempts.actualNanoUsd,
        bindingIdentityMatches: sql<boolean>`provider_runtime_publication_binding_identity_matches_v1(${fixtureNamespace}, ${providerExposureAttempts.attemptId})`,
      })
      .from(providerExposureAttempts)
      .where(
        and(
          eq(providerExposureAttempts.attemptId, receipt.attemptId),
          eq(providerExposureAttempts.graphId, receipt.graphId),
          eq(providerExposureAttempts.nodeId, receipt.nodeId),
        ),
      )
      .limit(1);
    if (
      !attempt ||
      attempt.bindingIdentityMatches !== true ||
      attempt.providerOutcome !== "runtime_known" ||
      attempt.validationOutcome !== "validated" ||
      attempt.validationOutcomeCode !== "runtime_contract_validated" ||
      attempt.publicationOutcome !== "published" ||
      attempt.failureClass !== null ||
      attempt.providerTerminalAt === null ||
      attempt.validatedAt === null ||
      attempt.publishedAt === null ||
      attempt.actualInputTokens !== null ||
      attempt.actualOutputTokens !== null ||
      attempt.actualNanoUsd !== null
    ) {
      return false;
    }
    const [binding] = await database
      .select({
        publicationKind: providerRuntimePublicationBindings.publicationKind,
        publicationReceiptId:
          providerRuntimePublicationBindings.publicationReceiptId,
        resultEventDigest: providerRuntimePublicationBindings.resultEventDigest,
        createdAt: providerRuntimePublicationBindings.createdAt,
      })
      .from(providerRuntimePublicationBindings)
      .where(
        and(
          eq(
            providerRuntimePublicationBindings.fixtureNamespace,
            fixtureNamespace,
          ),
          eq(providerRuntimePublicationBindings.attemptId, receipt.attemptId),
        ),
      )
      .limit(1);
    if (
      !binding ||
      binding.publicationKind !== "shared_reply" ||
      binding.publicationReceiptId !== receipt.receiptId ||
      binding.resultEventDigest !== receipt.resultEventDigest ||
      binding.createdAt.getTime() !== attempt.publishedAt.getTime()
    ) {
      return false;
    }

    const eventRows = await database
      .select({
        fixtureNamespace: providerRuntimeAttemptEvents.fixtureNamespace,
        attemptId: providerRuntimeAttemptEvents.attemptId,
        sequence: providerRuntimeAttemptEvents.sequence,
        kind: providerRuntimeAttemptEvents.kind,
        payload: providerRuntimeAttemptEvents.payload,
        eventDigest: providerRuntimeAttemptEvents.eventDigest,
      })
      .from(providerRuntimeAttemptEvents)
      .where(
        and(
          eq(providerRuntimeAttemptEvents.fixtureNamespace, fixtureNamespace),
          eq(providerRuntimeAttemptEvents.attemptId, receipt.attemptId),
          inArray(providerRuntimeAttemptEvents.sequence, [0, 1]),
        ),
      );
    const admissionRow = eventRows.find((event) => event.sequence === 0);
    const resultRow = eventRows.find((event) => event.sequence === 1);
    if (eventRows.length !== 2 || !admissionRow || !resultRow) return false;

    const admission =
      conversationRuntimeAttemptAdmissionEventSchema.safeParse(admissionRow);
    const result =
      conversationRuntimeAttemptResultEventSchema.safeParse(resultRow);
    if (!admission.success || !result.success) return false;

    const admissionPayload = admission.data.payload;
    const resultPayload = result.data.payload;
    return (
      admission.data.eventDigest === receipt.admissionEventDigest &&
      admissionPayload.operationId === receipt.operationId &&
      admissionPayload.graphId === receipt.graphId &&
      admissionPayload.nodeId === receipt.nodeId &&
      admissionPayload.attemptId === receipt.attemptId &&
      admissionPayload.snapshotId === receipt.snapshotId &&
      admissionPayload.authorityProof.operationId === receipt.operationId &&
      admissionPayload.authorityProof.authorityDigest ===
        receipt.dispatchAuthorityDigest &&
      result.data.eventDigest === receipt.resultEventDigest &&
      resultPayload.operationId === receipt.operationId &&
      resultPayload.graphId === receipt.graphId &&
      resultPayload.nodeId === receipt.nodeId &&
      resultPayload.attemptId === receipt.attemptId &&
      resultPayload.admissionEventDigest === receipt.admissionEventDigest &&
      resultPayload.source === "provider" &&
      resultPayload.outcomeKind === "reply" &&
      resultPayload.resultDigest === receipt.resultDigest
    );
  } catch {
    return false;
  }
}

/** Keeps the public replay check bound to the complete native outcome. */
export async function sharedRuntimePublicationNativeResultMatchesUsing(
  database: PublicationReadDatabase,
  fixtureNamespace: string,
  receipt: SharedRuntimePublicationReceipt,
  outcome: Extract<ConversationProviderOutcome, { kind: "reply" }>,
): Promise<boolean> {
  if (
    !(await sharedRuntimePublicationNativeMetadataMatchesUsing(
      database,
      fixtureNamespace,
      receipt,
    ))
  ) {
    return false;
  }
  try {
    return (
      contentFreeCanonicalDigest("emorapy.ecr_runtime_result.v1", outcome) ===
      receipt.resultDigest
    );
  } catch {
    return false;
  }
}
