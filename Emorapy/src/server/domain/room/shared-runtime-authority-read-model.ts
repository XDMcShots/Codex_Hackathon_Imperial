import { createHash } from "node:crypto";

import { sql } from "drizzle-orm";

import type { TurnIdentity } from "@/server/ai/conversation-runtime/contracts/turn";
import type { RelationshipAuthorityTransaction } from "@/server/domain/relationship/relationship-authority-lock";
import {
  hasCompatibleRoomParticipation,
  resolveRoomCapabilities,
  type RoomAuthoritySnapshot,
} from "@/server/domain/room/room-capability-resolver";
import { sharedAiSourceTimeCompatibilityRevision } from "@/server/config/shared-ai-source-time-environment";
import { sharedRuntimeHistoryPolicyRevision } from "./shared-runtime-history-policy-store";

const postgresBigintMaximum = 9_223_372_036_854_775_807n;

type OperationRow = Readonly<{
  operation_id: string;
  fixture_namespace: string;
  room_id: string;
  case_id: string;
  relationship_id: string;
  actor_user_id: string;
  source_message_id: string;
  execution_kind: string;
  participant_user_ids: unknown;
  trigger_seq: string;
  trigger_revision: string;
  trigger_eligibility_revision: string;
  epoch: string;
  history_policy_revision: string;
  history_start_sequence: string;
  runtime_revision: string;
  policy_revision: string;
  operation_key: string;
  request_digest: string;
  state: string;
  fence: string | null;
  worker_id: string | null;
  lease_expires_at: string | null;
  claimed_run_started_at: string | null;
  read_through_seq: string | null;
  membership_revision: string | null;
  eligibility_revision: string | null;
  execution_authority_digest: string | null;
}>;

type InterventionRow = Readonly<{
  id: string;
  case_id: string;
  actor_user_id: string | null;
  direct_mention_message_id: string | null;
  execution_kind: string;
  trigger_type: string;
  charter_version_id: string;
  charter_version: string;
  status: string;
  failure_kind: string | null;
  started_at: string | null;
  completed_at: string | null;
  invalidated_at: string | null;
  invalidated_by_operation_id: string | null;
}>;

type TriggerRow = Readonly<{
  id: string;
  fixture_namespace: string;
  case_id: string;
  room_id: string | null;
  author_type: string;
  author_user_id: string | null;
  message_type: string;
  facilitator_requested: boolean;
  status: string;
  message_sequence: string | null;
  version: string;
  charter_version_at_creation: string | null;
  creation_shared_ai_use_class: string | null;
  source_author_future_use_version: string | null;
  source_author_future_use_state: string | null;
  future_shared_ai_use_status: string | null;
  source_time_compatibility_revision: string | null;
  producing_model_compatibility_digest: string | null;
  source_time_migration_provenance: string | null;
  invalidated_at: string | null;
}>;

type RoomAuthorityRow = Readonly<{
  case_id: string;
  relationship_id: string;
  room_id: string;
  case_status: string;
  progressive_title_is_null: boolean;
  progressive_prompt_is_null: boolean;
  progressive_outcome_is_null: boolean;
  relationship_status: string;
  relationship_version: string;
  room_message_sequence: string;
  head_history_policy_revision: string | null;
  head_history_start_sequence: string | null;
  head_epoch: string | null;
  head_fence: string | null;
}>;

type ParticipantRow = Readonly<{
  user_id: string;
  case_status: string;
  case_version: string;
  relationship_access_ended_at: string | null;
  relationship_version: string | null;
}>;

type CharterRow = Readonly<{
  id: string;
  version: string;
  policy_version: string;
  mode: string;
  trigger_set: unknown;
  status: string;
  proposer_user_id: string;
}>;

export type SharedRuntimeAuthorityReason =
  | "source_withdrawn"
  | "source_ineligible"
  | "product_terminal"
  | "room_authority_changed"
  | "captured_authority_changed";

export type SharedRuntimeAuthoritySnapshot = Readonly<{
  operation: Readonly<{
    operationId: string;
    fixtureNamespace: string;
    roomId: string;
    caseId: string;
    relationshipId: string;
    actorUserId: string;
    participantUserIds: readonly string[];
    sourceMessageId: string;
    triggerSeq: bigint;
    triggerRevision: bigint;
    triggerEligibilityRevision: bigint;
    epoch: bigint;
    historyPolicyRevision: typeof sharedRuntimeHistoryPolicyRevision;
    historyStartSequence: bigint;
    runtimeRevision: string;
    policyRevision: string;
    operationKey: string;
    requestDigest: string;
    state:
      | "queued"
      | "preparing"
      | "effect_pending"
      | "reconciliation_required"
      | "completed"
      | "cancelled"
      | "failed";
    fence: bigint | null;
    workerId: string | null;
    leaseExpiresAt: Date | null;
    claimedRunStartedAt: Date | null;
    readThroughSeq: bigint | null;
    membershipRevision: bigint | null;
    eligibilityRevision: bigint | null;
    executionAuthorityDigest: string | null;
  }>;
  intervention: Readonly<{
    status: "pending" | "displayed" | "invalidated" | "withheld";
    failureKind: string | null;
    startedAt: Date | null;
    completedAt: Date | null;
    charterVersionId: string;
    charterVersion: bigint;
  }>;
  authority: Readonly<{
    membershipRevision: bigint;
    eligibilityRevision: bigint;
    continuityEpoch: bigint;
    headFence: bigint;
    historyStartSequence: bigint;
    currentReadThroughSeq: bigint;
    executionAuthorityDigest: string;
  }>;
  turnForFence(fence: bigint): TurnIdentity;
}>;

export type SharedRuntimeAuthorityReadResult =
  | Readonly<{
      status: "available";
      snapshot: SharedRuntimeAuthoritySnapshot;
    }>
  | Readonly<{ status: "denied" }>
  | Readonly<{
      status: "changed";
      reason: SharedRuntimeAuthorityReason;
    }>
  | Readonly<{ status: "unavailable" }>;

function parsePgBigint(value: string | null, allowZero = false): bigint | null {
  if (
    value === null ||
    !(allowZero ? /^(?:0|[1-9][0-9]*)$/ : /^[1-9][0-9]*$/).test(value)
  ) {
    return null;
  }
  const parsed = BigInt(value);
  return parsed <= postgresBigintMaximum ? parsed : null;
}

function parseDate(value: string | null): Date | null {
  if (value === null) return null;
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? new Date(timestamp) : null;
}

function isNonblank(value: string): boolean {
  return value.trim().length > 0;
}

function parseParticipants(value: unknown): readonly string[] | null {
  if (
    !Array.isArray(value) ||
    value.length !== 2 ||
    value.some(
      (participant) =>
        typeof participant !== "string" || !isNonblank(participant),
    )
  ) {
    return null;
  }
  const participants = [...value].sort();
  return participants[0] !== participants[1] ? participants : null;
}

function parseTriggerSet(value: unknown): readonly string[] | null {
  if (
    !Array.isArray(value) ||
    value.some((trigger) => typeof trigger !== "string" || !isNonblank(trigger))
  ) {
    return null;
  }
  return [...value];
}

function parseOperationState(
  value: string,
): SharedRuntimeAuthoritySnapshot["operation"]["state"] | null {
  switch (value) {
    case "queued":
    case "preparing":
    case "effect_pending":
    case "reconciliation_required":
    case "completed":
    case "cancelled":
    case "failed":
      return value;
    default:
      return null;
  }
}

function parseInterventionStatus(
  value: string,
): SharedRuntimeAuthoritySnapshot["intervention"]["status"] | null {
  switch (value) {
    case "pending":
    case "displayed":
    case "invalidated":
    case "withheld":
      return value;
    default:
      return null;
  }
}

function parseRelationshipStatus(
  value: string,
): RoomAuthoritySnapshot["relationshipStatus"] | null {
  switch (value) {
    case "linked":
    case "paused":
    case "unlinked":
      return value;
    default:
      return null;
  }
}

function parseCaseStatus(
  value: string,
): RoomAuthoritySnapshot["caseStatus"] | null {
  switch (value) {
    case "private_draft":
    case "awaiting_partner":
    case "partner_preparing":
    case "room_ready":
    case "room_active":
    case "paused":
    case "safety_hold":
    case "declined":
    case "expired":
    case "withdrawn":
    case "closed":
      return value;
    default:
      return null;
  }
}

function parseParticipantStatus(
  value: string,
): RoomAuthoritySnapshot["actorParticipantStatus"] | null {
  switch (value) {
    case "invited":
    case "joined":
    case "preparing":
    case "ready":
    case "paused":
    case "declined":
    case "withdrawn":
    case "complete":
      return value;
    default:
      return null;
  }
}

function parseCharterMode(
  value: string,
): RoomAuthoritySnapshot["effectiveCharterMode"] {
  switch (value) {
    case "listen":
    case "mention":
    case "guide":
      return value;
    default:
      return null;
  }
}

function digest(value: unknown): string {
  return createHash("sha256")
    .update(JSON.stringify(value), "utf8")
    .digest("hex");
}

function captureIsComplete(
  row: OperationRow,
  state: NonNullable<ReturnType<typeof parseOperationState>>,
) {
  const fields = [
    row.fence,
    row.worker_id,
    row.lease_expires_at,
    row.claimed_run_started_at,
    row.read_through_seq,
    row.membership_revision,
    row.eligibility_revision,
    row.execution_authority_digest,
  ];
  const anyCaptured = fields.some((field) => field !== null);
  const allCaptured = fields.every((field) => field !== null);
  if (anyCaptured !== allCaptured) return false;
  if (state === "queued") return !anyCaptured;
  if (
    state === "preparing" ||
    state === "effect_pending" ||
    state === "reconciliation_required"
  ) {
    return allCaptured;
  }
  return !anyCaptured || allCaptured;
}

/**
 * Reads the current Shared execution authority after its caller has acquired
 * the relationship then case locks. Unknown metadata stays unavailable;
 * only explicit withdrawal or current permission loss is `changed`.
 */
export async function readSharedRuntimeExecutionAuthorityUsing(
  transaction: RelationshipAuthorityTransaction,
  input: Readonly<{
    fixtureNamespace: string;
    roomId: string;
    operationId: string;
    principalId: string;
  }>,
): Promise<SharedRuntimeAuthorityReadResult> {
  const operationResult = await transaction.execute<OperationRow>(sql`
    select operation_id::text as operation_id,
      fixture_namespace,
      room_id::text as room_id,
      case_id::text as case_id,
      relationship_id::text as relationship_id,
      actor_user_id::text as actor_user_id,
      source_message_id::text as source_message_id,
      execution_kind::text as execution_kind,
      participant_user_ids,
      trigger_seq::text as trigger_seq,
      trigger_revision::text as trigger_revision,
      trigger_eligibility_revision::text as trigger_eligibility_revision,
      epoch::text as epoch,
      history_policy_revision,
      history_start_sequence::text as history_start_sequence,
      runtime_revision,
      policy_revision,
      operation_key,
      request_digest,
      state,
      fence::text as fence,
      worker_id,
      lease_expires_at::text as lease_expires_at,
      claimed_run_started_at::text as claimed_run_started_at,
      read_through_seq::text as read_through_seq,
      membership_revision::text as membership_revision,
      eligibility_revision::text as eligibility_revision,
      execution_authority_digest
    from shared_runtime_operations
    where fixture_namespace = ${input.fixtureNamespace}
      and room_id = ${input.roomId}::uuid
      and operation_id = ${input.operationId}::uuid
  `);
  const rawOperation = operationResult.rows[0];
  if (!rawOperation) return { status: "unavailable" };

  const state = parseOperationState(rawOperation.state);
  const participants = parseParticipants(rawOperation.participant_user_ids);
  const triggerSeq = parsePgBigint(rawOperation.trigger_seq);
  const triggerRevision = parsePgBigint(rawOperation.trigger_revision);
  const triggerEligibilityRevision = parsePgBigint(
    rawOperation.trigger_eligibility_revision,
  );
  const epoch = parsePgBigint(rawOperation.epoch);
  const historyStartSequence = parsePgBigint(
    rawOperation.history_start_sequence,
  );
  const fence = parsePgBigint(rawOperation.fence, true);
  const readThroughSeq = parsePgBigint(rawOperation.read_through_seq, true);
  const membershipRevision = parsePgBigint(rawOperation.membership_revision);
  const eligibilityRevision = parsePgBigint(rawOperation.eligibility_revision);
  const claimedRunStartedAt = parseDate(rawOperation.claimed_run_started_at);
  const leaseExpiresAt = parseDate(rawOperation.lease_expires_at);
  if (
    rawOperation.fixture_namespace !== input.fixtureNamespace ||
    rawOperation.room_id !== input.roomId ||
    rawOperation.execution_kind !== "conversation_runtime" ||
    state === null ||
    !participants ||
    !participants.includes(rawOperation.actor_user_id) ||
    triggerSeq === null ||
    triggerRevision === null ||
    triggerEligibilityRevision === null ||
    epoch === null ||
    historyStartSequence === null ||
    !isNonblank(rawOperation.runtime_revision) ||
    !isNonblank(rawOperation.policy_revision) ||
    rawOperation.history_policy_revision !==
      sharedRuntimeHistoryPolicyRevision ||
    rawOperation.operation_key !==
      `shared_direct_mention:${rawOperation.source_message_id}` ||
    !/^[a-f0-9]{64}$/.test(rawOperation.request_digest) ||
    !captureIsComplete(rawOperation, state) ||
    (rawOperation.fence !== null && fence === null) ||
    (rawOperation.read_through_seq !== null && readThroughSeq === null) ||
    (rawOperation.membership_revision !== null &&
      membershipRevision === null) ||
    (rawOperation.eligibility_revision !== null &&
      eligibilityRevision === null) ||
    (rawOperation.lease_expires_at !== null && leaseExpiresAt === null) ||
    (rawOperation.claimed_run_started_at !== null &&
      claimedRunStartedAt === null) ||
    (rawOperation.execution_authority_digest !== null &&
      !/^[a-f0-9]{64}$/.test(rawOperation.execution_authority_digest)) ||
    (rawOperation.worker_id !== null && !isNonblank(rawOperation.worker_id))
  ) {
    return { status: "unavailable" };
  }
  if (
    fence !== null &&
    (fence <= 0n ||
      rawOperation.worker_id === null ||
      leaseExpiresAt === null ||
      claimedRunStartedAt === null ||
      readThroughSeq === null ||
      readThroughSeq < triggerSeq ||
      membershipRevision === null ||
      membershipRevision <= 0n ||
      eligibilityRevision === null ||
      eligibilityRevision <= 0n ||
      rawOperation.execution_authority_digest === null)
  ) {
    return { status: "unavailable" };
  }
  if (rawOperation.actor_user_id !== input.principalId) {
    return { status: "denied" };
  }

  const interventionResult = await transaction.execute<InterventionRow>(sql`
    select id::text as id,
      case_id::text as case_id,
      actor_user_id::text as actor_user_id,
      direct_mention_message_id::text as direct_mention_message_id,
      execution_kind::text as execution_kind,
      trigger_type::text as trigger_type,
      charter_version_id::text as charter_version_id,
      charter_version::text as charter_version,
      status::text as status,
      failure_kind,
      started_at::text as started_at,
      completed_at::text as completed_at,
      invalidated_at::text as invalidated_at,
      invalidated_by_operation_id::text as invalidated_by_operation_id
    from ai_interventions
    where fixture_namespace = ${input.fixtureNamespace}
      and id = ${rawOperation.operation_id}::uuid
  `);
  const intervention = interventionResult.rows[0];
  if (!intervention) return { status: "unavailable" };
  const interventionStatus = parseInterventionStatus(intervention.status);
  const charterVersion = parsePgBigint(intervention.charter_version);
  const interventionStartedAt = parseDate(intervention.started_at);
  const interventionCompletedAt = parseDate(intervention.completed_at);
  if (
    intervention.id !== rawOperation.operation_id ||
    intervention.case_id !== rawOperation.case_id ||
    intervention.actor_user_id !== rawOperation.actor_user_id ||
    intervention.direct_mention_message_id !== rawOperation.source_message_id ||
    intervention.execution_kind !== "conversation_runtime" ||
    intervention.trigger_type !== "direct_mention" ||
    interventionStatus === null ||
    charterVersion === null ||
    (intervention.started_at !== null && interventionStartedAt === null) ||
    (intervention.completed_at !== null && interventionCompletedAt === null)
  ) {
    return { status: "unavailable" };
  }
  if (
    interventionStatus !== "pending" ||
    interventionCompletedAt !== null ||
    intervention.invalidated_at !== null ||
    intervention.invalidated_by_operation_id !== null
  ) {
    return {
      status: "changed",
      reason: "product_terminal",
    };
  }
  if (
    (state === "queued" &&
      (interventionStartedAt !== null || claimedRunStartedAt !== null)) ||
    ((state === "completed" || state === "cancelled" || state === "failed") &&
      interventionStatus === "pending") ||
    ((state === "preparing" ||
      state === "effect_pending" ||
      state === "reconciliation_required") &&
      (interventionStartedAt === null ||
        claimedRunStartedAt === null ||
        interventionStartedAt.getTime() !== claimedRunStartedAt.getTime()))
  ) {
    return { status: "unavailable" };
  }

  const triggerResult = await transaction.execute<TriggerRow>(sql`
    select id::text as id,
      fixture_namespace,
      case_id::text as case_id,
      room_id::text as room_id,
      author_type::text as author_type,
      author_user_id::text as author_user_id,
      message_type,
      facilitator_requested,
      status::text as status,
      message_sequence::text as message_sequence,
      version::text as version,
      charter_version_at_creation::text as charter_version_at_creation,
      creation_shared_ai_use_class::text as creation_shared_ai_use_class,
      source_author_future_use_version::text as source_author_future_use_version,
      source_author_future_use_state::text as source_author_future_use_state,
      future_shared_ai_use_status::text as future_shared_ai_use_status,
      source_time_compatibility_revision::text as source_time_compatibility_revision,
      producing_model_compatibility_digest,
      source_time_migration_provenance,
      invalidated_at::text as invalidated_at
    from room_messages
    where fixture_namespace = ${input.fixtureNamespace}
      and case_id = ${rawOperation.case_id}::uuid
      and room_id = ${input.roomId}::uuid
      and id = ${rawOperation.source_message_id}::uuid
  `);
  const trigger = triggerResult.rows[0];
  if (!trigger) return { status: "unavailable" };
  const sourceSequence = parsePgBigint(trigger.message_sequence);
  const sourceRevision = parsePgBigint(trigger.version);
  const sourceEligibilityRevision = parsePgBigint(
    trigger.source_author_future_use_version,
  );
  const sourceCompatibilityRevision = parsePgBigint(
    trigger.source_time_compatibility_revision,
  );
  const sourceCreationCharterVersion = parsePgBigint(
    trigger.charter_version_at_creation,
  );
  if (
    trigger.creation_shared_ai_use_class === "legacy_unknown" ||
    trigger.source_author_future_use_state === "legacy_unknown" ||
    trigger.future_shared_ai_use_status === "legacy_unknown"
  ) {
    return { status: "unavailable" };
  }
  if (
    trigger.fixture_namespace !== input.fixtureNamespace ||
    trigger.case_id !== rawOperation.case_id ||
    trigger.room_id !== input.roomId ||
    trigger.id !== rawOperation.source_message_id ||
    trigger.author_type !== "human" ||
    trigger.author_user_id !== rawOperation.actor_user_id ||
    trigger.message_type !== "human" ||
    trigger.facilitator_requested !== true ||
    trigger.status !== "saved" ||
    !["ordinary_allowed", "ordinary_prohibited"].includes(
      trigger.creation_shared_ai_use_class ?? "",
    ) ||
    !["eligible", "withdrawn", "deleted_or_ineligible"].includes(
      trigger.source_author_future_use_state ?? "",
    ) ||
    !["eligible", "prohibited"].includes(
      trigger.future_shared_ai_use_status ?? "",
    ) ||
    trigger.source_time_migration_provenance !== "new_write" ||
    trigger.producing_model_compatibility_digest !== null ||
    sourceSequence !== triggerSeq ||
    sourceRevision !== triggerRevision ||
    sourceEligibilityRevision === null ||
    sourceCreationCharterVersion !== charterVersion ||
    sourceCompatibilityRevision !==
      BigInt(sharedAiSourceTimeCompatibilityRevision)
  ) {
    return { status: "unavailable" };
  }
  if (
    trigger.invalidated_at !== null ||
    trigger.source_author_future_use_state === "withdrawn" ||
    trigger.source_author_future_use_state === "deleted_or_ineligible"
  ) {
    return { status: "changed", reason: "source_withdrawn" };
  }
  if (
    trigger.future_shared_ai_use_status === "prohibited" ||
    trigger.creation_shared_ai_use_class === "ordinary_prohibited"
  ) {
    return { status: "changed", reason: "source_ineligible" };
  }
  if (
    trigger.creation_shared_ai_use_class !== "ordinary_allowed" ||
    trigger.source_author_future_use_state !== "eligible" ||
    trigger.future_shared_ai_use_status !== "eligible" ||
    sourceEligibilityRevision !== triggerEligibilityRevision
  ) {
    return { status: "unavailable" };
  }

  const roomResult = await transaction.execute<RoomAuthorityRow>(sql`
    select room.case_id::text as case_id,
      room.relationship_id::text as relationship_id,
      room.id::text as room_id,
      repair_case.status::text as case_status,
      (repair_case.private_title is null) as progressive_title_is_null,
      (repair_case.incident_prompt_private is null) as progressive_prompt_is_null,
      (repair_case.desired_outcome_private is null) as progressive_outcome_is_null,
      relationship.status::text as relationship_status,
      relationship.version::text as relationship_version,
      room.message_sequence::text as room_message_sequence,
      head.history_policy_revision as head_history_policy_revision,
      head.history_start_sequence::text as head_history_start_sequence,
      head.continuity_epoch::text as head_epoch,
      head.fence::text as head_fence
    from relationship_rooms as room
    join repair_cases as repair_case
      on repair_case.fixture_namespace = room.fixture_namespace
      and repair_case.id = room.case_id
      and repair_case.relationship_id = room.relationship_id
    join relationships as relationship
      on relationship.fixture_namespace = room.fixture_namespace
      and relationship.id = room.relationship_id
    left join shared_runtime_room_heads as head
      on head.fixture_namespace = room.fixture_namespace
      and head.room_id = room.id
    where room.fixture_namespace = ${input.fixtureNamespace}
      and room.id = ${input.roomId}::uuid
      and room.case_id = ${rawOperation.case_id}::uuid
      and room.relationship_id = ${rawOperation.relationship_id}::uuid
  `);
  const room = roomResult.rows[0];
  if (!room) return { status: "unavailable" };
  const caseStatus = parseCaseStatus(room.case_status);
  const relationshipStatus = parseRelationshipStatus(room.relationship_status);
  const currentRelationshipVersion = parsePgBigint(room.relationship_version);
  const currentReadThroughSeq = parsePgBigint(room.room_message_sequence, true);
  const headEpoch = parsePgBigint(room.head_epoch);
  const headFence = parsePgBigint(room.head_fence, true);
  const headHistoryStartSequence = parsePgBigint(
    room.head_history_start_sequence,
  );
  if (
    room.case_id !== rawOperation.case_id ||
    room.relationship_id !== rawOperation.relationship_id ||
    room.room_id !== input.roomId ||
    caseStatus === null ||
    relationshipStatus === null ||
    currentRelationshipVersion === null ||
    currentReadThroughSeq === null ||
    room.head_history_policy_revision !== sharedRuntimeHistoryPolicyRevision ||
    headEpoch === null ||
    headFence === null ||
    headHistoryStartSequence === null ||
    typeof room.progressive_title_is_null !== "boolean" ||
    typeof room.progressive_prompt_is_null !== "boolean" ||
    typeof room.progressive_outcome_is_null !== "boolean"
  ) {
    return { status: "unavailable" };
  }
  if (relationshipStatus !== "linked" || caseStatus !== "room_active") {
    return { status: "changed", reason: "room_authority_changed" };
  }
  if (
    headEpoch !== epoch ||
    headHistoryStartSequence !== historyStartSequence ||
    headHistoryStartSequence > triggerSeq ||
    currentReadThroughSeq < triggerSeq ||
    (fence !== null && headFence !== fence)
  ) {
    return { status: "changed", reason: "captured_authority_changed" };
  }

  const participantResult = await transaction.execute<ParticipantRow>(sql`
    select case_participant.user_id::text as user_id,
      case_participant.status::text as case_status,
      case_participant.version::text as case_version,
      relationship_participant.access_ended_at::text as relationship_access_ended_at,
      relationship_participant.version::text as relationship_version
    from case_participants as case_participant
    left join relationship_participants as relationship_participant
      on relationship_participant.fixture_namespace = case_participant.fixture_namespace
      and relationship_participant.relationship_id = ${rawOperation.relationship_id}::uuid
      and relationship_participant.user_id = case_participant.user_id
    where case_participant.fixture_namespace = ${input.fixtureNamespace}
      and case_participant.case_id = ${rawOperation.case_id}::uuid
    order by case_participant.user_id
  `);
  if (participantResult.rows.length !== 2) {
    return { status: "changed", reason: "room_authority_changed" };
  }
  const progressiveRoom =
    room.progressive_title_is_null &&
    room.progressive_prompt_is_null &&
    room.progressive_outcome_is_null;
  const currentParticipants: Array<
    Readonly<{
      userId: string;
      caseStatus: RoomAuthoritySnapshot["actorParticipantStatus"];
      caseVersion: bigint;
      relationshipAccessEnded: boolean;
      relationshipVersion: bigint;
      writeAllowed: boolean;
      mentionAllowed: boolean;
    }>
  > = [];
  for (const participant of participantResult.rows) {
    const participantStatus = parseParticipantStatus(participant.case_status);
    const caseVersion = parsePgBigint(participant.case_version);
    if (participant.relationship_version === null) {
      return { status: "changed", reason: "room_authority_changed" };
    }
    const relationshipVersion = parsePgBigint(participant.relationship_version);
    if (
      !participantStatus ||
      caseVersion === null ||
      relationshipVersion === null
    ) {
      return { status: "unavailable" };
    }
    if (
      !participants.includes(participant.user_id) ||
      participant.relationship_access_ended_at !== null ||
      !hasCompatibleRoomParticipation(progressiveRoom, participantStatus)
    ) {
      return { status: "changed", reason: "room_authority_changed" };
    }
    currentParticipants.push({
      userId: participant.user_id,
      caseStatus: participantStatus,
      caseVersion,
      relationshipAccessEnded:
        participant.relationship_access_ended_at !== null,
      relationshipVersion,
      writeAllowed: false,
      mentionAllowed: false,
    });
  }
  if (
    currentParticipants
      .map((participant) => participant.userId)
      .join("\u0000") !== participants.join("\u0000")
  ) {
    return { status: "changed", reason: "room_authority_changed" };
  }

  const charterResult = await transaction.execute<CharterRow>(sql`
    select id::text as id,
      version::text as version,
      policy_version::text as policy_version,
      mode::text as mode,
      trigger_set,
      status::text as status,
      proposer_user_id::text as proposer_user_id
    from room_charter_versions
    where fixture_namespace = ${input.fixtureNamespace}
      and case_id = ${rawOperation.case_id}::uuid
      and status in ('effective', 'pending')
    order by version
  `);
  const effectiveCharters = charterResult.rows.filter(
    (charter) => charter.status === "effective",
  );
  const pendingCharters = charterResult.rows.filter(
    (charter) => charter.status === "pending",
  );
  const effectiveCharter = effectiveCharters[0];
  if (
    effectiveCharters.length !== 1 ||
    pendingCharters.length > 1 ||
    !effectiveCharter
  ) {
    return { status: "unavailable" };
  }
  const effectiveCharterVersion = parsePgBigint(effectiveCharter.version);
  const effectiveCharterPolicyVersion = parsePgBigint(
    effectiveCharter.policy_version,
  );
  const effectiveCharterTriggerSet = parseTriggerSet(
    effectiveCharter.trigger_set,
  );
  const effectiveCharterMode = parseCharterMode(effectiveCharter.mode);
  if (
    effectiveCharterVersion === null ||
    effectiveCharterPolicyVersion === null ||
    !effectiveCharterTriggerSet ||
    effectiveCharterMode === null
  ) {
    return { status: "unavailable" };
  }
  let pendingCharter: Readonly<{
    id: string;
    version: bigint;
    status: "pending";
    proposerUserId: string;
  }> | null = null;
  if (pendingCharters[0]) {
    const pendingVersion = parsePgBigint(pendingCharters[0].version);
    if (
      pendingVersion === null ||
      parsePgBigint(pendingCharters[0].policy_version) === null ||
      !parseTriggerSet(pendingCharters[0].trigger_set) ||
      parseCharterMode(pendingCharters[0].mode) === null
    ) {
      return { status: "unavailable" };
    }
    pendingCharter = {
      id: pendingCharters[0].id,
      version: pendingVersion,
      status: "pending",
      proposerUserId: pendingCharters[0].proposer_user_id,
    };
  }
  if (pendingCharter) {
    return { status: "changed", reason: "room_authority_changed" };
  }
  if (
    effectiveCharter.id !== intervention.charter_version_id ||
    effectiveCharterVersion !== charterVersion ||
    effectiveCharterMode === "listen"
  ) {
    return { status: "changed", reason: "room_authority_changed" };
  }
  const participantsWithCapabilities = currentParticipants.map(
    (participant) => {
      const snapshot: RoomAuthoritySnapshot = {
        roomId: input.roomId,
        caseId: rawOperation.case_id,
        relationshipId: rawOperation.relationship_id,
        relationshipStatus,
        actorAccessEnded: participant.relationshipAccessEnded,
        caseStatus,
        actorParticipantStatus: participant.caseStatus,
        effectiveCharterMode: effectiveCharterMode,
        pendingCharter: false,
        sharedActivityOccurred: true,
      };
      const capabilities = resolveRoomCapabilities(snapshot);
      return {
        ...participant,
        writeAllowed: capabilities.writeHumanMessage.allowed,
        mentionAllowed: capabilities.invokeMention.allowed,
      };
    },
  );
  if (
    participantsWithCapabilities.some(
      (participant) => !participant.writeAllowed || !participant.mentionAllowed,
    )
  ) {
    return { status: "changed", reason: "room_authority_changed" };
  }

  const authorityDigest = digest({
    schema: "shared_runtime_execution_authority/1",
    fixtureNamespace: input.fixtureNamespace,
    roomId: input.roomId,
    caseId: rawOperation.case_id,
    relationshipId: rawOperation.relationship_id,
    head: {
      continuityEpoch: headEpoch.toString(),
      historyPolicyRevision: room.head_history_policy_revision,
      historyStartSequence: headHistoryStartSequence.toString(),
    },
    relationship: {
      status: relationshipStatus,
      version: currentRelationshipVersion.toString(),
    },
    caseStatus,
    progressiveRoom,
    participants: participantsWithCapabilities.map((participant) => ({
      userId: participant.userId,
      caseStatus: participant.caseStatus,
      caseVersion: participant.caseVersion.toString(),
      relationshipAccessEnded: participant.relationshipAccessEnded,
      relationshipVersion: participant.relationshipVersion.toString(),
    })),
    roomCapabilities: {
      writeHumanMessage: participantsWithCapabilities.every(
        (participant) => participant.writeAllowed,
      ),
      invokeMention: participantsWithCapabilities.every(
        (participant) => participant.mentionAllowed,
      ),
    },
    effectiveCharter: {
      id: effectiveCharter.id,
      version: effectiveCharterVersion.toString(),
      policyVersion: effectiveCharterPolicyVersion.toString(),
      mode: effectiveCharterMode,
      triggerSet: effectiveCharterTriggerSet,
    },
    pendingCharter: null,
    pendingIntervention: {
      id: intervention.id,
      status: intervention.status,
      triggerType: intervention.trigger_type,
      actorUserId: intervention.actor_user_id,
      sourceMessageId: intervention.direct_mention_message_id,
    },
  });

  if (
    membershipRevision !== null &&
    (membershipRevision !== currentRelationshipVersion ||
      eligibilityRevision !== effectiveCharterVersion ||
      rawOperation.execution_authority_digest !== authorityDigest)
  ) {
    return { status: "changed", reason: "captured_authority_changed" };
  }
  if (
    (state === "preparing" ||
      state === "effect_pending" ||
      state === "reconciliation_required") &&
    (fence === null ||
      readThroughSeq === null ||
      membershipRevision === null ||
      eligibilityRevision === null ||
      rawOperation.execution_authority_digest === null ||
      rawOperation.worker_id === null ||
      leaseExpiresAt === null ||
      claimedRunStartedAt === null)
  ) {
    return { status: "unavailable" };
  }

  const snapshot: SharedRuntimeAuthoritySnapshot = {
    operation: {
      operationId: rawOperation.operation_id,
      fixtureNamespace: rawOperation.fixture_namespace,
      roomId: rawOperation.room_id,
      caseId: rawOperation.case_id,
      relationshipId: rawOperation.relationship_id,
      actorUserId: rawOperation.actor_user_id,
      participantUserIds: participants,
      sourceMessageId: rawOperation.source_message_id,
      triggerSeq,
      triggerRevision,
      triggerEligibilityRevision,
      epoch,
      historyPolicyRevision: sharedRuntimeHistoryPolicyRevision,
      historyStartSequence,
      runtimeRevision: rawOperation.runtime_revision,
      policyRevision: rawOperation.policy_revision,
      operationKey: rawOperation.operation_key,
      requestDigest: rawOperation.request_digest,
      state,
      fence,
      workerId: rawOperation.worker_id,
      leaseExpiresAt,
      claimedRunStartedAt,
      readThroughSeq,
      membershipRevision,
      eligibilityRevision,
      executionAuthorityDigest: rawOperation.execution_authority_digest,
    },
    intervention: {
      status: interventionStatus,
      failureKind: intervention.failure_kind,
      startedAt: interventionStartedAt,
      completedAt: interventionCompletedAt,
      charterVersionId: intervention.charter_version_id,
      charterVersion,
    },
    authority: {
      membershipRevision: currentRelationshipVersion,
      eligibilityRevision: effectiveCharterVersion,
      continuityEpoch: headEpoch,
      headFence,
      historyStartSequence: headHistoryStartSequence,
      currentReadThroughSeq,
      executionAuthorityDigest: authorityDigest,
    },
    turnForFence(turnFence) {
      return {
        schemaVersion: "turn/1",
        operationId: rawOperation.operation_id,
        operationKey: rawOperation.operation_key,
        requestDigest: rawOperation.request_digest,
        threadId: rawOperation.room_id,
        mode: "shared",
        epoch: epoch.toString(),
        trigger: {
          source: {
            threadId: rawOperation.room_id,
            sourceId: rawOperation.source_message_id,
            revision: triggerRevision.toString(),
            seq: triggerSeq.toString(),
            author: {
              kind: "human",
              actorId: rawOperation.actor_user_id,
            },
            eligibilityRevision: triggerEligibilityRevision.toString(),
          },
          kind: "shared_direct_mention",
        },
        actorId: rawOperation.actor_user_id,
        participants: [...participants],
        readThroughSeq: (readThroughSeq ?? currentReadThroughSeq).toString(),
        runtimeRevision: rawOperation.runtime_revision,
        policyRevision: rawOperation.policy_revision,
        authority: {
          membershipRevision: currentRelationshipVersion.toString(),
          eligibilityRevision: effectiveCharterVersion.toString(),
          continuityEpoch: headEpoch.toString(),
          fence: turnFence.toString(),
        },
      };
    },
  };
  return { status: "available", snapshot };
}
