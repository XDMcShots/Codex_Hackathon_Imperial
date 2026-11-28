import { createHash, randomUUID } from "node:crypto";

import { sql } from "drizzle-orm";
import { z } from "zod";

import {
  parseTurnIdentity,
  turnIdentitySchema,
  type TurnIdentity,
} from "@/server/ai/conversation-runtime/contracts/turn";
import type {
  ConversationRuntimeExecutionReconcileFailureKind,
  ConversationRuntimeExecutionReconcileOperationInput,
  ConversationRuntimeExecutionReconcileOperationResult,
  ConversationRuntimeExecutionStopOwnedPreparationInput,
  ConversationRuntimeExecutionStopOwnedPreparationResult,
} from "@/server/runtime/conversation-runtime-execution-port";
import {
  createConversationRuntimeAttemptService,
  readConversationRuntimeAttemptUsing,
} from "@/server/runtime/conversation-runtime-attempt-service";
import {
  loadConversationRuntimeNodeUsing,
  loadRegistrationUsing,
} from "@/server/runtime/conversation-runtime-operation-service";
import type { EmorapyDatabase } from "@/server/data/database";
import type { RelationshipAuthorityTransaction } from "@/server/domain/relationship/relationship-authority-lock";
import { lockRelationshipAuthorityForCaseUsing } from "@/server/domain/relationship/relationship-authority-lock";
import { loadRoomAuthoritySnapshotUsing } from "@/server/domain/room/room-authority-snapshot";
import { resolveRoomCapabilities } from "@/server/domain/room/room-capability-resolver";
import { readSharedRuntimeExecutionAuthorityUsing } from "@/server/domain/room/shared-runtime-authority-read-model";
import { readStoredSharedCaseMemoryAuthorityUsing } from "@/server/domain/memory/shared-memory-compiler";
import { sharedRuntimeHistoryPolicyRevision } from "@/server/domain/room/shared-runtime-history-policy-store";
import { sharedRuntimeProviderScopeKeyDigest } from "@/server/domain/room/shared-runtime-provider-scope";
import {
  checkSharedRuntimeRelationshipSupportUsing,
  type SharedRuntimeRelationshipSupportDigestReader,
} from "@/server/domain/room/shared-runtime-relationship-support-authority";
import { sharedRuntimeRequiresCaseMemory } from "@/server/domain/room/shared-runtime-revisions";

const postgresBigintMaximum = 9_223_372_036_854_775_807n;
const uuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const stopOwnedPreparationInputSchema = z
  .object({
    actorId: z.uuid(),
    turn: turnIdentitySchema,
    workerId: z
      .string()
      .min(1)
      .refine((value) => value.trim().length > 0),
  })
  .strict();
const stopPendingDirectMentionInputSchema = z
  .object({
    actorId: z.uuid(),
    roomId: z.uuid(),
    sourceMessageId: z.uuid(),
    sourceMessageVersion: z.number().int().positive().safe(),
    idempotencyKey: z.string().regex(/^[A-Za-z0-9_-]{8,128}$/),
  })
  .strict();
const stopPendingDirectMentionCommand = "shared_direct_mention.stop" as const;
type StopPendingDirectMentionInput = z.infer<
  typeof stopPendingDirectMentionInputSchema
>;
const reconcileOperationInputSchema = z
  .object({
    actorId: z.uuid(),
    threadId: z.uuid(),
    operationId: z.uuid(),
    requestingOperationId: z.uuid().optional(),
    ownedContinuationStop: z
      .object({
        workerId: z
          .string()
          .min(1)
          .refine((value) => value.trim().length > 0),
        turn: turnIdentitySchema,
      })
      .strict()
      .optional(),
  })
  .strict();

type OperationLockRow = Readonly<{
  operation_id: string;
  fixture_namespace: string;
  room_id: string;
  case_id: string;
  relationship_id: string;
  actor_user_id: string;
  source_message_id: string;
  execution_kind: string;
  trigger_seq: string;
  trigger_revision: string;
  trigger_eligibility_revision: string;
  participant_user_ids: unknown;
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
  shared_case_memory_dependencies: unknown;
  relationship_support_policy_digest: string | null;
}>;

type DbClockRow = Readonly<{ now: string }>;

type StopDirectMentionReceiptRow = Readonly<{
  receipt_id: string;
  request_fingerprint: string;
  target_id: string;
  resulting_version: string;
  committed_at: string;
}>;

type StopOwnedHeadRow = Readonly<{
  fixture_namespace: string;
  room_id: string;
  case_id: string;
  relationship_id: string;
  history_policy_revision: string;
  history_start_sequence: string;
  continuity_epoch: string;
  fence: string;
}>;

type StopOwnedProductRow = Readonly<{
  intervention_id: string;
  intervention_case_id: string;
  intervention_actor_user_id: string | null;
  direct_mention_message_id: string | null;
  execution_kind: string;
  trigger_type: string;
  charter_version: string;
  status: string;
  failure_kind: string | null;
  output_is_null: boolean;
  returned_model: string | null;
  latency_ms: string | null;
  manifest_id: string | null;
  display_message_id: string | null;
  started_at: string | null;
  completed_at: string | null;
  invalidated_at: string | null;
  invalidated_by_operation_id: string | null;
  trigger_id: string | null;
  trigger_fixture_namespace: string | null;
  trigger_case_id: string | null;
  trigger_room_id: string | null;
  trigger_author_type: string | null;
  trigger_author_user_id: string | null;
  trigger_message_type: string | null;
  trigger_facilitator_requested: boolean | null;
  trigger_message_sequence: string | null;
  trigger_version: string | null;
  trigger_charter_version_at_creation: string | null;
}>;

type NativeGraphShapeRow = Readonly<{
  node_count: string;
  binding_count: string;
  attempt_count: string;
}>;

type NativeTailRow = Readonly<{
  node_id: string;
  ordinal: string;
  snapshot_id: string;
  purpose: string;
}>;

type StopProductShape = "pending" | "runtime_not_dispatched" | "terminal";

type SharedRuntimeInvalidationFailureKind =
  PaidInvalidationFailureKind | "safety_hold" | "case_closed";
type CaseLifecycleFailureKind = "safety_hold" | "case_closed";

type ZeroAttemptFinalizationFailureKind =
  "runtime_not_dispatched" | SharedRuntimeInvalidationFailureKind;

type ZeroAttemptFinalizationResult<
  FailureKind extends ZeroAttemptFinalizationFailureKind =
    "runtime_not_dispatched" | PaidInvalidationFailureKind,
> =
  | Readonly<{
      status: "finalized";
      operationId: string;
      failureKind: FailureKind;
    }>
  | Readonly<{ status: "unavailable" }>;

type AttemptTerminalFinalizationResult =
  | Readonly<{
      status: "finalized";
      operationId: string;
      failureKind:
        | "context_revoked"
        | "provider_attempt_terminal"
        | "delivery_unknown"
        | "runtime_candidate_unavailable"
        | "runtime_interrupted"
        | "safety_signal";
    }>
  | Readonly<{ status: "unavailable" }>;

type PaidInvalidationFailureKind = Extract<
  ConversationRuntimeExecutionReconcileFailureKind,
  "context_revoked" | "authority_changed" | "relationship_authority_changed"
>;

type PaidInvalidationFinalizationResult<
  FailureKind extends SharedRuntimeInvalidationFailureKind =
    PaidInvalidationFailureKind,
> =
  | Readonly<{
      status: "finalized";
      operationId: string;
      failureKind: FailureKind;
    }>
  | Readonly<{ status: "unavailable" }>;

export type SharedRuntimeAcquireResult =
  | Readonly<{
      status: "acquired" | "replayed";
      turn: TurnIdentity;
      leaseExpiresAt: Date;
    }>
  | Readonly<{ status: "queued"; blockingOperationId: string }>
  | Readonly<{
      status:
        | "busy"
        | "denied"
        | "invalid_input"
        | "not_found"
        | "authority_changed"
        | "terminal"
        | "reconciliation_required"
        | "unavailable";
    }>;

export type SharedRuntimeExecutionClaim = Readonly<{
  operationId: string;
  threadId: string;
  epoch: string;
  fence: string;
  state: "active" | "revoked";
}>;

export type SharedRuntimeExecutionClaimReadResult =
  | Readonly<{
      status: "observed";
      claim: SharedRuntimeExecutionClaim | null;
    }>
  | Readonly<{
      status: "denied" | "invalid_input" | "unavailable";
    }>;

type ClaimReadInput = Readonly<{
  fixtureNamespace: string;
  principalId: string;
  turn: unknown;
}>;

type AcquireInput = Readonly<{
  principalId: string;
  roomId: string;
  operationId: string;
  workerId: string;
}>;

export type SharedRuntimePrepareOperationInput = Readonly<{
  actorId: string;
  threadId: string;
  operationId: string;
  operationKey: string;
  requestDigest: string;
  runtimeRevision: string;
  policyRevision: string;
  expectedEpoch: number;
}>;

export type SharedRuntimePrepareOperationReceipt = Readonly<{
  operationId: string;
  fixtureNamespace: string;
  actorId: string;
  threadId: string;
  sourceMessageId: string;
  operationKey: string;
  requestDigest: string;
  runtimeRevision: string;
  policyRevision: string;
  epoch: string;
  triggerSeq: string;
}>;

export type SharedRuntimePrepareOperationResult =
  | Readonly<{
      status: "replayed";
      receipt: SharedRuntimePrepareOperationReceipt;
    }>
  | Readonly<{
      status:
        | "conflict"
        | "denied"
        | "invalid_input"
        | "not_admissible"
        | "unavailable";
    }>;

export type SharedRuntimeStopDirectMentionResult =
  | Readonly<{
      status: "stopped" | "replayed";
      operationId: string;
      roomId: string;
      sourceMessageId: string;
      sourceMessageVersion: number;
      receipt: Readonly<{
        operationId: string;
        commandType: typeof stopPendingDirectMentionCommand;
        targetId: string;
        resultingVersion: number;
        idempotencyStatus: "created" | "replayed";
        committedAt: string;
      }>;
    }>
  | Readonly<{
      status: "published" | "terminal";
      operationId: string;
      roomId: string;
      sourceMessageId: string;
      sourceMessageVersion: number;
    }>
  | Readonly<{
      status:
        | "conflict"
        | "denied"
        | "invalid_input"
        | "not_admissible"
        | "not_found"
        | "unavailable";
    }>;

type PrepareOperationRow = Readonly<{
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
}>;

type PrepareOperationUsingInput = Omit<
  SharedRuntimePrepareOperationInput,
  "actorId" | "threadId"
> &
  Readonly<{
    fixtureNamespace: string;
    principalId: string;
    roomId: string;
  }>;

function isUuid(value: string): boolean {
  return uuidPattern.test(value);
}

function parsePositiveBigint(value: string | null): bigint | null {
  if (value === null || !/^[1-9][0-9]*$/.test(value)) return null;
  const parsed = BigInt(value);
  return parsed <= postgresBigintMaximum ? parsed : null;
}

function parseNonnegativeBigint(value: string | null): bigint | null {
  if (value === null || !/^(?:0|[1-9][0-9]*)$/.test(value)) return null;
  const parsed = BigInt(value);
  return parsed <= postgresBigintMaximum ? parsed : null;
}

function parseDate(value: string | null): Date | null {
  if (value === null) return null;
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? new Date(timestamp) : null;
}

function parsePrepareParticipantIds(
  value: unknown,
): readonly [string, string] | null {
  if (!Array.isArray(value) || value.length !== 2) return null;
  const [first, second] = value;
  if (
    typeof first !== "string" ||
    typeof second !== "string" ||
    !isUuid(first) ||
    !isUuid(second) ||
    first === second ||
    first.localeCompare(second) >= 0
  ) {
    return null;
  }
  return [first, second];
}

async function lockRoomAuthorityUsing(
  transaction: RelationshipAuthorityTransaction,
  fixtureNamespace: string,
  caseId: string,
) {
  await lockRelationshipAuthorityForCaseUsing(
    transaction,
    fixtureNamespace,
    caseId,
  );
  const caseResult = await transaction.execute<{ id: string }>(sql`
    select id::text as id
    from repair_cases
    where fixture_namespace = ${fixtureNamespace}
      and id = ${caseId}::uuid
    for update
  `);
  if (caseResult.rows.length !== 1) return false;
  await transaction.execute(sql`
    select id
    from relationship_rooms
    where fixture_namespace = ${fixtureNamespace}
      and case_id = ${caseId}::uuid
    for update
  `);
  return true;
}

async function readTrustedRoomUsing(
  transaction: RelationshipAuthorityTransaction,
  fixtureNamespace: string,
  roomId: string,
) {
  const result = await transaction.execute<{
    case_id: string;
    relationship_id: string;
  }>(sql`
    select room.case_id::text as case_id,
      room.relationship_id::text as relationship_id
    from relationship_rooms as room
    inner join repair_cases as repair_case
      on repair_case.id = room.case_id
      and repair_case.fixture_namespace = room.fixture_namespace
    where room.fixture_namespace = ${fixtureNamespace}
      and room.id = ${roomId}::uuid
    limit 1
  `);
  return result.rows[0] ?? null;
}

function validPrepareOperationRow(row: PrepareOperationRow): boolean {
  const triggerSequence = parsePositiveBigint(row.trigger_seq);
  const triggerRevision = parsePositiveBigint(row.trigger_revision);
  const triggerEligibilityRevision = parsePositiveBigint(
    row.trigger_eligibility_revision,
  );
  const epoch = parsePositiveBigint(row.epoch);
  const historyStart = parsePositiveBigint(row.history_start_sequence);
  const participantIds = parsePrepareParticipantIds(row.participant_user_ids);
  if (
    !isUuid(row.operation_id) ||
    typeof row.fixture_namespace !== "string" ||
    row.fixture_namespace.trim().length === 0 ||
    !isUuid(row.room_id) ||
    !isUuid(row.case_id) ||
    !isUuid(row.relationship_id) ||
    !isUuid(row.actor_user_id) ||
    !isUuid(row.source_message_id) ||
    row.execution_kind !== "conversation_runtime" ||
    triggerSequence === null ||
    triggerRevision === null ||
    triggerEligibilityRevision === null ||
    epoch === null ||
    historyStart === null ||
    historyStart > triggerSequence ||
    row.history_policy_revision !== sharedRuntimeHistoryPolicyRevision ||
    typeof row.runtime_revision !== "string" ||
    row.runtime_revision.trim().length === 0 ||
    typeof row.policy_revision !== "string" ||
    row.policy_revision.trim().length === 0 ||
    typeof row.operation_key !== "string" ||
    row.operation_key.trim().length === 0 ||
    !/^[a-f0-9]{64}$/.test(row.request_digest) ||
    ![
      "queued",
      "preparing",
      "effect_pending",
      "reconciliation_required",
      "completed",
      "cancelled",
      "failed",
    ].includes(row.state) ||
    participantIds === null
  ) {
    return false;
  }
  return true;
}

async function readPrepareCandidatesForUpdate(
  transaction: RelationshipAuthorityTransaction,
  input: PrepareOperationUsingInput,
) {
  const result = await transaction.execute<PrepareOperationRow>(sql`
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
      state
    from shared_runtime_operations
    where fixture_namespace = ${input.fixtureNamespace}
      and room_id = ${input.roomId}::uuid
      and (
        operation_id = ${input.operationId}::uuid
        or operation_key = ${input.operationKey}
      )
    order by operation_id
    for update
  `);
  return result.rows;
}

async function prepareOperationUsing(
  transaction: RelationshipAuthorityTransaction,
  input: PrepareOperationUsingInput,
): Promise<SharedRuntimePrepareOperationResult> {
  const roomCandidate = await readTrustedRoomUsing(
    transaction,
    input.fixtureNamespace,
    input.roomId,
  );
  if (!roomCandidate) return { status: "not_admissible" };
  if (
    !isUuid(roomCandidate.case_id) ||
    !isUuid(roomCandidate.relationship_id)
  ) {
    return { status: "unavailable" };
  }
  if (
    !(await lockRoomAuthorityUsing(
      transaction,
      input.fixtureNamespace,
      roomCandidate.case_id,
    ))
  ) {
    return { status: "not_admissible" };
  }

  const currentRoom = await readTrustedRoomUsing(
    transaction,
    input.fixtureNamespace,
    input.roomId,
  );
  if (!currentRoom) return { status: "not_admissible" };
  if (
    currentRoom.case_id !== roomCandidate.case_id ||
    currentRoom.relationship_id !== roomCandidate.relationship_id
  ) {
    return { status: "unavailable" };
  }

  const authoritySnapshot = await loadRoomAuthoritySnapshotUsing(
    transaction,
    input.fixtureNamespace,
    input.principalId,
    input.roomId,
  );
  if (!authoritySnapshot) return { status: "denied" };
  if (
    authoritySnapshot.roomId !== input.roomId ||
    authoritySnapshot.caseId !== currentRoom.case_id ||
    authoritySnapshot.relationshipId !== currentRoom.relationship_id
  ) {
    return { status: "unavailable" };
  }
  if (!resolveRoomCapabilities(authoritySnapshot).discover.allowed) {
    return { status: "denied" };
  }

  const candidates = await readPrepareCandidatesForUpdate(transaction, input);
  if (candidates.length === 0) return { status: "not_admissible" };
  if (candidates.length !== 1) return { status: "conflict" };
  const operation = candidates[0];
  if (!operation) return { status: "unavailable" };
  if (!validPrepareOperationRow(operation)) return { status: "unavailable" };
  if (
    operation.fixture_namespace !== input.fixtureNamespace ||
    operation.room_id !== input.roomId ||
    operation.case_id !== currentRoom.case_id ||
    operation.relationship_id !== currentRoom.relationship_id
  ) {
    return { status: "conflict" };
  }
  if (operation.actor_user_id !== input.principalId) {
    return { status: "denied" };
  }
  const participants = parsePrepareParticipantIds(
    operation.participant_user_ids,
  );
  if (!participants) return { status: "unavailable" };
  if (!participants.includes(operation.actor_user_id)) {
    return { status: "unavailable" };
  }
  const storedEpoch = parsePositiveBigint(operation.epoch);
  const triggerSequence = parsePositiveBigint(operation.trigger_seq);
  if (storedEpoch === null || triggerSequence === null) {
    return { status: "unavailable" };
  }
  if (
    operation.operation_id !== input.operationId ||
    operation.operation_key !== input.operationKey ||
    operation.request_digest !== input.requestDigest ||
    operation.runtime_revision !== input.runtimeRevision ||
    operation.policy_revision !== input.policyRevision ||
    storedEpoch !== BigInt(input.expectedEpoch)
  ) {
    return { status: "conflict" };
  }

  return {
    status: "replayed",
    receipt: {
      operationId: operation.operation_id,
      fixtureNamespace: operation.fixture_namespace,
      actorId: operation.actor_user_id,
      threadId: operation.room_id,
      sourceMessageId: operation.source_message_id,
      operationKey: operation.operation_key,
      requestDigest: operation.request_digest,
      runtimeRevision: operation.runtime_revision,
      policyRevision: operation.policy_revision,
      epoch: storedEpoch.toString(),
      triggerSeq: triggerSequence.toString(),
    },
  };
}

async function readOperationForUpdate(
  transaction: RelationshipAuthorityTransaction,
  fixtureNamespace: string,
  roomId: string,
  operationId: string,
) {
  const result = await transaction.execute<OperationLockRow>(sql`
    select operation_id::text as operation_id,
      fixture_namespace,
      room_id::text as room_id,
      case_id::text as case_id,
      relationship_id::text as relationship_id,
      actor_user_id::text as actor_user_id,
      source_message_id::text as source_message_id,
      execution_kind::text as execution_kind,
      trigger_seq::text as trigger_seq,
      trigger_revision::text as trigger_revision,
      trigger_eligibility_revision::text as trigger_eligibility_revision,
      participant_user_ids,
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
      execution_authority_digest,
      shared_case_memory_dependencies,
      relationship_support_policy_digest
    from shared_runtime_operations
    where fixture_namespace = ${fixtureNamespace}
      and room_id = ${roomId}::uuid
      and operation_id = ${operationId}::uuid
    for update
  `);
  return result.rows[0] ?? null;
}

async function readOperationIdBySourceUsing(
  transaction: RelationshipAuthorityTransaction,
  fixtureNamespace: string,
  roomId: string,
  sourceMessageId: string,
): Promise<
  | Readonly<{ status: "found"; operationId: string }>
  | Readonly<{ status: "not_found" | "unavailable" }>
> {
  const result = await transaction.execute<{ operation_id: string }>(sql`
    select operation_id::text as operation_id
    from shared_runtime_operations
    where fixture_namespace = ${fixtureNamespace}
      and room_id = ${roomId}::uuid
      and source_message_id = ${sourceMessageId}::uuid
    limit 2
  `);
  if (result.rows.length === 0) return { status: "not_found" };
  const operationId = result.rows[0]?.operation_id;
  if (
    result.rows.length !== 1 ||
    typeof operationId !== "string" ||
    !isUuid(operationId)
  ) {
    return { status: "unavailable" };
  }
  return { status: "found", operationId: operationId.toLowerCase() };
}

function stopPendingDirectMentionFingerprint(
  input: Pick<
    StopPendingDirectMentionInput,
    "actorId" | "roomId" | "sourceMessageId" | "sourceMessageVersion"
  >,
  operationId: string,
): string {
  return createHash("sha256")
    .update(
      JSON.stringify({
        command: stopPendingDirectMentionCommand,
        actorId: input.actorId,
        operationId,
        roomId: input.roomId,
        sourceMessageId: input.sourceMessageId,
        sourceMessageVersion: input.sourceMessageVersion,
      }),
      "utf8",
    )
    .digest("hex");
}

async function readStopPendingDirectMentionReceiptUsing(
  transaction: RelationshipAuthorityTransaction,
  fixtureNamespace: string,
  actorId: string,
  idempotencyKey: string,
): Promise<StopDirectMentionReceiptRow | null | undefined> {
  const result = await transaction.execute<StopDirectMentionReceiptRow>(sql`
    select id::text as receipt_id,
      request_fingerprint,
      target_id::text as target_id,
      resulting_version::text as resulting_version,
      committed_at::text as committed_at
    from operation_receipts
    where fixture_namespace = ${fixtureNamespace}
      and actor_user_id = ${actorId}::uuid
      and command_type = ${stopPendingDirectMentionCommand}
      and idempotency_key = ${idempotencyKey}
    limit 2
  `);
  if (result.rows.length > 1) return undefined;
  return result.rows[0] ?? null;
}

function stopPendingDirectMentionReceiptResult(
  row: StopDirectMentionReceiptRow,
  input: StopPendingDirectMentionInput,
  operationId: string,
  fingerprint: string,
  idempotencyStatus: "created" | "replayed",
): SharedRuntimeStopDirectMentionResult {
  const resultingVersion = parsePositiveBigint(row.resulting_version);
  const committedAt = parseDate(row.committed_at);
  if (
    !isUuid(row.receipt_id) ||
    !/^[a-f0-9]{64}$/.test(row.request_fingerprint) ||
    !isUuid(row.target_id) ||
    resultingVersion === null ||
    resultingVersion > BigInt(Number.MAX_SAFE_INTEGER) ||
    committedAt === null
  ) {
    return { status: "unavailable" };
  }
  if (
    row.request_fingerprint !== fingerprint ||
    row.target_id !== input.roomId
  ) {
    return { status: "conflict" };
  }
  return {
    status: idempotencyStatus === "created" ? "stopped" : "replayed",
    operationId,
    roomId: input.roomId,
    sourceMessageId: input.sourceMessageId,
    sourceMessageVersion: input.sourceMessageVersion,
    receipt: {
      operationId: row.receipt_id.toLowerCase(),
      commandType: stopPendingDirectMentionCommand,
      targetId: row.target_id.toLowerCase(),
      resultingVersion: Number(resultingVersion),
      idempotencyStatus,
      committedAt: committedAt.toISOString(),
    },
  };
}

async function readRepairCaseVersionUsing(
  transaction: RelationshipAuthorityTransaction,
  fixtureNamespace: string,
  caseId: string,
): Promise<number | null> {
  const result = await transaction.execute<{ version: string }>(sql`
    select version::text as version
    from repair_cases
    where fixture_namespace = ${fixtureNamespace}
      and id = ${caseId}::uuid
    limit 1
  `);
  const version = parsePositiveBigint(result.rows[0]?.version ?? null);
  if (version === null || version > BigInt(Number.MAX_SAFE_INTEGER))
    return null;
  return Number(version);
}

async function readDbClock(transaction: RelationshipAuthorityTransaction) {
  const result = await transaction.execute<DbClockRow>(sql`
    select clock_timestamp()::text as now
  `);
  const now = parseDate(result.rows[0]?.now ?? null);
  return now;
}

function validStopOwnedOperation(operation: OperationLockRow): boolean {
  const triggerSequence = parsePositiveBigint(operation.trigger_seq);
  const triggerRevision = parsePositiveBigint(operation.trigger_revision);
  const triggerEligibilityRevision = parsePositiveBigint(
    operation.trigger_eligibility_revision,
  );
  const epoch = parsePositiveBigint(operation.epoch);
  const historyStart = parsePositiveBigint(operation.history_start_sequence);
  const participants = parsePrepareParticipantIds(
    operation.participant_user_ids,
  );
  if (
    !isUuid(operation.operation_id) ||
    typeof operation.fixture_namespace !== "string" ||
    operation.fixture_namespace.trim().length === 0 ||
    !isUuid(operation.room_id) ||
    !isUuid(operation.case_id) ||
    !isUuid(operation.relationship_id) ||
    !isUuid(operation.actor_user_id) ||
    !isUuid(operation.source_message_id) ||
    operation.execution_kind !== "conversation_runtime" ||
    triggerSequence === null ||
    triggerRevision === null ||
    triggerEligibilityRevision === null ||
    epoch === null ||
    historyStart === null ||
    historyStart > triggerSequence ||
    operation.history_policy_revision !== sharedRuntimeHistoryPolicyRevision ||
    typeof operation.runtime_revision !== "string" ||
    operation.runtime_revision.trim().length === 0 ||
    typeof operation.policy_revision !== "string" ||
    operation.policy_revision.trim().length === 0 ||
    operation.operation_key !==
      `shared_direct_mention:${operation.source_message_id}` ||
    !/^[a-f0-9]{64}$/.test(operation.request_digest) ||
    ![
      "queued",
      "preparing",
      "effect_pending",
      "reconciliation_required",
      "completed",
      "cancelled",
      "failed",
    ].includes(operation.state) ||
    participants === null ||
    !participants.includes(operation.actor_user_id)
  ) {
    return false;
  }

  const fence = parsePositiveBigint(operation.fence);
  const readThrough = parsePositiveBigint(operation.read_through_seq);
  const membershipRevision = parsePositiveBigint(operation.membership_revision);
  const eligibilityRevision = parsePositiveBigint(
    operation.eligibility_revision,
  );
  const leaseExpiresAt = parseDate(operation.lease_expires_at);
  const claimedRunStartedAt = parseDate(operation.claimed_run_started_at);
  const hasAnyCapture =
    operation.fence !== null ||
    operation.worker_id !== null ||
    operation.lease_expires_at !== null ||
    operation.claimed_run_started_at !== null ||
    operation.read_through_seq !== null ||
    operation.membership_revision !== null ||
    operation.eligibility_revision !== null ||
    operation.execution_authority_digest !== null;
  if (operation.state === "queued" && !hasAnyCapture) return true;
  return (
    operation.state !== "queued" &&
    fence !== null &&
    typeof operation.worker_id === "string" &&
    operation.worker_id.trim().length > 0 &&
    leaseExpiresAt !== null &&
    claimedRunStartedAt !== null &&
    readThrough !== null &&
    readThrough >= triggerSequence &&
    membershipRevision !== null &&
    eligibilityRevision !== null &&
    /^[a-f0-9]{64}$/.test(operation.execution_authority_digest ?? "")
  );
}

function operationHasNoCapture(operation: OperationLockRow): boolean {
  return (
    operation.fence === null &&
    operation.worker_id === null &&
    operation.lease_expires_at === null &&
    operation.claimed_run_started_at === null &&
    operation.read_through_seq === null &&
    operation.membership_revision === null &&
    operation.eligibility_revision === null &&
    operation.execution_authority_digest === null
  );
}

function validUncapturedCancelledOperation(
  operation: OperationLockRow,
): boolean {
  const triggerSequence = parsePositiveBigint(operation.trigger_seq);
  const triggerRevision = parsePositiveBigint(operation.trigger_revision);
  const triggerEligibilityRevision = parsePositiveBigint(
    operation.trigger_eligibility_revision,
  );
  const epoch = parsePositiveBigint(operation.epoch);
  const historyStart = parsePositiveBigint(operation.history_start_sequence);
  const participants = parsePrepareParticipantIds(
    operation.participant_user_ids,
  );
  return (
    operation.state === "cancelled" &&
    operationHasNoCapture(operation) &&
    isUuid(operation.operation_id) &&
    typeof operation.fixture_namespace === "string" &&
    operation.fixture_namespace.trim().length > 0 &&
    isUuid(operation.room_id) &&
    isUuid(operation.case_id) &&
    isUuid(operation.relationship_id) &&
    isUuid(operation.actor_user_id) &&
    isUuid(operation.source_message_id) &&
    operation.execution_kind === "conversation_runtime" &&
    triggerSequence !== null &&
    triggerRevision !== null &&
    triggerEligibilityRevision !== null &&
    epoch !== null &&
    historyStart !== null &&
    historyStart <= triggerSequence &&
    operation.history_policy_revision === sharedRuntimeHistoryPolicyRevision &&
    typeof operation.runtime_revision === "string" &&
    operation.runtime_revision.trim().length > 0 &&
    typeof operation.policy_revision === "string" &&
    operation.policy_revision.trim().length > 0 &&
    operation.operation_key ===
      `shared_direct_mention:${operation.source_message_id}` &&
    /^[a-f0-9]{64}$/.test(operation.request_digest) &&
    participants !== null &&
    participants.includes(operation.actor_user_id)
  );
}

function validReconcileOperation(operation: OperationLockRow): boolean {
  return (
    validStopOwnedOperation(operation) ||
    validUncapturedCancelledOperation(operation)
  );
}

function buildCapturedTurnIdentity(
  operation: OperationLockRow,
): TurnIdentity | null {
  const participants = parsePrepareParticipantIds(
    operation.participant_user_ids,
  );
  const fence = parsePositiveBigint(operation.fence);
  const readThrough = parsePositiveBigint(operation.read_through_seq);
  const membershipRevision = parsePositiveBigint(operation.membership_revision);
  const eligibilityRevision = parsePositiveBigint(
    operation.eligibility_revision,
  );
  const epoch = parsePositiveBigint(operation.epoch);
  const triggerSequence = parsePositiveBigint(operation.trigger_seq);
  const triggerRevision = parsePositiveBigint(operation.trigger_revision);
  const triggerEligibilityRevision = parsePositiveBigint(
    operation.trigger_eligibility_revision,
  );
  if (
    !participants ||
    fence === null ||
    readThrough === null ||
    membershipRevision === null ||
    eligibilityRevision === null ||
    epoch === null ||
    triggerSequence === null ||
    triggerRevision === null ||
    triggerEligibilityRevision === null
  ) {
    return null;
  }
  const parsed = parseTurnIdentity({
    schemaVersion: "turn/1",
    operationId: operation.operation_id,
    operationKey: operation.operation_key,
    requestDigest: operation.request_digest,
    threadId: operation.room_id,
    mode: "shared",
    epoch: epoch.toString(),
    trigger: {
      kind: "shared_direct_mention",
      source: {
        threadId: operation.room_id,
        sourceId: operation.source_message_id,
        revision: triggerRevision.toString(),
        seq: triggerSequence.toString(),
        author: { kind: "human", actorId: operation.actor_user_id },
        eligibilityRevision: triggerEligibilityRevision.toString(),
      },
    },
    actorId: operation.actor_user_id,
    participants,
    readThroughSeq: readThrough.toString(),
    runtimeRevision: operation.runtime_revision,
    policyRevision: operation.policy_revision,
    authority: {
      membershipRevision: membershipRevision.toString(),
      eligibilityRevision: eligibilityRevision.toString(),
      continuityEpoch: epoch.toString(),
      fence: fence.toString(),
    },
  });
  if (!parsed.ok || !turnMatchesOperation(parsed.value, operation)) {
    return null;
  }
  return parsed.value;
}

async function readStopOwnedProductUsing(
  transaction: RelationshipAuthorityTransaction,
  fixtureNamespace: string,
  operationId: string,
): Promise<StopOwnedProductRow | null> {
  const result = await transaction.execute<StopOwnedProductRow>(sql`
    select intervention.id::text as intervention_id,
      intervention.case_id::text as intervention_case_id,
      intervention.actor_user_id::text as intervention_actor_user_id,
      intervention.direct_mention_message_id::text as direct_mention_message_id,
      intervention.execution_kind::text as execution_kind,
      intervention.trigger_type::text as trigger_type,
      intervention.charter_version::text as charter_version,
      intervention.status::text as status,
      intervention.failure_kind,
      (intervention.output is null) as output_is_null,
      intervention.returned_model,
      intervention.latency_ms::text as latency_ms,
      intervention.manifest_id::text as manifest_id,
      intervention.display_message_id::text as display_message_id,
      intervention.started_at::text as started_at,
      intervention.completed_at::text as completed_at,
      intervention.invalidated_at::text as invalidated_at,
      intervention.invalidated_by_operation_id::text as invalidated_by_operation_id,
      trigger.id::text as trigger_id,
      trigger.fixture_namespace as trigger_fixture_namespace,
      trigger.case_id::text as trigger_case_id,
      trigger.room_id::text as trigger_room_id,
      trigger.author_type::text as trigger_author_type,
      trigger.author_user_id::text as trigger_author_user_id,
      trigger.message_type as trigger_message_type,
      trigger.facilitator_requested as trigger_facilitator_requested,
      trigger.message_sequence::text as trigger_message_sequence,
      trigger.version::text as trigger_version,
      trigger.charter_version_at_creation::text as trigger_charter_version_at_creation
    from ai_interventions as intervention
    left join room_messages as trigger
      on trigger.fixture_namespace = intervention.fixture_namespace
      and trigger.case_id = intervention.case_id
      and trigger.id = intervention.direct_mention_message_id
    where intervention.fixture_namespace = ${fixtureNamespace}
      and intervention.id = ${operationId}::uuid
    for update of intervention
  `);
  return result.rows[0] ?? null;
}

function classifyStopOwnedProduct(
  row: StopOwnedProductRow,
  operation: OperationLockRow,
  allowUnstartedInvalidation = false,
): StopProductShape | null {
  const charterVersion = parsePositiveBigint(row.charter_version);
  const triggerSequence = parsePositiveBigint(row.trigger_message_sequence);
  const triggerRevision = parsePositiveBigint(row.trigger_version);
  const sourceCharterVersion = parsePositiveBigint(
    row.trigger_charter_version_at_creation,
  );
  const startedAt = parseDate(row.started_at);
  const completedAt = parseDate(row.completed_at);
  const hasNoCapture = operationHasNoCapture(operation);
  const unstartedPending =
    hasNoCapture &&
    operation.state === "queued" &&
    row.status === "pending" &&
    row.started_at === null;
  const unstartedRevoked =
    hasNoCapture &&
    operation.state === "cancelled" &&
    row.status === "withheld" &&
    row.failure_kind === "context_revoked" &&
    row.started_at === null;
  const unstartedUserStopped =
    hasNoCapture &&
    operation.state === "cancelled" &&
    row.status === "withheld" &&
    row.failure_kind === "user_stopped" &&
    row.started_at === null;
  const unstartedInvalidation =
    allowUnstartedInvalidation &&
    hasNoCapture &&
    (operation.state === "queued" || operation.state === "cancelled") &&
    row.status === "withheld" &&
    isSharedRuntimeInvalidationFailureKind(row.failure_kind) &&
    row.started_at === null;
  if (
    typeof row.output_is_null !== "boolean" ||
    row.intervention_id !== operation.operation_id ||
    row.intervention_case_id !== operation.case_id ||
    row.intervention_actor_user_id !== operation.actor_user_id ||
    row.direct_mention_message_id !== operation.source_message_id ||
    row.execution_kind !== "conversation_runtime" ||
    row.trigger_type !== "direct_mention" ||
    charterVersion === null ||
    row.trigger_id !== operation.source_message_id ||
    row.trigger_fixture_namespace !== operation.fixture_namespace ||
    row.trigger_case_id !== operation.case_id ||
    row.trigger_room_id !== operation.room_id ||
    row.trigger_author_type !== "human" ||
    row.trigger_author_user_id !== operation.actor_user_id ||
    row.trigger_message_type !== "human" ||
    row.trigger_facilitator_requested !== true ||
    triggerSequence?.toString() !== operation.trigger_seq ||
    triggerRevision?.toString() !== operation.trigger_revision ||
    sourceCharterVersion !== charterVersion ||
    (startedAt === null &&
      !unstartedPending &&
      !unstartedRevoked &&
      !unstartedUserStopped &&
      !unstartedInvalidation) ||
    (row.completed_at !== null && completedAt === null)
  ) {
    return null;
  }

  const invalidationPairMatches =
    (row.invalidated_at === null) ===
    (row.invalidated_by_operation_id === null);
  const hasNoModelResult =
    row.returned_model === null && row.latency_ms === null;
  if (
    row.status === "pending" &&
    row.failure_kind === null &&
    row.output_is_null &&
    hasNoModelResult &&
    row.manifest_id === null &&
    row.display_message_id === null &&
    completedAt === null &&
    invalidationPairMatches &&
    row.invalidated_at === null &&
    (startedAt !== null || unstartedPending)
  ) {
    return "pending";
  }
  if (
    row.status === "withheld" &&
    typeof row.failure_kind === "string" &&
    row.failure_kind.trim().length > 0 &&
    row.output_is_null &&
    hasNoModelResult &&
    row.manifest_id === null &&
    row.display_message_id === null &&
    completedAt !== null &&
    (startedAt === null
      ? unstartedRevoked || unstartedUserStopped || unstartedInvalidation
      : completedAt.getTime() >= startedAt.getTime()) &&
    invalidationPairMatches &&
    (row.invalidated_at === null || row.failure_kind === "context_revoked")
  ) {
    if (
      row.failure_kind === "runtime_not_dispatched" &&
      row.invalidated_at === null
    ) {
      return "runtime_not_dispatched";
    }
    return "terminal";
  }
  if (
    (row.status === "displayed" || row.status === "invalidated") &&
    row.failure_kind === null &&
    !row.output_is_null &&
    hasNoModelResult &&
    row.display_message_id !== null &&
    completedAt !== null &&
    startedAt !== null &&
    completedAt.getTime() >= startedAt.getTime() &&
    invalidationPairMatches &&
    (row.status === "displayed"
      ? row.invalidated_at === null
      : row.invalidated_at !== null)
  ) {
    return "terminal";
  }
  return null;
}

function operationProductTimesMatch(
  operation: OperationLockRow,
  product: StopOwnedProductRow,
): boolean {
  if (operationHasNoCapture(operation)) {
    return (
      operation.claimed_run_started_at === null && product.started_at === null
    );
  }
  const claimedRunStartedAt = parseDate(operation.claimed_run_started_at);
  const productStartedAt = parseDate(product.started_at);
  const productCompletedAt = parseDate(product.completed_at);
  return (
    claimedRunStartedAt !== null &&
    productStartedAt !== null &&
    claimedRunStartedAt.getTime() === productStartedAt.getTime() &&
    (product.completed_at === null ||
      (productCompletedAt !== null &&
        productCompletedAt.getTime() >= productStartedAt.getTime()))
  );
}

async function readSharedRuntimeHeadForUpdate(
  transaction: RelationshipAuthorityTransaction,
  fixtureNamespace: string,
  roomId: string,
): Promise<StopOwnedHeadRow | null> {
  const result = await transaction.execute<StopOwnedHeadRow>(sql`
    select fixture_namespace,
      room_id::text as room_id,
      case_id::text as case_id,
      relationship_id::text as relationship_id,
      history_policy_revision,
      history_start_sequence::text as history_start_sequence,
      continuity_epoch::text as continuity_epoch,
      fence::text as fence
    from shared_runtime_room_heads
    where fixture_namespace = ${fixtureNamespace}
      and room_id = ${roomId}::uuid
    for update
  `);
  return result.rows[0] ?? null;
}

async function readStoredParticipantIdsUsing(
  transaction: RelationshipAuthorityTransaction,
  fixtureNamespace: string,
  caseId: string,
  relationshipId: string,
): Promise<Readonly<{
  caseParticipants: readonly [string, string];
  relationshipParticipants: readonly [string, string];
}> | null> {
  const caseRows = await transaction.execute<{ user_id: string }>(sql`
    select user_id::text as user_id
    from case_participants
    where fixture_namespace = ${fixtureNamespace}
      and case_id = ${caseId}::uuid
    order by user_id
  `);
  const relationshipRows = await transaction.execute<{ user_id: string }>(sql`
    select user_id::text as user_id
    from relationship_participants
    where fixture_namespace = ${fixtureNamespace}
      and relationship_id = ${relationshipId}::uuid
    order by user_id
  `);
  const caseParticipants = parsePrepareParticipantIds(
    caseRows.rows.map((row) => row.user_id),
  );
  const relationshipParticipants = parsePrepareParticipantIds(
    relationshipRows.rows.map((row) => row.user_id),
  );
  if (!caseParticipants || !relationshipParticipants) return null;
  return { caseParticipants, relationshipParticipants };
}

type StoredUnlinkedRelationshipParticipantRow = Readonly<{
  relationship_status: string;
  unlinked_at: string | null;
  user_id: string;
  access_ended_at: string | null;
}>;

async function readRelationshipStatusUsing(
  transaction: RelationshipAuthorityTransaction,
  fixtureNamespace: string,
  relationshipId: string,
): Promise<"linked" | "paused" | "unlinked" | null> {
  const result = await transaction.execute<Readonly<{ status: string }>>(sql`
    select status::text as status
    from relationships
    where fixture_namespace = ${fixtureNamespace}
      and id = ${relationshipId}::uuid
    limit 1
  `);
  const status = result.rows[0]?.status;
  return status === "linked" || status === "paused" || status === "unlinked"
    ? status
    : null;
}

async function readUnlinkedRelationshipParticipantsUsing(
  transaction: RelationshipAuthorityTransaction,
  fixtureNamespace: string,
  relationshipId: string,
): Promise<readonly [string, string] | null> {
  const result =
    await transaction.execute<StoredUnlinkedRelationshipParticipantRow>(sql`
    select relationship.status::text as relationship_status,
      relationship.unlinked_at::text as unlinked_at,
      participant.user_id::text as user_id,
      participant.access_ended_at::text as access_ended_at
    from relationships as relationship
    inner join relationship_participants as participant
      on participant.fixture_namespace = relationship.fixture_namespace
      and participant.relationship_id = relationship.id
    where relationship.fixture_namespace = ${fixtureNamespace}
      and relationship.id = ${relationshipId}::uuid
    order by participant.user_id
  `);
  if (result.rows.length !== 2) return null;
  const first = result.rows[0];
  if (!first || first.relationship_status !== "unlinked") return null;
  const unlinkedAt = parseDate(first.unlinked_at);
  if (unlinkedAt === null) return null;
  for (const participant of result.rows) {
    const accessEndedAt = parseDate(participant.access_ended_at);
    if (
      participant.relationship_status !== "unlinked" ||
      participant.unlinked_at !== first.unlinked_at ||
      accessEndedAt === null ||
      accessEndedAt.getTime() !== unlinkedAt.getTime()
    ) {
      return null;
    }
  }
  return parsePrepareParticipantIds(result.rows.map(({ user_id }) => user_id));
}

async function readNativeZeroAttemptStatusUsing(
  transaction: RelationshipAuthorityTransaction,
  fixtureNamespace: string,
  operation: OperationLockRow,
  registration: Awaited<ReturnType<typeof loadRegistrationUsing>>,
): Promise<"zero" | "attempt" | "unavailable"> {
  if (registration.status === "not_found") {
    const graphRegistered = await hasProviderGraph(
      transaction,
      fixtureNamespace,
      operation.operation_id,
    );
    return graphRegistered === false ? "zero" : "unavailable";
  }
  if (registration.status !== "found") return "unavailable";
  const receipt = registration.receipt;
  if (
    receipt.operationId !== operation.operation_id ||
    receipt.runtimeRevision !== operation.runtime_revision ||
    receipt.scopeKeyDigest !==
      sharedRuntimeProviderScopeKeyDigest({
        fixtureNamespace,
        roomId: operation.room_id,
        epoch: operation.epoch,
      })
  ) {
    return "unavailable";
  }

  const nativeShape = await transaction.execute<NativeGraphShapeRow>(sql`
    select
      (select count(*)::text
       from provider_operation_nodes
       where fixture_namespace = ${fixtureNamespace}
         and graph_id = ${receipt.graphId}::uuid) as node_count,
      (select count(*)::text
       from provider_runtime_node_bindings
       where fixture_namespace = ${fixtureNamespace}
         and graph_id = ${receipt.graphId}::uuid) as binding_count,
      (select count(*)::text
       from provider_exposure_attempts
       where fixture_namespace = ${fixtureNamespace}
         and graph_id = ${receipt.graphId}::uuid) as attempt_count
  `);
  const shape = nativeShape.rows[0];
  if (!shape || !/^(?:0|[1-9][0-9]*)$/.test(shape.attempt_count)) {
    return "unavailable";
  }

  // A registered graph with any known attempt must go through the host's
  // reconcile path. The single-node/zero-attempt proof below applies only to
  // the cleanup case and must not reject a paid continuation graph first.
  if (shape.attempt_count !== "0") return "attempt";
  if (shape.node_count !== "1" || shape.binding_count !== "1") {
    return "unavailable";
  }

  const nodeLookup = await loadConversationRuntimeNodeUsing(
    transaction,
    fixtureNamespace,
    receipt,
    receipt.firstNode.nodeId,
  );
  if (
    nodeLookup.status !== "found" ||
    nodeLookup.node.nodeId !== receipt.firstNode.nodeId ||
    nodeLookup.node.ordinal !== 1 ||
    nodeLookup.node.snapshotId !== receipt.firstNode.snapshotId ||
    nodeLookup.node.purpose !== receipt.firstNode.purpose ||
    nodeLookup.node.predecessorNodeId !== null ||
    nodeLookup.node.allowedPredecessorOutcome !== null
  ) {
    return "unavailable";
  }

  const attemptLookup = await readConversationRuntimeAttemptUsing(transaction, {
    fixtureNamespace,
    operationId: operation.operation_id,
    nodeId: receipt.firstNode.nodeId,
  });
  if (attemptLookup.status === "not_found") return "zero";
  if (attemptLookup.status === "found") return "attempt";
  return "unavailable";
}

type KnownNativeFailureStatus =
  | "known_terminal"
  | "known_interrupted"
  | "known_safety_signal"
  | "delivery_unknown"
  | "known_unpublished_reply"
  | "other"
  | "unavailable"
  | Readonly<{
      status: "attempt_pending";
      operationId: string;
      nodeId: string;
      attemptId: string;
      admissionEventDigest: string;
    }>;

function isKnownPaidInvalidationNativeStatus(
  status: KnownNativeFailureStatus,
): boolean {
  if (typeof status === "object") {
    return status.status === "attempt_pending";
  }
  return (
    status === "known_terminal" ||
    status === "known_interrupted" ||
    status === "known_safety_signal" ||
    status === "delivery_unknown" ||
    status === "known_unpublished_reply"
  );
}

function isPaidInvalidationFailureKind(
  failureKind: string | null,
): failureKind is PaidInvalidationFailureKind {
  return (
    failureKind === "context_revoked" ||
    failureKind === "authority_changed" ||
    failureKind === "relationship_authority_changed"
  );
}

function isSharedRuntimeInvalidationFailureKind(
  failureKind: string | null,
): failureKind is SharedRuntimeInvalidationFailureKind {
  return (
    isPaidInvalidationFailureKind(failureKind) ||
    failureKind === "safety_hold" ||
    failureKind === "case_closed"
  );
}

function isCaseLifecycleFailureKind(
  failureKind: SharedRuntimeInvalidationFailureKind,
): failureKind is CaseLifecycleFailureKind {
  return failureKind === "safety_hold" || failureKind === "case_closed";
}

async function hasCaseLifecycleProducerEvidenceUsing(
  transaction: RelationshipAuthorityTransaction,
  fixtureNamespace: string,
  operation: OperationLockRow,
  product: StopOwnedProductRow,
): Promise<boolean> {
  const failureKind = product.failure_kind;
  if (!isSharedRuntimeInvalidationFailureKind(failureKind)) return false;
  if (!isCaseLifecycleFailureKind(failureKind)) return true;
  const completedAt = parseDate(product.completed_at);
  if (completedAt === null) return false;

  if (failureKind === "safety_hold") {
    const result = await transaction.execute<{ has_evidence: boolean }>(sql`
      select exists (
        select 1
        from safety_holds
        where fixture_namespace = ${fixtureNamespace}
          and case_id = ${operation.case_id}::uuid
          and activated_at = ${completedAt}::timestamptz
      ) as has_evidence
    `);
    return result.rows[0]?.has_evidence === true;
  }

  const result = await transaction.execute<{ has_evidence: boolean }>(sql`
    select exists (
      select 1
      from case_closures
      where fixture_namespace = ${fixtureNamespace}
        and case_id = ${operation.case_id}::uuid
        and relationship_id = ${operation.relationship_id}::uuid
        and closed_at = ${completedAt}::timestamptz
    ) as has_evidence
  `);
  return result.rows[0]?.has_evidence === true;
}

async function hasUserStoppedProducerEvidenceUsing(
  transaction: RelationshipAuthorityTransaction,
  fixtureNamespace: string,
  operation: OperationLockRow,
  product: StopOwnedProductRow,
): Promise<boolean> {
  const sourceMessageVersion = parsePositiveBigint(operation.trigger_revision);
  const completedAt = parseDate(product.completed_at);
  if (
    product.failure_kind !== "user_stopped" ||
    sourceMessageVersion === null ||
    sourceMessageVersion > BigInt(Number.MAX_SAFE_INTEGER) ||
    completedAt === null ||
    !isUuid(operation.actor_user_id) ||
    !isUuid(operation.room_id) ||
    !isUuid(operation.source_message_id)
  ) {
    return false;
  }

  const fingerprint = stopPendingDirectMentionFingerprint(
    {
      actorId: operation.actor_user_id,
      roomId: operation.room_id,
      sourceMessageId: operation.source_message_id,
      sourceMessageVersion: Number(sourceMessageVersion),
    },
    operation.operation_id,
  );
  const result = await transaction.execute<
    Readonly<{
      request_fingerprint: string;
      target_id: string;
      resulting_version: string;
      committed_at: string;
    }>
  >(sql`
    select request_fingerprint,
      target_id::text as target_id,
      resulting_version::text as resulting_version,
      committed_at::text as committed_at
    from operation_receipts
    where fixture_namespace = ${fixtureNamespace}
      and actor_user_id = ${operation.actor_user_id}::uuid
      and command_type = ${stopPendingDirectMentionCommand}
      and target_id = ${operation.room_id}::uuid
      and request_fingerprint = ${fingerprint}
      and committed_at = ${product.completed_at}::timestamptz
    limit 2
  `);
  if (result.rows.length !== 1) return false;

  const receipt = result.rows[0];
  const resultingVersion = parsePositiveBigint(
    receipt?.resulting_version ?? null,
  );
  const committedAt = parseDate(receipt?.committed_at ?? null);
  return (
    receipt?.request_fingerprint === fingerprint &&
    receipt.target_id === operation.room_id &&
    resultingVersion !== null &&
    resultingVersion <= BigInt(Number.MAX_SAFE_INTEGER) &&
    committedAt !== null &&
    committedAt.getTime() === completedAt.getTime()
  );
}

type FoundConversationRuntimeNode = Extract<
  Awaited<ReturnType<typeof loadConversationRuntimeNodeUsing>>,
  { status: "found" }
>["node"];

async function readInterruptedPredecessorStatusUsing(
  transaction: RelationshipAuthorityTransaction,
  fixtureNamespace: string,
  operation: OperationLockRow,
  registration: Extract<
    Awaited<ReturnType<typeof loadRegistrationUsing>>,
    { status: "found" }
  >["receipt"],
  child: FoundConversationRuntimeNode,
): Promise<"known_interrupted" | "unavailable"> {
  const predecessorNodeId = child.predecessorNodeId;
  const allowedOutcome = child.allowedPredecessorOutcome;
  if (
    child.ordinal <= 1 ||
    predecessorNodeId === null ||
    (allowedOutcome !== "ecr_summary" &&
      allowedOutcome !== "ecr_tool_continuation")
  ) {
    return "unavailable";
  }

  const predecessorLookup = await loadConversationRuntimeNodeUsing(
    transaction,
    fixtureNamespace,
    registration,
    predecessorNodeId,
  );
  if (predecessorLookup.status !== "found") return "unavailable";
  const predecessor = predecessorLookup.node;
  const predecessorPurposeMatches =
    allowedOutcome === "ecr_summary"
      ? predecessor.purpose === "compaction" &&
        predecessor.binding.requestKind === "summary"
      : (predecessor.purpose === "reply" ||
          predecessor.purpose === "tool_continuation") &&
        predecessor.binding.requestKind === "conversation";
  const childPurposeMatches =
    allowedOutcome === "ecr_summary"
      ? child.purpose === "reply" ||
        child.purpose === "tool_continuation" ||
        child.purpose === "compaction"
      : child.purpose === "tool_continuation" || child.purpose === "compaction";
  if (
    predecessor.nodeId !== predecessorNodeId ||
    predecessor.ordinal + 1 !== child.ordinal ||
    !predecessorPurposeMatches ||
    !childPurposeMatches
  ) {
    return "unavailable";
  }

  const attemptLookup = await readConversationRuntimeAttemptUsing(transaction, {
    fixtureNamespace,
    operationId: operation.operation_id,
    nodeId: predecessor.nodeId,
  });
  if (attemptLookup.status !== "found") return "unavailable";

  const { receipt, nativeState } = attemptLookup;
  const admission = receipt.admission;
  const terminal = receipt.firstTerminal;
  const expectedOutcome =
    allowedOutcome === "ecr_summary" ? "summary" : "tool_continuation";
  if (
    receipt.operationId !== operation.operation_id ||
    receipt.graphId !== registration.graphId ||
    receipt.nodeId !== predecessor.nodeId ||
    receipt.attemptId !== admission.attemptId ||
    admission.operationId !== operation.operation_id ||
    admission.graphId !== registration.graphId ||
    admission.nodeId !== predecessor.nodeId ||
    admission.ordinal !== predecessor.ordinal ||
    admission.snapshotId !== predecessor.snapshotId ||
    admission.purpose !== predecessor.purpose ||
    admission.profileDigest !== predecessor.profile.digest ||
    admission.requestDigest !== predecessor.binding.requestDigest ||
    terminal === null ||
    terminal.sequence !== 1 ||
    terminal.kind !== "result" ||
    terminal.payload.source !== "provider" ||
    terminal.payload.operationId !== operation.operation_id ||
    terminal.payload.graphId !== registration.graphId ||
    terminal.payload.nodeId !== predecessor.nodeId ||
    terminal.payload.attemptId !== receipt.attemptId ||
    terminal.payload.admissionEventDigest !== receipt.eventDigest ||
    terminal.payload.outcomeKind !== expectedOutcome ||
    terminal.payload.observation.purpose !== predecessor.purpose ||
    nativeState.providerOutcome !== "runtime_known" ||
    nativeState.validationOutcome !== "validated" ||
    nativeState.publicationOutcome !== "withheld" ||
    receipt.publicationBinding !== null
  ) {
    return "unavailable";
  }

  return "known_interrupted";
}

async function readKnownNativeFailureStatusUsing(
  transaction: RelationshipAuthorityTransaction,
  fixtureNamespace: string,
  operation: OperationLockRow,
  registrationLookup: Awaited<ReturnType<typeof loadRegistrationUsing>>,
): Promise<KnownNativeFailureStatus> {
  if (registrationLookup.status !== "found") return "unavailable";
  const registration = registrationLookup.receipt;
  if (
    registration.operationId !== operation.operation_id ||
    registration.runtimeRevision !== operation.runtime_revision ||
    registration.scopeKeyDigest !==
      sharedRuntimeProviderScopeKeyDigest({
        fixtureNamespace,
        roomId: operation.room_id,
        epoch: operation.epoch,
      })
  ) {
    return "unavailable";
  }

  const tailResult = await transaction.execute<NativeTailRow>(sql`
    select node_id::text as node_id,
      ordinal::text as ordinal,
      snapshot_id,
      purpose::text as purpose
    from provider_runtime_node_bindings
    where fixture_namespace = ${fixtureNamespace}
      and graph_id = ${registration.graphId}::uuid
    order by ordinal desc
    limit 1
  `);
  const tail = tailResult.rows[0];
  const ordinal = parsePositiveBigint(tail?.ordinal ?? null);
  if (
    !tail ||
    !isUuid(tail.node_id) ||
    ordinal === null ||
    ordinal > BigInt(Number.MAX_SAFE_INTEGER) ||
    typeof tail.snapshot_id !== "string" ||
    tail.snapshot_id.trim().length === 0 ||
    !["reply", "tool_continuation", "compaction"].includes(tail.purpose)
  ) {
    return "unavailable";
  }

  const nodeLookup = await loadConversationRuntimeNodeUsing(
    transaction,
    fixtureNamespace,
    registration,
    tail.node_id,
  );
  if (nodeLookup.status !== "found") return "unavailable";
  const tailNode = nodeLookup.node;
  if (
    tailNode.nodeId !== tail.node_id ||
    tailNode.ordinal !== Number(ordinal) ||
    tailNode.snapshotId !== tail.snapshot_id ||
    tailNode.purpose !== tail.purpose
  ) {
    return "unavailable";
  }

  const attemptLookup = await readConversationRuntimeAttemptUsing(transaction, {
    fixtureNamespace,
    operationId: operation.operation_id,
    nodeId: tailNode.nodeId,
  });
  if (attemptLookup.status === "not_found") {
    return readInterruptedPredecessorStatusUsing(
      transaction,
      fixtureNamespace,
      operation,
      registration,
      tailNode,
    );
  }
  if (attemptLookup.status !== "found") return "unavailable";

  const receipt = attemptLookup.receipt;
  const admission = receipt.admission;
  if (
    receipt.operationId !== operation.operation_id ||
    receipt.graphId !== registration.graphId ||
    receipt.nodeId !== tailNode.nodeId ||
    receipt.attemptId !== admission.attemptId ||
    admission.operationId !== operation.operation_id ||
    admission.graphId !== registration.graphId ||
    admission.nodeId !== tailNode.nodeId ||
    admission.snapshotId !== tailNode.snapshotId ||
    admission.ordinal !== tailNode.ordinal ||
    admission.purpose !== tailNode.purpose
  ) {
    return "unavailable";
  }

  const terminal = receipt.firstTerminal;
  if (terminal === null) {
    if (
      attemptLookup.nativeState.providerOutcome !== "dispatched" ||
      attemptLookup.nativeState.validationOutcome !== "pending" ||
      attemptLookup.nativeState.publicationOutcome !== "withheld" ||
      receipt.publicationBinding !== null
    ) {
      return "unavailable";
    }
    return {
      status: "attempt_pending",
      operationId: operation.operation_id,
      nodeId: tailNode.nodeId,
      attemptId: receipt.attemptId,
      admissionEventDigest: receipt.eventDigest,
    };
  }

  if (
    terminal.sequence !== 1 ||
    terminal.kind !== "result" ||
    terminal.payload.operationId !== operation.operation_id ||
    terminal.payload.graphId !== registration.graphId ||
    terminal.payload.nodeId !== tailNode.nodeId ||
    terminal.payload.attemptId !== receipt.attemptId ||
    terminal.payload.admissionEventDigest !== receipt.eventDigest
  ) {
    return "unavailable";
  }

  if (terminal.payload.source === "recovery") {
    if (
      terminal.payload.reason !== "recovery_without_result" ||
      attemptLookup.nativeState.providerOutcome !== "delivery_unknown" ||
      attemptLookup.nativeState.validationOutcome !== "rejected" ||
      attemptLookup.nativeState.publicationOutcome !== "withheld" ||
      receipt.publicationBinding !== null
    ) {
      return "unavailable";
    }
    return "delivery_unknown";
  }

  if (terminal.payload.observation.purpose !== tailNode.purpose) {
    return "unavailable";
  }
  if (terminal.payload.outcomeKind === "outcome_unknown") {
    if (
      attemptLookup.nativeState.providerOutcome !== "delivery_unknown" ||
      attemptLookup.nativeState.validationOutcome !== "rejected" ||
      attemptLookup.nativeState.publicationOutcome !== "withheld" ||
      receipt.publicationBinding !== null
    ) {
      return "unavailable";
    }
    return "delivery_unknown";
  }
  if (terminal.payload.outcomeKind === "safety_signal") {
    if (
      tailNode.binding.requestKind !== "conversation" ||
      (tailNode.purpose !== "reply" &&
        tailNode.purpose !== "tool_continuation") ||
      tailNode.profile.profile.modelProfile.responseFormat !==
        "emorapy_shared_result_v1" ||
      attemptLookup.nativeState.providerOutcome !== "runtime_known" ||
      attemptLookup.nativeState.validationOutcome !== "validated" ||
      attemptLookup.nativeState.publicationOutcome !== "withheld" ||
      receipt.publicationBinding !== null
    ) {
      return "unavailable";
    }
    return "known_safety_signal";
  }
  if (terminal.payload.outcomeKind === "reply") {
    if (
      tailNode.binding.requestKind !== "conversation" ||
      (tailNode.purpose !== "reply" &&
        tailNode.purpose !== "tool_continuation") ||
      attemptLookup.nativeState.providerOutcome !== "runtime_known" ||
      attemptLookup.nativeState.validationOutcome !== "validated" ||
      attemptLookup.nativeState.publicationOutcome !== "withheld" ||
      receipt.publicationBinding !== null
    ) {
      return "unavailable";
    }
    return "known_unpublished_reply";
  }
  if (
    terminal.payload.outcomeKind === "summary" ||
    terminal.payload.outcomeKind === "tool_continuation"
  ) {
    const validInterruptedOutcome =
      (terminal.payload.outcomeKind === "summary" &&
        tailNode.purpose === "compaction" &&
        tailNode.binding.requestKind === "summary") ||
      (terminal.payload.outcomeKind === "tool_continuation" &&
        (tailNode.purpose === "reply" ||
          tailNode.purpose === "tool_continuation") &&
        tailNode.binding.requestKind === "conversation");
    if (
      !validInterruptedOutcome ||
      attemptLookup.nativeState.providerOutcome !== "runtime_known" ||
      attemptLookup.nativeState.validationOutcome !== "validated" ||
      attemptLookup.nativeState.publicationOutcome !== "withheld" ||
      receipt.publicationBinding !== null
    ) {
      return "unavailable";
    }
    return "known_interrupted";
  }
  if (
    terminal.payload.outcomeKind !== "failed_known" &&
    terminal.payload.outcomeKind !== "not_sent"
  ) {
    return "other";
  }
  if (
    attemptLookup.nativeState.providerOutcome !== "runtime_known" ||
    attemptLookup.nativeState.validationOutcome !== "rejected" ||
    attemptLookup.nativeState.publicationOutcome !== "withheld" ||
    receipt.publicationBinding !== null
  ) {
    return "unavailable";
  }
  return "known_terminal";
}

async function hasSharedRuntimePublicationUsing(
  transaction: RelationshipAuthorityTransaction,
  fixtureNamespace: string,
  operationId: string,
): Promise<boolean | null> {
  const result = await transaction.execute<{ has_publication: boolean }>(sql`
    select exists (
      select 1
      from shared_runtime_publications
      where fixture_namespace = ${fixtureNamespace}
        and operation_id = ${operationId}::uuid
    ) as has_publication
  `);
  const hasPublication = result.rows[0]?.has_publication;
  return typeof hasPublication === "boolean" ? hasPublication : null;
}

async function finalizeZeroAttemptPreparationUsing<
  FailureKind extends ZeroAttemptFinalizationFailureKind,
>(
  transaction: RelationshipAuthorityTransaction,
  input: Readonly<{
    fixtureNamespace: string;
    operation: OperationLockRow;
    turn: TurnIdentity;
    workerId: string;
    product: StopOwnedProductRow;
    head: StopOwnedHeadRow;
    headFence: bigint;
    failureKind: FailureKind;
  }>,
): Promise<ZeroAttemptFinalizationResult<FailureKind>> {
  const {
    fixtureNamespace,
    operation,
    turn,
    workerId,
    product,
    head,
    headFence,
    failureKind,
  } = input;
  const operationFence = parsePositiveBigint(operation.fence);
  const claimedRunStartedAt = parseDate(operation.claimed_run_started_at);
  const productStartedAt = parseDate(product.started_at);
  const productCompletedAt = parseDate(product.completed_at);
  const expectedProductShape =
    failureKind === "runtime_not_dispatched" ? "pending" : "terminal";
  if (
    operation.state !== "preparing" ||
    operation.worker_id !== workerId ||
    operationFence === null ||
    headFence !== operationFence ||
    head.fence !== headFence.toString() ||
    !turnMatchesOperation(turn, operation) ||
    classifyStopOwnedProduct(product, operation) !== expectedProductShape ||
    claimedRunStartedAt === null ||
    productStartedAt === null ||
    claimedRunStartedAt.getTime() !== productStartedAt.getTime() ||
    !operationProductTimesMatch(operation, product) ||
    (failureKind !== "runtime_not_dispatched" &&
      (product.status !== "withheld" ||
        product.failure_kind !== failureKind ||
        productCompletedAt === null ||
        productCompletedAt.getTime() < claimedRunStartedAt.getTime()))
  ) {
    return { status: "unavailable" };
  }
  if (headFence === postgresBigintMaximum) {
    return { status: "unavailable" };
  }

  const now = await readDbClock(transaction);
  const completedAt =
    failureKind === "runtime_not_dispatched"
      ? claimedRunStartedAt
      : productCompletedAt;
  if (!now || !completedAt || now.getTime() < completedAt.getTime()) {
    return { status: "unavailable" };
  }
  const nextFence = headFence + 1n;
  const headUpdate = await transaction.execute(sql`
    update shared_runtime_room_heads
    set fence = ${nextFence.toString()}::bigint
    where fixture_namespace = ${fixtureNamespace}
      and room_id = ${operation.room_id}::uuid
      and case_id = ${operation.case_id}::uuid
      and relationship_id = ${operation.relationship_id}::uuid
      and fence = ${headFence.toString()}::bigint
  `);
  if (headUpdate.rowCount !== 1) {
    throw new Error("Shared runtime zero-B1 stop lost its Room head CAS.");
  }

  const operationUpdate = await transaction.execute(sql`
    update shared_runtime_operations
    set state = ${failureKind === "runtime_not_dispatched" ? "failed" : "cancelled"},
      updated_at = ${now}
    where fixture_namespace = ${fixtureNamespace}
      and operation_id = ${operation.operation_id}::uuid
      and room_id = ${operation.room_id}::uuid
      and case_id = ${operation.case_id}::uuid
      and relationship_id = ${operation.relationship_id}::uuid
      and actor_user_id = ${operation.actor_user_id}::uuid
      and execution_kind::text = 'conversation_runtime'
      and state = 'preparing'
      and fence = ${operationFence.toString()}::bigint
      and worker_id = ${workerId}
      and claimed_run_started_at = ${claimedRunStartedAt}
      and read_through_seq = ${operation.read_through_seq}::bigint
      and membership_revision = ${operation.membership_revision}::bigint
      and eligibility_revision = ${operation.eligibility_revision}::bigint
      and execution_authority_digest = ${operation.execution_authority_digest}
  `);
  if (operationUpdate.rowCount !== 1) {
    throw new Error("Shared runtime zero-B1 stop lost its operation CAS.");
  }

  if (failureKind === "runtime_not_dispatched") {
    const interventionUpdate = await transaction.execute(sql`
      update ai_interventions
      set status = 'withheld',
        failure_kind = 'runtime_not_dispatched',
        completed_at = ${now}
      where fixture_namespace = ${fixtureNamespace}
        and id = ${operation.operation_id}::uuid
        and case_id = ${operation.case_id}::uuid
        and actor_user_id = ${operation.actor_user_id}::uuid
        and direct_mention_message_id = ${operation.source_message_id}::uuid
        and execution_kind::text = 'conversation_runtime'
        and trigger_type::text = 'direct_mention'
        and status::text = 'pending'
        and failure_kind is null
        and output is null
        and returned_model is null
        and latency_ms is null
        and manifest_id is null
        and display_message_id is null
        and started_at = ${claimedRunStartedAt}
        and completed_at is null
        and invalidated_at is null
        and invalidated_by_operation_id is null
    `);
    if (interventionUpdate.rowCount !== 1) {
      throw new Error("Shared runtime zero-B1 stop lost its intervention CAS.");
    }
  }
  return {
    status: "finalized",
    operationId: operation.operation_id,
    failureKind,
  };
}

type AvailableSharedAuthoritySnapshot = Extract<
  Awaited<ReturnType<typeof readSharedRuntimeExecutionAuthorityUsing>>,
  { status: "available" }
>["snapshot"];

function sameCapturedDate(
  capturedValue: string | null,
  currentValue: Date | null,
): boolean {
  const capturedDate = parseDate(capturedValue);
  return (
    capturedDate !== null &&
    currentValue !== null &&
    capturedDate.getTime() === currentValue.getTime()
  );
}

function sharedAuthoritySnapshotMatchesOperationUsing(
  snapshot: AvailableSharedAuthoritySnapshot,
  operation: OperationLockRow,
  product: StopOwnedProductRow,
  headFence: bigint,
): boolean {
  const participants = parsePrepareParticipantIds(
    operation.participant_user_ids,
  );
  const fence = parsePositiveBigint(operation.fence);
  const readThrough = parsePositiveBigint(operation.read_through_seq);
  const membershipRevision = parsePositiveBigint(operation.membership_revision);
  const eligibilityRevision = parsePositiveBigint(
    operation.eligibility_revision,
  );
  const epoch = parsePositiveBigint(operation.epoch);
  const historyStart = parsePositiveBigint(operation.history_start_sequence);
  const charterVersion = parsePositiveBigint(product.charter_version);
  const observed = snapshot.operation;
  return (
    participants !== null &&
    fence !== null &&
    readThrough !== null &&
    membershipRevision !== null &&
    eligibilityRevision !== null &&
    epoch !== null &&
    historyStart !== null &&
    charterVersion !== null &&
    observed.operationId === operation.operation_id &&
    observed.fixtureNamespace === operation.fixture_namespace &&
    observed.roomId === operation.room_id &&
    observed.caseId === operation.case_id &&
    observed.relationshipId === operation.relationship_id &&
    observed.actorUserId === operation.actor_user_id &&
    observed.sourceMessageId === operation.source_message_id &&
    observed.participantUserIds.length === participants.length &&
    observed.participantUserIds.every(
      (participant, index) => participant === participants[index],
    ) &&
    observed.triggerSeq.toString() === operation.trigger_seq &&
    observed.triggerRevision.toString() === operation.trigger_revision &&
    observed.triggerEligibilityRevision.toString() ===
      operation.trigger_eligibility_revision &&
    observed.epoch === epoch &&
    observed.historyPolicyRevision === operation.history_policy_revision &&
    observed.historyStartSequence === historyStart &&
    observed.runtimeRevision === operation.runtime_revision &&
    observed.policyRevision === operation.policy_revision &&
    observed.operationKey === operation.operation_key &&
    observed.requestDigest === operation.request_digest &&
    observed.state === operation.state &&
    observed.fence === fence &&
    observed.workerId === operation.worker_id &&
    sameCapturedDate(operation.lease_expires_at, observed.leaseExpiresAt) &&
    sameCapturedDate(
      operation.claimed_run_started_at,
      observed.claimedRunStartedAt,
    ) &&
    observed.readThroughSeq === readThrough &&
    observed.membershipRevision === membershipRevision &&
    observed.eligibilityRevision === eligibilityRevision &&
    observed.executionAuthorityDigest ===
      operation.execution_authority_digest &&
    snapshot.intervention.status === "pending" &&
    snapshot.intervention.failureKind === null &&
    snapshot.intervention.completedAt === null &&
    snapshot.intervention.charterVersion === charterVersion &&
    sameCapturedDate(product.started_at, snapshot.intervention.startedAt) &&
    snapshot.authority.continuityEpoch === epoch &&
    snapshot.authority.historyStartSequence === historyStart &&
    snapshot.authority.headFence === headFence &&
    snapshot.authority.membershipRevision === membershipRevision &&
    snapshot.authority.eligibilityRevision === eligibilityRevision &&
    snapshot.authority.executionAuthorityDigest ===
      operation.execution_authority_digest
  );
}

async function finalizeAttemptTerminalUsing(
  transaction: RelationshipAuthorityTransaction,
  input: Readonly<{
    fixtureNamespace: string;
    operation: OperationLockRow;
    turn: TurnIdentity;
    product: StopOwnedProductRow;
    head: StopOwnedHeadRow;
    headFence: bigint;
    failureKind:
      | "context_revoked"
      | "provider_attempt_terminal"
      | "delivery_unknown"
      | "runtime_candidate_unavailable"
      | "runtime_interrupted"
      | "safety_signal";
  }>,
): Promise<AttemptTerminalFinalizationResult> {
  const {
    fixtureNamespace,
    operation,
    turn,
    product,
    head,
    headFence,
    failureKind,
  } = input;
  const operationFence = parsePositiveBigint(operation.fence);
  const claimedRunStartedAt = parseDate(operation.claimed_run_started_at);
  const productStartedAt = parseDate(product.started_at);
  const participants = parsePrepareParticipantIds(
    operation.participant_user_ids,
  );
  if (
    (operation.state !== "effect_pending" &&
      operation.state !== "reconciliation_required") ||
    operationFence === null ||
    headFence !== operationFence ||
    head.fence !== operationFence.toString() ||
    !turnMatchesOperation(turn, operation) ||
    !participants ||
    classifyStopOwnedProduct(product, operation) !== "pending" ||
    claimedRunStartedAt === null ||
    productStartedAt === null ||
    claimedRunStartedAt.getTime() !== productStartedAt.getTime() ||
    !operationProductTimesMatch(operation, product) ||
    typeof operation.worker_id !== "string" ||
    operation.worker_id.trim().length === 0 ||
    operation.lease_expires_at === null ||
    operation.read_through_seq === null ||
    operation.membership_revision === null ||
    operation.eligibility_revision === null ||
    operation.execution_authority_digest === null ||
    product.status !== "pending" ||
    product.failure_kind !== null ||
    !product.output_is_null ||
    product.returned_model !== null ||
    product.latency_ms !== null ||
    product.manifest_id !== null ||
    product.display_message_id !== null ||
    product.completed_at !== null ||
    product.invalidated_at !== null ||
    product.invalidated_by_operation_id !== null
  ) {
    return { status: "unavailable" };
  }
  if (headFence === postgresBigintMaximum) {
    return { status: "unavailable" };
  }

  const now = await readDbClock(transaction);
  if (!now || now.getTime() < claimedRunStartedAt.getTime()) {
    return { status: "unavailable" };
  }

  const nextFence = headFence + 1n;
  const headUpdate = await transaction.execute(sql`
    update shared_runtime_room_heads
    set fence = ${nextFence.toString()}::bigint
    where fixture_namespace = ${fixtureNamespace}
      and room_id = ${operation.room_id}::uuid
      and case_id = ${operation.case_id}::uuid
      and relationship_id = ${operation.relationship_id}::uuid
      and history_policy_revision = ${operation.history_policy_revision}
      and history_start_sequence = ${operation.history_start_sequence}::bigint
      and continuity_epoch = ${operation.epoch}::bigint
      and fence = ${headFence.toString()}::bigint
  `);
  if (headUpdate.rowCount !== 1) {
    throw new Error(
      "Shared runtime known-terminal stop lost its Room head CAS.",
    );
  }

  const operationUpdate = await transaction.execute(sql`
    update shared_runtime_operations
    set state = ${failureKind === "context_revoked" ? "cancelled" : "failed"},
      updated_at = ${now}
    where fixture_namespace = ${fixtureNamespace}
      and operation_id = ${operation.operation_id}::uuid
      and room_id = ${operation.room_id}::uuid
      and case_id = ${operation.case_id}::uuid
      and relationship_id = ${operation.relationship_id}::uuid
      and actor_user_id = ${operation.actor_user_id}::uuid
      and source_message_id = ${operation.source_message_id}::uuid
      and execution_kind::text = 'conversation_runtime'
      and participant_user_ids = ${JSON.stringify(participants)}::jsonb
      and trigger_seq = ${operation.trigger_seq}::bigint
      and trigger_revision = ${operation.trigger_revision}::bigint
      and trigger_eligibility_revision = ${operation.trigger_eligibility_revision}::bigint
      and epoch = ${operation.epoch}::bigint
      and history_policy_revision = ${operation.history_policy_revision}
      and history_start_sequence = ${operation.history_start_sequence}::bigint
      and runtime_revision = ${operation.runtime_revision}
      and policy_revision = ${operation.policy_revision}
      and operation_key = ${operation.operation_key}
      and request_digest = ${operation.request_digest}
      and state = ${operation.state}
      and fence = ${operationFence.toString()}::bigint
      and worker_id = ${operation.worker_id}
      and lease_expires_at = ${operation.lease_expires_at}::timestamptz
      and claimed_run_started_at = ${operation.claimed_run_started_at}::timestamptz
      and read_through_seq = ${operation.read_through_seq}::bigint
      and membership_revision = ${operation.membership_revision}::bigint
      and eligibility_revision = ${operation.eligibility_revision}::bigint
      and execution_authority_digest = ${operation.execution_authority_digest}
  `);
  if (operationUpdate.rowCount !== 1) {
    throw new Error(
      "Shared runtime known-terminal stop lost its operation CAS.",
    );
  }

  const interventionUpdate = await transaction.execute(sql`
    update ai_interventions
    set status = 'withheld',
      failure_kind = ${failureKind},
      completed_at = ${now}
    where fixture_namespace = ${fixtureNamespace}
      and id = ${operation.operation_id}::uuid
      and case_id = ${operation.case_id}::uuid
      and actor_user_id = ${operation.actor_user_id}::uuid
      and direct_mention_message_id = ${operation.source_message_id}::uuid
      and execution_kind::text = 'conversation_runtime'
      and trigger_type::text = 'direct_mention'
      and status::text = 'pending'
      and failure_kind is null
      and output is null
      and returned_model is null
      and latency_ms is null
      and manifest_id is null
      and display_message_id is null
      and started_at = ${operation.claimed_run_started_at}::timestamptz
      and completed_at is null
      and invalidated_at is null
      and invalidated_by_operation_id is null
  `);
  if (interventionUpdate.rowCount !== 1) {
    throw new Error(
      "Shared runtime known-terminal stop lost its intervention CAS.",
    );
  }

  return {
    status: "finalized",
    operationId: operation.operation_id,
    failureKind,
  };
}

async function hasProviderGraph(
  transaction: RelationshipAuthorityTransaction,
  fixtureNamespace: string,
  operationId: string,
): Promise<boolean | null> {
  const result = await transaction.execute<{ registered: boolean }>(sql`
    select exists (
      select 1
      from provider_operation_graphs
      where fixture_namespace = ${fixtureNamespace}
        and operation_id = ${operationId}::uuid
    ) as registered
  `);
  const registered = result.rows[0]?.registered;
  return typeof registered === "boolean" ? registered : null;
}

async function finalizePaidInvalidationUsing<
  FailureKind extends SharedRuntimeInvalidationFailureKind,
>(
  transaction: RelationshipAuthorityTransaction,
  input: Readonly<{
    fixtureNamespace: string;
    operation: OperationLockRow;
    turn: TurnIdentity;
    product: StopOwnedProductRow;
    head: StopOwnedHeadRow;
    headFence: bigint;
    nativeStatus: KnownNativeFailureStatus;
    failureKind: FailureKind;
  }>,
): Promise<PaidInvalidationFinalizationResult<FailureKind>> {
  const {
    fixtureNamespace,
    operation,
    turn,
    product,
    head,
    headFence,
    nativeStatus,
    failureKind,
  } = input;
  const operationFence = parsePositiveBigint(operation.fence);
  const claimedRunStartedAt = parseDate(operation.claimed_run_started_at);
  const productStartedAt = parseDate(product.started_at);
  const productCompletedAt = parseDate(product.completed_at);
  const participants = parsePrepareParticipantIds(
    operation.participant_user_ids,
  );
  if (
    (operation.state !== "effect_pending" &&
      operation.state !== "reconciliation_required") ||
    !isKnownPaidInvalidationNativeStatus(nativeStatus) ||
    operationFence === null ||
    headFence !== operationFence ||
    head.fence !== operationFence.toString() ||
    head.fixture_namespace !== fixtureNamespace ||
    head.room_id !== operation.room_id ||
    head.case_id !== operation.case_id ||
    head.relationship_id !== operation.relationship_id ||
    head.history_policy_revision !== operation.history_policy_revision ||
    head.history_start_sequence !== operation.history_start_sequence ||
    head.continuity_epoch !== operation.epoch ||
    !turnMatchesOperation(turn, operation) ||
    !participants ||
    classifyStopOwnedProduct(product, operation) !== "terminal" ||
    claimedRunStartedAt === null ||
    productStartedAt === null ||
    productCompletedAt === null ||
    claimedRunStartedAt.getTime() !== productStartedAt.getTime() ||
    productCompletedAt.getTime() < productStartedAt.getTime() ||
    !operationProductTimesMatch(operation, product) ||
    typeof operation.worker_id !== "string" ||
    operation.worker_id.trim().length === 0 ||
    operation.lease_expires_at === null ||
    operation.read_through_seq === null ||
    operation.membership_revision === null ||
    operation.eligibility_revision === null ||
    operation.execution_authority_digest === null ||
    product.status !== "withheld" ||
    product.failure_kind !== failureKind ||
    !product.output_is_null ||
    product.returned_model !== null ||
    product.latency_ms !== null ||
    product.manifest_id !== null ||
    product.display_message_id !== null
  ) {
    return { status: "unavailable" };
  }
  if (headFence === postgresBigintMaximum) {
    return { status: "unavailable" };
  }

  const now = await readDbClock(transaction);
  if (!now || now.getTime() < productCompletedAt.getTime()) {
    return { status: "unavailable" };
  }

  const nextFence = headFence + 1n;
  const headUpdate = await transaction.execute(sql`
    update shared_runtime_room_heads
    set fence = ${nextFence.toString()}::bigint
    where fixture_namespace = ${fixtureNamespace}
      and room_id = ${operation.room_id}::uuid
      and case_id = ${operation.case_id}::uuid
      and relationship_id = ${operation.relationship_id}::uuid
      and history_policy_revision = ${operation.history_policy_revision}
      and history_start_sequence = ${operation.history_start_sequence}::bigint
      and continuity_epoch = ${operation.epoch}::bigint
      and fence = ${headFence.toString()}::bigint
  `);
  if (headUpdate.rowCount !== 1) {
    throw new Error("Shared runtime paid cancellation lost its Room head CAS.");
  }

  const operationUpdate = await transaction.execute(sql`
    update shared_runtime_operations
    set state = 'cancelled',
      updated_at = ${now}
    where fixture_namespace = ${fixtureNamespace}
      and operation_id = ${operation.operation_id}::uuid
      and room_id = ${operation.room_id}::uuid
      and case_id = ${operation.case_id}::uuid
      and relationship_id = ${operation.relationship_id}::uuid
      and actor_user_id = ${operation.actor_user_id}::uuid
      and source_message_id = ${operation.source_message_id}::uuid
      and execution_kind::text = 'conversation_runtime'
      and participant_user_ids = ${JSON.stringify(participants)}::jsonb
      and trigger_seq = ${operation.trigger_seq}::bigint
      and trigger_revision = ${operation.trigger_revision}::bigint
      and trigger_eligibility_revision = ${operation.trigger_eligibility_revision}::bigint
      and epoch = ${operation.epoch}::bigint
      and history_policy_revision = ${operation.history_policy_revision}
      and history_start_sequence = ${operation.history_start_sequence}::bigint
      and runtime_revision = ${operation.runtime_revision}
      and policy_revision = ${operation.policy_revision}
      and operation_key = ${operation.operation_key}
      and request_digest = ${operation.request_digest}
      and state = ${operation.state}
      and fence = ${operationFence.toString()}::bigint
      and worker_id = ${operation.worker_id}
      and lease_expires_at = ${operation.lease_expires_at}::timestamptz
      and claimed_run_started_at = ${operation.claimed_run_started_at}::timestamptz
      and read_through_seq = ${operation.read_through_seq}::bigint
      and membership_revision = ${operation.membership_revision}::bigint
      and eligibility_revision = ${operation.eligibility_revision}::bigint
      and execution_authority_digest = ${operation.execution_authority_digest}
  `);
  if (operationUpdate.rowCount !== 1) {
    throw new Error("Shared runtime paid cancellation lost its operation CAS.");
  }

  return {
    status: "finalized",
    operationId: operation.operation_id,
    failureKind,
  };
}

function isTerminalState(state: string): boolean {
  return state === "completed" || state === "cancelled" || state === "failed";
}

function turnMatchesOperation(
  turn: TurnIdentity,
  operation: OperationLockRow,
  allowReclaimedFence = false,
): boolean {
  const fence = parsePositiveBigint(operation.fence);
  const readThrough = parsePositiveBigint(operation.read_through_seq);
  const membershipRevision = parsePositiveBigint(operation.membership_revision);
  const eligibilityRevision = parsePositiveBigint(
    operation.eligibility_revision,
  );
  const triggerSeq = parsePositiveBigint(operation.trigger_seq);
  const triggerRevision = parsePositiveBigint(operation.trigger_revision);
  const triggerEligibilityRevision = parsePositiveBigint(
    operation.trigger_eligibility_revision,
  );
  const epoch = parsePositiveBigint(operation.epoch);
  const historyStartSequence = parsePositiveBigint(
    operation.history_start_sequence,
  );
  const participants = Array.isArray(operation.participant_user_ids)
    ? operation.participant_user_ids
    : null;
  if (
    fence === null ||
    readThrough === null ||
    membershipRevision === null ||
    eligibilityRevision === null ||
    triggerSeq === null ||
    triggerRevision === null ||
    triggerEligibilityRevision === null ||
    epoch === null ||
    historyStartSequence === null ||
    !participants ||
    operation.execution_authority_digest === null
  ) {
    return false;
  }
  return (
    turn.schemaVersion === "turn/1" &&
    turn.operationId === operation.operation_id &&
    turn.operationKey === operation.operation_key &&
    turn.requestDigest === operation.request_digest &&
    turn.threadId === operation.room_id &&
    turn.mode === "shared" &&
    turn.epoch === epoch.toString() &&
    turn.trigger.kind === "shared_direct_mention" &&
    turn.trigger.source.threadId === operation.room_id &&
    turn.trigger.source.sourceId === operation.source_message_id &&
    turn.trigger.source.seq === triggerSeq.toString() &&
    turn.trigger.source.revision === triggerRevision.toString() &&
    turn.trigger.source.eligibilityRevision ===
      triggerEligibilityRevision.toString() &&
    turn.actorId === operation.actor_user_id &&
    turn.participants.length === participants.length &&
    turn.participants.every(
      (participant, index) => participant === participants[index],
    ) &&
    turn.readThroughSeq === readThrough.toString() &&
    turn.runtimeRevision === operation.runtime_revision &&
    turn.policyRevision === operation.policy_revision &&
    operation.history_policy_revision === "ecr_shared_history/1" &&
    historyStartSequence <= triggerSeq &&
    turn.authority.membershipRevision === membershipRevision.toString() &&
    turn.authority.eligibilityRevision === eligibilityRevision.toString() &&
    turn.authority.continuityEpoch === epoch.toString() &&
    (turn.authority.fence === fence.toString() ||
      (allowReclaimedFence &&
        (parsePositiveBigint(turn.authority.fence) ?? postgresBigintMaximum) <
          fence))
  );
}

async function stopOwnedPreparationUsing(
  transaction: RelationshipAuthorityTransaction,
  input: Readonly<{
    fixtureNamespace: string;
    actorId: string;
    turn: TurnIdentity;
    workerId: string;
    registrationLookup: Awaited<ReturnType<typeof loadRegistrationUsing>>;
  }>,
): Promise<ConversationRuntimeExecutionStopOwnedPreparationResult> {
  const { fixtureNamespace, actorId, turn, workerId, registrationLookup } =
    input;
  const roomCandidate = await readTrustedRoomUsing(
    transaction,
    fixtureNamespace,
    turn.threadId,
  );
  if (!roomCandidate) return { status: "not_found" };
  if (
    !isUuid(roomCandidate.case_id) ||
    !isUuid(roomCandidate.relationship_id)
  ) {
    return { status: "unavailable" };
  }
  if (
    !(await lockRoomAuthorityUsing(
      transaction,
      fixtureNamespace,
      roomCandidate.case_id,
    ))
  ) {
    return { status: "not_found" };
  }

  const currentRoom = await readTrustedRoomUsing(
    transaction,
    fixtureNamespace,
    turn.threadId,
  );
  if (!currentRoom) return { status: "not_found" };
  if (
    currentRoom.case_id !== roomCandidate.case_id ||
    currentRoom.relationship_id !== roomCandidate.relationship_id
  ) {
    return { status: "unavailable" };
  }
  const actorAuthority = await loadRoomAuthoritySnapshotUsing(
    transaction,
    fixtureNamespace,
    actorId,
    turn.threadId,
  );
  if (!actorAuthority) return { status: "denied" };
  if (
    actorAuthority.roomId !== turn.threadId ||
    actorAuthority.caseId !== currentRoom.case_id ||
    actorAuthority.relationshipId !== currentRoom.relationship_id
  ) {
    return { status: "unavailable" };
  }
  if (!resolveRoomCapabilities(actorAuthority).discover.allowed) {
    return { status: "denied" };
  }

  const operation = await readOperationForUpdate(
    transaction,
    fixtureNamespace,
    turn.threadId,
    turn.operationId,
  );
  if (!operation) return { status: "not_found" };
  if (!validStopOwnedOperation(operation)) return { status: "unavailable" };
  if (
    operation.fixture_namespace !== fixtureNamespace ||
    operation.room_id !== turn.threadId ||
    operation.case_id !== currentRoom.case_id ||
    operation.relationship_id !== currentRoom.relationship_id
  ) {
    return { status: "unavailable" };
  }
  if (
    actorId !== operation.actor_user_id ||
    turn.actorId !== actorId ||
    operation.worker_id !== workerId
  ) {
    return { status: "denied" };
  }
  if (!turnMatchesOperation(turn, operation)) {
    return { status: "denied" };
  }
  const participants = parsePrepareParticipantIds(
    operation.participant_user_ids,
  );
  if (!participants) return { status: "unavailable" };
  const storedParticipants = await readStoredParticipantIdsUsing(
    transaction,
    fixtureNamespace,
    operation.case_id,
    operation.relationship_id,
  );
  if (!storedParticipants) return { status: "unavailable" };
  if (
    storedParticipants.caseParticipants[0] !== participants[0] ||
    storedParticipants.caseParticipants[1] !== participants[1] ||
    storedParticipants.relationshipParticipants[0] !== participants[0] ||
    storedParticipants.relationshipParticipants[1] !== participants[1]
  ) {
    return { status: "unavailable" };
  }

  const product = await readStopOwnedProductUsing(
    transaction,
    fixtureNamespace,
    operation.operation_id,
  );
  if (!product) return { status: "unavailable" };
  const productShape = classifyStopOwnedProduct(product, operation);
  if (!productShape) return { status: "unavailable" };
  const claimedRunStartedAt = parseDate(operation.claimed_run_started_at);
  const interventionStartedAt = parseDate(product.started_at);
  if (
    claimedRunStartedAt === null ||
    interventionStartedAt === null ||
    claimedRunStartedAt.getTime() !== interventionStartedAt.getTime()
  ) {
    return { status: "unavailable" };
  }

  const head = await readSharedRuntimeHeadForUpdate(
    transaction,
    fixtureNamespace,
    turn.threadId,
  );
  if (!head) return { status: "unavailable" };
  const headFence = parseNonnegativeBigint(head.fence);
  const operationFence = parsePositiveBigint(operation.fence);
  if (
    head.fixture_namespace !== fixtureNamespace ||
    head.room_id !== operation.room_id ||
    head.case_id !== operation.case_id ||
    head.relationship_id !== operation.relationship_id ||
    head.history_policy_revision !== sharedRuntimeHistoryPolicyRevision ||
    head.history_start_sequence !== operation.history_start_sequence ||
    head.continuity_epoch !== operation.epoch ||
    headFence === null ||
    operationFence === null
  ) {
    return { status: "unavailable" };
  }

  const nativeStatus = await readNativeZeroAttemptStatusUsing(
    transaction,
    fixtureNamespace,
    operation,
    registrationLookup,
  );
  if (nativeStatus === "unavailable") return { status: "unavailable" };
  if (nativeStatus === "attempt") return { status: "not_ready" };

  if (operation.state !== "preparing") {
    if (
      operation.state === "failed" &&
      productShape === "runtime_not_dispatched"
    ) {
      if (headFence <= operationFence) return { status: "unavailable" };
      return {
        status: "replayed",
        operationId: operation.operation_id,
        failureKind: "runtime_not_dispatched",
      };
    }
    if (
      operation.state === "completed" ||
      operation.state === "cancelled" ||
      operation.state === "failed" ||
      operation.state === "effect_pending" ||
      operation.state === "reconciliation_required" ||
      operation.state === "queued"
    ) {
      return productShape === "pending"
        ? operation.state === "completed" ||
          operation.state === "cancelled" ||
          operation.state === "failed"
          ? { status: "unavailable" }
          : { status: "not_ready" }
        : { status: "not_ready" };
    }
    return { status: "unavailable" };
  }

  if (productShape !== "pending") return { status: "not_ready" };
  if (headFence < operationFence) return { status: "unavailable" };
  if (headFence > operationFence) return { status: "denied" };
  if (headFence === postgresBigintMaximum) {
    return { status: "unavailable" };
  }

  const finalized = await finalizeZeroAttemptPreparationUsing(transaction, {
    fixtureNamespace,
    operation,
    turn,
    workerId,
    product,
    head,
    headFence,
    failureKind: "runtime_not_dispatched",
  });
  if (
    finalized.status === "finalized" &&
    finalized.failureKind === "runtime_not_dispatched"
  ) {
    return {
      status: "finalized",
      operationId: finalized.operationId,
      failureKind: "runtime_not_dispatched",
    };
  }
  return { status: "unavailable" };
}

async function stopPendingDirectMentionUsing(
  transaction: RelationshipAuthorityTransaction,
  input: Readonly<{
    fixtureNamespace: string;
    request: StopPendingDirectMentionInput;
    candidateOperationId: string | null;
    registrationLookup: Awaited<
      ReturnType<typeof loadRegistrationUsing>
    > | null;
  }>,
): Promise<SharedRuntimeStopDirectMentionResult> {
  const {
    fixtureNamespace,
    request,
    candidateOperationId,
    registrationLookup,
  } = input;
  const roomCandidate = await readTrustedRoomUsing(
    transaction,
    fixtureNamespace,
    request.roomId,
  );
  if (!roomCandidate) return { status: "not_found" };
  if (
    !isUuid(roomCandidate.case_id) ||
    !isUuid(roomCandidate.relationship_id)
  ) {
    return { status: "unavailable" };
  }
  if (
    !(await lockRoomAuthorityUsing(
      transaction,
      fixtureNamespace,
      roomCandidate.case_id,
    ))
  ) {
    return { status: "not_found" };
  }

  const currentRoom = await readTrustedRoomUsing(
    transaction,
    fixtureNamespace,
    request.roomId,
  );
  if (!currentRoom) return { status: "not_found" };
  if (
    currentRoom.case_id !== roomCandidate.case_id ||
    currentRoom.relationship_id !== roomCandidate.relationship_id
  ) {
    return { status: "unavailable" };
  }

  const actorAuthority = await loadRoomAuthoritySnapshotUsing(
    transaction,
    fixtureNamespace,
    request.actorId,
    request.roomId,
  );
  if (!actorAuthority) return { status: "denied" };
  if (
    actorAuthority.roomId !== request.roomId ||
    actorAuthority.caseId !== currentRoom.case_id ||
    actorAuthority.relationshipId !== currentRoom.relationship_id
  ) {
    return { status: "unavailable" };
  }
  if (!resolveRoomCapabilities(actorAuthority).discover.allowed) {
    return { status: "denied" };
  }

  if (candidateOperationId === null) {
    const priorReceipt = await readStopPendingDirectMentionReceiptUsing(
      transaction,
      fixtureNamespace,
      request.actorId,
      request.idempotencyKey,
    );
    if (priorReceipt === undefined) return { status: "unavailable" };
    return priorReceipt === null
      ? { status: "not_found" }
      : { status: "conflict" };
  }

  const operation = await readOperationForUpdate(
    transaction,
    fixtureNamespace,
    request.roomId,
    candidateOperationId,
  );
  if (!operation) {
    const priorReceipt = await readStopPendingDirectMentionReceiptUsing(
      transaction,
      fixtureNamespace,
      request.actorId,
      request.idempotencyKey,
    );
    if (priorReceipt === undefined) return { status: "unavailable" };
    return priorReceipt === null
      ? { status: "not_found" }
      : { status: "unavailable" };
  }
  if (
    (!validStopOwnedOperation(operation) &&
      !validUncapturedCancelledOperation(operation)) ||
    operation.fixture_namespace !== fixtureNamespace ||
    operation.operation_id !== candidateOperationId ||
    operation.room_id !== request.roomId ||
    operation.case_id !== currentRoom.case_id ||
    operation.relationship_id !== currentRoom.relationship_id ||
    operation.source_message_id !== request.sourceMessageId
  ) {
    return { status: "unavailable" };
  }
  if (operation.actor_user_id !== request.actorId) {
    return { status: "denied" };
  }

  const operationParticipants = parsePrepareParticipantIds(
    operation.participant_user_ids,
  );
  if (
    !operationParticipants ||
    !operationParticipants.includes(request.actorId)
  ) {
    return { status: "unavailable" };
  }
  const storedParticipants = await readStoredParticipantIdsUsing(
    transaction,
    fixtureNamespace,
    operation.case_id,
    operation.relationship_id,
  );
  if (!storedParticipants) return { status: "unavailable" };
  if (
    !sameParticipantPair(
      storedParticipants.caseParticipants,
      operationParticipants,
    ) ||
    !sameParticipantPair(
      storedParticipants.relationshipParticipants,
      operationParticipants,
    )
  ) {
    return { status: "unavailable" };
  }

  const fingerprint = stopPendingDirectMentionFingerprint(
    request,
    operation.operation_id,
  );
  const priorReceipt = await readStopPendingDirectMentionReceiptUsing(
    transaction,
    fixtureNamespace,
    request.actorId,
    request.idempotencyKey,
  );
  if (priorReceipt === undefined) return { status: "unavailable" };
  if (priorReceipt !== null) {
    return stopPendingDirectMentionReceiptResult(
      priorReceipt,
      request,
      operation.operation_id,
      fingerprint,
      "replayed",
    );
  }

  if (operation.trigger_revision !== String(request.sourceMessageVersion)) {
    return { status: "not_admissible" };
  }
  if (
    registrationLookup === null ||
    registrationLookup.status === "unavailable" ||
    registrationLookup.status === "foreign_lane"
  ) {
    return { status: "unavailable" };
  }

  const product = await readStopOwnedProductUsing(
    transaction,
    fixtureNamespace,
    operation.operation_id,
  );
  if (!product) return { status: "unavailable" };
  const productShape = classifyStopOwnedProduct(product, operation);
  if (!productShape || !operationProductTimesMatch(operation, product)) {
    return { status: "unavailable" };
  }
  const triggerRevision = parsePositiveBigint(product.trigger_version);
  if (triggerRevision !== BigInt(request.sourceMessageVersion)) {
    return { status: "not_admissible" };
  }

  const head = await readSharedRuntimeHeadForUpdate(
    transaction,
    fixtureNamespace,
    request.roomId,
  );
  const headFence = parseNonnegativeBigint(head?.fence ?? null);
  if (
    !head ||
    head.fixture_namespace !== fixtureNamespace ||
    head.room_id !== operation.room_id ||
    head.case_id !== operation.case_id ||
    head.relationship_id !== operation.relationship_id ||
    head.history_policy_revision !== operation.history_policy_revision ||
    head.history_start_sequence !== operation.history_start_sequence ||
    head.continuity_epoch !== operation.epoch ||
    headFence === null
  ) {
    return { status: "unavailable" };
  }

  const hasPublication = await hasSharedRuntimePublicationUsing(
    transaction,
    fixtureNamespace,
    operation.operation_id,
  );
  if (hasPublication === null) return { status: "unavailable" };
  if (hasPublication) {
    return {
      status: "published",
      operationId: operation.operation_id,
      roomId: request.roomId,
      sourceMessageId: request.sourceMessageId,
      sourceMessageVersion: request.sourceMessageVersion,
    };
  }
  if (productShape !== "pending") {
    return {
      status: "terminal",
      operationId: operation.operation_id,
      roomId: request.roomId,
      sourceMessageId: request.sourceMessageId,
      sourceMessageVersion: request.sourceMessageVersion,
    };
  }

  if (
    operation.state !== "queued" &&
    operation.state !== "preparing" &&
    operation.state !== "effect_pending" &&
    operation.state !== "reconciliation_required"
  ) {
    return { status: "not_admissible" };
  }
  const nativeStatus = await readNativeZeroAttemptStatusUsing(
    transaction,
    fixtureNamespace,
    operation,
    registrationLookup,
  );
  if (nativeStatus === "unavailable") return { status: "unavailable" };
  let nativeFailure: KnownNativeFailureStatus | null = null;
  if (nativeStatus === "attempt") {
    nativeFailure = await readKnownNativeFailureStatusUsing(
      transaction,
      fixtureNamespace,
      operation,
      registrationLookup,
    );
    if (
      nativeFailure === "unavailable" ||
      nativeFailure === "other" ||
      nativeFailure === "known_terminal" ||
      nativeFailure === "known_safety_signal"
    ) {
      return nativeFailure === "known_terminal" ||
        nativeFailure === "known_safety_signal"
        ? {
            status: "terminal",
            operationId: operation.operation_id,
            roomId: request.roomId,
            sourceMessageId: request.sourceMessageId,
            sourceMessageVersion: request.sourceMessageVersion,
          }
        : { status: "unavailable" };
    }
  }
  if (
    operation.state === "queued" &&
    (!operationHasNoCapture(operation) ||
      registrationLookup.status !== "not_found" ||
      nativeStatus !== "zero")
  ) {
    return { status: "not_admissible" };
  }
  if (
    (operation.state === "effect_pending" ||
      operation.state === "reconciliation_required") &&
    nativeStatus !== "attempt"
  ) {
    return { status: "not_admissible" };
  }

  const operationFence = parsePositiveBigint(operation.fence);
  const hasCapture = !operationHasNoCapture(operation);
  if (
    (hasCapture && (operationFence === null || headFence < operationFence)) ||
    (!hasCapture && operation.state !== "queued")
  ) {
    return { status: "unavailable" };
  }
  const advanceFence =
    hasCapture && operationFence !== null && headFence === operationFence;
  if (advanceFence && headFence === postgresBigintMaximum) {
    return { status: "unavailable" };
  }

  const caseVersion = await readRepairCaseVersionUsing(
    transaction,
    fixtureNamespace,
    operation.case_id,
  );
  if (caseVersion === null || caseVersion >= Number.MAX_SAFE_INTEGER) {
    return { status: "unavailable" };
  }
  const now = await readDbClock(transaction);
  if (!now) return { status: "unavailable" };
  const resultingVersion = caseVersion + 1;
  const receiptId = randomUUID();
  const insertedReceipt =
    await transaction.execute<StopDirectMentionReceiptRow>(
      sql`
      insert into operation_receipts (
        id,
        actor_user_id,
        command_type,
        idempotency_key,
        request_fingerprint,
        target_id,
        resulting_version,
        committed_at,
        fixture_namespace
      ) values (
        ${receiptId}::uuid,
        ${request.actorId}::uuid,
        ${stopPendingDirectMentionCommand},
        ${request.idempotencyKey},
        ${fingerprint},
        ${request.roomId}::uuid,
        ${resultingVersion}::bigint,
        ${now}::timestamptz,
        ${fixtureNamespace}
      )
      on conflict (
        fixture_namespace,
        actor_user_id,
        command_type,
        idempotency_key
      ) do nothing
      returning id::text as receipt_id,
        request_fingerprint,
        target_id::text as target_id,
        resulting_version::text as resulting_version,
        committed_at::text as committed_at
    `,
    );
  if (insertedReceipt.rows.length === 0) {
    const conflictingReceipt = await readStopPendingDirectMentionReceiptUsing(
      transaction,
      fixtureNamespace,
      request.actorId,
      request.idempotencyKey,
    );
    if (conflictingReceipt === undefined || conflictingReceipt === null) {
      return { status: "unavailable" };
    }
    return stopPendingDirectMentionReceiptResult(
      conflictingReceipt,
      request,
      operation.operation_id,
      fingerprint,
      "replayed",
    );
  }

  if (advanceFence && operationFence !== null) {
    const nextFence = operationFence + 1n;
    const headUpdate = await transaction.execute(sql`
      update shared_runtime_room_heads
      set fence = ${nextFence.toString()}::bigint
      where fixture_namespace = ${fixtureNamespace}
        and room_id = ${request.roomId}::uuid
        and case_id = ${operation.case_id}::uuid
        and relationship_id = ${operation.relationship_id}::uuid
        and history_policy_revision = ${operation.history_policy_revision}
        and history_start_sequence = ${operation.history_start_sequence}::bigint
        and continuity_epoch = ${operation.epoch}::bigint
        and fence = ${headFence.toString()}::bigint
    `);
    if (headUpdate.rowCount !== 1) {
      throw new Error("Shared user stop lost its execution fence.");
    }
  }

  const interventionUpdate = await transaction.execute(sql`
    update ai_interventions
    set status = 'withheld',
      failure_kind = 'user_stopped',
      completed_at = ${now}
    where fixture_namespace = ${fixtureNamespace}
      and id = ${operation.operation_id}::uuid
      and case_id = ${operation.case_id}::uuid
      and actor_user_id = ${request.actorId}::uuid
      and direct_mention_message_id = ${request.sourceMessageId}::uuid
      and execution_kind::text = 'conversation_runtime'
      and trigger_type::text = 'direct_mention'
      and status::text = 'pending'
      and failure_kind is null
      and output is null
      and returned_model is null
      and latency_ms is null
      and manifest_id is null
      and display_message_id is null
      and started_at is not distinct from ${operation.claimed_run_started_at}::timestamptz
      and completed_at is null
      and invalidated_at is null
      and invalidated_by_operation_id is null
  `);
  if (interventionUpdate.rowCount !== 1) {
    throw new Error("Shared user stop lost its invocation CAS.");
  }

  const operationUpdate = await transaction.execute(sql`
    update shared_runtime_operations
    set state = 'cancelled', updated_at = ${now}
    where fixture_namespace = ${fixtureNamespace}
      and room_id = ${operation.room_id}::uuid
      and operation_id = ${operation.operation_id}::uuid
      and case_id = ${operation.case_id}::uuid
      and relationship_id = ${operation.relationship_id}::uuid
      and actor_user_id = ${request.actorId}::uuid
      and source_message_id = ${request.sourceMessageId}::uuid
      and execution_kind::text = 'conversation_runtime'
      and state = ${operation.state}
      and fence is not distinct from ${operation.fence}::bigint
      and worker_id is not distinct from ${operation.worker_id}
      and lease_expires_at is not distinct from ${operation.lease_expires_at}::timestamptz
      and claimed_run_started_at is not distinct from ${operation.claimed_run_started_at}::timestamptz
      and read_through_seq is not distinct from ${operation.read_through_seq}::bigint
      and membership_revision is not distinct from ${operation.membership_revision}::bigint
      and eligibility_revision is not distinct from ${operation.eligibility_revision}::bigint
      and execution_authority_digest is not distinct from ${operation.execution_authority_digest}
  `);
  if (operationUpdate.rowCount !== 1) {
    throw new Error("Shared user stop lost its operation CAS.");
  }

  const caseUpdate = await transaction.execute(sql`
    update repair_cases
    set version = ${resultingVersion}::bigint,
      updated_at = ${now}
    where fixture_namespace = ${fixtureNamespace}
      and id = ${operation.case_id}::uuid
      and relationship_id = ${operation.relationship_id}::uuid
      and version = ${caseVersion}::bigint
  `);
  if (caseUpdate.rowCount !== 1) {
    throw new Error("Shared user stop lost its Case version CAS.");
  }

  const receipt = insertedReceipt.rows[0];
  if (!receipt) throw new Error("Shared user stop did not return its receipt.");
  return stopPendingDirectMentionReceiptResult(
    receipt,
    request,
    operation.operation_id,
    fingerprint,
    "created",
  );
}

function sameParticipantPair(
  left: readonly [string, string],
  right: readonly [string, string],
): boolean {
  return left[0] === right[0] && left[1] === right[1];
}

async function reconcileSharedOperationUsing(
  transaction: RelationshipAuthorityTransaction,
  input: Readonly<{
    fixtureNamespace: string;
    actorId: string;
    threadId: string;
    operationId: string;
    requestingOperationId?: string;
    ownedContinuationStop?: Readonly<{
      workerId: string;
      turn: TurnIdentity;
    }>;
    registrationLookup: Awaited<ReturnType<typeof loadRegistrationUsing>>;
    readRelationshipSupportDigestUsing?: SharedRuntimeRelationshipSupportDigestReader;
  }>,
): Promise<ConversationRuntimeExecutionReconcileOperationResult> {
  const {
    fixtureNamespace,
    actorId,
    threadId,
    operationId,
    requestingOperationId,
    ownedContinuationStop,
    registrationLookup,
    readRelationshipSupportDigestUsing,
  } = input;
  const roomCandidate = await readTrustedRoomUsing(
    transaction,
    fixtureNamespace,
    threadId,
  );
  if (!roomCandidate) return { status: "not_found" };
  if (
    !isUuid(roomCandidate.case_id) ||
    !isUuid(roomCandidate.relationship_id)
  ) {
    return { status: "unavailable" };
  }
  if (
    !(await lockRoomAuthorityUsing(
      transaction,
      fixtureNamespace,
      roomCandidate.case_id,
    ))
  ) {
    return { status: "not_found" };
  }

  const currentRoom = await readTrustedRoomUsing(
    transaction,
    fixtureNamespace,
    threadId,
  );
  if (!currentRoom) return { status: "not_found" };
  if (
    currentRoom.case_id !== roomCandidate.case_id ||
    currentRoom.relationship_id !== roomCandidate.relationship_id
  ) {
    return { status: "unavailable" };
  }

  const actorAuthority = await loadRoomAuthoritySnapshotUsing(
    transaction,
    fixtureNamespace,
    actorId,
    threadId,
  );
  if (!actorAuthority) return { status: "denied" };
  if (
    actorAuthority.roomId !== threadId ||
    actorAuthority.caseId !== currentRoom.case_id ||
    actorAuthority.relationshipId !== currentRoom.relationship_id
  ) {
    return { status: "unavailable" };
  }
  if (!resolveRoomCapabilities(actorAuthority).discover.allowed) {
    return { status: "denied" };
  }

  const target = await readOperationForUpdate(
    transaction,
    fixtureNamespace,
    threadId,
    operationId,
  );
  if (!target) return { status: "not_found" };
  if (!validReconcileOperation(target)) return { status: "unavailable" };
  if (
    target.fixture_namespace !== fixtureNamespace ||
    target.room_id !== threadId ||
    target.case_id !== currentRoom.case_id ||
    target.relationship_id !== currentRoom.relationship_id
  ) {
    return { status: "unavailable" };
  }

  const targetParticipants = parsePrepareParticipantIds(
    target.participant_user_ids,
  );
  if (!targetParticipants) return { status: "unavailable" };
  const storedParticipants = await readStoredParticipantIdsUsing(
    transaction,
    fixtureNamespace,
    target.case_id,
    target.relationship_id,
  );
  if (!storedParticipants) return { status: "unavailable" };
  const caseParticipants = parsePrepareParticipantIds(
    storedParticipants.caseParticipants,
  );
  const relationshipParticipants = parsePrepareParticipantIds(
    storedParticipants.relationshipParticipants,
  );
  if (
    !caseParticipants ||
    !relationshipParticipants ||
    !sameParticipantPair(targetParticipants, caseParticipants) ||
    !sameParticipantPair(targetParticipants, relationshipParticipants)
  ) {
    return { status: "unavailable" };
  }
  if (!targetParticipants.includes(actorId)) return { status: "denied" };

  if (requestingOperationId !== undefined) {
    if (requestingOperationId === operationId) {
      return { status: "invalid_input" };
    }
    const requester = await readOperationForUpdate(
      transaction,
      fixtureNamespace,
      threadId,
      requestingOperationId,
    );
    if (!requester) return { status: "denied" };
    if (!validReconcileOperation(requester)) {
      return { status: "unavailable" };
    }
    const requesterParticipants = parsePrepareParticipantIds(
      requester.participant_user_ids,
    );
    const targetSequence = parsePositiveBigint(target.trigger_seq);
    const requesterSequence = parsePositiveBigint(requester.trigger_seq);
    if (
      requester.fixture_namespace !== fixtureNamespace ||
      requester.room_id !== target.room_id ||
      requester.case_id !== target.case_id ||
      requester.relationship_id !== target.relationship_id ||
      requester.epoch !== target.epoch ||
      requester.actor_user_id !== actorId ||
      requester.state !== "queued" ||
      !requesterParticipants ||
      !sameParticipantPair(targetParticipants, requesterParticipants) ||
      targetSequence === null ||
      requesterSequence === null
    ) {
      return { status: "denied" };
    }
    if (
      targetSequence > requesterSequence ||
      (targetSequence === requesterSequence &&
        target.operation_id.localeCompare(requester.operation_id) >= 0)
    ) {
      return { status: "denied" };
    }
    const requesterHasGraph = await hasProviderGraph(
      transaction,
      fixtureNamespace,
      requester.operation_id,
    );
    if (requesterHasGraph !== false) return { status: "unavailable" };
    const requesterAuthority = await readSharedRuntimeExecutionAuthorityUsing(
      transaction,
      {
        fixtureNamespace,
        roomId: threadId,
        operationId: requester.operation_id,
        principalId: actorId,
      },
    );
    if (
      requesterAuthority.status === "changed" ||
      requesterAuthority.status === "denied"
    ) {
      return { status: "denied" };
    }
    if (requesterAuthority.status !== "available") {
      return { status: "unavailable" };
    }
  } else if (target.actor_user_id !== actorId) {
    return { status: "denied" };
  }

  if (ownedContinuationStop !== undefined) {
    if (
      ownedContinuationStop.turn.actorId !== actorId ||
      ownedContinuationStop.turn.actorId !== target.actor_user_id ||
      ownedContinuationStop.turn.threadId !== threadId ||
      ownedContinuationStop.turn.operationId !== operationId ||
      ownedContinuationStop.turn.mode !== "shared" ||
      target.worker_id !== ownedContinuationStop.workerId ||
      !turnMatchesOperation(ownedContinuationStop.turn, target)
    ) {
      return { status: "denied" };
    }
  }

  const product = await readStopOwnedProductUsing(
    transaction,
    fixtureNamespace,
    operationId,
  );
  if (!product) return { status: "unavailable" };
  const productShape = classifyStopOwnedProduct(product, target);
  if (!productShape) return { status: "unavailable" };

  const head = await readSharedRuntimeHeadForUpdate(
    transaction,
    fixtureNamespace,
    threadId,
  );
  const headFence = parseNonnegativeBigint(head?.fence ?? null);
  if (
    !head ||
    head.fixture_namespace !== fixtureNamespace ||
    head.room_id !== target.room_id ||
    head.case_id !== target.case_id ||
    head.relationship_id !== target.relationship_id ||
    head.history_policy_revision !== sharedRuntimeHistoryPolicyRevision ||
    head.history_start_sequence !== target.history_start_sequence ||
    head.continuity_epoch !== target.epoch ||
    headFence === null
  ) {
    return { status: "unavailable" };
  }

  const nativeStatus = await readNativeZeroAttemptStatusUsing(
    transaction,
    fixtureNamespace,
    target,
    registrationLookup,
  );
  if (nativeStatus === "unavailable") return { status: "unavailable" };
  if (nativeStatus === "attempt") {
    const knownFailure = await readKnownNativeFailureStatusUsing(
      transaction,
      fixtureNamespace,
      target,
      registrationLookup,
    );
    if (knownFailure === "unavailable") return { status: "unavailable" };

    const hasPublication = await hasSharedRuntimePublicationUsing(
      transaction,
      fixtureNamespace,
      operationId,
    );
    if (hasPublication !== false) return { status: "unavailable" };

    const paidInvalidationFailureKind =
      productShape === "terminal" &&
      product.status === "withheld" &&
      isPaidInvalidationFailureKind(product.failure_kind)
        ? product.failure_kind
        : null;

    if (
      target.state === "cancelled" &&
      paidInvalidationFailureKind !== null &&
      isKnownPaidInvalidationNativeStatus(knownFailure)
    ) {
      const targetFence = parsePositiveBigint(target.fence);
      const capturedTurn = buildCapturedTurnIdentity(target);
      if (
        targetFence === null ||
        operationHasNoCapture(target) ||
        !capturedTurn ||
        !turnMatchesOperation(capturedTurn, target) ||
        !operationProductTimesMatch(target, product) ||
        headFence <= targetFence
      ) {
        return { status: "unavailable" };
      }
      return {
        status: "replayed",
        operationId,
        failureKind: paidInvalidationFailureKind,
      };
    }

    if (
      (target.state === "effect_pending" ||
        target.state === "reconciliation_required") &&
      paidInvalidationFailureKind !== null &&
      isKnownPaidInvalidationNativeStatus(knownFailure)
    ) {
      const targetFence = parsePositiveBigint(target.fence);
      const capturedTurn = buildCapturedTurnIdentity(target);
      if (
        targetFence === null ||
        headFence !== targetFence ||
        !capturedTurn ||
        !turnMatchesOperation(capturedTurn, target) ||
        !operationProductTimesMatch(target, product)
      ) {
        return { status: "unavailable" };
      }
      return finalizePaidInvalidationUsing(transaction, {
        fixtureNamespace,
        operation: target,
        turn: capturedTurn,
        product,
        head,
        headFence,
        nativeStatus: knownFailure,
        failureKind: paidInvalidationFailureKind,
      });
    }

    const failureKind =
      knownFailure === "known_terminal"
        ? "provider_attempt_terminal"
        : knownFailure === "known_safety_signal"
          ? "safety_signal"
          : knownFailure === "delivery_unknown"
            ? "delivery_unknown"
            : knownFailure === "known_unpublished_reply"
              ? "runtime_candidate_unavailable"
              : knownFailure === "known_interrupted"
                ? "runtime_interrupted"
                : null;

    if (target.state === "failed" && failureKind !== null) {
      if (
        productShape !== "terminal" ||
        product.status !== "withheld" ||
        product.failure_kind !== failureKind
      ) {
        return { status: "reconciliation_required" };
      }
      const targetFence = parsePositiveBigint(target.fence);
      const capturedTurn = buildCapturedTurnIdentity(target);
      if (
        targetFence === null ||
        !capturedTurn ||
        !turnMatchesOperation(capturedTurn, target) ||
        !operationProductTimesMatch(target, product) ||
        headFence <= targetFence
      ) {
        return { status: "unavailable" };
      }
      return {
        status: "replayed",
        operationId,
        failureKind,
      };
    }

    if (
      (target.state === "effect_pending" ||
        target.state === "reconciliation_required") &&
      productShape === "pending"
    ) {
      const targetFence = parsePositiveBigint(target.fence);
      const capturedTurn = buildCapturedTurnIdentity(target);
      if (
        targetFence === null ||
        headFence !== targetFence ||
        !capturedTurn ||
        !turnMatchesOperation(capturedTurn, target) ||
        !operationProductTimesMatch(target, product) ||
        typeof target.worker_id !== "string" ||
        target.worker_id.trim().length === 0
      ) {
        return { status: "unavailable" };
      }

      const targetAuthority = await readSharedRuntimeExecutionAuthorityUsing(
        transaction,
        {
          fixtureNamespace,
          roomId: threadId,
          operationId,
          principalId: target.actor_user_id,
        },
      );
      if (targetAuthority.status === "changed") {
        return { status: "reconciliation_required" };
      }
      if (targetAuthority.status !== "available") {
        return { status: "unavailable" };
      }
      if (
        !sharedAuthoritySnapshotMatchesOperationUsing(
          targetAuthority.snapshot,
          target,
          product,
          headFence,
        )
      ) {
        return { status: "unavailable" };
      }

      if (knownFailure === "known_terminal") {
        return finalizeAttemptTerminalUsing(transaction, {
          fixtureNamespace,
          operation: target,
          turn: capturedTurn,
          product,
          head,
          headFence,
          failureKind: "provider_attempt_terminal",
        });
      }
      if (knownFailure === "known_safety_signal") {
        return finalizeAttemptTerminalUsing(transaction, {
          fixtureNamespace,
          operation: target,
          turn: capturedTurn,
          product,
          head,
          headFence,
          failureKind: "safety_signal",
        });
      }

      if (
        knownFailure === "known_interrupted" &&
        ownedContinuationStop !== undefined
      ) {
        return finalizeAttemptTerminalUsing(transaction, {
          fixtureNamespace,
          operation: target,
          turn: capturedTurn,
          product,
          head,
          headFence,
          failureKind: "runtime_interrupted",
        });
      }

      if (knownFailure === "known_unpublished_reply") {
        const supportStatus = await checkSharedRuntimeRelationshipSupportUsing(
          transaction,
          target.relationship_id,
          target.relationship_support_policy_digest,
          readRelationshipSupportDigestUsing,
        );
        if (supportStatus === "unavailable") return { status: "unavailable" };
        let contextRevoked = supportStatus === "changed";
        if (
          !contextRevoked &&
          sharedRuntimeRequiresCaseMemory(target.runtime_revision)
        ) {
          const currentTime = await readDbClock(transaction);
          if (!currentTime) return { status: "unavailable" };
          const storedCaseMemoryStatus =
            await readStoredSharedCaseMemoryAuthorityUsing(transaction, {
              fixtureNamespace,
              roomId: target.room_id,
              relationshipId: target.relationship_id,
              caseId: target.case_id,
              participantUserIds: targetParticipants,
              dependencies:
                target.shared_case_memory_dependencies as Parameters<
                  typeof readStoredSharedCaseMemoryAuthorityUsing
                >[1]["dependencies"],
              currentTime,
            });
          if (storedCaseMemoryStatus === "unavailable") {
            return { status: "unavailable" };
          }
          contextRevoked = storedCaseMemoryStatus === "changed";
        }
        if (contextRevoked) {
          return finalizeAttemptTerminalUsing(transaction, {
            fixtureNamespace,
            operation: target,
            turn: capturedTurn,
            product,
            head,
            headFence,
            failureKind: "context_revoked",
          });
        }
      }

      if (
        knownFailure !== "delivery_unknown" &&
        knownFailure !== "known_unpublished_reply" &&
        knownFailure !== "known_interrupted" &&
        typeof knownFailure !== "object"
      ) {
        return { status: "reconciliation_required" };
      }

      const leaseExpiresAt = parseDate(target.lease_expires_at);
      const now = await readDbClock(transaction);
      if (!leaseExpiresAt || !now) return { status: "unavailable" };
      if (leaseExpiresAt.getTime() > now.getTime()) {
        return { status: "not_ready" };
      }

      if (typeof knownFailure === "object") {
        if (knownFailure.status !== "attempt_pending") {
          return { status: "unavailable" };
        }
        if (sharedRuntimeRequiresCaseMemory(target.runtime_revision)) {
          const storedCaseMemoryStatus =
            await readStoredSharedCaseMemoryAuthorityUsing(transaction, {
              fixtureNamespace,
              roomId: target.room_id,
              relationshipId: target.relationship_id,
              caseId: target.case_id,
              participantUserIds: targetParticipants,
              dependencies:
                target.shared_case_memory_dependencies as Parameters<
                  typeof readStoredSharedCaseMemoryAuthorityUsing
                >[1]["dependencies"],
              currentTime: now,
            });
          if (storedCaseMemoryStatus === "changed") {
            return finalizeAttemptTerminalUsing(transaction, {
              fixtureNamespace,
              operation: target,
              turn: capturedTurn,
              product,
              head,
              headFence,
              failureKind: "context_revoked",
            });
          }
          // An unavailable provenance read cannot establish revocation. The
          // already-verified native attempt may still recover in its own tx.
        }
        return {
          status: "attempt_recovery_required",
          operationId: knownFailure.operationId,
          nodeId: knownFailure.nodeId,
          attemptId: knownFailure.attemptId,
          admissionEventDigest: knownFailure.admissionEventDigest,
        };
      }

      if (knownFailure === "delivery_unknown") {
        return finalizeAttemptTerminalUsing(transaction, {
          fixtureNamespace,
          operation: target,
          turn: capturedTurn,
          product,
          head,
          headFence,
          failureKind: "delivery_unknown",
        });
      }
      if (knownFailure === "known_unpublished_reply") {
        return finalizeAttemptTerminalUsing(transaction, {
          fixtureNamespace,
          operation: target,
          turn: capturedTurn,
          product,
          head,
          headFence,
          failureKind: "runtime_candidate_unavailable",
        });
      }
      if (knownFailure === "known_interrupted") {
        return finalizeAttemptTerminalUsing(transaction, {
          fixtureNamespace,
          operation: target,
          turn: capturedTurn,
          product,
          head,
          headFence,
          failureKind: "runtime_interrupted",
        });
      }
      return { status: "reconciliation_required" };
    }
    return { status: "reconciliation_required" };
  }

  if (target.state === "queued") {
    return productShape === "pending" && operationHasNoCapture(target)
      ? { status: "not_ready" }
      : { status: "unavailable" };
  }

  if (
    target.state === "preparing" &&
    productShape === "pending" &&
    !operationHasNoCapture(target)
  ) {
    const targetFence = parsePositiveBigint(target.fence);
    if (targetFence === null || headFence !== targetFence) {
      return { status: "unavailable" };
    }
    const capturedTurn = buildCapturedTurnIdentity(target);
    if (
      !capturedTurn ||
      !turnMatchesOperation(capturedTurn, target) ||
      !operationProductTimesMatch(target, product)
    ) {
      return { status: "unavailable" };
    }
    if (
      typeof target.worker_id !== "string" ||
      target.worker_id.trim().length === 0
    ) {
      return { status: "unavailable" };
    }
    const leaseExpiresAt = parseDate(target.lease_expires_at);
    const now = await readDbClock(transaction);
    if (!leaseExpiresAt || !now) return { status: "unavailable" };
    if (leaseExpiresAt.getTime() > now.getTime()) {
      return { status: "not_ready" };
    }
    return finalizeZeroAttemptPreparationUsing(transaction, {
      fixtureNamespace,
      operation: target,
      turn: capturedTurn,
      workerId: target.worker_id,
      product,
      head,
      headFence,
      failureKind: "runtime_not_dispatched",
    });
  }

  if (
    target.state === "preparing" &&
    productShape === "terminal" &&
    product.status === "withheld" &&
    product.failure_kind === "context_revoked"
  ) {
    const capturedTurn = buildCapturedTurnIdentity(target);
    const targetFence = parsePositiveBigint(target.fence);
    if (
      !capturedTurn ||
      !turnMatchesOperation(capturedTurn, target) ||
      targetFence === null ||
      headFence !== targetFence ||
      !operationProductTimesMatch(target, product)
    ) {
      return { status: "unavailable" };
    }
    if (
      typeof target.worker_id !== "string" ||
      target.worker_id.trim().length === 0
    ) {
      return { status: "unavailable" };
    }
    return finalizeZeroAttemptPreparationUsing(transaction, {
      fixtureNamespace,
      operation: target,
      turn: capturedTurn,
      workerId: target.worker_id,
      product,
      head,
      headFence,
      failureKind: "context_revoked",
    });
  }

  if (target.state === "failed" && productShape === "runtime_not_dispatched") {
    const targetFence = parsePositiveBigint(target.fence);
    const capturedTurn = buildCapturedTurnIdentity(target);
    if (
      targetFence === null ||
      !capturedTurn ||
      !turnMatchesOperation(capturedTurn, target) ||
      !operationProductTimesMatch(target, product) ||
      headFence <= targetFence
    ) {
      return { status: "unavailable" };
    }
    return {
      status: "replayed",
      operationId,
      failureKind: "runtime_not_dispatched",
    };
  }

  if (
    target.state === "cancelled" &&
    productShape === "terminal" &&
    product.status === "withheld" &&
    product.failure_kind === "context_revoked"
  ) {
    if (operationHasNoCapture(target)) {
      if (!operationProductTimesMatch(target, product)) {
        return { status: "unavailable" };
      }
      return {
        status: "replayed",
        operationId,
        failureKind: "context_revoked",
      };
    }
    const targetFence = parsePositiveBigint(target.fence);
    const capturedTurn = buildCapturedTurnIdentity(target);
    if (
      targetFence === null ||
      !capturedTurn ||
      !turnMatchesOperation(capturedTurn, target) ||
      !operationProductTimesMatch(target, product) ||
      headFence <= targetFence
    ) {
      return { status: "unavailable" };
    }
    return {
      status: "replayed",
      operationId,
      failureKind: "context_revoked",
    };
  }

  if (
    target.state === "effect_pending" ||
    target.state === "reconciliation_required"
  ) {
    return { status: "reconciliation_required" };
  }
  if (target.state === "completed") return { status: "unavailable" };
  if (target.state === "cancelled" || target.state === "failed") {
    return { status: "reconciliation_required" };
  }
  return { status: "unavailable" };
}

async function cancelKnownChangedOperation(
  transaction: RelationshipAuthorityTransaction,
  fixtureNamespace: string,
  operation: OperationLockRow,
): Promise<boolean> {
  if (operation.state !== "queued" && operation.state !== "preparing") {
    return false;
  }
  const graphRegistered = await hasProviderGraph(
    transaction,
    fixtureNamespace,
    operation.operation_id,
  );
  if (graphRegistered !== false) return false;
  const now = await readDbClock(transaction);
  if (!now) return false;

  const interventionResult = await transaction.execute<{ status: string }>(sql`
    select status::text as status
    from ai_interventions
    where fixture_namespace = ${fixtureNamespace}
      and id = ${operation.operation_id}::uuid
    for update
  `);
  const interventionStatus = interventionResult.rows[0]?.status;
  if (
    interventionStatus !== "pending" &&
    interventionStatus !== "withheld" &&
    interventionStatus !== "invalidated" &&
    interventionStatus !== "displayed"
  ) {
    return false;
  }

  const operationFence = parsePositiveBigint(operation.fence);
  if (operationFence !== null) {
    const head = await transaction.execute<{ fence: string }>(sql`
      select fence::text as fence
      from shared_runtime_room_heads
      where fixture_namespace = ${fixtureNamespace}
        and room_id = ${operation.room_id}::uuid
      for update
    `);
    const currentFence = parseNonnegativeBigint(head.rows[0]?.fence ?? null);
    if (currentFence === null) return false;
    if (currentFence < operationFence) return false;
    if (currentFence === operationFence) {
      if (currentFence === postgresBigintMaximum) return false;
      const advanced = await transaction.execute(sql`
        update shared_runtime_room_heads
        set fence = fence + 1
        where fixture_namespace = ${fixtureNamespace}
          and room_id = ${operation.room_id}::uuid
          and fence = ${currentFence.toString()}::bigint
      `);
      if (advanced.rowCount !== 1) {
        throw new Error("Shared runtime room fence update lost its lock.");
      }
    }
  }

  if (interventionStatus === "pending") {
    const interventionUpdate = await transaction.execute(sql`
      update ai_interventions
      set status = 'withheld',
        failure_kind = 'context_revoked',
        completed_at = ${now}
      where fixture_namespace = ${fixtureNamespace}
        and id = ${operation.operation_id}::uuid
        and status = 'pending'
    `);
    if (interventionUpdate.rowCount !== 1) {
      throw new Error(
        "Shared runtime intervention changed during cancellation.",
      );
    }
  }
  const updated = await transaction.execute(sql`
    update shared_runtime_operations
    set state = 'cancelled', updated_at = ${now}
    where fixture_namespace = ${fixtureNamespace}
      and room_id = ${operation.room_id}::uuid
      and operation_id = ${operation.operation_id}::uuid
      and state in ('queued', 'preparing')
  `);
  if (updated.rowCount !== 1) {
    throw new Error("Shared runtime operation changed during cancellation.");
  }
  return true;
}

async function findEarlierBlocker(
  transaction: RelationshipAuthorityTransaction,
  fixtureNamespace: string,
  roomId: string,
  target: OperationLockRow,
): Promise<string | null | "unavailable"> {
  const result = await transaction.execute<OperationLockRow>(sql`
    select operation_id::text as operation_id,
      fixture_namespace,
      room_id::text as room_id,
      case_id::text as case_id,
      relationship_id::text as relationship_id,
      actor_user_id::text as actor_user_id,
      source_message_id::text as source_message_id,
      execution_kind::text as execution_kind,
      trigger_seq::text as trigger_seq,
      trigger_revision::text as trigger_revision,
      trigger_eligibility_revision::text as trigger_eligibility_revision,
      participant_user_ids,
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
      execution_authority_digest,
      shared_case_memory_dependencies,
      relationship_support_policy_digest
    from shared_runtime_operations
    where fixture_namespace = ${fixtureNamespace}
      and room_id = ${roomId}::uuid
      and operation_id <> ${target.operation_id}::uuid
      and state not in ('completed', 'cancelled', 'failed')
      and (
        state in ('preparing', 'effect_pending', 'reconciliation_required')
        or (state = 'queued' and (
          trigger_seq < ${target.trigger_seq}::bigint
          or (trigger_seq = ${target.trigger_seq}::bigint
            and operation_id < ${target.operation_id}::uuid)
        ))
      )
    order by shared_runtime_operations.trigger_seq,
      shared_runtime_operations.operation_id
    for update
  `);

  for (const predecessor of result.rows) {
    const graphRegistered = await hasProviderGraph(
      transaction,
      fixtureNamespace,
      predecessor.operation_id,
    );
    if (graphRegistered === null) return "unavailable";
    if (graphRegistered) return predecessor.operation_id;

    const authority = await readSharedRuntimeExecutionAuthorityUsing(
      transaction,
      {
        fixtureNamespace,
        roomId,
        operationId: predecessor.operation_id,
        principalId: predecessor.actor_user_id,
      },
    );
    if (authority.status === "changed") {
      const cancelled = await cancelKnownChangedOperation(
        transaction,
        fixtureNamespace,
        predecessor,
      );
      if (!cancelled) return predecessor.operation_id;
      continue;
    }
    if (authority.status !== "available") return predecessor.operation_id;
    return predecessor.operation_id;
  }
  return null;
}

function acquiredResult(
  status: "acquired" | "replayed",
  turn: TurnIdentity,
  leaseExpiresAt: Date | null,
): SharedRuntimeAcquireResult {
  if (!leaseExpiresAt) return { status: "unavailable" };
  return { status, turn, leaseExpiresAt };
}

async function acquireUsing(
  transaction: RelationshipAuthorityTransaction,
  input: AcquireInput &
    Readonly<{ fixtureNamespace: string; leaseDurationMs: number }>,
): Promise<SharedRuntimeAcquireResult> {
  const lookup = await transaction.execute<{
    case_id: string;
  }>(sql`
    select case_id::text as case_id
    from shared_runtime_operations
    where fixture_namespace = ${input.fixtureNamespace}
      and room_id = ${input.roomId}::uuid
      and operation_id = ${input.operationId}::uuid
  `);
  const caseId = lookup.rows[0]?.case_id;
  if (!caseId) return { status: "not_found" };
  if (
    !(await lockRoomAuthorityUsing(transaction, input.fixtureNamespace, caseId))
  ) {
    return { status: "not_found" };
  }
  const operation = await readOperationForUpdate(
    transaction,
    input.fixtureNamespace,
    input.roomId,
    input.operationId,
  );
  if (!operation) return { status: "not_found" };

  let authority = await readSharedRuntimeExecutionAuthorityUsing(transaction, {
    fixtureNamespace: input.fixtureNamespace,
    roomId: input.roomId,
    operationId: input.operationId,
    principalId: input.principalId,
  });
  if (authority.status === "denied") return { status: "denied" };
  if (authority.status === "unavailable") return { status: "unavailable" };
  if (isTerminalState(operation.state)) return { status: "terminal" };
  if (
    operation.state === "effect_pending" ||
    operation.state === "reconciliation_required"
  ) {
    return { status: "reconciliation_required" };
  }
  if (operation.state !== "queued" && operation.state !== "preparing") {
    return { status: "unavailable" };
  }
  if (authority.status === "changed") {
    if (
      await cancelKnownChangedOperation(
        transaction,
        input.fixtureNamespace,
        operation,
      )
    ) {
      return { status: "authority_changed" };
    }
    const graphRegistered = await hasProviderGraph(
      transaction,
      input.fixtureNamespace,
      operation.operation_id,
    );
    return graphRegistered
      ? { status: "reconciliation_required" }
      : { status: "unavailable" };
  }
  if (authority.status !== "available") return { status: "unavailable" };

  const clock = await readDbClock(transaction);
  if (!clock) return { status: "unavailable" };

  if (operation.state === "preparing") {
    const leaseExpiresAt = authority.snapshot.operation.leaseExpiresAt;
    const fence = authority.snapshot.operation.fence;
    if (!leaseExpiresAt || fence === null) return { status: "unavailable" };
    if (leaseExpiresAt.getTime() > clock.getTime()) {
      if (operation.worker_id !== input.workerId) return { status: "busy" };
      return acquiredResult(
        "replayed",
        authority.snapshot.turnForFence(fence),
        leaseExpiresAt,
      );
    }
    const graphRegistered = await hasProviderGraph(
      transaction,
      input.fixtureNamespace,
      input.operationId,
    );
    if (graphRegistered === null) return { status: "unavailable" };
    if (graphRegistered) {
      const transitioned = await transaction.execute(sql`
        update shared_runtime_operations
        set state = 'reconciliation_required', updated_at = ${clock}
        where fixture_namespace = ${input.fixtureNamespace}
          and operation_id = ${input.operationId}::uuid
          and state = 'preparing'
          and fence = ${fence.toString()}::bigint
      `);
      if (transitioned.rowCount !== 1) {
        throw new Error("Shared runtime graph boundary changed under lock.");
      }
      return { status: "reconciliation_required" };
    }
    const currentHeadFence = authority.snapshot.authority.headFence;
    if (currentHeadFence >= postgresBigintMaximum) {
      return { status: "unavailable" };
    }
    const nextFence = currentHeadFence + 1n;
    const nextLeaseExpiresAt = new Date(
      clock.getTime() + input.leaseDurationMs,
    );
    const headUpdate = await transaction.execute(sql`
      update shared_runtime_room_heads
      set fence = ${nextFence.toString()}::bigint
      where fixture_namespace = ${input.fixtureNamespace}
        and room_id = ${input.roomId}::uuid
        and fence = ${currentHeadFence.toString()}::bigint
    `);
    if (headUpdate.rowCount !== 1) {
      throw new Error("Shared runtime fence changed under lock.");
    }
    const operationUpdate = await transaction.execute(sql`
      update shared_runtime_operations
      set fence = ${nextFence.toString()}::bigint,
        worker_id = ${input.workerId},
        lease_expires_at = ${nextLeaseExpiresAt},
        updated_at = ${clock}
      where fixture_namespace = ${input.fixtureNamespace}
        and operation_id = ${input.operationId}::uuid
        and state = 'preparing'
        and fence = ${fence.toString()}::bigint
    `);
    if (operationUpdate.rowCount !== 1) {
      throw new Error("Shared runtime lease reclaim lost its operation.");
    }
    return acquiredResult(
      "acquired",
      authority.snapshot.turnForFence(nextFence),
      nextLeaseExpiresAt,
    );
  }

  const queuedGraphRegistered = await hasProviderGraph(
    transaction,
    input.fixtureNamespace,
    input.operationId,
  );
  if (queuedGraphRegistered === null) return { status: "unavailable" };
  if (queuedGraphRegistered) return { status: "reconciliation_required" };

  const blocker = await findEarlierBlocker(
    transaction,
    input.fixtureNamespace,
    input.roomId,
    operation,
  );
  if (blocker === "unavailable") return { status: "unavailable" };
  if (blocker !== null)
    return { status: "queued", blockingOperationId: blocker };

  authority = await readSharedRuntimeExecutionAuthorityUsing(transaction, {
    fixtureNamespace: input.fixtureNamespace,
    roomId: input.roomId,
    operationId: input.operationId,
    principalId: input.principalId,
  });
  if (authority.status === "denied") return { status: "denied" };
  if (authority.status === "unavailable") return { status: "unavailable" };
  if (authority.status === "changed") {
    if (
      await cancelKnownChangedOperation(
        transaction,
        input.fixtureNamespace,
        operation,
      )
    ) {
      return { status: "authority_changed" };
    }
    return { status: "unavailable" };
  }
  if (authority.status !== "available") return { status: "unavailable" };

  const graphRegistered = await hasProviderGraph(
    transaction,
    input.fixtureNamespace,
    input.operationId,
  );
  if (graphRegistered === null) return { status: "unavailable" };
  if (graphRegistered) return { status: "reconciliation_required" };

  const currentHeadFence = authority.snapshot.authority.headFence;
  if (currentHeadFence >= postgresBigintMaximum) {
    return { status: "unavailable" };
  }
  const nextFence = currentHeadFence + 1n;
  const nextLeaseExpiresAt = new Date(clock.getTime() + input.leaseDurationMs);
  const startedAt = new Date(clock.getTime());
  const headUpdate = await transaction.execute(sql`
    update shared_runtime_room_heads
    set fence = ${nextFence.toString()}::bigint
    where fixture_namespace = ${input.fixtureNamespace}
      and room_id = ${input.roomId}::uuid
      and fence = ${currentHeadFence.toString()}::bigint
  `);
  if (headUpdate.rowCount !== 1) {
    throw new Error("Shared runtime fence changed under lock.");
  }
  const operationUpdate = await transaction.execute(sql`
    update shared_runtime_operations
    set state = 'preparing',
      fence = ${nextFence.toString()}::bigint,
      worker_id = ${input.workerId},
      lease_expires_at = ${nextLeaseExpiresAt},
      claimed_run_started_at = ${startedAt},
      read_through_seq = ${authority.snapshot.authority.currentReadThroughSeq.toString()}::bigint,
      membership_revision = ${authority.snapshot.authority.membershipRevision.toString()}::bigint,
      eligibility_revision = ${authority.snapshot.authority.eligibilityRevision.toString()}::bigint,
      execution_authority_digest = ${authority.snapshot.authority.executionAuthorityDigest},
      updated_at = ${startedAt}
    where fixture_namespace = ${input.fixtureNamespace}
      and room_id = ${input.roomId}::uuid
      and operation_id = ${input.operationId}::uuid
      and state = 'queued'
      and fence is null
  `);
  if (operationUpdate.rowCount !== 1) {
    throw new Error("Shared runtime queued operation changed under lock.");
  }
  const interventionUpdate = await transaction.execute(sql`
    update ai_interventions
    set started_at = ${startedAt}
    where fixture_namespace = ${input.fixtureNamespace}
      and id = ${input.operationId}::uuid
      and execution_kind = 'conversation_runtime'
      and status = 'pending'
      and started_at is null
  `);
  if (interventionUpdate.rowCount !== 1) {
    throw new Error("Shared runtime intervention marker changed under lock.");
  }

  return acquiredResult(
    "acquired",
    authority.snapshot.turnForFence(nextFence),
    nextLeaseExpiresAt,
  );
}

function buildStoredClaim(
  operation: OperationLockRow,
  state: SharedRuntimeExecutionClaim["state"],
): SharedRuntimeExecutionClaim | null {
  const fence = parsePositiveBigint(operation.fence);
  const epoch = parsePositiveBigint(operation.epoch);
  if (fence === null || epoch === null) return null;
  return {
    operationId: operation.operation_id,
    threadId: operation.room_id,
    epoch: epoch.toString(),
    fence: fence.toString(),
    state,
  };
}

async function readClaimUsing(
  transaction: RelationshipAuthorityTransaction,
  input: ClaimReadInput,
): Promise<SharedRuntimeExecutionClaimReadResult> {
  const parsed = parseTurnIdentity(input.turn);
  if (
    !parsed.ok ||
    !isUuid(input.principalId) ||
    parsed.value.mode !== "shared" ||
    !isUuid(parsed.value.operationId) ||
    !isUuid(parsed.value.threadId) ||
    parsed.value.threadId !== parsed.value.trigger.source.threadId ||
    typeof input.fixtureNamespace !== "string" ||
    input.fixtureNamespace.trim().length === 0
  ) {
    return { status: "invalid_input" };
  }
  const turn = parsed.value;
  if (turn.actorId !== input.principalId) return { status: "denied" };
  const lookup = await transaction.execute<{ case_id: string }>(sql`
    select case_id::text as case_id
    from shared_runtime_operations
    where fixture_namespace = ${input.fixtureNamespace}
      and room_id = ${turn.threadId}::uuid
      and operation_id = ${turn.operationId}::uuid
  `);
  const caseId = lookup.rows[0]?.case_id;
  if (!caseId) return { status: "observed", claim: null };
  if (
    !(await lockRoomAuthorityUsing(transaction, input.fixtureNamespace, caseId))
  ) {
    return { status: "unavailable" };
  }
  const operation = await readOperationForUpdate(
    transaction,
    input.fixtureNamespace,
    turn.threadId,
    turn.operationId,
  );
  if (!operation) return { status: "observed", claim: null };
  const authority = await readSharedRuntimeExecutionAuthorityUsing(
    transaction,
    {
      fixtureNamespace: input.fixtureNamespace,
      roomId: turn.threadId,
      operationId: turn.operationId,
      principalId: input.principalId,
    },
  );
  if (authority.status === "denied") return { status: "denied" };
  if (authority.status === "unavailable") return { status: "unavailable" };

  if (operation.state === "queued" && operation.fence === null) {
    return { status: "observed", claim: null };
  }
  if (!turnMatchesOperation(turn, operation, true)) {
    return { status: "denied" };
  }
  const clock = await readDbClock(transaction);
  if (!clock) return { status: "unavailable" };
  const suppliedFence = parsePositiveBigint(turn.authority.fence);
  const currentFence = parsePositiveBigint(operation.fence);
  if (suppliedFence === null || currentFence === null) {
    return { status: "unavailable" };
  }
  const expectedLive =
    authority.status === "available" &&
    (operation.state === "preparing" || operation.state === "effect_pending") &&
    suppliedFence === currentFence &&
    authority.snapshot.operation.leaseExpiresAt !== null &&
    authority.snapshot.operation.leaseExpiresAt.getTime() > clock.getTime();
  const claim = buildStoredClaim(
    operation,
    expectedLive ? "active" : "revoked",
  );
  if (!claim) return { status: "unavailable" };
  return { status: "observed", claim };
}

export async function readSharedRuntimeExecutionClaimUsing(
  transaction: RelationshipAuthorityTransaction,
  input: ClaimReadInput,
): Promise<SharedRuntimeExecutionClaimReadResult> {
  const fixtureNamespace = input.fixtureNamespace;
  const principalId = input.principalId;
  const parsed = parseTurnIdentity(input.turn);
  if (
    typeof fixtureNamespace !== "string" ||
    fixtureNamespace.trim().length === 0 ||
    !isUuid(principalId) ||
    !parsed.ok
  ) {
    return { status: "invalid_input" };
  }
  const turn = parsed.value;
  try {
    return await readClaimUsing(transaction, {
      fixtureNamespace,
      principalId,
      turn,
    });
  } catch {
    return { status: "unavailable" };
  }
}

export type SharedRuntimeUnlinkCancellationResult =
  | Readonly<{
      status: "cancelled" | "replayed";
      operationId: string;
      failureKind: PaidInvalidationFailureKind;
    }>
  | Readonly<{ status: "invalid_input" | "not_found" | "unavailable" }>;

export type SharedRuntimeInvalidationCancellationResult =
  | Readonly<{
      status: "cancelled" | "replayed";
      operationId: string;
      failureKind: SharedRuntimeInvalidationFailureKind;
    }>
  | Readonly<{ status: "invalid_input" | "not_found" | "unavailable" }>;

type SharedRuntimeCancellationPolicy =
  | Readonly<{ mode: "unlinked" }>
  | Readonly<{
      mode: "invalidated";
      expectedFailureKind: CaseLifecycleFailureKind;
    }>;

async function cancelSharedRuntimeOperationUsing(
  database: EmorapyDatabase,
  fixtureNamespace: string,
  untrustedOperationId: unknown,
  policy: SharedRuntimeCancellationPolicy,
): Promise<SharedRuntimeInvalidationCancellationResult> {
  if (
    database === null ||
    typeof database !== "object" ||
    typeof fixtureNamespace !== "string" ||
    fixtureNamespace.trim().length === 0 ||
    fixtureNamespace.length > 128 ||
    typeof untrustedOperationId !== "string" ||
    !isUuid(untrustedOperationId)
  ) {
    return { status: "invalid_input" };
  }
  const operationId = untrustedOperationId.toLowerCase();
  try {
    return await database.transaction(async (transaction) => {
      // Keep the graph first in the shared lock order. This is only a hint for
      // the rows that follow; every native status is verified again below.
      const registrationLookup = await loadRegistrationUsing(
        transaction,
        fixtureNamespace,
        operationId,
      );
      if (
        registrationLookup.status === "unavailable" ||
        registrationLookup.status === "foreign_lane"
      ) {
        return { status: "unavailable" };
      }

      const candidateResult = await transaction.execute<
        Readonly<{
          room_id: string;
          case_id: string;
          relationship_id: string;
        }>
      >(sql`
        select room_id::text as room_id,
          case_id::text as case_id,
          relationship_id::text as relationship_id
        from shared_runtime_operations
        where fixture_namespace = ${fixtureNamespace}
          and operation_id = ${operationId}::uuid
        limit 1
      `);
      const candidate = candidateResult.rows[0];
      if (!candidate) return { status: "not_found" };
      if (
        !isUuid(candidate.room_id) ||
        !isUuid(candidate.case_id) ||
        !isUuid(candidate.relationship_id)
      ) {
        return { status: "unavailable" };
      }

      const roomCandidate = await readTrustedRoomUsing(
        transaction,
        fixtureNamespace,
        candidate.room_id,
      );
      if (!roomCandidate) return { status: "not_found" };
      if (
        roomCandidate.case_id !== candidate.case_id ||
        roomCandidate.relationship_id !== candidate.relationship_id
      ) {
        return { status: "unavailable" };
      }
      if (
        !(await lockRoomAuthorityUsing(
          transaction,
          fixtureNamespace,
          candidate.case_id,
        ))
      ) {
        return { status: "not_found" };
      }

      const currentRoom = await readTrustedRoomUsing(
        transaction,
        fixtureNamespace,
        candidate.room_id,
      );
      if (!currentRoom) return { status: "not_found" };
      if (
        currentRoom.case_id !== candidate.case_id ||
        currentRoom.relationship_id !== candidate.relationship_id
      ) {
        return { status: "unavailable" };
      }

      const operation = await readOperationForUpdate(
        transaction,
        fixtureNamespace,
        candidate.room_id,
        operationId,
      );
      if (!operation) return { status: "not_found" };
      if (
        (!validStopOwnedOperation(operation) &&
          !validUncapturedCancelledOperation(operation)) ||
        operation.fixture_namespace !== fixtureNamespace ||
        operation.operation_id !== operationId ||
        operation.room_id !== candidate.room_id ||
        operation.case_id !== currentRoom.case_id ||
        operation.relationship_id !== currentRoom.relationship_id
      ) {
        return { status: "unavailable" };
      }

      const participants = parsePrepareParticipantIds(
        operation.participant_user_ids,
      );
      if (!participants || !participants.includes(operation.actor_user_id)) {
        return { status: "unavailable" };
      }
      const storedParticipants = await readStoredParticipantIdsUsing(
        transaction,
        fixtureNamespace,
        operation.case_id,
        operation.relationship_id,
      );
      const relationshipStatus = await readRelationshipStatusUsing(
        transaction,
        fixtureNamespace,
        operation.relationship_id,
      );
      if (
        !storedParticipants ||
        relationshipStatus === null ||
        (policy.mode === "unlinked" && relationshipStatus !== "unlinked") ||
        !sameParticipantPair(
          participants,
          storedParticipants.caseParticipants,
        ) ||
        !sameParticipantPair(
          participants,
          storedParticipants.relationshipParticipants,
        )
      ) {
        return { status: "unavailable" };
      }
      if (relationshipStatus === "unlinked") {
        const unlinkedParticipants =
          await readUnlinkedRelationshipParticipantsUsing(
            transaction,
            fixtureNamespace,
            operation.relationship_id,
          );
        if (
          !unlinkedParticipants ||
          !sameParticipantPair(participants, unlinkedParticipants)
        ) {
          return { status: "unavailable" };
        }
      }

      const product = await readStopOwnedProductUsing(
        transaction,
        fixtureNamespace,
        operation.operation_id,
      );
      if (!product) return { status: "unavailable" };
      const productShape = classifyStopOwnedProduct(product, operation, true);
      const failureKind = product.failure_kind;
      if (
        productShape !== "terminal" ||
        product.status !== "withheld" ||
        !isSharedRuntimeInvalidationFailureKind(failureKind) ||
        (policy.mode === "unlinked" &&
          !isPaidInvalidationFailureKind(failureKind)) ||
        (policy.mode === "invalidated" &&
          failureKind !== policy.expectedFailureKind) ||
        (failureKind === "relationship_authority_changed" &&
          relationshipStatus !== "unlinked") ||
        !product.output_is_null ||
        product.returned_model !== null ||
        product.latency_ms !== null ||
        product.manifest_id !== null ||
        product.display_message_id !== null ||
        !operationProductTimesMatch(operation, product)
      ) {
        return { status: "unavailable" };
      }
      if (
        !(await hasCaseLifecycleProducerEvidenceUsing(
          transaction,
          fixtureNamespace,
          operation,
          product,
        ))
      ) {
        return { status: "unavailable" };
      }

      const head = await readSharedRuntimeHeadForUpdate(
        transaction,
        fixtureNamespace,
        operation.room_id,
      );
      const headFence = parseNonnegativeBigint(head?.fence ?? null);
      if (
        !head ||
        head.fixture_namespace !== fixtureNamespace ||
        head.room_id !== operation.room_id ||
        head.case_id !== operation.case_id ||
        head.relationship_id !== operation.relationship_id ||
        head.history_policy_revision !== operation.history_policy_revision ||
        head.history_start_sequence !== operation.history_start_sequence ||
        head.continuity_epoch !== operation.epoch ||
        headFence === null
      ) {
        return { status: "unavailable" };
      }

      const hasPublication = await hasSharedRuntimePublicationUsing(
        transaction,
        fixtureNamespace,
        operation.operation_id,
      );
      if (hasPublication !== false) return { status: "unavailable" };

      const nativeStatus = await readNativeZeroAttemptStatusUsing(
        transaction,
        fixtureNamespace,
        operation,
        registrationLookup,
      );
      if (nativeStatus === "unavailable") return { status: "unavailable" };

      if (operation.state === "queued") {
        if (
          !operationHasNoCapture(operation) ||
          registrationLookup.status !== "not_found" ||
          nativeStatus !== "zero"
        ) {
          return { status: "unavailable" };
        }
        const now = await readDbClock(transaction);
        const completedAt = parseDate(product.completed_at);
        if (!now || !completedAt || now.getTime() < completedAt.getTime()) {
          return { status: "unavailable" };
        }
        const operationUpdate = await transaction.execute(sql`
          update shared_runtime_operations
          set state = 'cancelled', updated_at = ${now}
          where fixture_namespace = ${fixtureNamespace}
            and operation_id = ${operation.operation_id}::uuid
            and room_id = ${operation.room_id}::uuid
            and case_id = ${operation.case_id}::uuid
            and relationship_id = ${operation.relationship_id}::uuid
            and actor_user_id = ${operation.actor_user_id}::uuid
            and source_message_id = ${operation.source_message_id}::uuid
            and execution_kind::text = 'conversation_runtime'
            and state = 'queued'
            and fence is null
            and worker_id is null
            and lease_expires_at is null
            and claimed_run_started_at is null
            and read_through_seq is null
            and membership_revision is null
            and eligibility_revision is null
            and execution_authority_digest is null
        `);
        if (operationUpdate.rowCount !== 1) {
          throw new Error(
            "Shared runtime queued unlink cancellation lost its CAS.",
          );
        }
        return {
          status: "cancelled",
          operationId,
          failureKind,
        };
      }

      if (operation.state === "preparing") {
        if (nativeStatus !== "zero") return { status: "unavailable" };
        const operationFence = parsePositiveBigint(operation.fence);
        const turn = buildCapturedTurnIdentity(operation);
        if (
          operationFence === null ||
          headFence !== operationFence ||
          !turn ||
          !turnMatchesOperation(turn, operation) ||
          typeof operation.worker_id !== "string"
        ) {
          return { status: "unavailable" };
        }
        const finalized = await finalizeZeroAttemptPreparationUsing(
          transaction,
          {
            fixtureNamespace,
            operation,
            turn,
            workerId: operation.worker_id,
            product,
            head,
            headFence,
            failureKind,
          },
        );
        return finalized.status === "finalized"
          ? {
              status: "cancelled",
              operationId,
              failureKind,
            }
          : { status: "unavailable" };
      }

      if (
        operation.state === "effect_pending" ||
        operation.state === "reconciliation_required"
      ) {
        if (nativeStatus !== "attempt") return { status: "unavailable" };
        const knownFailure = await readKnownNativeFailureStatusUsing(
          transaction,
          fixtureNamespace,
          operation,
          registrationLookup,
        );
        if (
          knownFailure === "unavailable" ||
          !isKnownPaidInvalidationNativeStatus(knownFailure)
        ) {
          return { status: "unavailable" };
        }
        const operationFence = parsePositiveBigint(operation.fence);
        const turn = buildCapturedTurnIdentity(operation);
        if (
          operationFence === null ||
          headFence !== operationFence ||
          !turn ||
          !turnMatchesOperation(turn, operation)
        ) {
          return { status: "unavailable" };
        }
        const finalized = await finalizePaidInvalidationUsing(transaction, {
          fixtureNamespace,
          operation,
          turn,
          product,
          head,
          headFence,
          nativeStatus: knownFailure,
          failureKind,
        });
        return finalized.status === "finalized"
          ? {
              status: "cancelled",
              operationId,
              failureKind,
            }
          : { status: "unavailable" };
      }

      if (operation.state === "cancelled") {
        if (operationHasNoCapture(operation)) {
          if (
            registrationLookup.status !== "not_found" ||
            nativeStatus !== "zero"
          ) {
            return { status: "unavailable" };
          }
          return {
            status: "replayed",
            operationId,
            failureKind,
          };
        }
        const operationFence = parsePositiveBigint(operation.fence);
        const turn = buildCapturedTurnIdentity(operation);
        if (
          operationFence === null ||
          headFence <= operationFence ||
          !turn ||
          !turnMatchesOperation(turn, operation)
        ) {
          return { status: "unavailable" };
        }
        if (nativeStatus === "attempt") {
          const knownFailure = await readKnownNativeFailureStatusUsing(
            transaction,
            fixtureNamespace,
            operation,
            registrationLookup,
          );
          if (
            knownFailure === "unavailable" ||
            !isKnownPaidInvalidationNativeStatus(knownFailure)
          ) {
            return { status: "unavailable" };
          }
        } else if (nativeStatus !== "zero") {
          return { status: "unavailable" };
        }
        return {
          status: "replayed",
          operationId,
          failureKind,
        };
      }

      return { status: "unavailable" };
    });
  } catch {
    return { status: "unavailable" };
  }
}

export async function cancelUnlinkedSharedRuntimeOperation(
  database: EmorapyDatabase,
  fixtureNamespace: string,
  untrustedOperationId: unknown,
): Promise<SharedRuntimeUnlinkCancellationResult> {
  const result = await cancelSharedRuntimeOperationUsing(
    database,
    fixtureNamespace,
    untrustedOperationId,
    { mode: "unlinked" },
  );
  if (!("failureKind" in result)) {
    return result;
  }
  if (!isPaidInvalidationFailureKind(result.failureKind)) {
    return { status: "unavailable" };
  }
  return {
    status: result.status,
    operationId: result.operationId,
    failureKind: result.failureKind,
  };
}

export async function cancelInvalidatedSharedRuntimeOperation(
  database: EmorapyDatabase,
  fixtureNamespace: string,
  untrustedOperationId: unknown,
  expectedFailureKind: unknown,
): Promise<SharedRuntimeInvalidationCancellationResult> {
  if (
    expectedFailureKind !== "safety_hold" &&
    expectedFailureKind !== "case_closed"
  ) {
    return { status: "invalid_input" };
  }
  return cancelSharedRuntimeOperationUsing(
    database,
    fixtureNamespace,
    untrustedOperationId,
    { mode: "invalidated", expectedFailureKind },
  );
}

type CancelledRecoveryProof = Readonly<{
  operationId: string;
  nodeId: string;
  attemptId: string;
  admissionEventDigest: string;
}>;

type CancelledRecoveryVerification =
  | Readonly<{ status: "pending"; proof: CancelledRecoveryProof }>
  | Readonly<{
      status: "not_ready" | "not_found" | "replayed" | "unavailable";
    }>;

export type SharedRuntimeCancelledRecoveryResult = Readonly<{
  status:
    | "invalid_input"
    | "not_found"
    | "not_ready"
    | "recovered"
    | "replayed"
    | "unavailable";
}>;

export async function recoverCancelledSharedRuntimeOperation(
  database: EmorapyDatabase,
  fixtureNamespace: string,
  untrustedOperationId: unknown,
): Promise<SharedRuntimeCancelledRecoveryResult> {
  if (
    database === null ||
    typeof database !== "object" ||
    typeof fixtureNamespace !== "string" ||
    fixtureNamespace.trim().length === 0 ||
    fixtureNamespace.length > 128 ||
    typeof untrustedOperationId !== "string" ||
    !isUuid(untrustedOperationId)
  ) {
    return { status: "invalid_input" };
  }
  const operationId = untrustedOperationId.toLowerCase();

  let verification: CancelledRecoveryVerification;
  try {
    verification = await database.transaction(
      async (transaction): Promise<CancelledRecoveryVerification> => {
        // Native graph first: the attempt service uses this same graph-first
        // order before Shared relationship, Case, Room and operation locks.
        const registrationLookup = await loadRegistrationUsing(
          transaction,
          fixtureNamespace,
          operationId,
        );
        if (registrationLookup.status === "not_found") {
          return { status: "not_found" };
        }
        if (registrationLookup.status !== "found") {
          return { status: "unavailable" };
        }

        const candidateResult = await transaction.execute<
          Readonly<{
            room_id: string;
            case_id: string;
            relationship_id: string;
          }>
        >(sql`
          select room_id::text as room_id,
            case_id::text as case_id,
            relationship_id::text as relationship_id
          from shared_runtime_operations
          where fixture_namespace = ${fixtureNamespace}
            and operation_id = ${operationId}::uuid
          limit 1
        `);
        const candidate = candidateResult.rows[0];
        if (!candidate) return { status: "not_found" };
        if (
          !isUuid(candidate.room_id) ||
          !isUuid(candidate.case_id) ||
          !isUuid(candidate.relationship_id)
        ) {
          return { status: "unavailable" };
        }

        const roomCandidate = await readTrustedRoomUsing(
          transaction,
          fixtureNamespace,
          candidate.room_id,
        );
        if (!roomCandidate) return { status: "not_found" };
        if (
          roomCandidate.case_id !== candidate.case_id ||
          roomCandidate.relationship_id !== candidate.relationship_id
        ) {
          return { status: "unavailable" };
        }
        if (
          !(await lockRoomAuthorityUsing(
            transaction,
            fixtureNamespace,
            candidate.case_id,
          ))
        ) {
          return { status: "not_found" };
        }

        const currentRoom = await readTrustedRoomUsing(
          transaction,
          fixtureNamespace,
          candidate.room_id,
        );
        if (!currentRoom) return { status: "not_found" };
        if (
          currentRoom.case_id !== candidate.case_id ||
          currentRoom.relationship_id !== candidate.relationship_id
        ) {
          return { status: "unavailable" };
        }

        const operation = await readOperationForUpdate(
          transaction,
          fixtureNamespace,
          candidate.room_id,
          operationId,
        );
        if (!operation) return { status: "not_found" };
        if (
          !validStopOwnedOperation(operation) ||
          operation.fixture_namespace !== fixtureNamespace ||
          operation.operation_id !== operationId ||
          operation.room_id !== candidate.room_id ||
          operation.case_id !== currentRoom.case_id ||
          operation.relationship_id !== currentRoom.relationship_id ||
          operation.state !== "cancelled" ||
          operationHasNoCapture(operation)
        ) {
          return { status: "unavailable" };
        }

        const participants = parsePrepareParticipantIds(
          operation.participant_user_ids,
        );
        if (!participants || !participants.includes(operation.actor_user_id)) {
          return { status: "unavailable" };
        }
        const storedParticipants = await readStoredParticipantIdsUsing(
          transaction,
          fixtureNamespace,
          operation.case_id,
          operation.relationship_id,
        );
        if (
          !storedParticipants ||
          !sameParticipantPair(
            participants,
            storedParticipants.caseParticipants,
          ) ||
          !sameParticipantPair(
            participants,
            storedParticipants.relationshipParticipants,
          )
        ) {
          return { status: "unavailable" };
        }

        const product = await readStopOwnedProductUsing(
          transaction,
          fixtureNamespace,
          operation.operation_id,
        );
        if (
          !product ||
          classifyStopOwnedProduct(product, operation, true) !== "terminal" ||
          product.status !== "withheld" ||
          (product.failure_kind !== "user_stopped" &&
            !isSharedRuntimeInvalidationFailureKind(product.failure_kind)) ||
          !product.output_is_null ||
          product.returned_model !== null ||
          product.latency_ms !== null ||
          product.manifest_id !== null ||
          product.display_message_id !== null ||
          !operationProductTimesMatch(operation, product)
        ) {
          return { status: "unavailable" };
        }
        const hasCancellationEvidence =
          product.failure_kind === "user_stopped"
            ? await hasUserStoppedProducerEvidenceUsing(
                transaction,
                fixtureNamespace,
                operation,
                product,
              )
            : await hasCaseLifecycleProducerEvidenceUsing(
                transaction,
                fixtureNamespace,
                operation,
                product,
              );
        if (!hasCancellationEvidence) {
          return { status: "unavailable" };
        }

        // The Room head can move after unlink. Lock and verify its immutable
        // Room scope, but do not compare its current epoch or fence to the old
        // captured operation.
        const head = await readSharedRuntimeHeadForUpdate(
          transaction,
          fixtureNamespace,
          operation.room_id,
        );
        if (
          !head ||
          head.fixture_namespace !== fixtureNamespace ||
          head.room_id !== operation.room_id ||
          head.case_id !== operation.case_id ||
          head.relationship_id !== operation.relationship_id ||
          parseNonnegativeBigint(head.fence) === null
        ) {
          return { status: "unavailable" };
        }

        const hasPublication = await hasSharedRuntimePublicationUsing(
          transaction,
          fixtureNamespace,
          operation.operation_id,
        );
        if (hasPublication !== false) return { status: "unavailable" };

        const leaseExpiresAt = parseDate(operation.lease_expires_at);
        const now = await readDbClock(transaction);
        if (!leaseExpiresAt || !now) return { status: "unavailable" };
        if (now.getTime() < leaseExpiresAt.getTime()) {
          return { status: "not_ready" };
        }

        const nativeStatus = await readKnownNativeFailureStatusUsing(
          transaction,
          fixtureNamespace,
          operation,
          registrationLookup,
        );
        if (!isKnownPaidInvalidationNativeStatus(nativeStatus)) {
          return { status: "unavailable" };
        }
        if (typeof nativeStatus !== "object") {
          // A validated first terminal already exists. Native recovery is
          // idempotent, so leave it and the Shared product untouched.
          return { status: "replayed" };
        }
        return {
          status: "pending",
          proof: {
            operationId: nativeStatus.operationId,
            nodeId: nativeStatus.nodeId,
            attemptId: nativeStatus.attemptId,
            admissionEventDigest: nativeStatus.admissionEventDigest,
          },
        };
      },
    );
  } catch {
    return { status: "unavailable" };
  }

  if (verification.status !== "pending") {
    return { status: verification.status };
  }

  const nativeRecovery = await createConversationRuntimeAttemptService({
    database,
    fixtureNamespace,
  }).recover(verification.proof);
  if (
    nativeRecovery.status !== "recorded" &&
    nativeRecovery.status !== "replayed"
  ) {
    return { status: "unavailable" };
  }
  if (
    nativeRecovery.disposition !== "first_terminal" ||
    nativeRecovery.receipt.firstTerminal === null
  ) {
    return { status: "unavailable" };
  }
  if (
    nativeRecovery.receipt.firstTerminal.payload.source === "recovery" &&
    nativeRecovery.receipt.firstTerminal.payload.reason ===
      "recovery_without_result"
  ) {
    return {
      status: nativeRecovery.status === "recorded" ? "recovered" : "replayed",
    };
  }
  return { status: "replayed" };
}

export function createSharedRuntimeExecutionStore(
  options: Readonly<{
    database: EmorapyDatabase;
    fixtureNamespace: string;
    leaseDurationMs: number;
    readRelationshipSupportDigestUsing?: SharedRuntimeRelationshipSupportDigestReader;
  }>,
) {
  const database = options.database;
  const fixtureNamespace = options.fixtureNamespace;
  const leaseDurationMs = options.leaseDurationMs;
  const { readRelationshipSupportDigestUsing } = options;
  const validOptions =
    typeof fixtureNamespace === "string" &&
    fixtureNamespace.trim().length > 0 &&
    Number.isSafeInteger(leaseDurationMs) &&
    leaseDurationMs >= 1_000 &&
    leaseDurationMs <= 300_000;

  return Object.freeze({
    async prepareOperation(
      input: SharedRuntimePrepareOperationInput,
    ): Promise<SharedRuntimePrepareOperationResult> {
      if (!validOptions || !input) return { status: "invalid_input" };
      let actorId: string;
      let threadId: string;
      let operationId: string;
      let operationKey: string;
      let requestDigest: string;
      let runtimeRevision: string;
      let policyRevision: string;
      let expectedEpoch: number;
      try {
        actorId = input.actorId;
        threadId = input.threadId;
        operationId = input.operationId;
        operationKey = input.operationKey;
        requestDigest = input.requestDigest;
        runtimeRevision = input.runtimeRevision;
        policyRevision = input.policyRevision;
        expectedEpoch = input.expectedEpoch;
      } catch {
        return { status: "invalid_input" };
      }
      if (
        !isUuid(actorId) ||
        !isUuid(threadId) ||
        !isUuid(operationId) ||
        typeof operationKey !== "string" ||
        operationKey.trim().length === 0 ||
        typeof requestDigest !== "string" ||
        !/^[a-f0-9]{64}$/.test(requestDigest) ||
        typeof runtimeRevision !== "string" ||
        runtimeRevision.trim().length === 0 ||
        typeof policyRevision !== "string" ||
        policyRevision.trim().length === 0 ||
        !Number.isSafeInteger(expectedEpoch) ||
        expectedEpoch < 1
      ) {
        return { status: "invalid_input" };
      }
      try {
        return await database.transaction((transaction) =>
          prepareOperationUsing(transaction, {
            principalId: actorId,
            roomId: threadId,
            operationId,
            operationKey,
            requestDigest,
            runtimeRevision,
            policyRevision,
            expectedEpoch,
            fixtureNamespace,
          }),
        );
      } catch {
        return { status: "unavailable" };
      }
    },
    async acquire(input: AcquireInput): Promise<SharedRuntimeAcquireResult> {
      if (!validOptions || !input) return { status: "invalid_input" };
      const principalId = input.principalId;
      const roomId = input.roomId;
      const operationId = input.operationId;
      const workerId = input.workerId;
      if (
        !isUuid(principalId) ||
        !isUuid(roomId) ||
        !isUuid(operationId) ||
        typeof workerId !== "string" ||
        workerId.trim().length === 0
      ) {
        return { status: "invalid_input" };
      }
      try {
        return await database.transaction((transaction) =>
          acquireUsing(transaction, {
            principalId,
            roomId,
            operationId,
            workerId,
            fixtureNamespace,
            leaseDurationMs,
          }),
        );
      } catch {
        return { status: "unavailable" };
      }
    },
    async readClaim(
      input: Readonly<{
        principalId: string;
        turn: unknown;
      }>,
    ): Promise<SharedRuntimeExecutionClaimReadResult> {
      if (!validOptions || !input) return { status: "invalid_input" };
      const principalId = input.principalId;
      const parsed = parseTurnIdentity(input.turn);
      if (!isUuid(principalId) || !parsed.ok) {
        return { status: "invalid_input" };
      }
      const turn = parsed.value;
      try {
        return await database.transaction((transaction) =>
          readClaimUsing(transaction, {
            fixtureNamespace,
            principalId,
            turn,
          }),
        );
      } catch {
        return { status: "unavailable" };
      }
    },
    async reconcileOperation(
      untrustedInput: ConversationRuntimeExecutionReconcileOperationInput,
    ): Promise<ConversationRuntimeExecutionReconcileOperationResult> {
      let captured: unknown;
      try {
        captured = structuredClone(untrustedInput);
      } catch {
        return { status: "invalid_input" };
      }
      const parsed = reconcileOperationInputSchema.safeParse(captured);
      if (!validOptions || !parsed.success) {
        return { status: "invalid_input" };
      }
      const actorId = parsed.data.actorId.toLowerCase();
      const threadId = parsed.data.threadId.toLowerCase();
      const operationId = parsed.data.operationId.toLowerCase();
      const requestingOperationId =
        parsed.data.requestingOperationId?.toLowerCase();
      const ownedContinuationStop = parsed.data.ownedContinuationStop;
      if (
        requestingOperationId === operationId ||
        (ownedContinuationStop !== undefined &&
          (ownedContinuationStop.turn.mode !== "shared" ||
            ownedContinuationStop.turn.threadId !== threadId ||
            ownedContinuationStop.turn.operationId !== operationId))
      ) {
        return { status: "invalid_input" };
      }
      if (
        ownedContinuationStop !== undefined &&
        ownedContinuationStop.turn.actorId !== actorId
      ) {
        return { status: "denied" };
      }
      try {
        return await database.transaction(async (transaction) => {
          const registrationLookup = await loadRegistrationUsing(
            transaction,
            fixtureNamespace,
            operationId,
          );
          if (
            registrationLookup.status === "unavailable" ||
            registrationLookup.status === "foreign_lane"
          ) {
            return { status: "unavailable" };
          }
          return reconcileSharedOperationUsing(transaction, {
            fixtureNamespace,
            actorId,
            threadId,
            operationId,
            ...(requestingOperationId === undefined
              ? {}
              : { requestingOperationId }),
            ...(ownedContinuationStop === undefined
              ? {}
              : { ownedContinuationStop }),
            registrationLookup,
            ...(readRelationshipSupportDigestUsing === undefined
              ? {}
              : { readRelationshipSupportDigestUsing }),
          });
        });
      } catch {
        return { status: "unavailable" };
      }
    },
    async stopOwnedPreparation(
      untrustedInput: ConversationRuntimeExecutionStopOwnedPreparationInput,
    ): Promise<ConversationRuntimeExecutionStopOwnedPreparationResult> {
      let captured: unknown;
      try {
        captured = structuredClone(untrustedInput);
      } catch {
        return { status: "invalid_input" };
      }
      const parsed = stopOwnedPreparationInputSchema.safeParse(captured);
      if (!validOptions || !parsed.success) {
        return { status: "invalid_input" };
      }
      const actorId = parsed.data.actorId;
      const turn = parsed.data.turn;
      const workerId = parsed.data.workerId;
      if (turn.actorId !== actorId) return { status: "denied" };

      try {
        return await database.transaction(async (transaction) => {
          const registrationLookup = await loadRegistrationUsing(
            transaction,
            fixtureNamespace,
            turn.operationId,
          );
          if (
            registrationLookup.status === "unavailable" ||
            registrationLookup.status === "foreign_lane"
          ) {
            return { status: "unavailable" };
          }
          return stopOwnedPreparationUsing(transaction, {
            fixtureNamespace,
            actorId,
            turn,
            workerId,
            registrationLookup,
          });
        });
      } catch {
        return { status: "unavailable" };
      }
    },
    async stopPendingDirectMention(
      untrustedInput: unknown,
    ): Promise<SharedRuntimeStopDirectMentionResult> {
      let captured: unknown;
      try {
        captured = structuredClone(untrustedInput);
      } catch {
        return { status: "invalid_input" };
      }
      const parsed = stopPendingDirectMentionInputSchema.safeParse(captured);
      if (!validOptions || !parsed.success) {
        return { status: "invalid_input" };
      }
      const request: StopPendingDirectMentionInput = {
        actorId: parsed.data.actorId.toLowerCase(),
        roomId: parsed.data.roomId.toLowerCase(),
        sourceMessageId: parsed.data.sourceMessageId.toLowerCase(),
        sourceMessageVersion: parsed.data.sourceMessageVersion,
        idempotencyKey: parsed.data.idempotencyKey,
      };
      try {
        return await database.transaction(async (transaction) => {
          const candidate = await readOperationIdBySourceUsing(
            transaction,
            fixtureNamespace,
            request.roomId,
            request.sourceMessageId,
          );
          if (candidate.status === "unavailable") {
            return { status: "unavailable" };
          }
          const candidateOperationId =
            candidate.status === "found" ? candidate.operationId : null;
          const registrationLookup =
            candidateOperationId === null
              ? null
              : await loadRegistrationUsing(
                  transaction,
                  fixtureNamespace,
                  candidateOperationId,
                );
          return stopPendingDirectMentionUsing(transaction, {
            fixtureNamespace,
            request,
            candidateOperationId,
            registrationLookup,
          });
        });
      } catch {
        return { status: "unavailable" };
      }
    },
  });
}
