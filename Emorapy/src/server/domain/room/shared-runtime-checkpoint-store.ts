import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";

import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";

import { assessCanonicalSourceView } from "@/server/ai/conversation-runtime/canonical-source-reader";
import type { ContextSnapshot } from "@/server/ai/conversation-runtime/contracts/context";
import type { CanonicalSourceAuthorityView } from "@/server/ai/conversation-runtime/contracts/source-access";
import {
  conversationRuntimeCompactionPhaseSchema,
  conversationRuntimeCompactionCandidateSchema,
  conversationRuntimeCompactionSourceSchema,
  type ConversationRuntimeCompactionSource,
} from "@/server/ai/conversation-runtime/contracts/compaction";
import { summaryProviderOutcomeSchema } from "@/server/ai/conversation-runtime/contracts/outcome";
import {
  sourceRefSchema,
  type SourceRef,
  type TurnIdentity,
} from "@/server/ai/conversation-runtime/contracts/turn";
import type { EmorapyDatabase } from "@/server/data/database";
import {
  sharedRuntimeCheckpoints,
  sharedRuntimeOperations,
  sharedRuntimeRoomHeads,
} from "@/server/data/schema/shared-runtime";
import { loadSharedRuntimeSourceViewUsing } from "@/server/domain/room/shared-runtime-source-read-port";
import { composeOpenClawCompactionSummary } from "@/server/ai/conversation-runtime/openclaw-compaction-bridge";
import { readConversationRuntimeGeneratedPhasesUsing } from "@/server/runtime/conversation-runtime-generated-phase-reader";
import { readConversationRuntimeAttemptUsing } from "@/server/runtime/conversation-runtime-attempt-service";
import type { ConversationRuntimeCheckpointCommitGeneratedResult } from "@/server/runtime/conversation-runtime-checkpoint-port";
import {
  proveSharedRuntimeCheckpointPrefix,
  type SharedRuntimeCheckpointPrefixResult,
  type SharedRuntimeSourceMappingInput,
} from "@/server/domain/room/shared-runtime-source-mapping";

import {
  sharedRuntimeCheckpointGenerationBindingDigest,
  sharedRuntimeCheckpointGenerationProofSchema,
  sharedRuntimeCheckpointProposalSchema,
  sharedRuntimeCheckpointSummaryDigest,
  sharedRuntimeCheckpointGeneratedCommitDigest,
  sharedRuntimeCompactionAuthorityDigest,
  sharedRuntimeCompactionTurnSchema,
  type SharedRuntimeCheckpointGenerationBinding,
  type SharedRuntimeCheckpointGenerationProof,
  type SharedRuntimeCheckpointProposal,
} from "./shared-runtime-compaction-contract";

const uuidSchema = z.uuid();
const positiveDecimalSchema = z.string().regex(/^[1-9][0-9]*$/);
const digestSchema = z.string().regex(/^[a-f0-9]{64}$/);

const prepareInputSchema = z
  .object({
    principalId: uuidSchema,
    turn: sharedRuntimeCompactionTurnSchema,
    throughSeq: positiveDecimalSchema,
  })
  .strict();

const loadInputSchema = z
  .object({
    principalId: uuidSchema,
    turn: sharedRuntimeCompactionTurnSchema,
  })
  .strict();

const compactionReadInputSchema = loadInputSchema.extend({
  fixtureNamespace: z.string().min(1),
  includeSummary: z.boolean(),
});

const generatedCommitInputSchema = z
  .object({
    principalId: uuidSchema,
    workerId: z.string().min(1),
    source: conversationRuntimeCompactionSourceSchema,
    candidate: conversationRuntimeCompactionCandidateSchema,
    previousSummary: z.string().nullable(),
    phases: z
      .array(
        z
          .object({
            phase: conversationRuntimeCompactionPhaseSchema,
            nodeId: uuidSchema,
            outcome: summaryProviderOutcomeSchema,
          })
          .strict(),
      )
      .min(1)
      .max(2),
  })
  .strict();
type GeneratedCommitInput = z.infer<typeof generatedCommitInputSchema>;

type SharedRuntimeCheckpointTransaction = Parameters<
  typeof loadSharedRuntimeSourceViewUsing
>[0];

type CheckpointPartition = Readonly<{
  fixtureNamespace: string;
  roomId: string;
  caseId: string;
  relationshipId: string;
  epoch: bigint;
  runtimeRevision: string;
  policyRevision: string;
}>;

type SharedRuntimeCheckpointOperation =
  SharedRuntimeSourceMappingInput["authority"]["operation"];
type FoundGeneratedPhases = Extract<
  Awaited<ReturnType<typeof readConversationRuntimeGeneratedPhasesUsing>>,
  { status: "found" }
>;

type CheckpointMetadata = Readonly<{
  id: string;
  fixtureNamespace: string;
  roomId: string;
  caseId: string;
  relationshipId: string;
  epoch: bigint;
  runtimeRevision: string;
  policyRevision: string;
  revision: bigint;
  throughSeq: bigint;
  prefixDigest: string;
  sourceRefs: readonly SourceRef[];
  generationProof: unknown;
  lastCommitDigest: string;
  createdAt: Date;
  updatedAt: Date;
}>;

type StoreFailure =
  "invalid_input" | "denied" | "authority_changed" | "unavailable";

type SourceState =
  | Readonly<{
      status: "available";
      mappingInput: SharedRuntimeSourceMappingInput;
      view: CanonicalSourceAuthorityView;
      partition: CheckpointPartition;
      readStamp: Readonly<{ viewDigest: string; readThroughSeq: string }>;
    }>
  | Readonly<{ status: StoreFailure }>;

type MetadataRead =
  | Readonly<{ status: "missing" }>
  | Readonly<{ status: "available"; metadata: CheckpointMetadata }>
  | Readonly<{ status: "unavailable" }>;

type StoredProof =
  | Readonly<{ status: "valid"; proof: SharedRuntimeCheckpointGenerationProof }>
  | Readonly<{ status: "invalid" }>;

type PrefixComparison =
  | Readonly<{ status: "valid" }>
  | Readonly<{ status: "source_changed" }>
  | Readonly<{ status: "denied" | "authority_changed" | "unavailable" }>;

export type SharedRuntimeCheckpointPrepareGeneratedResult =
  | Readonly<{
      status: "prepared";
      proposal: SharedRuntimeCheckpointProposal;
    }>
  | Readonly<{ status: "invalid_prefix" }>
  | Readonly<{ status: StoreFailure }>;

export type SharedRuntimeCheckpointLoadGeneratedResult =
  | Readonly<{
      status: "missing";
      expectedRevision: null;
      readStamp: Readonly<{ viewDigest: string; readThroughSeq: string }>;
    }>
  | Readonly<{
      status: "rebuild_required";
      expectedRevision: string;
      reason: "trigger_covered" | "source_changed";
      readStamp: Readonly<{ viewDigest: string; readThroughSeq: string }>;
    }>
  | Readonly<{
      status: "found";
      checkpoint: NonNullable<ContextSnapshot["checkpoint"]>;
      generationProof: SharedRuntimeCheckpointGenerationProof;
      readStamp: Readonly<{ viewDigest: string; readThroughSeq: string }>;
    }>
  | Readonly<{ status: StoreFailure }>;

export type SharedRuntimeCheckpointCompactionMetadata = Readonly<{
  id: string;
  fixtureNamespace: string;
  roomId: string;
  caseId: string;
  relationshipId: string;
  epoch: string;
  runtimeRevision: string;
  policyRevision: string;
  revision: string;
  throughSeq: string;
  prefixDigest: string;
  sourceRefs: readonly SourceRef[];
  lastCommitDigest: string;
  createdAt: string;
  updatedAt: string;
}>;

export type SharedRuntimeCheckpointCompactionReadResult =
  | Readonly<{
      status: "missing";
      readStamp: Readonly<{ viewDigest: string; readThroughSeq: string }>;
    }>
  | Readonly<{
      status: "found";
      metadata: SharedRuntimeCheckpointCompactionMetadata;
      generationProof: SharedRuntimeCheckpointGenerationProof;
      readStamp: Readonly<{ viewDigest: string; readThroughSeq: string }>;
      prefixStatus: "valid" | "source_changed" | "trigger_covered";
      summary: string | null;
      checkpoint: NonNullable<ContextSnapshot["checkpoint"]> | null;
    }>
  | Readonly<{ status: StoreFailure }>;

function parseInput<T>(
  untrustedInput: unknown,
  schema: z.ZodType<T>,
): T | null {
  try {
    const captured = structuredClone(untrustedInput);
    const parsed = schema.safeParse(captured);
    return parsed.success ? deepFreeze(parsed.data) : null;
  } catch {
    return null;
  }
}

function deepFreeze<T>(value: T): T {
  if (typeof value !== "object" || value === null || Object.isFrozen(value)) {
    return value;
  }
  Object.freeze(value);
  if (Array.isArray(value)) {
    for (const child of value) deepFreeze(child);
  } else {
    for (const child of Object.values(value as Record<string, unknown>)) {
      deepFreeze(child);
    }
  }
  return value;
}

function cloneAndFreeze<T>(value: T): T {
  return deepFreeze(structuredClone(value));
}

function parsePositiveBigint(value: string): bigint | null {
  if (!/^[1-9][0-9]*$/.test(value)) return null;
  const parsed = BigInt(value);
  return parsed <= 9_223_372_036_854_775_807n ? parsed : null;
}

function validDate(value: Date): boolean {
  return value instanceof Date && Number.isFinite(value.getTime());
}

function partitionWhere(partition: CheckpointPartition) {
  return and(
    eq(sharedRuntimeCheckpoints.fixtureNamespace, partition.fixtureNamespace),
    eq(sharedRuntimeCheckpoints.roomId, partition.roomId),
    eq(sharedRuntimeCheckpoints.epoch, partition.epoch),
    eq(sharedRuntimeCheckpoints.runtimeRevision, partition.runtimeRevision),
    eq(sharedRuntimeCheckpoints.policyRevision, partition.policyRevision),
  );
}

function activeSharedOperationGuard(
  partition: CheckpointPartition,
  principalId: string,
  workerId: string,
  turn: TurnIdentity,
  operation: SharedRuntimeCheckpointOperation,
) {
  return sql`exists (
    select 1
    from shared_runtime_operations as checkpoint_operation
    inner join shared_runtime_room_heads as checkpoint_head
      on checkpoint_head.fixture_namespace = checkpoint_operation.fixture_namespace
      and checkpoint_head.room_id = checkpoint_operation.room_id
    where checkpoint_operation.fixture_namespace = ${partition.fixtureNamespace}
      and checkpoint_operation.operation_id = ${turn.operationId}::uuid
      and checkpoint_operation.room_id = ${partition.roomId}::uuid
      and checkpoint_operation.case_id = ${partition.caseId}::uuid
      and checkpoint_operation.relationship_id = ${partition.relationshipId}::uuid
      and checkpoint_operation.actor_user_id = ${principalId}::uuid
      and checkpoint_operation.execution_kind::text = 'conversation_runtime'
      and checkpoint_operation.state = 'effect_pending'
      and checkpoint_operation.worker_id = ${workerId}
      and checkpoint_operation.fence = ${operation.fence?.toString() ?? null}::bigint
      and checkpoint_operation.epoch = ${turn.epoch}::bigint
      and checkpoint_operation.source_message_id = ${turn.trigger.source.sourceId}::uuid
      and checkpoint_operation.trigger_seq = ${turn.trigger.source.seq}::bigint
      and checkpoint_operation.read_through_seq = ${turn.readThroughSeq}::bigint
      and checkpoint_operation.membership_revision = ${turn.authority.membershipRevision}::bigint
      and checkpoint_operation.eligibility_revision = ${turn.authority.eligibilityRevision}::bigint
      and checkpoint_operation.runtime_revision = ${turn.runtimeRevision}
      and checkpoint_operation.policy_revision = ${turn.policyRevision}
      and checkpoint_operation.execution_authority_digest = ${operation.executionAuthorityDigest}
      and checkpoint_operation.lease_expires_at = ${operation.leaseExpiresAt}
      and checkpoint_operation.lease_expires_at > clock_timestamp()
      and checkpoint_operation.claimed_run_started_at = ${operation.claimedRunStartedAt}
      and checkpoint_head.case_id = checkpoint_operation.case_id
      and checkpoint_head.relationship_id = checkpoint_operation.relationship_id
      and checkpoint_head.continuity_epoch = checkpoint_operation.epoch
      and checkpoint_head.fence = checkpoint_operation.fence
  )`;
}

type CheckpointCasWrite = Readonly<{
  status: "updated" | "inserted" | "update_missed" | "insert_conflict";
}>;

async function writeGeneratedCheckpointUsing(
  transaction: SharedRuntimeCheckpointTransaction,
  input: Readonly<{
    partition: CheckpointPartition;
    principalId: string;
    workerId: string;
    turn: TurnIdentity;
    operation: SharedRuntimeCheckpointOperation;
    existing: CheckpointMetadata | null;
    id: string;
    revision: bigint;
    throughSeq: string;
    prefixDigest: string;
    sourceRefs: readonly SourceRef[];
    summary: string;
    lastCommitDigest: string;
    generationProof: SharedRuntimeCheckpointGenerationProof;
  }>,
): Promise<CheckpointCasWrite> {
  const active = activeSharedOperationGuard(
    input.partition,
    input.principalId,
    input.workerId,
    input.turn,
    input.operation,
  );
  if (input.existing !== null) {
    const [updated] = await transaction
      .update(sharedRuntimeCheckpoints)
      .set({
        revision: input.revision,
        throughSeq: BigInt(input.throughSeq),
        prefixDigest: input.prefixDigest,
        sourceRefs: input.sourceRefs,
        summary: input.summary,
        generationProof: input.generationProof,
        lastCommitDigest: input.lastCommitDigest,
        updatedAt: sql`clock_timestamp()`,
      })
      .where(
        and(
          partitionWhere(input.partition),
          eq(sharedRuntimeCheckpoints.id, input.existing.id),
          eq(sharedRuntimeCheckpoints.revision, input.existing.revision),
          active,
        ),
      )
      .returning({ id: sharedRuntimeCheckpoints.id });
    return { status: updated ? "updated" : "update_missed" };
  }

  const result = await transaction.execute<{ id: string }>(sql`
    insert into ${sharedRuntimeCheckpoints} (
      "id", "fixture_namespace", "room_id", "case_id", "relationship_id",
      "epoch", "runtime_revision", "policy_revision", "revision",
      "through_seq", "prefix_digest", "summary", "source_refs",
      "generation_proof", "last_commit_digest", "created_at", "updated_at"
    )
    select
      ${input.id}::uuid,
      ${input.partition.fixtureNamespace},
      ${input.partition.roomId}::uuid,
      ${input.partition.caseId}::uuid,
      ${input.partition.relationshipId}::uuid,
      ${input.partition.epoch},
      ${input.partition.runtimeRevision},
      ${input.partition.policyRevision},
      ${input.revision}::bigint,
      ${BigInt(input.throughSeq)}::bigint,
      ${input.prefixDigest},
      ${input.summary},
      ${JSON.stringify(input.sourceRefs)}::jsonb,
      ${JSON.stringify(input.generationProof)}::jsonb,
      ${input.lastCommitDigest},
      clock_timestamp(),
      clock_timestamp()
    where ${active}
    on conflict (
      "fixture_namespace", "room_id", "epoch", "runtime_revision", "policy_revision"
    ) do nothing
    returning "id"
  `);
  return {
    status: result.rows.length === 0 ? "insert_conflict" : "inserted",
  };
}

function partitionFromSource(
  fixtureNamespace: string,
  principalId: string,
  turn: TurnIdentity,
  mappingInput: SharedRuntimeSourceMappingInput,
): CheckpointPartition | null {
  const operation = mappingInput.authority.operation;
  if (
    turn.mode !== "shared" ||
    turn.actorId !== principalId ||
    operation.fixtureNamespace !== fixtureNamespace ||
    operation.operationId !== turn.operationId ||
    operation.actorUserId !== principalId ||
    operation.roomId !== turn.threadId ||
    operation.epoch !== BigInt(turn.epoch) ||
    operation.runtimeRevision !== turn.runtimeRevision ||
    operation.policyRevision !== turn.policyRevision ||
    operation.participantUserIds.length !== 2 ||
    !isDeepStrictEqual(
      [...operation.participantUserIds].sort(),
      [...turn.participants].sort(),
    )
  ) {
    return null;
  }
  return {
    fixtureNamespace,
    roomId: operation.roomId,
    caseId: operation.caseId,
    relationshipId: operation.relationshipId,
    epoch: operation.epoch,
    runtimeRevision: operation.runtimeRevision,
    policyRevision: operation.policyRevision,
  };
}

async function loadSourceStateUsing(
  transaction: SharedRuntimeCheckpointTransaction,
  fixtureNamespace: string,
  principalId: string,
  turn: TurnIdentity,
): Promise<SourceState> {
  const loaded = await loadSharedRuntimeSourceViewUsing(transaction, {
    fixtureNamespace,
    principalId,
    turn,
  });
  if (loaded.status === "denied") return { status: "denied" };
  if (loaded.status === "changed") return { status: "authority_changed" };
  if (loaded.status === "unavailable") {
    if (loaded.reason === "invalid_input") return { status: "invalid_input" };
    if (loaded.reason === "authority_changed") {
      return { status: "authority_changed" };
    }
    return { status: "unavailable" };
  }
  const partition = partitionFromSource(
    fixtureNamespace,
    principalId,
    turn,
    loaded.mappingInput,
  );
  if (partition === null) return { status: "authority_changed" };
  const assessment = assessCanonicalSourceView(
    { principalId, turn },
    loaded.view,
  );
  if (assessment.status === "denied") return { status: "denied" };
  if (assessment.status === "unavailable") {
    return assessment.reason === "authority_changed"
      ? { status: "authority_changed" }
      : { status: "unavailable" };
  }
  return {
    status: "available",
    mappingInput: loaded.mappingInput,
    view: loaded.view,
    partition,
    readStamp: {
      viewDigest: assessment.viewDigest,
      readThroughSeq: turn.readThroughSeq,
    },
  };
}

async function readMetadataUsing(
  transaction: SharedRuntimeCheckpointTransaction,
  partition: CheckpointPartition,
): Promise<MetadataRead> {
  const [row] = await transaction
    .select({
      id: sharedRuntimeCheckpoints.id,
      fixtureNamespace: sharedRuntimeCheckpoints.fixtureNamespace,
      roomId: sharedRuntimeCheckpoints.roomId,
      caseId: sharedRuntimeCheckpoints.caseId,
      relationshipId: sharedRuntimeCheckpoints.relationshipId,
      epoch: sharedRuntimeCheckpoints.epoch,
      runtimeRevision: sharedRuntimeCheckpoints.runtimeRevision,
      policyRevision: sharedRuntimeCheckpoints.policyRevision,
      revision: sharedRuntimeCheckpoints.revision,
      throughSeq: sharedRuntimeCheckpoints.throughSeq,
      prefixDigest: sharedRuntimeCheckpoints.prefixDigest,
      sourceRefs: sharedRuntimeCheckpoints.sourceRefs,
      generationProof: sharedRuntimeCheckpoints.generationProof,
      lastCommitDigest: sharedRuntimeCheckpoints.lastCommitDigest,
      createdAt: sharedRuntimeCheckpoints.createdAt,
      updatedAt: sharedRuntimeCheckpoints.updatedAt,
    })
    .from(sharedRuntimeCheckpoints)
    .where(partitionWhere(partition))
    .for("update")
    .limit(1);
  if (!row) return { status: "missing" };
  const refs = z.array(sourceRefSchema).min(1).safeParse(row.sourceRefs);
  if (
    !uuidSchema.safeParse(row.id).success ||
    row.fixtureNamespace !== partition.fixtureNamespace ||
    row.roomId !== partition.roomId ||
    row.caseId !== partition.caseId ||
    row.relationshipId !== partition.relationshipId ||
    row.epoch !== partition.epoch ||
    row.runtimeRevision !== partition.runtimeRevision ||
    row.policyRevision !== partition.policyRevision ||
    row.revision < 1n ||
    row.throughSeq < 1n ||
    !digestSchema.safeParse(row.prefixDigest).success ||
    !digestSchema.safeParse(row.lastCommitDigest).success ||
    !validDate(row.createdAt) ||
    !validDate(row.updatedAt) ||
    !refs.success
  ) {
    return { status: "unavailable" };
  }
  const sourceIds = new Set<string>();
  const sequences = new Set<string>();
  let previousSequence = 0n;
  for (const ref of refs.data) {
    const sequence = parsePositiveBigint(ref.seq);
    if (
      ref.threadId !== partition.roomId ||
      sequence === null ||
      sequence > row.throughSeq ||
      sequence <= previousSequence ||
      sourceIds.has(ref.sourceId) ||
      sequences.has(ref.seq) ||
      ref.author.kind === "tool"
    ) {
      return { status: "unavailable" };
    }
    previousSequence = sequence;
    sourceIds.add(ref.sourceId);
    sequences.add(ref.seq);
  }
  return {
    status: "available",
    metadata: {
      ...row,
      sourceRefs: refs.data,
    },
  };
}

function storedGenerationProof(
  metadata: CheckpointMetadata,
  partition: CheckpointPartition,
  participants: readonly string[],
): StoredProof {
  const parsed = sharedRuntimeCheckpointGenerationProofSchema.safeParse(
    metadata.generationProof,
  );
  if (!parsed.success || !participants.includes(parsed.data.actorId)) {
    return { status: "invalid" };
  }
  const { bindingDigest, ...proofBody } = parsed.data;
  const binding: SharedRuntimeCheckpointGenerationBinding = {
    fixtureNamespace: partition.fixtureNamespace,
    roomId: partition.roomId,
    caseId: partition.caseId,
    relationshipId: partition.relationshipId,
    epoch: partition.epoch.toString(),
    runtimeRevision: partition.runtimeRevision,
    policyRevision: partition.policyRevision,
    checkpointId: metadata.id,
    revision: metadata.revision.toString(),
    throughSeq: metadata.throughSeq.toString(),
    prefixDigest: metadata.prefixDigest,
  };
  if (
    bindingDigest !==
    sharedRuntimeCheckpointGenerationBindingDigest(proofBody, binding)
  ) {
    return { status: "invalid" };
  }
  return { status: "valid", proof: parsed.data };
}

function compareStoredPrefix(
  mappingInput: SharedRuntimeSourceMappingInput,
  principalId: string,
  metadata: CheckpointMetadata,
): PrefixComparison {
  const result = proveSharedRuntimeCheckpointPrefix({
    mappingInput,
    principalId,
    throughSeq: metadata.throughSeq.toString(),
  });
  if (result.status === "denied") return { status: "denied" };
  if (result.status === "unavailable") {
    if (result.reason === "authority_changed") {
      return { status: "authority_changed" };
    }
    if (result.reason === "invalid_prefix") {
      return { status: "source_changed" };
    }
    return { status: "unavailable" };
  }
  return result.prefixDigest === metadata.prefixDigest &&
    isDeepStrictEqual(result.sourceRefs, metadata.sourceRefs)
    ? { status: "valid" }
    : { status: "source_changed" };
}

async function readSummaryUsing(
  transaction: SharedRuntimeCheckpointTransaction,
  partition: CheckpointPartition,
  metadata: CheckpointMetadata,
  principalId: string,
  turn: TurnIdentity,
): Promise<string | null> {
  const [row] = await transaction
    .select({ summary: sharedRuntimeCheckpoints.summary })
    .from(sharedRuntimeCheckpoints)
    .where(
      and(
        eq(sharedRuntimeCheckpoints.id, metadata.id),
        eq(sharedRuntimeCheckpoints.revision, metadata.revision),
        partitionWhere(partition),
        sql`exists (
          select 1
          from ${sharedRuntimeOperations} as checkpoint_operation
          inner join ${sharedRuntimeRoomHeads} as checkpoint_head
            on checkpoint_head.fixture_namespace = checkpoint_operation.fixture_namespace
            and checkpoint_head.room_id = checkpoint_operation.room_id
          where checkpoint_operation.fixture_namespace = ${partition.fixtureNamespace}
            and checkpoint_operation.room_id = ${turn.threadId}::uuid
            and checkpoint_operation.operation_id = ${turn.operationId}::uuid
            and checkpoint_operation.actor_user_id = ${principalId}::uuid
            and checkpoint_operation.state in ('preparing', 'effect_pending')
            and checkpoint_operation.fence = ${BigInt(turn.authority.fence)}::bigint
            and checkpoint_operation.epoch = ${BigInt(turn.epoch)}::bigint
            and checkpoint_operation.runtime_revision = ${turn.runtimeRevision}
            and checkpoint_operation.policy_revision = ${turn.policyRevision}
            and checkpoint_operation.read_through_seq = ${BigInt(turn.readThroughSeq)}::bigint
            and checkpoint_operation.lease_expires_at > clock_timestamp()
            and checkpoint_head.case_id = ${partition.caseId}::uuid
            and checkpoint_head.relationship_id = ${partition.relationshipId}::uuid
            and checkpoint_head.continuity_epoch = checkpoint_operation.epoch
            and checkpoint_head.fence = checkpoint_operation.fence
        )`,
      ),
    )
    .limit(1);
  if (
    !row ||
    typeof row.summary !== "string" ||
    row.summary.trim().length === 0
  ) {
    return null;
  }
  return row.summary;
}

async function readCheckpointForCompactionUsing(
  transaction: SharedRuntimeCheckpointTransaction,
  input: z.infer<typeof compactionReadInputSchema>,
  source: Extract<SourceState, { status: "available" }>,
): Promise<SharedRuntimeCheckpointCompactionReadResult> {
  const metadataRead = await readMetadataUsing(transaction, source.partition);
  if (metadataRead.status === "unavailable") return { status: "unavailable" };
  if (metadataRead.status === "missing") {
    return { status: "missing", readStamp: source.readStamp };
  }

  const metadata = metadataRead.metadata;
  const stored = storedGenerationProof(
    metadata,
    source.partition,
    input.turn.participants,
  );
  if (stored.status !== "valid") return { status: "unavailable" };

  let prefixStatus: "valid" | "source_changed" | "trigger_covered";
  if (metadata.throughSeq >= BigInt(input.turn.trigger.source.seq)) {
    prefixStatus = "trigger_covered";
  } else {
    const prefix = compareStoredPrefix(
      source.mappingInput,
      input.principalId,
      metadata,
    );
    if (prefix.status === "denied") return { status: "denied" };
    if (prefix.status === "authority_changed") {
      return { status: "authority_changed" };
    }
    if (prefix.status === "unavailable") return { status: "unavailable" };
    prefixStatus = prefix.status;
  }

  let summary: string | null = null;
  let checkpoint: NonNullable<ContextSnapshot["checkpoint"]> | null = null;
  if (input.includeSummary && prefixStatus === "valid") {
    summary = await readSummaryUsing(
      transaction,
      source.partition,
      metadata,
      input.principalId,
      input.turn,
    );
    if (
      summary === null ||
      sharedRuntimeCheckpointSummaryDigest(summary) !==
        stored.proof.summaryDigest
    ) {
      return { status: "unavailable" };
    }
    checkpoint = checkpointFromMetadata(metadata, summary);
  }

  return {
    status: "found",
    metadata: {
      id: metadata.id,
      fixtureNamespace: metadata.fixtureNamespace,
      roomId: metadata.roomId,
      caseId: metadata.caseId,
      relationshipId: metadata.relationshipId,
      epoch: metadata.epoch.toString(),
      runtimeRevision: metadata.runtimeRevision,
      policyRevision: metadata.policyRevision,
      revision: metadata.revision.toString(),
      throughSeq: metadata.throughSeq.toString(),
      prefixDigest: metadata.prefixDigest,
      sourceRefs: metadata.sourceRefs.map((ref) => structuredClone(ref)),
      lastCommitDigest: metadata.lastCommitDigest,
      createdAt: metadata.createdAt.toISOString(),
      updatedAt: metadata.updatedAt.toISOString(),
    },
    generationProof: stored.proof,
    readStamp: source.readStamp,
    prefixStatus,
    summary,
    checkpoint,
  };
}

export async function readSharedRuntimeCheckpointForCompactionUsing(
  transaction: SharedRuntimeCheckpointTransaction,
  untrustedInput: unknown,
): Promise<SharedRuntimeCheckpointCompactionReadResult> {
  const input = parseInput(untrustedInput, compactionReadInputSchema);
  if (!input) return { status: "invalid_input" };
  if (
    input.turn.mode !== "shared" ||
    input.principalId !== input.turn.actorId
  ) {
    return { status: "denied" };
  }
  try {
    const source = await loadSourceStateUsing(
      transaction,
      input.fixtureNamespace,
      input.principalId,
      input.turn,
    );
    if (source.status !== "available") return source;
    return cloneAndFreeze(
      await readCheckpointForCompactionUsing(transaction, input, source),
    );
  } catch {
    return { status: "unavailable" };
  }
}

function checkpointFromMetadata(
  metadata: CheckpointMetadata,
  summary: string,
): NonNullable<ContextSnapshot["checkpoint"]> {
  return {
    id: metadata.id,
    revision: metadata.revision.toString(),
    throughSeq: metadata.throughSeq.toString(),
    summary,
    sourceRefs: metadata.sourceRefs.map((ref) => structuredClone(ref)),
    quality: "complete",
    gaps: [],
  };
}

function makeGenerationProof(
  body: Omit<SharedRuntimeCheckpointGenerationProof, "bindingDigest">,
  partition: CheckpointPartition,
  checkpoint: Readonly<{
    id: string;
    revision: string;
    throughSeq: string;
    prefixDigest: string;
  }>,
): SharedRuntimeCheckpointGenerationProof {
  const binding: SharedRuntimeCheckpointGenerationBinding = {
    fixtureNamespace: partition.fixtureNamespace,
    roomId: partition.roomId,
    caseId: partition.caseId,
    relationshipId: partition.relationshipId,
    epoch: partition.epoch.toString(),
    runtimeRevision: partition.runtimeRevision,
    policyRevision: partition.policyRevision,
    checkpointId: checkpoint.id,
    revision: checkpoint.revision,
    throughSeq: checkpoint.throughSeq,
    prefixDigest: checkpoint.prefixDigest,
  };
  return sharedRuntimeCheckpointGenerationProofSchema.parse({
    ...body,
    bindingDigest: sharedRuntimeCheckpointGenerationBindingDigest(
      body,
      binding,
    ),
  });
}

async function validatesSummaryContinuationPredecessorUsing(
  transaction: SharedRuntimeCheckpointTransaction,
  fixtureNamespace: string,
  source: ConversationRuntimeCompactionSource,
  firstNode: FoundGeneratedPhases["value"]["nodes"][number],
  proof: SharedRuntimeCheckpointGenerationProof,
): Promise<"valid" | "stale" | "unavailable"> {
  const phase = proof.phases.at(-1);
  const predecessorNodeId = firstNode.predecessorNodeId;
  if (
    firstNode.allowedPredecessorOutcome !== "ecr_summary" ||
    predecessorNodeId === null ||
    source.previousCheckpoint === null ||
    proof.operationId !== source.turn.operationId ||
    proof.sourceSnapshotId === source.sourceSnapshotId ||
    phase === undefined ||
    phase.nodeId !== predecessorNodeId
  ) {
    return "stale";
  }
  const predecessor = await readConversationRuntimeAttemptUsing(transaction, {
    fixtureNamespace,
    operationId: source.turn.operationId,
    nodeId: predecessorNodeId,
  });
  if (
    predecessor.status === "unavailable" ||
    predecessor.status === "invalid_input"
  ) {
    return "unavailable";
  }
  if (predecessor.status !== "found") return "stale";
  const terminal = predecessor.receipt.firstTerminal;
  return predecessor.receipt.attemptId === phase.attemptId &&
    predecessor.receipt.eventDigest === phase.admissionEventDigest &&
    terminal !== null &&
    terminal.eventDigest === phase.resultEventDigest &&
    terminal.payload.resultDigest === phase.resultDigest
    ? "valid"
    : "stale";
}

function sameCheckpointSource(
  metadata: CheckpointMetadata,
  previous: NonNullable<
    ConversationRuntimeCompactionSource["previousCheckpoint"]
  >,
  proof: SharedRuntimeCheckpointGenerationProof,
): boolean {
  return (
    metadata.id === previous.id &&
    metadata.revision.toString() === previous.revision &&
    proof.summaryDigest === previous.summaryDigest
  );
}

function operationMatchesCompactionInput(
  operation: SharedRuntimeCheckpointOperation,
  partition: CheckpointPartition,
  principalId: string,
  workerId: string,
  source: ConversationRuntimeCompactionSource,
): boolean {
  const turn = source.turn;
  return (
    operation.state === "effect_pending" &&
    operation.fixtureNamespace === partition.fixtureNamespace &&
    operation.roomId === partition.roomId &&
    operation.caseId === partition.caseId &&
    operation.relationshipId === partition.relationshipId &&
    operation.operationId === turn.operationId &&
    operation.actorUserId === principalId &&
    operation.workerId === workerId &&
    operation.fence?.toString() === turn.authority.fence &&
    operation.epoch.toString() === turn.epoch &&
    operation.sourceMessageId === turn.trigger.source.sourceId &&
    operation.triggerSeq.toString() === turn.trigger.source.seq &&
    operation.readThroughSeq?.toString() === turn.readThroughSeq &&
    operation.membershipRevision?.toString() ===
      turn.authority.membershipRevision &&
    operation.eligibilityRevision?.toString() ===
      turn.authority.eligibilityRevision &&
    operation.runtimeRevision === turn.runtimeRevision &&
    operation.policyRevision === turn.policyRevision &&
    operation.leaseExpiresAt instanceof Date &&
    operation.claimedRunStartedAt instanceof Date &&
    operation.executionAuthorityDigest !== null
  );
}

async function commitGeneratedUsing(
  transaction: SharedRuntimeCheckpointTransaction,
  fixtureNamespace: string,
  input: GeneratedCommitInput,
): Promise<ConversationRuntimeCheckpointCommitGeneratedResult> {
  const { source, candidate, phases } = input;
  const turn = source.turn;
  const native = await readConversationRuntimeGeneratedPhasesUsing(
    transaction,
    {
      fixtureNamespace,
      workerId: input.workerId,
      source,
      phases,
      authorityDigestForPhase: sharedRuntimeCompactionAuthorityDigest,
    },
  );
  if (native.status !== "found") {
    return { status: native.status === "denied" ? "denied" : "unavailable" };
  }

  const loaded = await loadSourceStateUsing(
    transaction,
    fixtureNamespace,
    input.principalId,
    turn,
  );
  if (loaded.status !== "available") return loaded;
  const assessment = assessCanonicalSourceView(
    { principalId: input.principalId, turn },
    loaded.view,
  );
  if (assessment.status === "denied") return { status: "denied" };
  if (assessment.status !== "ready") {
    return assessment.reason === "authority_changed"
      ? { status: "authority_changed" }
      : { status: "unavailable" };
  }
  const participants = [...turn.participants].sort();
  if (
    turn.mode !== "shared" ||
    turn.actorId !== input.principalId ||
    loaded.partition.fixtureNamespace !== fixtureNamespace ||
    loaded.partition.roomId !== turn.threadId ||
    loaded.partition.epoch !== BigInt(turn.epoch) ||
    loaded.partition.runtimeRevision !== turn.runtimeRevision ||
    loaded.partition.policyRevision !== turn.policyRevision ||
    source.scope.result !== "allowed" ||
    source.scope.reason !== undefined ||
    source.scope.purpose !== "conversation" ||
    source.scope.threadId !== turn.threadId ||
    source.scope.epoch !== turn.epoch ||
    source.scope.relationshipId !== loaded.partition.relationshipId ||
    !isDeepStrictEqual([...source.scope.audience].sort(), participants) ||
    source.scope.authorityRevisions.membership !==
      turn.authority.membershipRevision ||
    source.scope.authorityRevisions.eligibility !==
      turn.authority.eligibilityRevision ||
    source.scope.authorityRevisions.profilePolicies.length !== 0 ||
    source.scope.profileProjections.length !== 0 ||
    (source.scope.memoryProjections !== undefined &&
      source.scope.memoryProjections.length !== 0) ||
    source.scope.scopeDigest !== assessment.viewDigest ||
    source.readStamp.viewDigest !== assessment.viewDigest ||
    source.readStamp.readThroughSeq !== turn.readThroughSeq ||
    loaded.readStamp.viewDigest !== source.readStamp.viewDigest ||
    loaded.readStamp.readThroughSeq !== source.readStamp.readThroughSeq ||
    !isDeepStrictEqual(assessment.eligibleRefs, source.scope.dependencyRefs)
  ) {
    return { status: "denied" };
  }

  const prefix = proveSharedRuntimeCheckpointPrefix({
    mappingInput: loaded.mappingInput,
    principalId: input.principalId,
    throughSeq: source.proposal.throughSeq,
  });
  if (prefix.status !== "proven") {
    const failure = mapProofFailure(prefix);
    return { status: failure === "invalid_prefix" ? "stale" : failure };
  }
  if (
    prefix.throughSeq !== source.proposal.throughSeq ||
    prefix.prefixDigest !== source.proposal.prefixDigest ||
    !isDeepStrictEqual(prefix.sourceRefs, source.proposal.sourceRefs)
  ) {
    return { status: "stale" };
  }

  const capturedOperation = loaded.mappingInput.authority.operation;
  if (
    !operationMatchesCompactionInput(
      capturedOperation,
      loaded.partition,
      input.principalId,
      input.workerId,
      source,
    )
  ) {
    return { status: "authority_changed" };
  }
  const [operation] = await transaction
    .select()
    .from(sharedRuntimeOperations)
    .where(
      and(
        eq(sharedRuntimeOperations.fixtureNamespace, fixtureNamespace),
        eq(sharedRuntimeOperations.operationId, turn.operationId),
        eq(sharedRuntimeOperations.roomId, turn.threadId),
        eq(sharedRuntimeOperations.actorUserId, input.principalId),
      ),
    )
    .for("update")
    .limit(1);
  if (
    !operation ||
    operation.state !== "effect_pending" ||
    operation.executionKind !== "conversation_runtime" ||
    operation.workerId !== input.workerId ||
    operation.fence?.toString() !== turn.authority.fence ||
    operation.epoch.toString() !== turn.epoch ||
    operation.sourceMessageId !== turn.trigger.source.sourceId ||
    operation.triggerSeq.toString() !== turn.trigger.source.seq ||
    operation.readThroughSeq?.toString() !== turn.readThroughSeq ||
    operation.membershipRevision?.toString() !==
      turn.authority.membershipRevision ||
    operation.eligibilityRevision?.toString() !==
      turn.authority.eligibilityRevision ||
    operation.runtimeRevision !== turn.runtimeRevision ||
    operation.policyRevision !== turn.policyRevision ||
    operation.executionAuthorityDigest !==
      capturedOperation.executionAuthorityDigest ||
    operation.leaseExpiresAt?.getTime() !==
      capturedOperation.leaseExpiresAt?.getTime() ||
    operation.claimedRunStartedAt?.getTime() !==
      capturedOperation.claimedRunStartedAt?.getTime()
  ) {
    return { status: "authority_changed" };
  }

  const active = await transaction.execute<{ active: boolean }>(sql`
    select ${activeSharedOperationGuard(
      loaded.partition,
      input.principalId,
      input.workerId,
      turn,
      capturedOperation,
    )} as active
  `);
  if (active.rows[0]?.active !== true) return { status: "authority_changed" };

  const metadataRead = await readMetadataUsing(transaction, loaded.partition);
  if (metadataRead.status === "unavailable") return { status: "unavailable" };
  const existing =
    metadataRead.status === "available" ? metadataRead.metadata : null;
  let existingProof: StoredProof | null = null;
  let existingPrefix: PrefixComparison["status"] | "trigger_covered" | null =
    null;
  if (existing) {
    existingProof = storedGenerationProof(
      existing,
      loaded.partition,
      turn.participants,
    );
    if (existingProof.status !== "valid") return { status: "unavailable" };
    if (existing.throughSeq >= BigInt(turn.trigger.source.seq)) {
      existingPrefix = "trigger_covered";
    } else {
      const prefixComparison = compareStoredPrefix(
        loaded.mappingInput,
        input.principalId,
        existing,
      );
      if (prefixComparison.status === "denied") return { status: "denied" };
      if (prefixComparison.status === "authority_changed") {
        return { status: "authority_changed" };
      }
      if (prefixComparison.status === "unavailable") {
        return { status: "unavailable" };
      }
      existingPrefix = prefixComparison.status;
    }
  }

  if (
    existing &&
    existingProof?.status === "valid" &&
    existing.throughSeq === BigInt(source.proposal.throughSeq) &&
    existing.prefixDigest === source.proposal.prefixDigest &&
    isDeepStrictEqual(existing.sourceRefs, source.proposal.sourceRefs)
  ) {
    const replayProof = makeGenerationProof(
      {
        schemaVersion: "ecr_shared_checkpoint_generation/1",
        operationId: turn.operationId,
        actorId: input.principalId,
        sourceSnapshotId: source.sourceSnapshotId,
        promptFormatRevision: source.promptFormatRevision,
        sourceViewDigest: source.readStamp.viewDigest,
        previousCheckpoint: source.previousCheckpoint,
        phases: [...native.value.proofs],
        summaryDigest: sharedRuntimeCheckpointSummaryDigest(candidate.summary),
      },
      loaded.partition,
      {
        id: existing.id,
        revision: existing.revision.toString(),
        throughSeq: existing.throughSeq.toString(),
        prefixDigest: existing.prefixDigest,
      },
    );
    const lastCommitDigest = sharedRuntimeCheckpointGeneratedCommitDigest({
      source,
      candidate,
      phaseProofs: native.value.proofs,
    });
    if (
      isDeepStrictEqual(existingProof.proof, replayProof) &&
      existing.lastCommitDigest === lastCommitDigest
    ) {
      const summary = await readSummaryUsing(
        transaction,
        loaded.partition,
        existing,
        input.principalId,
        turn,
      );
      if (
        summary === null ||
        summary !== candidate.summary ||
        sharedRuntimeCheckpointSummaryDigest(summary) !==
          existingProof.proof.summaryDigest
      ) {
        return { status: "unavailable" };
      }
      return {
        status: "noop",
        checkpoint: checkpointFromMetadata(existing, summary),
      };
    }
  }

  // Exact replays must be checked against the committed result before asking
  // the current row to still equal its previous checkpoint. A later pass
  // replaces that row with the newly committed revision, while the original
  // replay input correctly continues to reference the prior revision.
  if (existing === null && source.previousCheckpoint !== null) {
    return { status: "stale" };
  }

  let previousSummary: string | null = null;
  if (source.previousCheckpoint !== null) {
    if (
      existing === null ||
      existingProof?.status !== "valid" ||
      existingPrefix !== "valid" ||
      !sameCheckpointSource(
        existing,
        source.previousCheckpoint,
        existingProof.proof,
      ) ||
      existing.throughSeq > BigInt(source.proposal.throughSeq) ||
      input.previousSummary === null
    ) {
      return { status: "stale" };
    }
    previousSummary = await readSummaryUsing(
      transaction,
      loaded.partition,
      existing,
      input.principalId,
      turn,
    );
    if (
      previousSummary === null ||
      previousSummary !== input.previousSummary ||
      sharedRuntimeCheckpointSummaryDigest(previousSummary) !==
        source.previousCheckpoint.summaryDigest
    ) {
      return { status: "stale" };
    }
  } else if (input.previousSummary !== null) {
    return { status: "denied" };
  }

  const firstNode = native.value.nodes[0];
  if (!firstNode) return { status: "denied" };
  if (firstNode.ordinal === 1) {
    if (
      firstNode.nodeId !== native.value.registration.firstNode.nodeId ||
      firstNode.predecessorNodeId !== null ||
      firstNode.allowedPredecessorOutcome !== null
    ) {
      return { status: "denied" };
    }
  } else if (firstNode.allowedPredecessorOutcome === "ecr_summary") {
    if (existing === null || existingProof?.status !== "valid") {
      return { status: "stale" };
    }
    const predecessorStatus =
      await validatesSummaryContinuationPredecessorUsing(
        transaction,
        fixtureNamespace,
        source,
        firstNode,
        existingProof.proof,
      );
    if (predecessorStatus === "unavailable") {
      return { status: "unavailable" };
    }
    if (predecessorStatus !== "valid") return { status: "stale" };
  } else if (firstNode.allowedPredecessorOutcome !== "ecr_tool_continuation") {
    return { status: "denied" };
  }

  if (
    existing &&
    source.previousCheckpoint === null &&
    existingPrefix === "valid"
  ) {
    return { status: "denied" };
  }

  if (
    (existing === null && source.proposal.expectedRevision !== null) ||
    (existing !== null &&
      source.proposal.expectedRevision !== existing.revision.toString())
  ) {
    return { status: "stale" };
  }

  const body: Omit<SharedRuntimeCheckpointGenerationProof, "bindingDigest"> = {
    schemaVersion: "ecr_shared_checkpoint_generation/1",
    operationId: turn.operationId,
    actorId: input.principalId,
    sourceSnapshotId: source.sourceSnapshotId,
    promptFormatRevision: source.promptFormatRevision,
    sourceViewDigest: source.readStamp.viewDigest,
    previousCheckpoint: source.previousCheckpoint,
    phases: [...native.value.proofs],
    summaryDigest: sharedRuntimeCheckpointSummaryDigest(candidate.summary),
  };
  const lastCommitDigest = sharedRuntimeCheckpointGeneratedCommitDigest({
    source,
    candidate,
    phaseProofs: native.value.proofs,
  });
  const nextId = existing?.id ?? randomUUID();
  const nextRevision = existing === null ? 1n : existing.revision + 1n;
  const generationProof = makeGenerationProof(body, loaded.partition, {
    id: nextId,
    revision: nextRevision.toString(),
    throughSeq: source.proposal.throughSeq,
    prefixDigest: source.proposal.prefixDigest,
  });
  const write = await writeGeneratedCheckpointUsing(transaction, {
    partition: loaded.partition,
    principalId: input.principalId,
    workerId: input.workerId,
    turn,
    operation: capturedOperation,
    existing,
    id: nextId,
    revision: nextRevision,
    throughSeq: source.proposal.throughSeq,
    prefixDigest: source.proposal.prefixDigest,
    sourceRefs: source.proposal.sourceRefs,
    summary: candidate.summary,
    lastCommitDigest,
    generationProof,
  });
  if (write.status === "update_missed" || write.status === "insert_conflict") {
    const stillActive = await transaction.execute<{ active: boolean }>(sql`
      select ${activeSharedOperationGuard(
        loaded.partition,
        input.principalId,
        input.workerId,
        turn,
        capturedOperation,
      )} as active
    `);
    if (stillActive.rows[0]?.active !== true) {
      return { status: "authority_changed" };
    }
    return { status: "stale" };
  }

  const savedRead = await readMetadataUsing(transaction, loaded.partition);
  if (savedRead.status !== "available") {
    throw new Error("Shared checkpoint metadata failed post-write readback.");
  }
  const saved = savedRead.metadata;
  const savedProof = storedGenerationProof(
    saved,
    loaded.partition,
    turn.participants,
  );
  const savedSummary = await readSummaryUsing(
    transaction,
    loaded.partition,
    saved,
    input.principalId,
    turn,
  );
  if (
    saved.id !== nextId ||
    saved.revision !== nextRevision ||
    saved.throughSeq !== BigInt(source.proposal.throughSeq) ||
    saved.prefixDigest !== source.proposal.prefixDigest ||
    saved.lastCommitDigest !== lastCommitDigest ||
    !isDeepStrictEqual(saved.sourceRefs, source.proposal.sourceRefs) ||
    savedProof.status !== "valid" ||
    !isDeepStrictEqual(savedProof.proof, generationProof) ||
    savedSummary !== candidate.summary ||
    sharedRuntimeCheckpointSummaryDigest(savedSummary) !==
      generationProof.summaryDigest
  ) {
    throw new Error("Shared checkpoint failed post-write proof verification.");
  }
  return {
    status: "committed",
    checkpoint: checkpointFromMetadata(saved, candidate.summary),
  };
}

function mapProofFailure(
  result: Exclude<SharedRuntimeCheckpointPrefixResult, { status: "proven" }>,
): StoreFailure | "invalid_prefix" {
  if (result.status === "denied") return "denied";
  if (result.reason === "invalid_prefix") return "invalid_prefix";
  if (result.reason === "authority_changed") return "authority_changed";
  if (result.reason === "invalid_input") return "invalid_input";
  return "unavailable";
}

export function createSharedRuntimeCheckpointStore(
  options: Readonly<{
    database: EmorapyDatabase;
    fixtureNamespace: string;
  }>,
) {
  const database = options.database;
  const fixtureNamespace = options.fixtureNamespace;
  const validOptions =
    typeof fixtureNamespace === "string" && fixtureNamespace.trim().length > 0;

  return Object.freeze({
    async prepareGenerated(
      untrustedInput: unknown,
    ): Promise<SharedRuntimeCheckpointPrepareGeneratedResult> {
      if (!validOptions) return { status: "invalid_input" };
      const input = parseInput(untrustedInput, prepareInputSchema);
      if (!input) return { status: "invalid_input" };
      if (
        input.turn.mode !== "shared" ||
        input.principalId !== input.turn.actorId
      ) {
        return { status: "denied" };
      }
      try {
        const result = await database.transaction(
          async (
            transaction,
          ): Promise<SharedRuntimeCheckpointPrepareGeneratedResult> => {
            const source = await loadSourceStateUsing(
              transaction,
              fixtureNamespace,
              input.principalId,
              input.turn,
            );
            if (source.status !== "available") return source;
            const proof = proveSharedRuntimeCheckpointPrefix({
              mappingInput: source.mappingInput,
              principalId: input.principalId,
              throughSeq: input.throughSeq,
            });
            if (proof.status !== "proven") {
              return { status: mapProofFailure(proof) };
            }

            const checkpointRead = await readCheckpointForCompactionUsing(
              transaction,
              {
                fixtureNamespace,
                principalId: input.principalId,
                turn: input.turn,
                includeSummary: false,
              },
              source,
            );
            if (
              checkpointRead.status !== "missing" &&
              checkpointRead.status !== "found"
            ) {
              return { status: checkpointRead.status };
            }
            let expectedRevision: string | null = null;
            if (checkpointRead.status === "found") {
              if (
                checkpointRead.prefixStatus === "valid" &&
                BigInt(input.throughSeq) > 0n &&
                BigInt(input.throughSeq) <
                  BigInt(checkpointRead.metadata.throughSeq)
              ) {
                return { status: "invalid_prefix" };
              }
              expectedRevision = checkpointRead.metadata.revision;
            }

            const proposal = sharedRuntimeCheckpointProposalSchema.safeParse({
              turn: input.turn,
              throughSeq: proof.throughSeq,
              sourceRefs: proof.sourceRefs,
              prefixDigest: proof.prefixDigest,
              expectedRevision,
            });
            if (!proposal.success) return { status: "invalid_input" };
            return { status: "prepared", proposal: proposal.data };
          },
        );
        return cloneAndFreeze(result);
      } catch {
        return { status: "unavailable" };
      }
    },

    async loadGenerated(
      untrustedInput: unknown,
    ): Promise<SharedRuntimeCheckpointLoadGeneratedResult> {
      if (!validOptions) return { status: "invalid_input" };
      const input = parseInput(untrustedInput, loadInputSchema);
      if (!input) return { status: "invalid_input" };
      if (
        input.turn.mode !== "shared" ||
        input.principalId !== input.turn.actorId
      ) {
        return { status: "denied" };
      }
      try {
        const result = await database.transaction(
          async (
            transaction,
          ): Promise<SharedRuntimeCheckpointLoadGeneratedResult> => {
            const source = await loadSourceStateUsing(
              transaction,
              fixtureNamespace,
              input.principalId,
              input.turn,
            );
            if (source.status !== "available") return source;
            const checkpointRead = await readCheckpointForCompactionUsing(
              transaction,
              {
                fixtureNamespace,
                principalId: input.principalId,
                turn: input.turn,
                includeSummary: true,
              },
              source,
            );
            if (checkpointRead.status === "missing") {
              return {
                status: "missing",
                expectedRevision: null,
                readStamp: source.readStamp,
              };
            }
            if (checkpointRead.status !== "found") {
              return { status: checkpointRead.status };
            }
            const revision = checkpointRead.metadata.revision;
            if (checkpointRead.prefixStatus === "trigger_covered") {
              return {
                status: "rebuild_required",
                expectedRevision: revision,
                reason: "trigger_covered",
                readStamp: source.readStamp,
              };
            }
            if (checkpointRead.prefixStatus === "source_changed") {
              return {
                status: "rebuild_required",
                expectedRevision: revision,
                reason: "source_changed",
                readStamp: source.readStamp,
              };
            }
            if (
              checkpointRead.checkpoint === null ||
              checkpointRead.summary === null
            ) {
              return { status: "unavailable" };
            }
            return {
              status: "found",
              checkpoint: checkpointRead.checkpoint,
              generationProof: checkpointRead.generationProof,
              readStamp: source.readStamp,
            };
          },
        );
        return cloneAndFreeze(result);
      } catch {
        return { status: "unavailable" };
      }
    },

    async commitGenerated(
      untrustedInput: unknown,
    ): Promise<ConversationRuntimeCheckpointCommitGeneratedResult> {
      if (!validOptions) return { status: "invalid_input" };
      const input = parseInput(untrustedInput, generatedCommitInputSchema);
      if (!input) return { status: "invalid_input" };
      if (
        input.source.turn.mode !== "shared" ||
        input.principalId !== input.source.turn.actorId ||
        input.workerId.trim().length === 0 ||
        input.phases.length !== input.source.plannedPhases.length ||
        input.phases.some(
          (entry, index) =>
            entry.phase !== input.source.plannedPhases[index] ||
            entry.outcome.kind !== "summary" ||
            entry.outcome.text.trim().length === 0,
        )
      ) {
        return { status: "denied" };
      }
      const phaseOutputs: Partial<Record<"history" | "turn_prefix", string>> =
        {};
      for (const phase of input.phases) {
        if (phase.outcome.kind !== "summary") return { status: "denied" };
        phaseOutputs[phase.phase] = phase.outcome.text;
      }
      if (
        composeOpenClawCompactionSummary(
          input.previousSummary,
          phaseOutputs,
        ) !== input.candidate.summary ||
        (input.source.previousCheckpoint === null &&
          input.previousSummary !== null) ||
        (input.source.previousCheckpoint !== null &&
          (input.previousSummary === null ||
            sharedRuntimeCheckpointSummaryDigest(input.previousSummary) !==
              input.source.previousCheckpoint.summaryDigest))
      ) {
        return { status: "denied" };
      }
      try {
        const result = await database.transaction((transaction) =>
          commitGeneratedUsing(transaction, fixtureNamespace, input),
        );
        return cloneAndFreeze(result);
      } catch {
        return { status: "unavailable" };
      }
    },
  });
}
