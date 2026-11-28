import { createHash } from "node:crypto";

import { sql } from "drizzle-orm";

import {
  sharedAiSourceTimeCompatibilityRevision,
  sharedAiSourceTimeSelectorRevision,
} from "@/server/config/shared-ai-source-time-environment";
import type { RelationshipAuthorityTransaction } from "@/server/domain/relationship/relationship-authority-lock";
import {
  historicalAiCompatibilityDigest,
  sharedAiSourceTimeSourceSetDigest,
} from "@/server/domain/room/shared-ai-source-time-authority";
import type {
  SharedRuntimeSourceAssistantProof,
  SharedRuntimeSourceLegacyAssistantProof,
  SharedRuntimeSourceClassificationEntry,
  SharedRuntimeSourceGrantProof,
  SharedRuntimeGrantCandidate,
} from "@/server/domain/room/shared-runtime-source-mapping";
import {
  readSharedRuntimeClaimMetadataUsing,
  verifySharedRuntimeClaimProofContentUsing,
  type SharedRuntimeClaimCandidate,
  type SharedRuntimeClaimProof,
} from "@/server/domain/room/shared-runtime-claim-proof";
import {
  isSharedRuntimeAssistantPromptVersion,
  isSharedRuntimeAssistantSchemaVersion,
  isSharedRuntimeAssistantTaskVersion,
} from "@/server/domain/room/shared-runtime-source-mapping";
import type {
  SourceRef,
  TurnIdentity,
} from "@/server/ai/conversation-runtime/contracts/turn";
import {
  createSharedRuntimeNativeAssistantProof,
  readSharedRuntimeNativeAssistantMetadataUsing,
  type SharedRuntimeAssistantProducerMetadata,
  type SharedRuntimeNativeAssistantRecord,
} from "@/server/domain/room/shared-runtime-native-assistant-proof";

const postgresBigintMaximum = 9_223_372_036_854_775_807n;
const metadataBatchSize = 250;
const hashBatchSize = 250;

type AssistantCandidate = SharedRuntimeGrantCandidate;

type ProducerRow = SharedRuntimeAssistantProducerMetadata;

type ManifestRow = Readonly<{
  id: string;
  fixture_namespace: string;
  case_id: string;
  operation_id: string;
  task_id: string;
  room_version: string;
  charter_version_id: string;
  charter_version: string;
  charter_mode: string;
  manifest_hash: string;
  initiator_type: string;
  created_by_user_id: string | null;
}>;

type SealRow = Readonly<{
  manifest_id: string;
  sealed_item_count: string;
  sealed_at: string;
}>;

type ManifestItemRow = Readonly<{
  manifest_id: string;
  ordinal: number;
  subject_type: string;
  source_id: string;
  source_version: string;
  source_user_id: string | null;
  claim_id: string | null;
  claim_version: string | null;
  room_message_id: string | null;
  authority: string;
  content_hash: string;
}>;

type HashedDependencyRow = Readonly<{
  id: string;
  version: string;
  content_hash: string;
}>;

type ExactContextDependencyRow = Readonly<{
  dependent_message_id: string;
  dependent_message_version: string;
  dependent_message_sequence: string;
  dependency_message_id: string;
  dependency_message_version: string;
  dependency_message_sequence: string;
  dependency_kind: string;
}>;

type ProducerRecord = {
  candidate: AssistantCandidate;
  producer: ProducerRow;
  manifest: ManifestRow | null;
  items: readonly ManifestItemRow[];
  knownInvalidated: boolean;
  directDependencies: readonly SharedRuntimeSourceClassificationEntry[];
  claimCandidates: readonly SharedRuntimeClaimCandidate[];
  claimProofs: readonly SharedRuntimeClaimProof[];
  eligibility: "eligible" | "excluded" | "unavailable" | null;
  exclusionReason: string | null;
};

type OrderedAssistantRecord =
  | Readonly<{ kind: "legacy"; record: ProducerRecord }>
  | Readonly<{
      kind: "native";
      record: SharedRuntimeNativeAssistantRecord;
    }>;

function parsePositiveBigint(value: string | null): bigint | null {
  if (value === null || !/^[1-9][0-9]*$/.test(value)) return null;
  const parsed = BigInt(value);
  return parsed <= postgresBigintMaximum ? parsed : null;
}

function safePositiveNumber(value: string | null): number | null {
  const parsed = parsePositiveBigint(value);
  if (parsed === null) return null;
  const number = Number(parsed);
  return Number.isSafeInteger(number) && BigInt(number) === parsed
    ? number
    : null;
}

function isDigest(value: string | null): value is string {
  return value !== null && /^[a-f0-9]{64}$/.test(value);
}

function isUuid(value: string | null): value is string {
  return (
    value !== null &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      value,
    )
  );
}

function isCapturedTaskVersion(value: string | null): value is string {
  return value !== null && isSharedRuntimeAssistantTaskVersion(value);
}

function isCapturedPromptVersion(value: string | null): value is string {
  return value !== null && isSharedRuntimeAssistantPromptVersion(value);
}

function isCapturedSchemaVersion(value: string | null): value is string {
  return value !== null && isSharedRuntimeAssistantSchemaVersion(value);
}

function hashJson(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function inUuidList(values: readonly string[]) {
  return sql.join(
    values.map((value) => sql`${value}::uuid`),
    sql`, `,
  );
}

function batches<T>(
  values: readonly T[],
  size: number,
): readonly (readonly T[])[] {
  const result: T[][] = [];
  for (let offset = 0; offset < values.length; offset += size) {
    result.push(values.slice(offset, offset + size));
  }
  return result;
}

function sameRef(first: SourceRef, second: SourceRef) {
  return JSON.stringify(first) === JSON.stringify(second);
}

function sameNativeDependencyIdentity(first: SourceRef, second: SourceRef) {
  return (
    first.threadId === second.threadId &&
    first.sourceId === second.sourceId &&
    first.revision === second.revision &&
    first.seq === second.seq &&
    first.author.kind === second.author.kind &&
    first.author.actorId === second.author.actorId
  );
}

function dependencyEligibility(
  dependency: SharedRuntimeSourceClassificationEntry,
  eligibilityByMessageId: ReadonlyMap<
    string,
    "eligible" | "excluded" | "unavailable"
  >,
  grantProofById: ReadonlyMap<string, SharedRuntimeSourceGrantProof>,
): "eligible" | "excluded" | "unavailable" {
  if (
    dependency.eligibility === "eligible" ||
    dependency.eligibility === "excluded"
  ) {
    return dependency.eligibility;
  }
  if (dependency.eligibility === "grant_required") {
    const proof = grantProofById.get(dependency.ref.sourceId);
    if (
      !proof ||
      !sameRef(proof.sourceRef, dependency.ref) ||
      proof.grantId !== dependency.row.retrospective_grant_id ||
      proof.grantVersion !== dependency.row.retrospective_grant_version ||
      !isDigest(proof.authorityDigest)
    ) {
      return "unavailable";
    }
    return proof.eligibility;
  }
  return eligibilityByMessageId.get(dependency.ref.sourceId) ?? "unavailable";
}

function manifestItemMatchesSource(
  item: ManifestItemRow,
  source: SharedRuntimeSourceClassificationEntry,
  roomId: string,
  historyStartSequence: bigint,
  readThroughSequence: bigint,
  dependentSequence: bigint,
): boolean {
  const sourceVersion = parsePositiveBigint(item.source_version);
  const sourceSequence = parsePositiveBigint(source.ref.seq);
  const claimVersion = item.claim_version;
  return (
    item.subject_type === "room_message" &&
    item.source_id ===
      `message:${source.ref.sourceId}:v${item.source_version}` &&
    sourceVersion !== null &&
    source.ref.revision === sourceVersion.toString() &&
    item.room_message_id === source.ref.sourceId &&
    item.claim_id === null &&
    claimVersion === null &&
    source.row.room_id === roomId &&
    sourceSequence !== null &&
    sourceSequence >= historyStartSequence &&
    sourceSequence <= readThroughSequence &&
    sourceSequence < dependentSequence &&
    isDigest(item.content_hash) &&
    ((source.ref.author.kind === "human" &&
      item.source_user_id === source.ref.author.actorId &&
      item.authority === "shared_human_message") ||
      (source.ref.author.kind === "assistant" &&
        item.source_user_id === null &&
        item.authority === "shared_ai_message_context"))
  );
}

function proofForRecord(
  record: ProducerRecord,
  eligibility: "eligible" | "excluded",
  dependencyProofs: readonly Readonly<{
    sourceId: string;
    sourceVersion: string;
    eligibility: "eligible" | "excluded";
    authorityDigest: string;
  }>[],
): SharedRuntimeSourceLegacyAssistantProof | null {
  const producer = record.producer;
  const manifest = record.manifest;
  if (
    !manifest ||
    !producer.manifest_id ||
    !producer.task_version ||
    !producer.prompt_version ||
    !producer.schema_version ||
    !producer.source_time_compatibility_revision ||
    !producer.source_time_selector_revision ||
    !producer.source_time_source_set_digest ||
    !record.candidate.row.producing_model_compatibility_digest
  ) {
    return null;
  }
  const sourceTimeCompatibilityRevision =
    producer.source_time_compatibility_revision;
  const sourceTimeSelectorRevision = producer.source_time_selector_revision;
  const sourceTimeSourceSetDigest = producer.source_time_source_set_digest;
  const producingModelCompatibilityDigest =
    record.candidate.row.producing_model_compatibility_digest;
  const authorityDigest = hashJson({
    contract: "shared_runtime_assistant_proof/1",
    sourceRef: record.candidate.ref,
    eligibility,
    producer: {
      interventionId: producer.intervention_id,
      fixtureNamespace: producer.fixture_namespace,
      caseId: producer.case_id,
      initiatorType: producer.initiator_type,
      actorUserId: producer.actor_user_id,
      triggerType: producer.trigger_type,
      triggerCandidateKey: producer.trigger_candidate_key,
      directMentionMessageId: producer.direct_mention_message_id,
      boundaryMessageId: producer.boundary_message_id,
      boundaryRoomVersion: producer.boundary_room_version,
      boundaryEligibleAt: producer.boundary_eligible_at,
      charterVersionId: producer.charter_version_id,
      charterVersion: producer.charter_version,
      manifestId: producer.manifest_id,
      executionKind: producer.execution_kind,
      taskId: producer.task_id,
      taskVersion: producer.task_version,
      promptVersion: producer.prompt_version,
      schemaVersion: producer.schema_version,
      sourceTimeCompatibilityRevision,
      sourceTimeSelectorRevision,
      sourceTimeSourceSetDigest,
      producingModelCompatibilityDigest,
      status: producer.status,
      invalidatedAt: producer.invalidated_at,
      displayMessageId: producer.display_message_id,
    },
    manifest: {
      id: manifest.id,
      fixtureNamespace: manifest.fixture_namespace,
      caseId: manifest.case_id,
      operationId: manifest.operation_id,
      taskId: manifest.task_id,
      roomVersion: manifest.room_version,
      charterVersionId: manifest.charter_version_id,
      charterVersion: manifest.charter_version,
      charterMode: manifest.charter_mode,
      manifestHash: manifest.manifest_hash,
      initiatorType: manifest.initiator_type,
      createdByUserId: manifest.created_by_user_id,
    },
    dependencies: record.items.map((item, index) => ({
      ordinal: index,
      sourceId: item.source_id,
      sourceVersion: item.source_version,
      sourceUserId: item.source_user_id,
      roomMessageId: item.room_message_id,
      authority: item.authority,
      contentHash: item.content_hash,
      proof: dependencyProofs[index] ?? null,
    })),
    claimProofs: record.claimProofs,
    exclusionReason: record.exclusionReason,
  });
  return {
    sourceRef: record.candidate.ref,
    interventionId: producer.intervention_id,
    manifestId: manifest.id,
    initiatorType: producer.initiator_type,
    taskId: producer.task_id as "AI-SHR-CONVERSE-001" | "AI-SHR-INTERVENE-001",
    triggerType: producer.trigger_type as
      "direct_mention" | "clarify_fact_perspective_boundary",
    triggerCandidateKey: producer.trigger_candidate_key,
    invocationSourceId: producer.direct_mention_message_id ?? "",
    selectedSourceId:
      producer.task_id === "AI-SHR-INTERVENE-001"
        ? producer.boundary_message_id
        : null,
    boundaryRoomVersion:
      producer.task_id === "AI-SHR-INTERVENE-001"
        ? producer.boundary_room_version
        : null,
    boundaryEligibleAt: producer.boundary_eligible_at,
    claimProofs: record.claimProofs.map((proof) => ({
      sourceId: proof.sourceId,
      sourceVersion: proof.sourceVersion,
      sourceUserId: proof.sourceUserId,
      claimId: proof.claimId,
      claimVersion: proof.claimVersion,
      sourceCapsuleId: proof.sourceCapsuleId,
      sourceCapsuleVersion: proof.sourceCapsuleVersion,
      contentHash: proof.contentHash,
      eligibility: proof.eligibility,
      authorityDigest: proof.authorityDigest,
    })),
    taskVersion: producer.task_version,
    promptVersion: producer.prompt_version,
    schemaVersion: producer.schema_version,
    sourceTimeCompatibilityRevision,
    sourceTimeSelectorRevision,
    sourceTimeSourceSetDigest,
    producingModelCompatibilityDigest,
    eligibility,
    authorityDigest,
  };
}

/** Verifies old published Converse receipts and manifests under the caller's locked Room transaction. */
export async function readSharedRuntimeAssistantProofUsing(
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
    grantProofs: readonly SharedRuntimeSourceGrantProof[];
    candidates: readonly AssistantCandidate[];
  }>,
): Promise<
  | Readonly<{
      status: "available";
      proofs: readonly SharedRuntimeSourceAssistantProof[];
    }>
  | Readonly<{ status: "unavailable" }>
> {
  const fixtureNamespace = input.fixtureNamespace;
  const caseId = input.caseId;
  const roomId = input.roomId;
  const historyStartSequence = input.historyStartSequence;
  const readThroughSequence = input.readThroughSequence;
  const participantUserIds = [...input.participantUserIds].sort();
  const entries = [...input.entries];
  const candidates = [...input.candidates].sort((first, second) => {
    const a = BigInt(first.ref.seq);
    const b = BigInt(second.ref.seq);
    return a < b ? -1 : a > b ? 1 : 0;
  });
  if (
    fixtureNamespace.trim().length === 0 ||
    caseId.trim().length === 0 ||
    roomId.trim().length === 0 ||
    input.turn.threadId !== roomId ||
    input.turn.readThroughSeq !== readThroughSequence.toString() ||
    historyStartSequence <= 0n ||
    historyStartSequence > readThroughSequence ||
    participantUserIds.length !== 2 ||
    participantUserIds[0] === participantUserIds[1] ||
    candidates.length === 0 ||
    new Set(candidates.map(({ ref }) => ref.sourceId)).size !==
      candidates.length
  ) {
    return { status: "unavailable" };
  }
  const entryById = new Map(
    entries.map((entry) => [entry.ref.sourceId, entry]),
  );
  const grantProofById = new Map(
    input.grantProofs.map((proof) => [proof.sourceRef.sourceId, proof]),
  );
  if (grantProofById.size !== input.grantProofs.length) {
    return { status: "unavailable" };
  }
  for (const candidate of candidates) {
    const entry = entryById.get(candidate.ref.sourceId);
    if (
      !entry ||
      entry.eligibility !== "assistant_required" ||
      !sameRef(entry.ref, candidate.ref) ||
      entry.row.id !== candidate.row.id ||
      entry.row.producing_model_compatibility_digest === null ||
      candidate.ref.author.kind !== "assistant"
    ) {
      return { status: "unavailable" };
    }
  }

  const candidateIds = candidates.map(({ ref }) => ref.sourceId).sort();
  const producerRows: ProducerRow[] = [];
  for (const batch of batches(candidateIds, metadataBatchSize)) {
    const producerResult = await transaction.execute<ProducerRow>(sql`
      select intervention.id::text as intervention_id,
        intervention.fixture_namespace,
        intervention.case_id::text as case_id,
        intervention.initiator_type::text as initiator_type,
        intervention.actor_user_id::text as actor_user_id,
        intervention.trigger_type::text as trigger_type,
        intervention.trigger_candidate_key,
        intervention.direct_mention_message_id::text as direct_mention_message_id,
        intervention.boundary_message_id::text as boundary_message_id,
        intervention.boundary_room_version::text as boundary_room_version,
        intervention.boundary_eligible_at::text as boundary_eligible_at,
        intervention.charter_version_id::text as charter_version_id,
        intervention.charter_version::text as charter_version,
        intervention.manifest_id::text as manifest_id,
        intervention.execution_kind::text as execution_kind,
        intervention.task_id::text as task_id,
        intervention.task_version,
        intervention.prompt_version,
        intervention.schema_version,
        intervention.source_time_compatibility_revision::text as source_time_compatibility_revision,
        intervention.source_time_selector_revision,
        intervention.source_time_source_set_digest,
        intervention.status::text as status,
        intervention.invalidated_at::text as invalidated_at,
        intervention.invalidated_by_operation_id::text as invalidated_by_operation_id,
        intervention.display_message_id::text as display_message_id,
        (intervention.output is null) as output_is_null,
        intervention.returned_model,
        intervention.latency_ms::text as latency_ms
      from ai_interventions as intervention
      where intervention.fixture_namespace = ${fixtureNamespace}
        and intervention.case_id = ${caseId}::uuid
        and intervention.display_message_id in (${inUuidList(batch)})
      order by intervention.display_message_id
      for share of intervention
    `);
    producerRows.push(...producerResult.rows);
  }
  if (producerRows.length !== candidates.length) {
    return { status: "unavailable" };
  }
  const producersByDisplayId = new Map<string, ProducerRow>();
  for (const producer of producerRows) {
    if (producersByDisplayId.has(producer.display_message_id)) {
      return { status: "unavailable" };
    }
    producersByDisplayId.set(producer.display_message_id, producer);
  }

  const nativeAssistantRead =
    await readSharedRuntimeNativeAssistantMetadataUsing(transaction, {
      fixtureNamespace,
      caseId,
      roomId,
      relationshipId: input.relationshipId,
      epoch: input.epoch,
      historyPolicyRevision: input.historyPolicyRevision,
      historyStartSequence,
      readThroughSequence,
      participantUserIds,
      turn: input.turn,
      entries,
      candidates,
      producers: producerRows,
    });
  if (nativeAssistantRead.status !== "available") {
    return { status: "unavailable" };
  }
  const nativeRecords = [...nativeAssistantRead.records];
  const legacyCandidates = [...nativeAssistantRead.legacyCandidates].sort(
    (first, second) => {
      const left = BigInt(first.ref.seq);
      const right = BigInt(second.ref.seq);
      return left < right ? -1 : left > right ? 1 : 0;
    },
  );

  const guideInvocationIds = producerRows
    .filter(({ task_id }) => task_id === "AI-SHR-INTERVENE-001")
    .map(({ direct_mention_message_id }) => direct_mention_message_id)
    .filter((value): value is string => isUuid(value));
  const guideReplyDependencies = new Map<string, ExactContextDependencyRow[]>();
  for (const batch of batches(
    [...new Set(guideInvocationIds)].sort(),
    metadataBatchSize,
  )) {
    const result = await transaction.execute<ExactContextDependencyRow>(sql`
      select dependency.dependent_message_id::text as dependent_message_id,
        dependency.dependent_message_version::text as dependent_message_version,
        dependency.dependent_message_sequence::text as dependent_message_sequence,
        dependency.dependency_message_id::text as dependency_message_id,
        dependency.dependency_message_version::text as dependency_message_version,
        dependency.dependency_message_sequence::text as dependency_message_sequence,
        dependency.dependency_kind::text as dependency_kind
      from room_message_exact_context_dependencies as dependency
      where dependency.fixture_namespace = ${fixtureNamespace}
        and dependency.case_id = ${caseId}::uuid
        and dependency.room_id = ${roomId}::uuid
        and dependency.dependent_message_id in (${inUuidList(batch)})
      order by dependency.dependent_message_id,
        dependency.dependency_message_sequence
      for share of dependency
    `);
    for (const row of result.rows) {
      const rows = guideReplyDependencies.get(row.dependent_message_id) ?? [];
      rows.push(row);
      guideReplyDependencies.set(row.dependent_message_id, rows);
    }
  }

  const producerRecords: ProducerRecord[] = [];
  for (const candidate of legacyCandidates) {
    const sourceEntry = entryById.get(candidate.ref.sourceId);
    const producer = producersByDisplayId.get(candidate.ref.sourceId);
    if (!sourceEntry || !producer) return { status: "unavailable" };
    const knownInvalidated =
      producer.status === "invalidated" || producer.invalidated_at !== null;
    const isConverse =
      producer.task_id === "AI-SHR-CONVERSE-001" &&
      producer.trigger_type === "direct_mention" &&
      producer.boundary_message_id === null;
    const isGuide =
      producer.task_id === "AI-SHR-INTERVENE-001" &&
      producer.trigger_type === "clarify_fact_perspective_boundary" &&
      isUuid(producer.boundary_message_id);
    if (
      producer.fixture_namespace !== fixtureNamespace ||
      producer.case_id !== caseId ||
      producer.display_message_id !== candidate.ref.sourceId ||
      producer.execution_kind !== "single_model" ||
      producer.initiator_type !== "participant" ||
      (!isConverse && !isGuide) ||
      !isUuid(producer.intervention_id) ||
      !isUuid(producer.charter_version_id) ||
      !isUuid(producer.direct_mention_message_id) ||
      !participantUserIds.includes(producer.actor_user_id ?? "") ||
      !isCapturedTaskVersion(producer.task_version) ||
      !isCapturedPromptVersion(producer.prompt_version) ||
      !isCapturedSchemaVersion(producer.schema_version) ||
      producer.source_time_compatibility_revision !==
        String(sharedAiSourceTimeCompatibilityRevision) ||
      producer.source_time_selector_revision !==
        sharedAiSourceTimeSelectorRevision ||
      !isDigest(producer.source_time_source_set_digest) ||
      !isDigest(sourceEntry.row.producing_model_compatibility_digest) ||
      parsePositiveBigint(producer.charter_version) === null ||
      (producer.status !== "displayed" && !knownInvalidated)
    ) {
      return { status: "unavailable" };
    }
    const directMention = entryById.get(producer.direct_mention_message_id);
    if (
      !directMention ||
      directMention.publication !== "human_committed" ||
      directMention.ref.author.kind !== "human" ||
      directMention.ref.author.actorId !== producer.actor_user_id ||
      directMention.row.message_type !== "human" ||
      !directMention.row.facilitator_requested ||
      BigInt(directMention.ref.seq) >= BigInt(candidate.ref.seq)
    ) {
      return { status: "unavailable" };
    }
    if (
      isConverse &&
      (producer.trigger_candidate_key !== null ||
        producer.boundary_room_version !== null ||
        producer.boundary_eligible_at !== null)
    ) {
      return { status: "unavailable" };
    }
    if (producer.task_id === "AI-SHR-INTERVENE-001") {
      const selected = producer.boundary_message_id
        ? entryById.get(producer.boundary_message_id)
        : undefined;
      const selectedVersion = selected
        ? safePositiveNumber(selected.ref.revision)
        : null;
      const exactReplyRows =
        guideReplyDependencies.get(producer.direct_mention_message_id) ?? [];
      if (
        !selected ||
        selected.publication !== "human_committed" ||
        selected.ref.author.kind !== "human" ||
        selected.row.message_type !== "human" ||
        selected.row.room_id !== roomId ||
        BigInt(selected.ref.seq) >= BigInt(directMention.ref.seq) ||
        producer.trigger_candidate_key === null ||
        !isDigest(producer.trigger_candidate_key) ||
        selectedVersion === null ||
        producer.boundary_room_version === null ||
        parsePositiveBigint(producer.boundary_room_version) === null ||
        producer.boundary_eligible_at !== null ||
        producer.boundary_room_version !== directMention.row.room_version ||
        exactReplyRows.length !== 1
      ) {
        return { status: "unavailable" };
      }
      const expectedCandidateKey = createHash("sha256")
        .update(
          JSON.stringify({
            charterRuleId: "guide_selected_message_v1",
            triggerId: "clarify_fact_perspective_boundary",
            evidence: {
              id: selected.ref.sourceId,
              version: selectedVersion,
              authorUserId: selected.ref.author.actorId,
            },
          }),
        )
        .digest("hex");
      if (producer.trigger_candidate_key !== expectedCandidateKey) {
        return { status: "unavailable" };
      }
      const exactReply = exactReplyRows[0];
      if (
        !exactReply ||
        exactReply.dependency_kind !== "reply" ||
        exactReply.dependent_message_id !==
          producer.direct_mention_message_id ||
        exactReply.dependent_message_version !== directMention.ref.revision ||
        exactReply.dependent_message_sequence !== directMention.ref.seq ||
        exactReply.dependency_message_id !== selected.ref.sourceId ||
        exactReply.dependency_message_version !== selected.ref.revision ||
        exactReply.dependency_message_sequence !== selected.ref.seq
      ) {
        return { status: "unavailable" };
      }
    }
    producerRecords.push({
      candidate,
      producer,
      manifest: null,
      items: [],
      knownInvalidated,
      directDependencies: [],
      claimCandidates: [],
      claimProofs: [],
      eligibility: knownInvalidated ? "excluded" : null,
      exclusionReason: knownInvalidated ? "producer_invalidated" : null,
    });
  }

  const orderedRecordByMessageId = new Map<string, OrderedAssistantRecord>();
  for (const record of producerRecords) {
    const messageId = record.candidate.ref.sourceId;
    if (orderedRecordByMessageId.has(messageId)) {
      return { status: "unavailable" };
    }
    orderedRecordByMessageId.set(messageId, { kind: "legacy", record });
  }
  for (const record of nativeRecords) {
    const messageId = record.candidate.ref.sourceId;
    if (orderedRecordByMessageId.has(messageId)) {
      return { status: "unavailable" };
    }
    orderedRecordByMessageId.set(messageId, { kind: "native", record });
  }
  const orderedRecords: OrderedAssistantRecord[] = candidates.flatMap(
    ({ ref }) => {
      const record = orderedRecordByMessageId.get(ref.sourceId);
      return record ? [record] : [];
    },
  );
  if (orderedRecords.length !== candidates.length) {
    return { status: "unavailable" };
  }

  const manifestIds = producerRecords
    .map(({ producer }) => producer.manifest_id)
    .filter((value): value is string => isUuid(value));
  const presentManifestIds = new Set(manifestIds);
  if (
    manifestIds.length !== presentManifestIds.size ||
    producerRecords.some(
      ({ producer, knownInvalidated }) =>
        !isUuid(producer.manifest_id) && !knownInvalidated,
    )
  ) {
    return { status: "unavailable" };
  }

  const manifestsById = new Map<string, ManifestRow>();
  const sealsById = new Map<string, SealRow>();
  const itemsByManifest = new Map<string, ManifestItemRow[]>();
  if (manifestIds.length > 0) {
    const orderedManifestIds = [...presentManifestIds].sort();
    const manifestRows: ManifestRow[] = [];
    const sealRows: SealRow[] = [];
    const itemRows: ManifestItemRow[] = [];
    for (const batch of batches(orderedManifestIds, metadataBatchSize)) {
      const manifests = await transaction.execute<ManifestRow>(sql`
        select manifest.id::text as id,
          manifest.fixture_namespace,
          manifest.case_id::text as case_id,
          manifest.operation_id::text as operation_id,
          manifest.task_id::text as task_id,
          manifest.room_version::text as room_version,
          manifest.charter_version_id::text as charter_version_id,
          manifest.charter_version::text as charter_version,
          manifest.charter_mode::text as charter_mode,
          manifest.manifest_hash,
          manifest.initiator_type::text as initiator_type,
          manifest.created_by_user_id::text as created_by_user_id
        from decision_core_manifests as manifest
        where manifest.fixture_namespace = ${fixtureNamespace}
          and manifest.case_id = ${caseId}::uuid
          and manifest.id in (${inUuidList(batch)})
        order by manifest.id
        for share of manifest
      `);
      manifestRows.push(...manifests.rows);
      const seals = await transaction.execute<SealRow>(sql`
        select seal.manifest_id::text as manifest_id,
          seal.sealed_item_count::text as sealed_item_count,
          seal.sealed_at::text as sealed_at
        from decision_core_manifest_seals as seal
        where seal.manifest_id in (${inUuidList(batch)})
        order by seal.manifest_id
        for share of seal
      `);
      sealRows.push(...seals.rows);
      const manifestItems = await transaction.execute<ManifestItemRow>(sql`
        select item.manifest_id::text as manifest_id,
          item.ordinal,
          item.subject_type::text as subject_type,
          item.source_id,
          item.source_version::text as source_version,
          item.source_user_id::text as source_user_id,
          item.claim_id::text as claim_id,
          item.claim_version::text as claim_version,
          item.room_message_id::text as room_message_id,
          item.authority::text as authority,
          item.content_hash
        from decision_core_manifest_items as item
        where item.manifest_id in (${inUuidList(batch)})
        order by item.manifest_id, item.ordinal
        for share of item
      `);
      itemRows.push(...manifestItems.rows);
    }
    if (
      manifestRows.length !== presentManifestIds.size ||
      sealRows.length !== presentManifestIds.size
    ) {
      return { status: "unavailable" };
    }
    for (const manifest of manifestRows) {
      if (manifestsById.has(manifest.id)) return { status: "unavailable" };
      manifestsById.set(manifest.id, manifest);
    }
    for (const seal of sealRows) {
      if (sealsById.has(seal.manifest_id)) return { status: "unavailable" };
      sealsById.set(seal.manifest_id, seal);
    }
    for (const item of itemRows) {
      const grouped = itemsByManifest.get(item.manifest_id) ?? [];
      grouped.push(item);
      itemsByManifest.set(item.manifest_id, grouped);
    }
  }

  for (const record of producerRecords) {
    const producer = record.producer;
    const sourceEntry = entryById.get(record.candidate.ref.sourceId);
    const isGuide = producer.task_id === "AI-SHR-INTERVENE-001";
    if (!sourceEntry) return { status: "unavailable" };
    if (!producer.manifest_id) {
      if (!record.knownInvalidated) return { status: "unavailable" };
      continue;
    }
    const manifest = manifestsById.get(producer.manifest_id);
    const seal = sealsById.get(producer.manifest_id);
    const items = itemsByManifest.get(producer.manifest_id) ?? [];
    const claimItems = items.filter(
      ({ subject_type }) => subject_type === "shared_claim",
    );
    const roomItems = items.filter(
      ({ subject_type }) => subject_type === "room_message",
    );
    const invocation = producer.direct_mention_message_id
      ? entryById.get(producer.direct_mention_message_id)
      : undefined;
    const safeSealCount = safePositiveNumber(seal?.sealed_item_count ?? null);
    if (
      !manifest ||
      !seal ||
      safeSealCount === null ||
      safeSealCount !== items.length ||
      items.length === 0 ||
      manifest.fixture_namespace !== fixtureNamespace ||
      manifest.case_id !== caseId ||
      manifest.operation_id !== producer.intervention_id ||
      manifest.task_id !== producer.task_id ||
      manifest.charter_version_id !== producer.charter_version_id ||
      manifest.charter_version !== producer.charter_version ||
      sourceEntry.row.charter_version_at_creation !==
        producer.charter_version ||
      (isGuide
        ? manifest.charter_mode !== "guide"
        : !["mention", "guide"].includes(manifest.charter_mode)) ||
      manifest.initiator_type !== "participant" ||
      manifest.created_by_user_id !== producer.actor_user_id ||
      !isDigest(manifest.manifest_hash) ||
      parsePositiveBigint(manifest.room_version) === null ||
      items.some((item, index) => item.ordinal !== index) ||
      items.length !== claimItems.length + roomItems.length ||
      roomItems.length === 0 ||
      (isGuide
        ? claimItems.length < 2 ||
          !invocation ||
          producer.boundary_room_version !== manifest.room_version ||
          manifest.room_version !== invocation.row.room_version ||
          !roomItems.some(
            (item) => item.room_message_id === producer.boundary_message_id,
          )
        : claimItems.length !== 0)
    ) {
      return { status: "unavailable" };
    }
    const expectedCompatibilityDigest = historicalAiCompatibilityDigest({
      taskId: producer.task_id!,
      taskVersion: producer.task_version!,
      promptVersion: producer.prompt_version!,
      schemaVersion: producer.schema_version!,
      manifestHash: manifest.manifest_hash,
      compatibilityRevision: sharedAiSourceTimeCompatibilityRevision,
    });
    if (
      expectedCompatibilityDigest !==
      record.candidate.row.producing_model_compatibility_digest
    ) {
      return { status: "unavailable" };
    }

    const candidateSequence = BigInt(record.candidate.ref.seq);
    const dependencies: SharedRuntimeSourceClassificationEntry[] = [];
    const dependencyIds = new Set<string>();
    for (const item of roomItems) {
      if (
        item.room_message_id === null ||
        dependencyIds.has(item.room_message_id)
      ) {
        return { status: "unavailable" };
      }
      dependencyIds.add(item.room_message_id);
      const dependency = entryById.get(item.room_message_id);
      if (
        !dependency ||
        dependency.row.creation_shared_ai_use_class === "legacy_unknown" ||
        !manifestItemMatchesSource(
          item,
          dependency,
          roomId,
          historyStartSequence,
          readThroughSequence,
          candidateSequence,
        )
      ) {
        return { status: "unavailable" };
      }
      dependencies.push(dependency);
    }
    const claimCandidates: SharedRuntimeClaimCandidate[] = [];
    const claimKeys = new Set<string>();
    for (const [ordinal, item] of claimItems.entries()) {
      if (
        !isGuide ||
        item.room_message_id !== null ||
        item.claim_id === null ||
        item.claim_version === null ||
        item.source_user_id === null ||
        item.authority !== "shared_perspective" ||
        !isDigest(item.content_hash) ||
        parsePositiveBigint(item.source_version) === null ||
        parsePositiveBigint(item.claim_version) === null ||
        item.source_version !== item.claim_version ||
        item.source_id !== `claim:${item.claim_id}:v${item.claim_version}` ||
        !participantUserIds.includes(item.source_user_id) ||
        claimKeys.has(`${item.claim_id}:${item.claim_version}`)
      ) {
        return { status: "unavailable" };
      }
      claimKeys.add(`${item.claim_id}:${item.claim_version}`);
      claimCandidates.push({
        interventionId: producer.intervention_id,
        ordinal,
        sourceId: item.source_id,
        sourceVersion: item.source_version,
        sourceUserId: item.source_user_id,
        claimId: item.claim_id,
        claimVersion: item.claim_version,
        authority: item.authority,
        contentHash: item.content_hash,
      });
    }
    if (
      isGuide &&
      new Set(claimCandidates.map(({ sourceUserId }) => sourceUserId)).size !==
        participantUserIds.length
    ) {
      return { status: "unavailable" };
    }
    record.manifest = manifest;
    record.items = items;
    record.directDependencies = dependencies;
    record.claimCandidates = claimCandidates;
    if (!record.knownInvalidated) record.eligibility = "eligible";
  }

  const activeClaimCandidates = producerRecords
    .filter(({ knownInvalidated }) => !knownInvalidated)
    .flatMap(({ claimCandidates }) => claimCandidates);
  if (activeClaimCandidates.length > 0) {
    const claimMetadata = await readSharedRuntimeClaimMetadataUsing(
      transaction,
      {
        fixtureNamespace,
        caseId,
        participantUserIds,
        candidates: activeClaimCandidates,
      },
    );
    if (claimMetadata.status !== "available") {
      return { status: "unavailable" };
    }
    for (const record of producerRecords) {
      if (record.knownInvalidated || record.claimCandidates.length === 0) {
        continue;
      }
      record.claimProofs = claimMetadata.proofs.filter(
        ({ interventionId }) =>
          interventionId === record.producer.intervention_id,
      );
      if (record.claimProofs.length !== record.claimCandidates.length) {
        return { status: "unavailable" };
      }
    }
  }

  const eligibilityByMessageId = new Map<
    string,
    "eligible" | "excluded" | "unavailable"
  >();
  for (const orderedRecord of orderedRecords) {
    if (orderedRecord.kind === "native") {
      const record = orderedRecord.record;
      const messageId = record.candidate.ref.sourceId;
      if (record.knownInvalidated) {
        record.eligibility = "excluded";
        record.exclusionReason = "producer_invalidated";
        eligibilityByMessageId.set(messageId, "excluded");
        continue;
      }
      if (record.eligibility === "excluded") {
        eligibilityByMessageId.set(messageId, "excluded");
        continue;
      }
      let hasExcludedDependency = false;
      const capturedDependenciesById = new Map(
        record.receipt.dependencies.map((ref) => [ref.sourceId, ref]),
      );
      for (const dependency of record.directDependencies) {
        if (dependency.row.creation_shared_ai_use_class === "legacy_unknown") {
          return { status: "unavailable" };
        }
        const status = dependencyEligibility(
          dependency,
          eligibilityByMessageId,
          grantProofById,
        );
        if (status === "unavailable") return { status: "unavailable" };
        if (status === "excluded") {
          hasExcludedDependency = true;
          continue;
        }
        const capturedRef = capturedDependenciesById.get(
          dependency.ref.sourceId,
        );
        if (
          !capturedRef ||
          !sameNativeDependencyIdentity(dependency.ref, capturedRef) ||
          dependency.ref.revision !== capturedRef.revision ||
          dependency.ref.eligibilityRevision !== capturedRef.eligibilityRevision
        ) {
          return { status: "unavailable" };
        }
      }
      record.eligibility = hasExcludedDependency ? "excluded" : "eligible";
      record.exclusionReason = hasExcludedDependency
        ? "dependency_excluded"
        : null;
      eligibilityByMessageId.set(messageId, record.eligibility);
      continue;
    }

    const record = orderedRecord.record;
    const messageId = record.candidate.ref.sourceId;
    if (record.knownInvalidated) {
      record.eligibility = "excluded";
      eligibilityByMessageId.set(messageId, "excluded");
      continue;
    }
    if (!record.manifest) return { status: "unavailable" };
    let hasExcludedDependency = false;
    const sourceTimeMessages: {
      messageId: string;
      messageVersion: number;
      sourceAuthorFutureUseVersion: number | null;
    }[] = [];
    for (const dependency of record.directDependencies) {
      if (dependency.row.creation_shared_ai_use_class === "legacy_unknown") {
        return { status: "unavailable" };
      }
      const status = dependencyEligibility(
        dependency,
        eligibilityByMessageId,
        grantProofById,
      );
      if (status === "unavailable") return { status: "unavailable" };
      if (status === "excluded") {
        hasExcludedDependency = true;
        continue;
      }
      const messageVersion = safePositiveNumber(dependency.row.version);
      const sourceAuthorFutureUseVersion = safePositiveNumber(
        dependency.row.source_author_future_use_version,
      );
      if (messageVersion === null || sourceAuthorFutureUseVersion === null) {
        return { status: "unavailable" };
      }
      sourceTimeMessages.push({
        messageId: dependency.ref.sourceId,
        messageVersion,
        sourceAuthorFutureUseVersion,
      });
    }
    if (record.claimProofs.length !== record.claimCandidates.length) {
      return { status: "unavailable" };
    }
    if (
      record.claimProofs.some(({ eligibility }) => eligibility === "excluded")
    ) {
      hasExcludedDependency = true;
    }
    if (hasExcludedDependency) {
      record.eligibility = "excluded";
      record.exclusionReason = "dependency_excluded";
      eligibilityByMessageId.set(messageId, "excluded");
      continue;
    }
    if (
      sharedAiSourceTimeSourceSetDigest(sourceTimeMessages) !==
      record.producer.source_time_source_set_digest
    ) {
      return { status: "unavailable" };
    }
    record.eligibility = "eligible";
    eligibilityByMessageId.set(messageId, "eligible");
  }

  const hashPairs = new Map<
    string,
    Readonly<{ id: string; version: string }>
  >();
  for (const record of producerRecords) {
    if (record.eligibility !== "eligible") continue;
    for (const item of record.items.filter(
      ({ subject_type }) => subject_type === "room_message",
    )) {
      const key = `${item.room_message_id}:${item.source_version}`;
      hashPairs.set(key, {
        id: item.room_message_id!,
        version: item.source_version,
      });
    }
  }
  for (const record of nativeRecords) {
    if (record.eligibility !== "eligible") continue;
    const outputKey = `${record.receipt.outputMessageId}:${record.receipt.outputRevision}`;
    hashPairs.set(outputKey, {
      id: record.receipt.outputMessageId,
      version: record.receipt.outputRevision,
    });
    for (const dependency of record.receipt.dependencies) {
      const key = `${dependency.sourceId}:${dependency.revision}`;
      hashPairs.set(key, {
        id: dependency.sourceId,
        version: dependency.revision,
      });
    }
  }
  const hashRowsByKey = new Map<string, HashedDependencyRow>();
  const hashPairsArray = [...hashPairs.values()].sort(
    (first, second) =>
      first.id.localeCompare(second.id) ||
      first.version.localeCompare(second.version),
  );
  for (
    let offset = 0;
    offset < hashPairsArray.length;
    offset += hashBatchSize
  ) {
    const batch = hashPairsArray.slice(offset, offset + hashBatchSize);
    const pairSql = sql.join(
      batch.map(({ id, version }) => sql`(${id}::uuid, ${version}::bigint)`),
      sql`, `,
    );
    const hashed = await transaction.execute<HashedDependencyRow>(sql`
      select message.id::text as id,
        message.version::text as version,
        encode(sha256(convert_to(message.display_content, 'UTF8')), 'hex') as content_hash
      from room_messages as message
      where message.fixture_namespace = ${fixtureNamespace}
        and message.case_id = ${caseId}::uuid
        and message.room_id = ${roomId}::uuid
        and (message.id, message.version) in (${pairSql})
      order by message.id, message.version
      for share of message
    `);
    for (const row of hashed.rows) {
      const key = `${row.id}:${row.version}`;
      if (hashRowsByKey.has(key) || !isDigest(row.content_hash)) {
        return { status: "unavailable" };
      }
      hashRowsByKey.set(key, row);
    }
  }
  if (hashRowsByKey.size !== hashPairs.size) return { status: "unavailable" };

  for (const record of producerRecords) {
    if (record.eligibility !== "eligible") continue;
    for (const item of record.items.filter(
      ({ subject_type }) => subject_type === "room_message",
    )) {
      const hashed = hashRowsByKey.get(
        `${item.room_message_id}:${item.source_version}`,
      );
      if (!hashed || hashed.content_hash !== item.content_hash) {
        return { status: "unavailable" };
      }
    }
  }
  for (const record of nativeRecords) {
    if (record.eligibility !== "eligible") continue;
    const output = hashRowsByKey.get(
      `${record.receipt.outputMessageId}:${record.receipt.outputRevision}`,
    );
    if (!output || output.content_hash !== record.receipt.outputContentHash) {
      return { status: "unavailable" };
    }
    for (const dependency of record.receipt.dependencies) {
      const hashed = hashRowsByKey.get(
        `${dependency.sourceId}:${dependency.revision}`,
      );
      if (
        !hashed ||
        hashed.content_hash !==
          record.receipt.dependencyContentHashes[dependency.sourceId]
      ) {
        return { status: "unavailable" };
      }
    }
  }

  const eligibleClaimProofs = producerRecords
    .filter(({ eligibility }) => eligibility === "eligible")
    .flatMap(({ claimProofs }) => claimProofs);
  if (
    !(await verifySharedRuntimeClaimProofContentUsing(transaction, {
      fixtureNamespace,
      caseId,
      proofs: eligibleClaimProofs,
    }))
  ) {
    return { status: "unavailable" };
  }

  const proofByMessageId = new Map<string, SharedRuntimeSourceAssistantProof>();
  const proofs: SharedRuntimeSourceAssistantProof[] = [];
  for (const orderedRecord of orderedRecords) {
    if (orderedRecord.kind === "native") {
      const record = orderedRecord.record;
      if (
        record.eligibility !== "eligible" &&
        record.eligibility !== "excluded"
      ) {
        return { status: "unavailable" };
      }
      const dependencyProofs: {
        sourceId: string;
        sourceVersion: string;
        eligibility: "eligible" | "excluded";
        authorityDigest: string | null;
      }[] = [];
      for (const dependency of record.directDependencies) {
        if (dependency.row.creation_shared_ai_use_class === "legacy_unknown") {
          return { status: "unavailable" };
        }
        const eligibility = dependencyEligibility(
          dependency,
          eligibilityByMessageId,
          grantProofById,
        );
        if (eligibility === "unavailable") return { status: "unavailable" };
        let authorityDigest: string | null;
        if (dependency.eligibility === "assistant_required") {
          authorityDigest =
            proofByMessageId.get(dependency.ref.sourceId)?.authorityDigest ??
            null;
        } else if (dependency.eligibility === "grant_required") {
          authorityDigest =
            grantProofById.get(dependency.ref.sourceId)?.authorityDigest ??
            null;
        } else {
          authorityDigest = hashJson({
            sourceMetadata: dependency.row,
            eligibility,
          });
        }
        if (authorityDigest === null) return { status: "unavailable" };
        dependencyProofs.push({
          sourceId: dependency.ref.sourceId,
          sourceVersion: dependency.ref.revision,
          eligibility,
          authorityDigest,
        });
      }
      const proof = createSharedRuntimeNativeAssistantProof(
        record,
        record.eligibility,
        dependencyProofs,
        record.exclusionReason,
      );
      proofByMessageId.set(record.candidate.ref.sourceId, proof);
      proofs.push(proof);
      continue;
    }

    const record = orderedRecord.record;
    if (
      record.eligibility !== "eligible" &&
      record.eligibility !== "excluded"
    ) {
      return { status: "unavailable" };
    }
    const dependencyProofs: {
      sourceId: string;
      sourceVersion: string;
      eligibility: "eligible" | "excluded";
      authorityDigest: string;
    }[] = [];
    const directDependenciesById = new Map(
      record.directDependencies.map((dependency) => [
        dependency.ref.sourceId,
        dependency,
      ]),
    );
    let claimOrdinal = 0;
    for (const item of record.items) {
      if (item.subject_type === "shared_claim") {
        const claimProof = record.claimProofs.find(
          ({ ordinal }) => ordinal === claimOrdinal,
        );
        claimOrdinal += 1;
        if (!claimProof) return { status: "unavailable" };
        dependencyProofs.push({
          sourceId: item.source_id,
          sourceVersion: item.source_version,
          eligibility: claimProof.eligibility,
          authorityDigest: claimProof.authorityDigest,
        });
        continue;
      }
      if (item.room_message_id === null) return { status: "unavailable" };
      const dependency = directDependenciesById.get(item.room_message_id);
      if (!dependency) return { status: "unavailable" };
      if (dependency.row.creation_shared_ai_use_class === "legacy_unknown") {
        return { status: "unavailable" };
      }
      const eligibility = dependencyEligibility(
        dependency,
        eligibilityByMessageId,
        grantProofById,
      );
      if (eligibility === "unavailable") return { status: "unavailable" };
      if (dependency.eligibility === "assistant_required") {
        const dependencyProof = proofByMessageId.get(dependency.ref.sourceId);
        if (!dependencyProof) return { status: "unavailable" };
        dependencyProofs.push({
          sourceId: dependency.ref.sourceId,
          sourceVersion: dependency.ref.revision,
          eligibility,
          authorityDigest: dependencyProof.authorityDigest,
        });
      } else if (dependency.eligibility === "grant_required") {
        const grantProof = grantProofById.get(dependency.ref.sourceId);
        if (!grantProof) return { status: "unavailable" };
        dependencyProofs.push({
          sourceId: dependency.ref.sourceId,
          sourceVersion: dependency.ref.revision,
          eligibility,
          authorityDigest: grantProof.authorityDigest,
        });
      } else {
        dependencyProofs.push({
          sourceId: dependency.ref.sourceId,
          sourceVersion: dependency.ref.revision,
          eligibility,
          authorityDigest: hashJson({
            sourceMetadata: dependency.row,
            eligibility,
          }),
        });
      }
    }
    const proof = proofForRecord(record, record.eligibility, dependencyProofs);
    if (!proof) return { status: "unavailable" };
    proofByMessageId.set(record.candidate.ref.sourceId, proof);
    proofs.push(proof);
  }
  return { status: "available", proofs };
}
