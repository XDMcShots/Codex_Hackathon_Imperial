import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";

import { and, inArray, sql } from "drizzle-orm";

import type {
  SourceRef,
  TurnIdentity,
} from "@/server/ai/conversation-runtime/contracts/turn";
import type { RelationshipAuthorityTransaction } from "@/server/domain/relationship/relationship-authority-lock";
import { observeLivingMemorySupportEnvelopeUsing } from "@/server/domain/living-memory/living-memory-support-envelope-publication-service";
import { observeSharedFixedPreferencesPolicyUsing } from "@/server/domain/room/shared-fixed-preferences-policy";
import {
  sharedRuntimePublicationProducerDigest,
  type SharedRuntimePublicationReceipt,
} from "@/server/domain/room/shared-runtime-publication-contract";
import {
  mapSharedRuntimePublicationRow,
  sharedRuntimePublicationNativeMetadataMatchesUsing,
} from "@/server/domain/room/shared-runtime-publication-read-model";
import type {
  SharedRuntimeGrantCandidate,
  SharedRuntimeSourceClassificationEntry,
  SharedRuntimeSourceNativeAssistantProof,
} from "@/server/domain/room/shared-runtime-source-mapping";
import { readStoredSharedCaseMemoryAuthorityUsing } from "@/server/domain/memory/shared-memory-compiler";
import { sharedRuntimeRequiresCaseMemory } from "@/server/domain/room/shared-runtime-revisions";
import {
  sharedRuntimeOperations,
  sharedRuntimePublications,
} from "@/server/data/schema/shared-runtime";

const metadataBatchSize = 250;
const postgresBigintMaximum = 9_223_372_036_854_775_807n;

type NativeOperationRow = Readonly<{
  operationId: string;
  fixtureNamespace: string;
  roomId: string;
  caseId: string;
  relationshipId: string;
  actorUserId: string;
  sourceMessageId: string;
  executionKind: string;
  participantUserIds: readonly string[];
  triggerSeq: bigint;
  triggerRevision: bigint;
  triggerEligibilityRevision: bigint;
  epoch: bigint;
  historyPolicyRevision: string;
  historyStartSequence: bigint;
  runtimeRevision: string;
  policyRevision: string;
  state: string;
  readThroughSeq: bigint | null;
  sharedCaseMemoryDependencies: (typeof sharedRuntimeOperations.$inferSelect)["sharedCaseMemoryDependencies"];
  relationshipSupportPolicyDigest: string | null;
}>;

export type SharedRuntimeAssistantProducerMetadata = Readonly<{
  intervention_id: string;
  fixture_namespace: string;
  case_id: string;
  initiator_type: string;
  actor_user_id: string | null;
  trigger_type: string;
  trigger_candidate_key: string | null;
  direct_mention_message_id: string | null;
  boundary_message_id: string | null;
  boundary_room_version: string | null;
  boundary_eligible_at: string | null;
  charter_version_id: string;
  charter_version: string;
  manifest_id: string | null;
  execution_kind: string;
  task_id: string | null;
  task_version: string | null;
  prompt_version: string | null;
  schema_version: string | null;
  source_time_compatibility_revision: string | null;
  source_time_selector_revision: string | null;
  source_time_source_set_digest: string | null;
  status: string;
  invalidated_at: string | null;
  invalidated_by_operation_id: string | null;
  display_message_id: string;
  output_is_null: boolean;
  returned_model: string | null;
  latency_ms: string | null;
}>;

export type SharedRuntimeNativeAssistantRecord = {
  candidate: SharedRuntimeGrantCandidate;
  interventionId: string;
  receipt: SharedRuntimePublicationReceipt;
  directDependencies: readonly SharedRuntimeSourceClassificationEntry[];
  knownInvalidated: boolean;
  eligibility: "eligible" | "excluded" | null;
  exclusionReason: string | null;
  relationshipSupportPolicyDigest?: string;
};

export type SharedRuntimeNativeAssistantReadResult =
  | Readonly<{
      status: "available";
      records: readonly SharedRuntimeNativeAssistantRecord[];
      legacyCandidates: readonly SharedRuntimeGrantCandidate[];
    }>
  | Readonly<{ status: "unavailable" }>;

function parsePositiveBigint(value: string): bigint | null {
  if (!/^[1-9][0-9]*$/.test(value)) return null;
  const parsed = BigInt(value);
  return parsed <= postgresBigintMaximum ? parsed : null;
}

async function readDatabaseClockUsing(
  transaction: RelationshipAuthorityTransaction,
): Promise<Date | null> {
  const result = await transaction.execute<{ now: string }>(sql`
    select clock_timestamp()::text as now
  `);
  const value = result.rows[0]?.now;
  const milliseconds = typeof value === "string" ? Date.parse(value) : NaN;
  return Number.isFinite(milliseconds) ? new Date(milliseconds) : null;
}

function sameSourceRef(first: SourceRef, second: SourceRef): boolean {
  return (
    first.threadId === second.threadId &&
    first.sourceId === second.sourceId &&
    first.revision === second.revision &&
    first.seq === second.seq &&
    first.author.kind === second.author.kind &&
    first.author.actorId === second.author.actorId
  );
}

function sameParticipants(
  actual: readonly string[],
  expected: readonly string[],
): boolean {
  return isDeepStrictEqual([...actual].sort(), [...expected].sort());
}

function validOperation(
  operation: NativeOperationRow,
  receipt: SharedRuntimePublicationReceipt,
  input: Readonly<{
    fixtureNamespace: string;
    caseId: string;
    roomId: string;
    relationshipId: string;
    epoch: bigint;
    historyPolicyRevision: string;
    historyStartSequence: bigint;
    readThroughSequence: bigint;
    participantUserIds: readonly string[];
  }>,
): boolean {
  return (
    operation.fixtureNamespace === input.fixtureNamespace &&
    operation.operationId === receipt.operationId &&
    operation.roomId === input.roomId &&
    operation.caseId === input.caseId &&
    operation.relationshipId === input.relationshipId &&
    operation.actorUserId === receipt.actorId &&
    operation.sourceMessageId === receipt.trigger.sourceId &&
    operation.executionKind === "conversation_runtime" &&
    sameParticipants(operation.participantUserIds, input.participantUserIds) &&
    sameParticipants(
      operation.participantUserIds,
      receipt.participantUserIds,
    ) &&
    operation.triggerSeq.toString() === receipt.trigger.seq &&
    operation.triggerRevision.toString() === receipt.trigger.revision &&
    operation.triggerEligibilityRevision.toString() ===
      receipt.trigger.eligibilityRevision &&
    operation.epoch === input.epoch &&
    receipt.epoch === input.epoch.toString() &&
    operation.historyPolicyRevision === input.historyPolicyRevision &&
    receipt.historyPolicyRevision === input.historyPolicyRevision &&
    operation.historyStartSequence === input.historyStartSequence &&
    receipt.historyStartSequence === input.historyStartSequence.toString() &&
    operation.runtimeRevision === receipt.runtimeRevision &&
    operation.policyRevision === receipt.policyRevision &&
    operation.state === "completed" &&
    operation.readThroughSeq !== null &&
    operation.readThroughSeq.toString() === receipt.readThroughSeq &&
    operation.readThroughSeq <= input.readThroughSequence &&
    parsePositiveBigint(receipt.readThroughSeq) !== null
  );
}

function validOutputMetadata(
  candidate: SharedRuntimeGrantCandidate,
  receipt: SharedRuntimePublicationReceipt,
  fixtureNamespace: string,
  caseId: string,
  roomId: string,
): boolean {
  const row = candidate.row;
  return (
    sameSourceRef(candidate.ref, receipt.output) &&
    candidate.ref.eligibilityRevision === receipt.outputEligibilityRevision &&
    row.id === receipt.outputMessageId &&
    row.fixture_namespace === fixtureNamespace &&
    row.case_id === caseId &&
    row.room_id === roomId &&
    row.author_type === "shared_facilitator" &&
    row.author_user_id === null &&
    row.message_type === "facilitator_intervention" &&
    row.facilitator_requested === false &&
    row.status === "saved" &&
    row.invalidated_at === null &&
    row.invalidated_by_operation_id === null &&
    row.version === receipt.outputRevision &&
    row.message_sequence === receipt.outputSequence &&
    row.source_author_future_use_version ===
      receipt.outputEligibilityRevision &&
    row.producing_model_compatibility_digest ===
      sharedRuntimePublicationProducerDigest(receipt)
  );
}

function isNativeProducerMetadata(
  producer: SharedRuntimeAssistantProducerMetadata,
  candidate: SharedRuntimeGrantCandidate,
  trigger: SharedRuntimeSourceClassificationEntry | undefined,
  operationId: string,
  fixtureNamespace: string,
  caseId: string,
  participants: readonly string[],
): boolean {
  const invalidated = producer.status === "invalidated";
  const charterVersion = parsePositiveBigint(producer.charter_version);
  return (
    producer.execution_kind === "conversation_runtime" &&
    producer.fixture_namespace === fixtureNamespace &&
    producer.case_id === caseId &&
    producer.intervention_id === operationId &&
    /^[0-9a-f-]{36}$/i.test(producer.intervention_id) &&
    /^[0-9a-f-]{36}$/i.test(producer.charter_version_id) &&
    charterVersion !== null &&
    candidate.row.charter_version_at_creation === producer.charter_version &&
    producer.display_message_id === candidate.ref.sourceId &&
    producer.initiator_type === "participant" &&
    producer.actor_user_id !== null &&
    participants.includes(producer.actor_user_id) &&
    producer.trigger_type === "direct_mention" &&
    producer.trigger_candidate_key === null &&
    producer.direct_mention_message_id !== null &&
    producer.boundary_message_id === null &&
    producer.boundary_room_version === null &&
    producer.boundary_eligible_at === null &&
    producer.manifest_id === null &&
    producer.task_id === null &&
    producer.task_version === null &&
    producer.prompt_version === null &&
    producer.schema_version === null &&
    producer.source_time_compatibility_revision === null &&
    producer.source_time_selector_revision === null &&
    producer.source_time_source_set_digest === null &&
    producer.output_is_null === false &&
    producer.returned_model === null &&
    producer.latency_ms === null &&
    producer.display_message_id === candidate.row.id &&
    trigger !== undefined &&
    trigger.publication === "human_committed" &&
    trigger.ref.sourceId === producer.direct_mention_message_id &&
    trigger.ref.author.kind === "human" &&
    trigger.ref.author.actorId === producer.actor_user_id &&
    trigger.row.facilitator_requested === true &&
    trigger.row.message_type === "human" &&
    trigger.row.room_id === candidate.row.room_id &&
    BigInt(trigger.ref.seq) < BigInt(candidate.ref.seq) &&
    ((producer.status === "displayed" &&
      producer.invalidated_at === null &&
      producer.invalidated_by_operation_id === null) ||
      (invalidated &&
        producer.invalidated_at !== null &&
        Number.isFinite(Date.parse(producer.invalidated_at)) &&
        producer.invalidated_by_operation_id !== null &&
        /^[0-9a-f-]{36}$/i.test(producer.invalidated_by_operation_id)))
  );
}

function readDependencies(
  receipt: SharedRuntimePublicationReceipt,
  entriesById: ReadonlyMap<string, SharedRuntimeSourceClassificationEntry>,
  input: Readonly<{
    fixtureNamespace: string;
    caseId: string;
    roomId: string;
    historyStartSequence: bigint;
    readThroughSequence: bigint;
    participantUserIds: readonly string[];
  }>,
): readonly SharedRuntimeSourceClassificationEntry[] | null {
  const outputSequence = parsePositiveBigint(receipt.outputSequence);
  const start = input.historyStartSequence;
  const through = parsePositiveBigint(receipt.readThroughSeq);
  const historyEnd = input.readThroughSequence;
  if (
    outputSequence === null ||
    through === null ||
    through > historyEnd ||
    through < start ||
    receipt.dependencies.length === 0 ||
    Object.keys(receipt.dependencyContentHashes).length !==
      receipt.dependencies.length
  ) {
    return null;
  }

  const dependencies: SharedRuntimeSourceClassificationEntry[] = [];
  const seenIds = new Set<string>();
  const seenSequences = new Set<string>();
  let previousSequence: bigint | null = null;
  for (const ref of receipt.dependencies) {
    const sequence = parsePositiveBigint(ref.seq);
    const entry = entriesById.get(ref.sourceId);
    const expectedHash = receipt.dependencyContentHashes[ref.sourceId];
    if (
      !entry ||
      sequence === null ||
      !sameSourceRef(entry.ref, ref) ||
      ref.threadId !== input.roomId ||
      entry.row.fixture_namespace !== input.fixtureNamespace ||
      entry.row.case_id !== input.caseId ||
      entry.row.room_id !== input.roomId ||
      sequence < start ||
      sequence > through ||
      sequence >= outputSequence ||
      (previousSequence !== null && sequence <= previousSequence) ||
      seenIds.has(ref.sourceId) ||
      seenSequences.has(ref.seq) ||
      !/^[a-f0-9]{64}$/.test(expectedHash ?? "") ||
      (ref.author.kind === "human" &&
        (ref.author.actorId === null ||
          !input.participantUserIds.includes(ref.author.actorId) ||
          entry.row.author_type !== "human" ||
          entry.row.author_user_id !== ref.author.actorId ||
          entry.row.message_type !== "human")) ||
      (ref.author.kind === "assistant" &&
        (ref.author.actorId !== null ||
          entry.row.author_type !== "shared_facilitator" ||
          entry.row.author_user_id !== null ||
          entry.row.message_type !== "facilitator_intervention"))
    ) {
      return null;
    }
    previousSequence = sequence;
    seenIds.add(ref.sourceId);
    seenSequences.add(ref.seq);
    dependencies.push(entry);
  }

  const trigger = receipt.trigger;
  const triggerEntry = entriesById.get(trigger.sourceId);
  if (
    !triggerEntry ||
    receipt.dependencies.filter((ref) => sameSourceRef(ref, trigger)).length !==
      1 ||
    triggerEntry.publication !== "human_committed" ||
    triggerEntry.ref.author.kind !== "human" ||
    triggerEntry.ref.author.actorId !== receipt.actorId ||
    triggerEntry.row.message_type !== "human" ||
    triggerEntry.row.facilitator_requested !== true
  ) {
    return null;
  }
  return dependencies;
}

/** Reads native publication metadata and leaves legacy producer candidates to the legacy verifier. */
export async function readSharedRuntimeNativeAssistantMetadataUsing(
  transaction: RelationshipAuthorityTransaction,
  input: Readonly<{
    fixtureNamespace: string;
    caseId: string;
    roomId: string;
    relationshipId: string;
    epoch: bigint;
    historyPolicyRevision: string;
    historyStartSequence: bigint;
    readThroughSequence: bigint;
    participantUserIds: readonly string[];
    turn: TurnIdentity;
    entries: readonly SharedRuntimeSourceClassificationEntry[];
    candidates: readonly SharedRuntimeGrantCandidate[];
    producers: readonly SharedRuntimeAssistantProducerMetadata[];
  }>,
): Promise<SharedRuntimeNativeAssistantReadResult> {
  try {
    const fixtureNamespace = input.fixtureNamespace;
    const caseId = input.caseId;
    const roomId = input.roomId;
    const relationshipId = input.relationshipId;
    const epoch = input.epoch;
    const historyPolicyRevision = input.historyPolicyRevision;
    const historyStartSequence = input.historyStartSequence;
    const readThroughSequence = input.readThroughSequence;
    const participantUserIds = [...input.participantUserIds].sort();
    const entries = [...input.entries];
    const candidates = [...input.candidates];
    const producers = [...input.producers];

    if (
      fixtureNamespace.trim().length === 0 ||
      caseId.trim().length === 0 ||
      roomId.trim().length === 0 ||
      relationshipId.trim().length === 0 ||
      input.turn.mode !== "shared" ||
      input.turn.threadId !== roomId ||
      epoch <= 0n ||
      historyStartSequence <= 0n ||
      historyStartSequence > readThroughSequence ||
      input.turn.readThroughSeq !== readThroughSequence.toString() ||
      participantUserIds.length !== 2 ||
      participantUserIds[0] === participantUserIds[1] ||
      new Set(candidates.map(({ ref }) => ref.sourceId)).size !==
        candidates.length
    ) {
      return { status: "unavailable" };
    }

    const entryById = new Map(
      entries.map((entry) => [entry.ref.sourceId, entry]),
    );
    const candidateById = new Map(
      candidates.map((candidate) => [candidate.ref.sourceId, candidate]),
    );
    const producerByDisplayId = new Map(
      producers.map((producer) => [producer.display_message_id, producer]),
    );
    if (
      candidateById.size !== candidates.length ||
      producerByDisplayId.size !== candidates.length ||
      producers.length !== candidates.length ||
      candidates.some((candidate) => {
        const entry = entryById.get(candidate.ref.sourceId);
        const producer = producerByDisplayId.get(candidate.ref.sourceId);
        return (
          !entry ||
          entry.eligibility !== "assistant_required" ||
          !sameSourceRef(entry.ref, candidate.ref) ||
          entry.row.id !== candidate.row.id ||
          !producer ||
          !["single_model", "conversation_runtime"].includes(
            producer.execution_kind,
          )
        );
      })
    ) {
      return { status: "unavailable" };
    }

    const publicationRows: (typeof sharedRuntimePublications.$inferSelect)[] =
      [];
    const nativeCandidateIds = producers
      .filter(({ execution_kind }) => execution_kind === "conversation_runtime")
      .map(({ display_message_id }) => display_message_id)
      .sort();
    const candidateIds = [...candidateById.keys()].sort();
    for (
      let offset = 0;
      offset < candidateIds.length;
      offset += metadataBatchSize
    ) {
      const batch = candidateIds.slice(offset, offset + metadataBatchSize);
      const rows = await transaction
        .select()
        .from(sharedRuntimePublications)
        .where(
          and(
            inArray(sharedRuntimePublications.outputMessageId, batch),
            inArray(sharedRuntimePublications.fixtureNamespace, [
              fixtureNamespace,
            ]),
            inArray(sharedRuntimePublications.caseId, [caseId]),
            inArray(sharedRuntimePublications.roomId, [roomId]),
          ),
        );
      publicationRows.push(...rows);
    }
    const receiptsByOutputId = new Map<
      string,
      SharedRuntimePublicationReceipt
    >();
    for (const row of publicationRows) {
      if (receiptsByOutputId.has(row.outputMessageId)) {
        return { status: "unavailable" };
      }
      if (
        producerByDisplayId.get(row.outputMessageId)?.execution_kind !==
        "conversation_runtime"
      ) {
        return { status: "unavailable" };
      }
      receiptsByOutputId.set(
        row.outputMessageId,
        mapSharedRuntimePublicationRow(row),
      );
    }
    const nativeReceipts = [...receiptsByOutputId.values()];
    if (
      nativeReceipts.length !== nativeCandidateIds.length ||
      nativeReceipts.some(
        (receipt) =>
          producerByDisplayId.get(receipt.outputMessageId)?.execution_kind !==
          "conversation_runtime",
      )
    ) {
      return { status: "unavailable" };
    }
    if (nativeReceipts.length === 0) {
      return {
        status: "available",
        records: [],
        legacyCandidates: candidates,
      };
    }
    const operationIds = [
      ...new Set(nativeReceipts.map(({ operationId }) => operationId)),
    ];
    const operationRows: NativeOperationRow[] = [];
    for (
      let offset = 0;
      offset < operationIds.length;
      offset += metadataBatchSize
    ) {
      const batch = operationIds.slice(offset, offset + metadataBatchSize);
      const rows = await transaction
        .select({
          operationId: sharedRuntimeOperations.operationId,
          fixtureNamespace: sharedRuntimeOperations.fixtureNamespace,
          roomId: sharedRuntimeOperations.roomId,
          caseId: sharedRuntimeOperations.caseId,
          relationshipId: sharedRuntimeOperations.relationshipId,
          actorUserId: sharedRuntimeOperations.actorUserId,
          sourceMessageId: sharedRuntimeOperations.sourceMessageId,
          executionKind: sharedRuntimeOperations.executionKind,
          participantUserIds: sharedRuntimeOperations.participantUserIds,
          triggerSeq: sharedRuntimeOperations.triggerSeq,
          triggerRevision: sharedRuntimeOperations.triggerRevision,
          triggerEligibilityRevision:
            sharedRuntimeOperations.triggerEligibilityRevision,
          epoch: sharedRuntimeOperations.epoch,
          historyPolicyRevision: sharedRuntimeOperations.historyPolicyRevision,
          historyStartSequence: sharedRuntimeOperations.historyStartSequence,
          runtimeRevision: sharedRuntimeOperations.runtimeRevision,
          policyRevision: sharedRuntimeOperations.policyRevision,
          state: sharedRuntimeOperations.state,
          readThroughSeq: sharedRuntimeOperations.readThroughSeq,
          sharedCaseMemoryDependencies:
            sharedRuntimeOperations.sharedCaseMemoryDependencies,
          relationshipSupportPolicyDigest:
            sharedRuntimeOperations.relationshipSupportPolicyDigest,
        })
        .from(sharedRuntimeOperations)
        .where(
          and(
            inArray(sharedRuntimeOperations.operationId, batch),
            inArray(sharedRuntimeOperations.fixtureNamespace, [
              fixtureNamespace,
            ]),
            inArray(sharedRuntimeOperations.caseId, [caseId]),
            inArray(sharedRuntimeOperations.roomId, [roomId]),
            inArray(sharedRuntimeOperations.relationshipId, [relationshipId]),
          ),
        );
      operationRows.push(...rows);
    }
    const operationsById = new Map<string, NativeOperationRow>();
    for (const row of operationRows) {
      if (operationsById.has(row.operationId)) {
        return { status: "unavailable" };
      }
      operationsById.set(row.operationId, row);
    }
    if (operationsById.size !== nativeReceipts.length) {
      return { status: "unavailable" };
    }

    const records: SharedRuntimeNativeAssistantRecord[] = [];
    let authorityReadAt: Date | null = null;
    let currentSupportPolicyDigests: ReadonlySet<string> | undefined;
    const caseMemoryAuthorityByInput = new Map<
      string,
      "current" | "changed" | "unavailable"
    >();
    if (
      nativeReceipts.length !== nativeCandidateIds.length ||
      nativeReceipts.some(
        (receipt) =>
          producerByDisplayId.get(receipt.outputMessageId)?.execution_kind !==
          "conversation_runtime",
      )
    ) {
      return { status: "unavailable" };
    }
    for (const receipt of nativeReceipts) {
      const candidate = candidateById.get(receipt.outputMessageId);
      const operation = operationsById.get(receipt.operationId);
      const producer = producerByDisplayId.get(receipt.outputMessageId);
      const triggerEntry = entryById.get(receipt.trigger.sourceId);
      if (
        !candidate ||
        !operation ||
        !producer ||
        receipt.fixtureNamespace !== fixtureNamespace ||
        receipt.caseId !== caseId ||
        receipt.roomId !== roomId ||
        receipt.relationshipId !== relationshipId ||
        receipt.participantUserIds[0] !== participantUserIds[0] ||
        receipt.participantUserIds[1] !== participantUserIds[1] ||
        !isNativeProducerMetadata(
          producer,
          candidate,
          triggerEntry,
          receipt.operationId,
          fixtureNamespace,
          caseId,
          participantUserIds,
        ) ||
        !validOperation(operation, receipt, {
          fixtureNamespace,
          caseId,
          roomId,
          relationshipId,
          epoch,
          historyPolicyRevision,
          historyStartSequence,
          readThroughSequence,
          participantUserIds,
        }) ||
        !validOutputMetadata(
          candidate,
          receipt,
          fixtureNamespace,
          caseId,
          roomId,
        )
      ) {
        return { status: "unavailable" };
      }
      const directDependencies = readDependencies(receipt, entryById, {
        fixtureNamespace,
        caseId,
        roomId,
        historyStartSequence,
        readThroughSequence,
        participantUserIds,
      });
      if (
        directDependencies === null ||
        !(await sharedRuntimePublicationNativeMetadataMatchesUsing(
          transaction,
          fixtureNamespace,
          receipt,
        ))
      ) {
        return { status: "unavailable" };
      }
      let eligibility: SharedRuntimeNativeAssistantRecord["eligibility"] = null;
      let exclusionReason: string | null = null;
      if (sharedRuntimeRequiresCaseMemory(operation.runtimeRevision)) {
        authorityReadAt ??= await readDatabaseClockUsing(transaction);
        if (!authorityReadAt) return { status: "unavailable" };
        const dependencyKey = JSON.stringify([
          fixtureNamespace,
          roomId,
          relationshipId,
          caseId,
          receipt.participantUserIds,
          operation.sharedCaseMemoryDependencies,
        ]);
        if (dependencyKey === undefined) return { status: "unavailable" };
        let memoryAuthority = caseMemoryAuthorityByInput.get(dependencyKey);
        if (memoryAuthority === undefined) {
          memoryAuthority = await readStoredSharedCaseMemoryAuthorityUsing(
            transaction,
            {
              fixtureNamespace,
              roomId,
              relationshipId,
              caseId,
              participantUserIds: receipt.participantUserIds,
              dependencies: operation.sharedCaseMemoryDependencies,
              currentTime: authorityReadAt,
            },
          );
          caseMemoryAuthorityByInput.set(dependencyKey, memoryAuthority);
        }
        if (memoryAuthority === "unavailable") {
          return { status: "unavailable" };
        }
        if (memoryAuthority === "changed") {
          eligibility = "excluded";
          exclusionReason = "case_memory_changed";
        }
      }
      const { relationshipSupportPolicyDigest } = operation;
      if (
        relationshipSupportPolicyDigest !== null &&
        producer.status !== "invalidated" &&
        eligibility !== "excluded"
      ) {
        if (currentSupportPolicyDigests === undefined) {
          authorityReadAt ??= await readDatabaseClockUsing(transaction);
          if (!authorityReadAt) return { status: "unavailable" };
          const [livingMemoryPolicy, fixedPreferencesPolicy] =
            await Promise.all([
              observeLivingMemorySupportEnvelopeUsing(transaction, {
                fixtureNamespace,
                relationshipId,
                currentTime: authorityReadAt,
              }),
              observeSharedFixedPreferencesPolicyUsing(transaction, {
                fixtureNamespace,
                relationshipId,
              }),
            ]);
          currentSupportPolicyDigests = new Set([
            ...(livingMemoryPolicy.kind === "available"
              ? [livingMemoryPolicy.decisionIdentity]
              : []),
            ...(fixedPreferencesPolicy.kind === "available"
              ? [fixedPreferencesPolicy.decisionIdentity]
              : []),
          ]);
        }
        if (!currentSupportPolicyDigests.has(relationshipSupportPolicyDigest)) {
          eligibility = "excluded";
          exclusionReason = "relationship_support_policy_changed";
        }
      }
      records.push({
        candidate,
        interventionId: producer.intervention_id,
        receipt,
        directDependencies,
        knownInvalidated: producer.status === "invalidated",
        eligibility,
        exclusionReason,
        ...(relationshipSupportPolicyDigest === null
          ? {}
          : { relationshipSupportPolicyDigest }),
      });
    }
    const nativeIds = new Set(
      records.map(({ candidate }) => candidate.ref.sourceId),
    );
    return {
      status: "available",
      records,
      legacyCandidates: candidates.filter(
        ({ ref }) => !nativeIds.has(ref.sourceId),
      ),
    };
  } catch {
    return { status: "unavailable" };
  }
}

export function createSharedRuntimeNativeAssistantProof(
  record: SharedRuntimeNativeAssistantRecord,
  eligibility: "eligible" | "excluded",
  dependencyProofs: readonly Readonly<{
    sourceId: string;
    sourceVersion: string;
    eligibility: "eligible" | "excluded";
    authorityDigest: string | null;
  }>[],
  exclusionReason: string | null,
): SharedRuntimeSourceNativeAssistantProof {
  const producingModelCompatibilityDigest =
    sharedRuntimePublicationProducerDigest(record.receipt);
  const authorityDigest = createHash("sha256")
    .update(
      JSON.stringify({
        contract: "shared_runtime_native_assistant_proof/1",
        sourceRef: record.candidate.ref,
        interventionId: record.interventionId,
        receipt: record.receipt,
        dependencyProofs,
        eligibility,
        exclusionReason,
        ...(record.relationshipSupportPolicyDigest === undefined
          ? {}
          : {
              relationshipSupportPolicyDigest:
                record.relationshipSupportPolicyDigest,
            }),
      }),
    )
    .digest("hex");
  return Object.freeze({
    executionKind: "conversation_runtime",
    sourceRef: record.candidate.ref,
    interventionId: record.interventionId,
    receipt: record.receipt,
    producingModelCompatibilityDigest,
    eligibility,
    authorityDigest,
  });
}
