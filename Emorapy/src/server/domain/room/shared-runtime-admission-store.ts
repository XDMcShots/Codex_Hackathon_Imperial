import { createHash } from "node:crypto";

import { sql } from "drizzle-orm";

import type { RelationshipAuthorityTransaction } from "@/server/domain/relationship/relationship-authority-lock";
import { aiInterventions } from "@/server/data/schema/shared-ai";
import { sharedRuntimeOperations } from "@/server/data/schema/shared-runtime";
import { ApplicationError } from "@/shared/contracts/application-error";
import { sharedRuntimeHistoryPolicyRevision } from "./shared-runtime-history-policy-store";

const postgresBigintMaximum = 9_223_372_036_854_775_807n;

type SourceMessageRow = Readonly<{
  id: string;
  fixture_namespace: string;
  case_id: string;
  room_id: string | null;
  relationship_id: string;
  author_type: string;
  author_user_id: string | null;
  message_type: string;
  facilitator_requested: boolean;
  status: string;
  message_sequence: string | null;
  version: string;
  room_version: string;
  charter_version_at_creation: string | null;
  creation_shared_ai_use_class: string | null;
  source_author_future_use_version: string | null;
  source_author_future_use_state: string | null;
  future_shared_ai_use_status: string | null;
  invalidated_at: string | null;
}>;

type HeadRow = Readonly<{
  fixture_namespace: string;
  room_id: string;
  case_id: string;
  relationship_id: string;
  history_policy_revision: string;
  history_start_sequence: string;
  continuity_epoch: string;
  fence: string;
  created_at: string;
}>;

function parsePositivePgBigint(value: string | null): bigint | null {
  if (!value || !/^[1-9][0-9]*$/.test(value)) return null;
  const parsed = BigInt(value);
  return parsed <= postgresBigintMaximum ? parsed : null;
}

function parseNonnegativePgBigint(value: string): bigint | null {
  if (!/^(?:0|[1-9][0-9]*)$/.test(value)) return null;
  const parsed = BigInt(value);
  return parsed <= postgresBigintMaximum ? parsed : null;
}

export async function createSharedRuntimeAdmissionUsing(
  transaction: RelationshipAuthorityTransaction,
  input: Readonly<{
    fixtureNamespace: string;
    roomId: string;
    caseId: string;
    relationshipId: string;
    actorUserId: string;
    participantUserIds: readonly string[];
    sourceMessageId: string;
    operationId: string;
    nextRoomVersion: number;
    charterVersionId: string;
    charterVersion: number;
    runtimeRevision: string;
    policyRevision: string;
    createdAt: Date;
  }>,
) {
  const sortedParticipantUserIds = [...input.participantUserIds].sort();
  if (
    !Number.isSafeInteger(input.nextRoomVersion) ||
    input.nextRoomVersion < 1 ||
    !Number.isSafeInteger(input.charterVersion) ||
    input.charterVersion < 1 ||
    !Number.isFinite(input.createdAt.getTime()) ||
    input.participantUserIds.length !== 2 ||
    new Set(input.participantUserIds).size !== 2 ||
    !sortedParticipantUserIds.includes(input.actorUserId) ||
    sortedParticipantUserIds.some((userId) => userId.trim().length === 0)
  ) {
    throw new ApplicationError("internal_failure");
  }

  const sourceResult = await transaction.execute<SourceMessageRow>(sql`
    select message.id::text as id,
      message.fixture_namespace,
      message.case_id::text as case_id,
      message.room_id::text as room_id,
      room.relationship_id::text as relationship_id,
      message.author_type::text as author_type,
      message.author_user_id::text as author_user_id,
      message.message_type,
      message.facilitator_requested,
      message.status::text as status,
      message.message_sequence::text as message_sequence,
      message.version::text as version,
      message.room_version::text as room_version,
      message.charter_version_at_creation::text as charter_version_at_creation,
      message.creation_shared_ai_use_class::text as creation_shared_ai_use_class,
      message.source_author_future_use_version::text as source_author_future_use_version,
      message.source_author_future_use_state::text as source_author_future_use_state,
      message.future_shared_ai_use_status::text as future_shared_ai_use_status,
      message.invalidated_at::text as invalidated_at
    from room_messages as message
    join relationship_rooms as room
      on room.fixture_namespace = message.fixture_namespace
      and room.case_id = message.case_id
      and room.id = message.room_id
    where message.fixture_namespace = ${input.fixtureNamespace}
      and message.case_id = ${input.caseId}::uuid
      and message.room_id = ${input.roomId}::uuid
      and room.relationship_id = ${input.relationshipId}::uuid
      and message.id = ${input.sourceMessageId}::uuid
    for update of message
  `);
  const source = sourceResult.rows[0];
  const triggerSeq = source
    ? parsePositivePgBigint(source.message_sequence)
    : null;
  const triggerRevision = source ? parsePositivePgBigint(source.version) : null;
  const triggerEligibilityRevision = source
    ? parsePositivePgBigint(source.source_author_future_use_version)
    : null;
  const rawRoomVersion = source
    ? parsePositivePgBigint(source.room_version)
    : null;
  if (
    !source ||
    source.id !== input.sourceMessageId ||
    source.fixture_namespace !== input.fixtureNamespace ||
    source.case_id !== input.caseId ||
    source.room_id !== input.roomId ||
    source.relationship_id !== input.relationshipId ||
    source.author_type !== "human" ||
    source.author_user_id !== input.actorUserId ||
    source.message_type !== "human" ||
    source.facilitator_requested !== true ||
    source.status !== "saved" ||
    source.invalidated_at !== null ||
    source.creation_shared_ai_use_class !== "ordinary_allowed" ||
    source.source_author_future_use_state !== "eligible" ||
    source.future_shared_ai_use_status !== "eligible" ||
    triggerSeq === null ||
    triggerRevision === null ||
    triggerEligibilityRevision === null ||
    triggerRevision !== 1n ||
    rawRoomVersion === null ||
    rawRoomVersion !== BigInt(input.nextRoomVersion) ||
    source.charter_version_at_creation !== String(input.charterVersion)
  ) {
    throw new ApplicationError("internal_failure");
  }

  const headResult = await transaction.execute<HeadRow>(sql`
    select fixture_namespace,
      room_id::text as room_id,
      case_id::text as case_id,
      relationship_id::text as relationship_id,
      history_policy_revision,
      history_start_sequence::text as history_start_sequence,
      continuity_epoch::text as continuity_epoch,
      fence::text as fence,
      created_at::text as created_at
    from shared_runtime_room_heads
    where fixture_namespace = ${input.fixtureNamespace}
      and room_id = ${input.roomId}::uuid
    for update
  `);
  const head = headResult.rows[0];
  const historyStartSequence = head
    ? parsePositivePgBigint(head.history_start_sequence)
    : null;
  const epoch = head ? parsePositivePgBigint(head.continuity_epoch) : null;
  const fence = head ? parseNonnegativePgBigint(head.fence) : null;
  if (
    !head ||
    head.fixture_namespace !== input.fixtureNamespace ||
    head.room_id !== input.roomId ||
    head.case_id !== input.caseId ||
    head.relationship_id !== input.relationshipId ||
    head.history_policy_revision !== sharedRuntimeHistoryPolicyRevision ||
    historyStartSequence === null ||
    epoch === null ||
    fence === null ||
    historyStartSequence > triggerSeq ||
    !Number.isFinite(Date.parse(head.created_at))
  ) {
    throw new ApplicationError("internal_failure");
  }

  const operationKey = `shared_direct_mention:${input.sourceMessageId}`;
  const digestPayload = {
    schema: "shared_runtime_admission/1",
    fixtureNamespace: input.fixtureNamespace,
    roomId: input.roomId,
    caseId: input.caseId,
    relationshipId: input.relationshipId,
    actorUserId: input.actorUserId,
    participantUserIds: sortedParticipantUserIds,
    sourceMessageId: input.sourceMessageId,
    triggerSeq: triggerSeq.toString(),
    triggerRevision: triggerRevision.toString(),
    triggerEligibilityRevision: triggerEligibilityRevision.toString(),
    epoch: epoch.toString(),
    historyPolicyRevision: head.history_policy_revision,
    historyStartSequence: historyStartSequence.toString(),
    runtimeRevision: input.runtimeRevision,
    policyRevision: input.policyRevision,
  };
  const requestDigest = createHash("sha256")
    .update(JSON.stringify(digestPayload), "utf8")
    .digest("hex");

  await transaction.insert(aiInterventions).values({
    id: input.operationId,
    caseId: input.caseId,
    initiatorType: "participant",
    actorUserId: input.actorUserId,
    directMentionMessageId: input.sourceMessageId,
    idempotencyKey: `intent_${input.sourceMessageId}`,
    requestFingerprint: requestDigest,
    triggerType: "direct_mention",
    charterVersionId: input.charterVersionId,
    charterVersion: input.charterVersion,
    manifestId: null,
    executionKind: "conversation_runtime",
    taskId: null,
    taskVersion: null,
    promptVersion: null,
    schemaVersion: null,
    sourceTimeCompatibilityRevision: null,
    sourceTimeSelectorRevision: null,
    sourceTimeSourceSetDigest: null,
    status: "pending",
    createdAt: input.createdAt,
    fixtureNamespace: input.fixtureNamespace,
  });

  await transaction.insert(sharedRuntimeOperations).values({
    operationId: input.operationId,
    fixtureNamespace: input.fixtureNamespace,
    roomId: input.roomId,
    caseId: input.caseId,
    relationshipId: input.relationshipId,
    actorUserId: input.actorUserId,
    sourceMessageId: input.sourceMessageId,
    executionKind: "conversation_runtime",
    participantUserIds: sortedParticipantUserIds,
    triggerSeq,
    triggerRevision,
    triggerEligibilityRevision,
    epoch,
    historyPolicyRevision: sharedRuntimeHistoryPolicyRevision,
    historyStartSequence,
    runtimeRevision: input.runtimeRevision,
    policyRevision: input.policyRevision,
    operationKey,
    requestDigest,
    createdAt: input.createdAt,
  });
}
