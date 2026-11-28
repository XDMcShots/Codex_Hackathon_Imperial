import { createHash, randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";

import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";

import { assessCanonicalSourceView } from "@/server/ai/conversation-runtime/canonical-source-reader";
import type { CanonicalSourceAuthorityView } from "@/server/ai/conversation-runtime/contracts/source-access";
import type { ContextSnapshot } from "@/server/ai/conversation-runtime/contracts/context";
import {
  sourceRefSchema,
  turnIdentitySchema,
  type SourceRef,
  type TurnIdentity,
} from "@/server/ai/conversation-runtime/contracts/turn";
import type { EmorapyDatabase } from "@/server/data/database";
import {
  privateRuntimeCheckpoints,
  privateRuntimeOperations,
  privateRuntimeThreadHeads,
} from "@/server/data/schema/private-runtime";
import { composeOpenClawCompactionSummary } from "@/server/ai/conversation-runtime/openclaw-compaction-bridge";
import { readConversationRuntimeAttemptUsing } from "@/server/runtime/conversation-runtime-attempt-service";
import { readConversationRuntimeGeneratedPhasesUsing } from "@/server/runtime/conversation-runtime-generated-phase-reader";
import {
  loadPrivateSourceViewUsing,
  type PrivateRuntimeSourceReadTransaction,
} from "./private-runtime-source-read-port";
import {
  provePrivateRuntimeCheckpointPrefix,
  type PrivateRuntimeCheckpointPrefixProof,
  type PrivateRuntimeSourceMappingInput,
} from "./private-runtime-source-mapping";
import { readPrivateRuntimeExecutionClaimUsing } from "./private-runtime-execution-store";
import {
  privateRuntimeCheckpointGenerationBindingDigest,
  privateRuntimeCheckpointGenerationProofSchema,
  privateRuntimeCheckpointProposalSchema,
  privateRuntimeCheckpointSummaryDigest,
  privateRuntimeCompactionAuthorityDigest,
  privateRuntimeCompactionCandidateSchema,
  privateRuntimeCompactionSourceSchema,
  type PrivateRuntimeCheckpointGenerationProof,
} from "./private-runtime-compaction-contract";

const uuidSchema = z.string().uuid();
const positiveDecimalStringSchema = z.string().regex(/^[1-9][0-9]*$/);
const digestSchema = z.string().regex(/^[a-f0-9]{64}$/);

const turnForCheckpointSchema = turnIdentitySchema.superRefine(
  (turn, context) => {
    if (!uuidSchema.safeParse(turn.operationId).success) {
      context.addIssue({ code: "custom", path: ["operationId"] });
    }
    if (!uuidSchema.safeParse(turn.threadId).success) {
      context.addIssue({ code: "custom", path: ["threadId"] });
    }
  },
);

const prepareInputSchema = z
  .object({
    principalId: uuidSchema,
    turn: turnForCheckpointSchema,
    throughSeq: positiveDecimalStringSchema,
  })
  .strict();

const commitEnvelopeSchema = z
  .object({
    principalId: uuidSchema,
    proposal: privateRuntimeCheckpointProposalSchema,
    candidate: z.unknown(),
  })
  .strict();

const candidateSchema = privateRuntimeCompactionCandidateSchema;

const generatedCommitEnvelopeSchema = z
  .object({
    principalId: uuidSchema,
    workerId: z.string().min(1),
    source: privateRuntimeCompactionSourceSchema,
    candidate: candidateSchema,
    previousSummary: z.string().nullable(),
    phases: z
      .array(
        z
          .object({
            phase: z.enum(["history", "turn_prefix"]),
            nodeId: uuidSchema,
            outcome: z.unknown(),
          })
          .strict(),
      )
      .min(1)
      .max(2),
  })
  .strict();

const loadInputSchema = z
  .object({
    principalId: uuidSchema,
    turn: turnForCheckpointSchema,
  })
  .strict();

export type PrivateRuntimeCheckpointProposal = z.infer<
  typeof privateRuntimeCheckpointProposalSchema
>;
export type PrivateRuntimeCheckpoint = NonNullable<
  ContextSnapshot["checkpoint"]
>;

export type CreatePrivateRuntimeCheckpointStoreOptions = Readonly<{
  database: EmorapyDatabase;
  fixtureNamespace: string;
  supportedPublicationRuntimeRevisions: readonly string[];
}>;

type CheckpointPartition = Readonly<{
  fixtureNamespace: string;
  ownerUserId: string;
  threadId: string;
  epoch: bigint;
  runtimeRevision: string;
  policyRevision: string;
}>;

type CheckpointMetadata = Readonly<{
  id: string;
  fixtureNamespace: string;
  ownerUserId: string;
  threadId: string;
  epoch: bigint;
  runtimeRevision: string;
  policyRevision: string;
  revision: bigint;
  throughSeq: bigint;
  prefixDigest: string;
  sourceRefs: readonly SourceRef[];
  lastCommitDigest: string;
  generationProof: unknown;
  createdAt: Date;
  updatedAt: Date;
}>;

type StoreFailureStatus =
  "invalid_input" | "denied" | "authority_changed" | "unavailable";

type MappingLoad =
  | Readonly<{
      status: "available";
      mappingInput: PrivateRuntimeSourceMappingInput;
      view: CanonicalSourceAuthorityView;
    }>
  | Readonly<{ status: StoreFailureStatus }>;

type ActiveClaimStatus = "active" | "denied" | "changed" | "unavailable";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function canonicalJson(value: unknown): string {
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "boolean"
  ) {
    return JSON.stringify(value);
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error("Non-finite canonical value.");
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(",")}]`;
  }
  if (isRecord(value)) {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`)
      .join(",")}}`;
  }
  throw new Error("Unsupported canonical value.");
}

function digest(value: unknown): string {
  return createHash("sha256")
    .update(canonicalJson(value), "utf8")
    .digest("hex");
}

function createPartition(
  fixtureNamespace: string,
  principalId: string,
  turn: TurnIdentity,
): CheckpointPartition {
  return {
    fixtureNamespace,
    ownerUserId: principalId,
    threadId: turn.threadId,
    epoch: BigInt(turn.epoch),
    runtimeRevision: turn.runtimeRevision,
    policyRevision: turn.policyRevision,
  };
}

function partitionWhere(partition: CheckpointPartition) {
  return and(
    eq(privateRuntimeCheckpoints.fixtureNamespace, partition.fixtureNamespace),
    eq(privateRuntimeCheckpoints.ownerUserId, partition.ownerUserId),
    eq(privateRuntimeCheckpoints.threadId, partition.threadId),
    eq(privateRuntimeCheckpoints.epoch, partition.epoch),
    eq(privateRuntimeCheckpoints.runtimeRevision, partition.runtimeRevision),
    eq(privateRuntimeCheckpoints.policyRevision, partition.policyRevision),
  );
}

function activeLeaseGuard(
  fixtureNamespace: string,
  principalId: string,
  turn: TurnIdentity,
) {
  return sql`exists (
    select 1
    from ${privateRuntimeOperations} as checkpoint_guard_operation
    inner join ${privateRuntimeThreadHeads} as checkpoint_guard_head
      on checkpoint_guard_head.fixture_namespace = checkpoint_guard_operation.fixture_namespace
      and checkpoint_guard_head.owner_user_id = checkpoint_guard_operation.owner_user_id
      and checkpoint_guard_head.thread_id = checkpoint_guard_operation.thread_id
    where checkpoint_guard_operation.fixture_namespace = ${fixtureNamespace}
      and checkpoint_guard_operation.owner_user_id = ${principalId}
      and checkpoint_guard_operation.thread_id = ${turn.threadId}
      and checkpoint_guard_operation.operation_id = ${turn.operationId}
      and checkpoint_guard_operation.fence = ${BigInt(turn.authority.fence)}
      and checkpoint_guard_operation.state in ('preparing', 'effect_pending')
      and checkpoint_guard_operation.lease_expires_at > clock_timestamp()
      and checkpoint_guard_head.fence = checkpoint_guard_operation.fence
  )`;
}

async function activeClaimStatusUsing(
  transaction: PrivateRuntimeSourceReadTransaction,
  fixtureNamespace: string,
  principalId: string,
  turn: TurnIdentity,
): Promise<ActiveClaimStatus> {
  const observed = await readPrivateRuntimeExecutionClaimUsing(transaction, {
    fixtureNamespace,
    principalId,
    turn,
  });
  if (observed.status === "denied") return "denied";
  if (observed.status !== "observed") return "unavailable";
  return observed.claim?.state === "active" ? "active" : "changed";
}

async function loadMappingUsing(
  transaction: PrivateRuntimeSourceReadTransaction,
  input: Readonly<{
    fixtureNamespace: string;
    principalId: string;
    turn: TurnIdentity;
    supportedPublicationRuntimeRevisions: readonly string[];
  }>,
): Promise<MappingLoad> {
  const loaded = await loadPrivateSourceViewUsing(transaction, {
    ...input,
    revokedAsChanged: false,
  });
  if (loaded.status === "denied") return { status: "denied" };
  if (loaded.status === "changed") return { status: "authority_changed" };
  if (loaded.status === "unavailable") {
    if (
      loaded.reason === "authority_changed" ||
      loaded.reason === "execution_unavailable"
    ) {
      return { status: "authority_changed" };
    }
    if (loaded.reason === "invalid_input") return { status: "invalid_input" };
    return { status: "unavailable" };
  }
  return {
    status: "available",
    mappingInput: loaded.mappingInput,
    view: loaded.view,
  };
}

function assessCompleteView(
  principalId: string,
  turn: TurnIdentity,
  view: Parameters<typeof assessCanonicalSourceView>[1],
): ReturnType<typeof assessCanonicalSourceView> {
  return assessCanonicalSourceView({ principalId, turn }, view);
}

function proposalProofForPrepare(
  mappingInput: PrivateRuntimeSourceMappingInput,
  throughSeq: string,
):
  | Readonly<{
      status: "proven";
      proof: Extract<PrivateRuntimeCheckpointPrefixProof, { status: "proven" }>;
    }>
  | Readonly<{ status: StoreFailureStatus | "invalid_prefix" }> {
  const proof = provePrivateRuntimeCheckpointPrefix(mappingInput, throughSeq);
  if (proof.status === "proven") return { status: "proven", proof };
  if (proof.status === "denied") return { status: "denied" };
  if (
    proof.reason === "authority_changed" ||
    proof.reason === "execution_unavailable"
  ) {
    return { status: "authority_changed" };
  }
  if (proof.reason === "invalid_input") return { status: "invalid_prefix" };
  return { status: "unavailable" };
}

function checkpointMetadataFromRow(
  row: Awaited<ReturnType<typeof readCheckpointMetadataUsing>>[number],
  partition: CheckpointPartition,
): CheckpointMetadata | null {
  if (
    !uuidSchema.safeParse(row.id).success ||
    row.fixtureNamespace !== partition.fixtureNamespace ||
    row.ownerUserId !== partition.ownerUserId ||
    row.threadId !== partition.threadId ||
    row.epoch !== partition.epoch ||
    row.runtimeRevision !== partition.runtimeRevision ||
    row.policyRevision !== partition.policyRevision ||
    row.revision < 1n ||
    row.throughSeq < 1n ||
    !digestSchema.safeParse(row.prefixDigest).success ||
    !digestSchema.safeParse(row.lastCommitDigest).success ||
    !(row.createdAt instanceof Date) ||
    Number.isNaN(row.createdAt.getTime()) ||
    !(row.updatedAt instanceof Date) ||
    Number.isNaN(row.updatedAt.getTime())
  ) {
    return null;
  }
  const refs = z.array(sourceRefSchema).min(1).safeParse(row.sourceRefs);
  if (!refs.success) return null;
  const sourceIds = new Set<string>();
  const sequences = new Set<string>();
  let priorSequence = 0n;
  for (const ref of refs.data) {
    const sequence = BigInt(ref.seq);
    if (
      ref.threadId !== partition.threadId ||
      sequence > row.throughSeq ||
      sequence <= priorSequence ||
      sourceIds.has(ref.sourceId) ||
      sequences.has(ref.seq) ||
      ref.author.kind === "tool" ||
      (ref.author.kind === "human" &&
        ref.author.actorId !== partition.ownerUserId)
    ) {
      return null;
    }
    priorSequence = sequence;
    sourceIds.add(ref.sourceId);
    sequences.add(ref.seq);
  }
  return { ...row, sourceRefs: refs.data };
}

type StoredPrefixAssessment =
  | Readonly<{ status: "source_changed" | "valid" }>
  | Readonly<{ status: StoreFailureStatus }>;

function assessStoredPrefixCurrentState(
  mappingInput: PrivateRuntimeSourceMappingInput,
  metadata: CheckpointMetadata,
): StoredPrefixAssessment {
  const proof = provePrivateRuntimeCheckpointPrefix(
    mappingInput,
    metadata.throughSeq.toString(),
  );
  if (proof.status === "denied") return { status: "denied" };
  if (proof.status === "unavailable") {
    if (proof.reason === "invalid_input") {
      return { status: "source_changed" };
    }
    if (
      proof.reason === "authority_changed" ||
      proof.reason === "execution_unavailable"
    ) {
      return { status: "authority_changed" };
    }
    return { status: "unavailable" };
  }
  if (
    proof.throughSeq !== metadata.throughSeq.toString() ||
    proof.prefixDigest !== metadata.prefixDigest ||
    !isDeepStrictEqual(proof.sourceRefs, metadata.sourceRefs)
  ) {
    return { status: "source_changed" };
  }
  return { status: "valid" };
}

async function readCheckpointMetadataUsing(
  transaction: PrivateRuntimeSourceReadTransaction,
  partition: CheckpointPartition,
) {
  return transaction
    .select({
      id: privateRuntimeCheckpoints.id,
      fixtureNamespace: privateRuntimeCheckpoints.fixtureNamespace,
      ownerUserId: privateRuntimeCheckpoints.ownerUserId,
      threadId: privateRuntimeCheckpoints.threadId,
      epoch: privateRuntimeCheckpoints.epoch,
      runtimeRevision: privateRuntimeCheckpoints.runtimeRevision,
      policyRevision: privateRuntimeCheckpoints.policyRevision,
      revision: privateRuntimeCheckpoints.revision,
      throughSeq: privateRuntimeCheckpoints.throughSeq,
      prefixDigest: privateRuntimeCheckpoints.prefixDigest,
      sourceRefs: privateRuntimeCheckpoints.sourceRefs,
      generationProof: privateRuntimeCheckpoints.generationProof,
      lastCommitDigest: privateRuntimeCheckpoints.lastCommitDigest,
      createdAt: privateRuntimeCheckpoints.createdAt,
      updatedAt: privateRuntimeCheckpoints.updatedAt,
    })
    .from(privateRuntimeCheckpoints)
    .where(partitionWhere(partition))
    .for("update")
    .limit(1);
}

function checkpointFromMetadata(
  metadata: CheckpointMetadata,
  summary: string,
): PrivateRuntimeCheckpoint {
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

type StoredGenerationProof =
  | Readonly<{ status: "missing" }>
  | Readonly<{
      status: "valid";
      proof: PrivateRuntimeCheckpointGenerationProof;
    }>
  | Readonly<{ status: "invalid" }>;

function storedGenerationProof(
  metadata: CheckpointMetadata,
  partition: CheckpointPartition,
  summary?: string,
): StoredGenerationProof {
  if (metadata.generationProof === null) return { status: "missing" };
  const parsed = privateRuntimeCheckpointGenerationProofSchema.safeParse(
    metadata.generationProof,
  );
  if (!parsed.success) return { status: "invalid" };
  const { bindingDigest, ...proofBody } = parsed.data;
  const expectedBindingDigest = privateRuntimeCheckpointGenerationBindingDigest(
    proofBody,
    {
      fixtureNamespace: partition.fixtureNamespace,
      principalId: partition.ownerUserId,
      threadId: partition.threadId,
      epoch: partition.epoch.toString(),
      runtimeRevision: partition.runtimeRevision,
      policyRevision: partition.policyRevision,
      checkpointId: metadata.id,
      revision: metadata.revision.toString(),
      throughSeq: metadata.throughSeq.toString(),
      prefixDigest: metadata.prefixDigest,
    },
  );
  if (
    bindingDigest !== expectedBindingDigest ||
    (summary !== undefined &&
      parsed.data.summaryDigest !==
        privateRuntimeCheckpointSummaryDigest(summary))
  ) {
    return { status: "invalid" };
  }
  return { status: "valid", proof: parsed.data };
}

export async function readPrivateRuntimeCheckpointForCompactionUsing(
  transaction: PrivateRuntimeSourceReadTransaction,
  input: Readonly<{
    fixtureNamespace: string;
    principalId: string;
    turn: TurnIdentity;
    includeSummary: boolean;
  }>,
): Promise<
  | Readonly<{ status: "missing" }>
  | Readonly<{
      status: "found";
      checkpoint: Readonly<{
        id: string;
        revision: string;
        throughSeq: string;
        prefixDigest: string;
        sourceRefs: readonly SourceRef[];
        generationProof: PrivateRuntimeCheckpointGenerationProof | null;
        summary: string | null;
      }>;
    }>
  | Readonly<{ status: "unavailable" }>
> {
  const partition = createPartition(
    input.fixtureNamespace,
    input.principalId,
    input.turn,
  );
  const [row] = await readCheckpointMetadataUsing(transaction, partition);
  if (!row) return { status: "missing" };
  const metadata = checkpointMetadataFromRow(row, partition);
  if (!metadata) return { status: "unavailable" };
  const proof = storedGenerationProof(metadata, partition);
  if (
    proof.status === "invalid" ||
    (input.includeSummary && proof.status !== "valid")
  ) {
    return { status: "unavailable" };
  }
  let summary: string | null = null;
  if (input.includeSummary) {
    summary = await readSummaryUsing(
      transaction,
      metadata,
      partition,
      input.principalId,
      input.turn,
    );
    if (
      summary === null ||
      proof.status !== "valid" ||
      privateRuntimeCheckpointSummaryDigest(summary) !==
        proof.proof.summaryDigest
    ) {
      return { status: "unavailable" };
    }
  }
  return {
    status: "found",
    checkpoint: {
      id: metadata.id,
      revision: metadata.revision.toString(),
      throughSeq: metadata.throughSeq.toString(),
      prefixDigest: metadata.prefixDigest,
      sourceRefs: metadata.sourceRefs.map((ref) => structuredClone(ref)),
      generationProof: proof.status === "valid" ? proof.proof : null,
      summary,
    },
  };
}

function makeGenerationProof(
  body: Omit<PrivateRuntimeCheckpointGenerationProof, "bindingDigest">,
  partition: CheckpointPartition,
  checkpoint: Readonly<{
    id: string;
    revision: string;
    throughSeq: string;
    prefixDigest: string;
  }>,
): PrivateRuntimeCheckpointGenerationProof {
  return privateRuntimeCheckpointGenerationProofSchema.parse({
    ...body,
    bindingDigest: privateRuntimeCheckpointGenerationBindingDigest(body, {
      fixtureNamespace: partition.fixtureNamespace,
      principalId: partition.ownerUserId,
      threadId: partition.threadId,
      epoch: partition.epoch.toString(),
      runtimeRevision: partition.runtimeRevision,
      policyRevision: partition.policyRevision,
      checkpointId: checkpoint.id,
      revision: checkpoint.revision,
      throughSeq: checkpoint.throughSeq,
      prefixDigest: checkpoint.prefixDigest,
    }),
  });
}

async function readSummaryUsing(
  transaction: PrivateRuntimeSourceReadTransaction,
  metadata: CheckpointMetadata,
  partition: CheckpointPartition,
  principalId: string,
  turn: TurnIdentity,
): Promise<string | null> {
  const [row] = await transaction
    .select({ summary: privateRuntimeCheckpoints.summary })
    .from(privateRuntimeCheckpoints)
    .where(
      and(
        eq(privateRuntimeCheckpoints.id, metadata.id),
        eq(privateRuntimeCheckpoints.revision, metadata.revision),
        partitionWhere(partition),
        activeLeaseGuard(partition.fixtureNamespace, principalId, turn),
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

function checkpointResultFailure(
  status: ActiveClaimStatus,
): "denied" | "authority_changed" | "unavailable" {
  if (status === "denied") return "denied";
  if (status === "changed") return "authority_changed";
  return "unavailable";
}

function checkpointDigest(
  proposal: PrivateRuntimeCheckpointProposal,
  candidate: z.infer<typeof candidateSchema>,
): string {
  return digest({ proposal, candidate });
}

type CheckpointCasWrite = Readonly<{
  status: "updated" | "inserted" | "update_missed" | "insert_conflict";
  id: string;
  revision: bigint;
}>;

async function writeCheckpointUsing(
  transaction: PrivateRuntimeSourceReadTransaction,
  input: Readonly<{
    partition: CheckpointPartition;
    principalId: string;
    turn: TurnIdentity;
    existing: CheckpointMetadata | null;
    id?: string;
    revision?: bigint;
    throughSeq: string;
    prefixDigest: string;
    sourceRefs: readonly SourceRef[];
    summary: string;
    lastCommitDigest: string;
    generationProof: PrivateRuntimeCheckpointGenerationProof | null;
  }>,
): Promise<CheckpointCasWrite> {
  const id = input.id ?? input.existing?.id ?? randomUUID();
  const revision =
    input.revision ?? (input.existing ? input.existing.revision + 1n : 1n);
  if (input.existing) {
    const [updated] = await transaction
      .update(privateRuntimeCheckpoints)
      .set({
        revision,
        throughSeq: BigInt(input.throughSeq),
        prefixDigest: input.prefixDigest,
        sourceRefs: input.sourceRefs,
        lastCommitDigest: input.lastCommitDigest,
        generationProof: input.generationProof,
        updatedAt: sql`clock_timestamp()`,
        summary: input.summary,
      })
      .where(
        and(
          partitionWhere(input.partition),
          eq(privateRuntimeCheckpoints.id, input.existing.id),
          eq(privateRuntimeCheckpoints.revision, input.existing.revision),
          activeLeaseGuard(
            input.partition.fixtureNamespace,
            input.principalId,
            input.turn,
          ),
        ),
      )
      .returning({ id: privateRuntimeCheckpoints.id });
    return {
      status: updated ? "updated" : "update_missed",
      id,
      revision,
    };
  }

  const result = await transaction.execute<{ id: string }>(sql`
    insert into ${privateRuntimeCheckpoints} (
      "id", "fixture_namespace", "owner_user_id", "thread_id",
      "epoch", "runtime_revision", "policy_revision", "revision",
      "through_seq", "prefix_digest", "summary", "source_refs",
      "generation_proof", "last_commit_digest", "created_at", "updated_at"
    )
    select
      ${id}::uuid,
      ${input.partition.fixtureNamespace},
      ${input.partition.ownerUserId}::uuid,
      ${input.partition.threadId}::uuid,
      ${input.partition.epoch},
      ${input.partition.runtimeRevision},
      ${input.partition.policyRevision},
      1::bigint,
      ${BigInt(input.throughSeq)},
      ${input.prefixDigest},
      ${input.summary},
      ${JSON.stringify(input.sourceRefs)}::jsonb,
      ${input.generationProof === null ? null : JSON.stringify(input.generationProof)}::jsonb,
      ${input.lastCommitDigest},
      clock_timestamp(),
      clock_timestamp()
    where ${activeLeaseGuard(
      input.partition.fixtureNamespace,
      input.principalId,
      input.turn,
    )}
    on conflict (
      "fixture_namespace", "owner_user_id", "thread_id", "epoch",
      "runtime_revision", "policy_revision"
    ) do nothing
    returning "id"
  `);
  return {
    status: result.rows.length === 0 ? "insert_conflict" : "inserted",
    id,
    revision,
  };
}

function isOwnerTurn(principalId: string, turn: TurnIdentity): boolean {
  return turn.mode === "personal" && principalId === turn.actorId;
}

export function createPrivateRuntimeCheckpointStore(
  options: CreatePrivateRuntimeCheckpointStoreOptions,
) {
  const fixtureNamespace = options.fixtureNamespace;
  const supportedPublicationRuntimeRevisions = Object.freeze([
    ...options.supportedPublicationRuntimeRevisions,
  ]);
  const optionsValid =
    fixtureNamespace.trim().length > 0 &&
    supportedPublicationRuntimeRevisions.length > 0 &&
    supportedPublicationRuntimeRevisions.every(
      (revision, index) =>
        revision.trim().length > 0 &&
        (index === 0 ||
          supportedPublicationRuntimeRevisions[index - 1]! < revision),
    );

  async function loadMappingInTransaction(
    transaction: PrivateRuntimeSourceReadTransaction,
    principalId: string,
    turn: TurnIdentity,
  ): Promise<MappingLoad> {
    return loadMappingUsing(transaction, {
      fixtureNamespace,
      principalId,
      turn,
      supportedPublicationRuntimeRevisions,
    });
  }

  async function prepareWithMode(
    untrustedInput: unknown,
    mode: "source_validated" | "generated",
  ) {
    let capturedInput: unknown;
    try {
      capturedInput = structuredClone(untrustedInput);
    } catch {
      return { status: "invalid_input" as const };
    }
    const parsed = prepareInputSchema.safeParse(capturedInput);
    if (!optionsValid || !parsed.success) {
      return { status: "invalid_input" as const };
    }
    const input = parsed.data;
    if (!isOwnerTurn(input.principalId, input.turn)) {
      return { status: "denied" as const };
    }

    try {
      return await options.database.transaction(async (transaction) => {
        const loaded = await loadMappingInTransaction(
          transaction,
          input.principalId,
          input.turn,
        );
        if (loaded.status !== "available") return loaded;
        const proofResult = proposalProofForPrepare(
          loaded.mappingInput,
          input.throughSeq,
        );
        if (proofResult.status !== "proven") {
          return { status: proofResult.status } as const;
        }

        const partition = createPartition(
          fixtureNamespace,
          input.principalId,
          input.turn,
        );
        const [row] = await readCheckpointMetadataUsing(transaction, partition);
        let expectedRevision: string | null = null;
        if (row) {
          const metadata = checkpointMetadataFromRow(row, partition);
          if (!metadata) return { status: "unavailable" as const };
          if (mode === "generated" && metadata.generationProof !== null) {
            const proof = storedGenerationProof(metadata, partition);
            if (proof.status !== "valid") {
              return { status: "unavailable" as const };
            }
          }
          if (metadata.throughSeq > BigInt(input.throughSeq)) {
            if (metadata.throughSeq >= BigInt(input.turn.trigger.source.seq)) {
              return { status: "invalid_prefix" as const };
            }
            if (mode === "generated" && metadata.generationProof === null) {
              expectedRevision = metadata.revision.toString();
              return {
                status: "prepared" as const,
                proposal: {
                  turn: input.turn,
                  throughSeq: input.throughSeq,
                  sourceRefs: proofResult.proof.sourceRefs.map((ref) =>
                    structuredClone(ref),
                  ),
                  prefixDigest: proofResult.proof.prefixDigest,
                  expectedRevision,
                },
              };
            }
            const existingPrefix = assessStoredPrefixCurrentState(
              loaded.mappingInput,
              metadata,
            );
            if (existingPrefix.status === "valid") {
              return { status: "invalid_prefix" as const };
            }
            if (existingPrefix.status !== "source_changed") {
              return { status: existingPrefix.status } as const;
            }
          }
          expectedRevision = metadata.revision.toString();
        }

        return {
          status: "prepared" as const,
          proposal: {
            turn: input.turn,
            throughSeq: input.throughSeq,
            sourceRefs: proofResult.proof.sourceRefs.map((ref) =>
              structuredClone(ref),
            ),
            prefixDigest: proofResult.proof.prefixDigest,
            expectedRevision,
          },
        };
      });
    } catch {
      return { status: "unavailable" as const };
    }
  }

  async function prepare(untrustedInput: unknown) {
    return prepareWithMode(untrustedInput, "source_validated");
  }

  async function prepareGenerated(untrustedInput: unknown) {
    return prepareWithMode(untrustedInput, "generated");
  }

  async function commit(untrustedInput: unknown) {
    let capturedInput: unknown;
    try {
      capturedInput = structuredClone(untrustedInput);
    } catch {
      return { status: "invalid_input" as const };
    }
    if (!isRecord(capturedInput)) return { status: "invalid_input" as const };
    const envelope = commitEnvelopeSchema.safeParse(capturedInput);
    if (!optionsValid || !envelope.success) {
      return { status: "invalid_input" as const };
    }
    const candidateParse = candidateSchema.safeParse(envelope.data.candidate);
    if (!candidateParse.success) {
      return { status: "invalid_candidate" as const };
    }
    const { principalId, proposal, candidate } = {
      ...envelope.data,
      candidate: candidateParse.data,
    };
    if (!isOwnerTurn(principalId, proposal.turn)) {
      return { status: "denied" as const };
    }
    const commitDigest = checkpointDigest(proposal, candidate);

    try {
      return await options.database.transaction(async (transaction) => {
        const loaded = await loadMappingInTransaction(
          transaction,
          principalId,
          proposal.turn,
        );
        if (loaded.status !== "available") return loaded;
        const proof = provePrivateRuntimeCheckpointPrefix(
          loaded.mappingInput,
          proposal.throughSeq,
        );
        if (proof.status === "denied") return { status: "denied" as const };
        if (proof.status === "unavailable") {
          if (
            proof.reason === "authority_changed" ||
            proof.reason === "execution_unavailable"
          ) {
            return { status: "authority_changed" as const };
          }
          if (proof.reason === "invalid_input") {
            return { status: "stale" as const };
          }
          return { status: "unavailable" as const };
        }
        if (
          proof.throughSeq !== proposal.throughSeq ||
          proof.prefixDigest !== proposal.prefixDigest ||
          !isDeepStrictEqual(proof.sourceRefs, proposal.sourceRefs)
        ) {
          return { status: "stale" as const };
        }

        const partition = createPartition(
          fixtureNamespace,
          principalId,
          proposal.turn,
        );
        const [row] = await readCheckpointMetadataUsing(transaction, partition);
        const existing = row ? checkpointMetadataFromRow(row, partition) : null;
        if (row && !existing) return { status: "unavailable" as const };
        if (existing && existing.throughSeq > BigInt(proposal.throughSeq)) {
          if (existing.throughSeq >= BigInt(proposal.turn.trigger.source.seq)) {
            return { status: "stale" as const };
          }
          const existingPrefix = assessStoredPrefixCurrentState(
            loaded.mappingInput,
            existing,
          );
          if (existingPrefix.status === "valid") {
            return { status: "stale" as const };
          }
          if (existingPrefix.status !== "source_changed") {
            return { status: existingPrefix.status } as const;
          }
        }

        if (
          existing &&
          existing.lastCommitDigest === commitDigest &&
          existing.throughSeq === BigInt(proposal.throughSeq) &&
          existing.prefixDigest === proposal.prefixDigest &&
          isDeepStrictEqual(existing.sourceRefs, proposal.sourceRefs)
        ) {
          const summary = await readSummaryUsing(
            transaction,
            existing,
            partition,
            principalId,
            proposal.turn,
          );
          if (summary === null) {
            const claimStatus = await activeClaimStatusUsing(
              transaction,
              fixtureNamespace,
              principalId,
              proposal.turn,
            );
            return claimStatus === "active"
              ? { status: "unavailable" as const }
              : { status: checkpointResultFailure(claimStatus) };
          }
          if (summary !== candidate.summary) {
            return { status: "unavailable" as const };
          }
          return {
            status: "noop" as const,
            checkpoint: checkpointFromMetadata(existing, summary),
          };
        }

        if (
          (existing === null && proposal.expectedRevision !== null) ||
          (existing !== null &&
            (proposal.expectedRevision === null ||
              BigInt(proposal.expectedRevision) !== existing.revision))
        ) {
          return { status: "stale" as const };
        }

        const write = await writeCheckpointUsing(transaction, {
          partition,
          principalId,
          turn: proposal.turn,
          existing,
          throughSeq: proposal.throughSeq,
          prefixDigest: proposal.prefixDigest,
          sourceRefs: proposal.sourceRefs,
          summary: candidate.summary,
          lastCommitDigest: commitDigest,
          generationProof: null,
        });
        if (write.status === "update_missed") {
          const claimStatus = await activeClaimStatusUsing(
            transaction,
            fixtureNamespace,
            principalId,
            proposal.turn,
          );
          if (claimStatus !== "active") {
            return { status: checkpointResultFailure(claimStatus) };
          }
          return { status: "stale" as const };
        }
        if (write.status === "insert_conflict") {
          const [racedRow] = await readCheckpointMetadataUsing(
            transaction,
            partition,
          );
          if (racedRow) return { status: "stale" as const };
          const claimStatus = await activeClaimStatusUsing(
            transaction,
            fixtureNamespace,
            principalId,
            proposal.turn,
          );
          if (claimStatus !== "active") {
            return { status: checkpointResultFailure(claimStatus) };
          }
          return { status: "stale" as const };
        }

        const [savedRow] = await readCheckpointMetadataUsing(
          transaction,
          partition,
        );
        if (!savedRow) return { status: "unavailable" as const };
        const savedMetadata = checkpointMetadataFromRow(savedRow, partition);
        if (
          !savedMetadata ||
          savedMetadata.throughSeq !== BigInt(proposal.throughSeq) ||
          savedMetadata.prefixDigest !== proposal.prefixDigest ||
          savedMetadata.lastCommitDigest !== commitDigest ||
          !isDeepStrictEqual(savedMetadata.sourceRefs, proposal.sourceRefs)
        ) {
          return { status: "unavailable" as const };
        }
        return {
          status: "committed" as const,
          checkpoint: checkpointFromMetadata(savedMetadata, candidate.summary),
        };
      });
    } catch {
      return { status: "unavailable" as const };
    }
  }

  async function commitGenerated(untrustedInput: unknown) {
    let capturedInput: unknown;
    try {
      capturedInput = structuredClone(untrustedInput);
    } catch {
      return { status: "invalid_input" as const };
    }
    const parsed = generatedCommitEnvelopeSchema.safeParse(capturedInput);
    if (!optionsValid || !parsed.success) {
      return { status: "invalid_input" as const };
    }
    const input = parsed.data;
    const { source, candidate, phases } = input;
    if (
      !isOwnerTurn(input.principalId, source.turn) ||
      input.workerId.trim().length === 0 ||
      phases.length !== source.plannedPhases.length ||
      phases.some((phase, index) => phase.phase !== source.plannedPhases[index])
    ) {
      return { status: "denied" as const };
    }
    const phaseOutputs: Partial<Record<"history" | "turn_prefix", string>> = {};
    for (const phase of phases) {
      if (
        typeof phase.outcome !== "object" ||
        phase.outcome === null ||
        (phase.outcome as { kind?: unknown }).kind !== "summary" ||
        typeof (phase.outcome as { text?: unknown }).text !== "string" ||
        (phase.outcome as { text: string }).text.trim().length === 0
      ) {
        return { status: "denied" as const };
      }
      phaseOutputs[phase.phase] = (phase.outcome as { text: string }).text;
    }
    if (
      composeOpenClawCompactionSummary(input.previousSummary, phaseOutputs) !==
        candidate.summary ||
      (source.previousCheckpoint === null && input.previousSummary !== null) ||
      (source.previousCheckpoint !== null &&
        (input.previousSummary === null ||
          privateRuntimeCheckpointSummaryDigest(input.previousSummary) !==
            source.previousCheckpoint.summaryDigest))
    ) {
      return { status: "denied" as const };
    }

    try {
      return await options.database.transaction(async (transaction) => {
        // Lock and verify the native graph before taking the checkpoint row lock.
        const native = await readConversationRuntimeGeneratedPhasesUsing(
          transaction,
          {
            fixtureNamespace,
            workerId: input.workerId,
            source,
            phases,
            authorityDigestForPhase: privateRuntimeCompactionAuthorityDigest,
          },
        );
        if (native.status !== "found") return native;

        const loaded = await loadMappingInTransaction(
          transaction,
          input.principalId,
          source.turn,
        );
        if (loaded.status !== "available") return loaded;
        const assessment = assessCompleteView(
          input.principalId,
          source.turn,
          loaded.view,
        );
        if (assessment.status === "denied")
          return { status: "denied" as const };
        if (assessment.status !== "ready") {
          return {
            status:
              assessment.reason === "authority_changed"
                ? ("authority_changed" as const)
                : ("unavailable" as const),
          };
        }
        if (
          assessment.viewDigest !== source.readStamp.viewDigest ||
          source.scope.scopeDigest !== assessment.viewDigest ||
          source.scope.threadId !== source.turn.threadId ||
          source.scope.epoch !== source.turn.epoch ||
          source.scope.purpose !== "conversation" ||
          source.scope.relationshipId !== null ||
          source.scope.audience.length !== 1 ||
          source.scope.audience[0] !== input.principalId ||
          !isDeepStrictEqual(
            assessment.eligibleRefs,
            source.scope.dependencyRefs,
          )
        ) {
          return { status: "denied" as const };
        }

        const prefix = provePrivateRuntimeCheckpointPrefix(
          loaded.mappingInput,
          source.proposal.throughSeq,
        );
        if (prefix.status === "denied") return { status: "denied" as const };
        if (prefix.status === "unavailable") {
          if (
            prefix.reason === "authority_changed" ||
            prefix.reason === "execution_unavailable"
          ) {
            return { status: "authority_changed" as const };
          }
          if (prefix.reason === "invalid_input") {
            return { status: "stale" as const };
          }
          return { status: "unavailable" as const };
        }
        if (
          prefix.throughSeq !== source.proposal.throughSeq ||
          prefix.prefixDigest !== source.proposal.prefixDigest ||
          !isDeepStrictEqual(prefix.sourceRefs, source.proposal.sourceRefs)
        ) {
          return { status: "stale" as const };
        }

        const [operation] = await transaction
          .select()
          .from(privateRuntimeOperations)
          .where(
            and(
              eq(privateRuntimeOperations.fixtureNamespace, fixtureNamespace),
              eq(privateRuntimeOperations.ownerUserId, input.principalId),
              eq(privateRuntimeOperations.threadId, source.turn.threadId),
              eq(privateRuntimeOperations.operationId, source.turn.operationId),
            ),
          )
          .for("update")
          .limit(1);
        if (
          !operation ||
          operation.state !== "effect_pending" ||
          operation.workerId !== input.workerId ||
          operation.fence === null ||
          operation.fence.toString() !== source.turn.authority.fence ||
          operation.epoch.toString() !== source.turn.epoch ||
          operation.sourceMessageId !== source.turn.trigger.source.sourceId ||
          operation.triggerSeq.toString() !== source.turn.trigger.source.seq ||
          operation.readThroughSeq.toString() !== source.turn.readThroughSeq ||
          operation.membershipRevision.toString() !==
            source.turn.authority.membershipRevision ||
          operation.eligibilityRevision.toString() !==
            source.turn.authority.eligibilityRevision ||
          operation.runtimeRevision !== source.turn.runtimeRevision ||
          operation.policyRevision !== source.turn.policyRevision ||
          operation.leaseExpiresAt === null
        ) {
          return { status: "authority_changed" as const };
        }
        const [lease] = await transaction
          .select({
            current: sql<boolean>`${privateRuntimeOperations.leaseExpiresAt} > clock_timestamp()`,
          })
          .from(privateRuntimeOperations)
          .where(
            and(
              eq(privateRuntimeOperations.fixtureNamespace, fixtureNamespace),
              eq(privateRuntimeOperations.ownerUserId, input.principalId),
              eq(privateRuntimeOperations.threadId, source.turn.threadId),
              eq(privateRuntimeOperations.operationId, source.turn.operationId),
              eq(privateRuntimeOperations.workerId, input.workerId),
              eq(privateRuntimeOperations.fence, operation.fence),
            ),
          )
          .limit(1);
        if (!lease?.current) return { status: "authority_changed" as const };

        const partition = createPartition(
          fixtureNamespace,
          input.principalId,
          source.turn,
        );
        const [row] = await readCheckpointMetadataUsing(transaction, partition);
        const existing = row ? checkpointMetadataFromRow(row, partition) : null;
        if (row && !existing) return { status: "unavailable" as const };
        let existingProof: StoredGenerationProof = { status: "missing" };
        let existingPrefix: StoredPrefixAssessment | null = null;
        if (existing) {
          existingProof = storedGenerationProof(existing, partition);
          if (existingProof.status === "invalid") {
            return { status: "unavailable" as const };
          }
          existingPrefix = assessStoredPrefixCurrentState(
            loaded.mappingInput,
            existing,
          );
          if (
            existingPrefix.status === "denied" ||
            existingPrefix.status === "authority_changed"
          ) {
            return { status: existingPrefix.status } as const;
          }
          if (existingPrefix.status === "unavailable") {
            return { status: "unavailable" as const };
          }
        }

        const body: Omit<
          PrivateRuntimeCheckpointGenerationProof,
          "bindingDigest"
        > = {
          schemaVersion: "ecr_private_checkpoint_generation/1",
          operationId: source.turn.operationId,
          sourceSnapshotId: source.sourceSnapshotId,
          promptFormatRevision: source.promptFormatRevision,
          sourceViewDigest: source.readStamp.viewDigest,
          previousCheckpoint: source.previousCheckpoint,
          phases: [...native.value.proofs],
          summaryDigest: privateRuntimeCheckpointSummaryDigest(
            candidate.summary,
          ),
        };
        const lastCommitDigest = digest({
          schemaVersion: "ecr_private_checkpoint_generated_commit/1",
          source,
          candidate,
          phaseProofs: native.value.proofs,
        });

        if (existing) {
          const replayProof = makeGenerationProof(body, partition, {
            id: existing.id,
            revision: existing.revision.toString(),
            throughSeq: existing.throughSeq.toString(),
            prefixDigest: existing.prefixDigest,
          });
          if (
            existingProof.status === "valid" &&
            isDeepStrictEqual(existingProof.proof, replayProof) &&
            existing.lastCommitDigest === lastCommitDigest &&
            existing.throughSeq === BigInt(source.proposal.throughSeq) &&
            existing.prefixDigest === source.proposal.prefixDigest &&
            isDeepStrictEqual(existing.sourceRefs, source.proposal.sourceRefs)
          ) {
            const summary = await readSummaryUsing(
              transaction,
              existing,
              partition,
              input.principalId,
              source.turn,
            );
            if (
              summary === null ||
              summary !== candidate.summary ||
              privateRuntimeCheckpointSummaryDigest(summary) !==
                existingProof.proof.summaryDigest
            ) {
              return { status: "unavailable" as const };
            }
            return {
              status: "noop" as const,
              checkpoint: checkpointFromMetadata(existing, summary),
              generationProof: existingProof.proof,
            };
          }
        }

        const firstNode = native.value.nodes[0];
        if (!firstNode) return { status: "denied" as const };
        if (
          firstNode.ordinal > 1 &&
          firstNode.allowedPredecessorOutcome === "ecr_summary"
        ) {
          const adoptedPrevious =
            existingProof.status === "valid" ? existingProof.proof : null;
          if (
            !existing ||
            source.previousCheckpoint === null ||
            adoptedPrevious === null ||
            existing.id !== source.previousCheckpoint.id ||
            existing.revision.toString() !==
              source.previousCheckpoint.revision ||
            adoptedPrevious.operationId !== source.turn.operationId ||
            adoptedPrevious.sourceSnapshotId === source.sourceSnapshotId ||
            adoptedPrevious.phases.at(-1)?.nodeId !==
              firstNode.predecessorNodeId
          ) {
            return { status: "stale" as const };
          }
          const adoptedPhase = adoptedPrevious.phases.at(-1);
          const predecessorAttempt =
            firstNode.predecessorNodeId === null
              ? null
              : await readConversationRuntimeAttemptUsing(transaction, {
                  fixtureNamespace,
                  operationId: source.turn.operationId,
                  nodeId: firstNode.predecessorNodeId,
                });
          const predecessorTerminal =
            predecessorAttempt?.status === "found"
              ? predecessorAttempt.receipt.firstTerminal
              : null;
          if (
            adoptedPhase === undefined ||
            firstNode.predecessorNodeId !== adoptedPhase.nodeId ||
            predecessorAttempt?.status !== "found" ||
            predecessorAttempt.receipt.attemptId !== adoptedPhase.attemptId ||
            predecessorAttempt.receipt.eventDigest !==
              adoptedPhase.admissionEventDigest ||
            predecessorTerminal?.eventDigest !==
              adoptedPhase.resultEventDigest ||
            predecessorTerminal.payload.resultDigest !==
              adoptedPhase.resultDigest
          ) {
            return { status: "stale" as const };
          }
        } else if (
          firstNode.ordinal > 1 &&
          firstNode.allowedPredecessorOutcome !== "ecr_tool_continuation"
        ) {
          return { status: "stale" as const };
        }

        if (
          (existing === null && source.proposal.expectedRevision !== null) ||
          (existing !== null &&
            (source.proposal.expectedRevision === null ||
              BigInt(source.proposal.expectedRevision) !== existing.revision))
        ) {
          return { status: "stale" as const };
        }

        if (existing) {
          if (source.previousCheckpoint === null) {
            if (
              input.previousSummary !== null ||
              (existingProof.status === "valid" &&
                existingPrefix?.status === "valid")
            ) {
              return { status: "denied" as const };
            }
          } else {
            if (
              existingProof.status !== "valid" ||
              existingPrefix?.status !== "valid" ||
              existing.id !== source.previousCheckpoint.id ||
              existing.revision.toString() !==
                source.previousCheckpoint.revision ||
              existingProof.proof.summaryDigest !==
                source.previousCheckpoint.summaryDigest ||
              input.previousSummary === null
            ) {
              return { status: "stale" as const };
            }
            const previousSummary = await readSummaryUsing(
              transaction,
              existing,
              partition,
              input.principalId,
              source.turn,
            );
            if (
              previousSummary === null ||
              previousSummary !== input.previousSummary ||
              privateRuntimeCheckpointSummaryDigest(previousSummary) !==
                source.previousCheckpoint.summaryDigest
            ) {
              return { status: "stale" as const };
            }
          }

          if (
            existing.throughSeq > BigInt(source.proposal.throughSeq) &&
            (existing.throughSeq >= BigInt(source.turn.trigger.source.seq) ||
              (existingProof.status === "valid" &&
                existingPrefix?.status === "valid"))
          ) {
            return { status: "stale" as const };
          }
        } else if (source.previousCheckpoint !== null) {
          return { status: "stale" as const };
        }

        const nextId = existing?.id ?? randomUUID();
        const nextRevision = existing ? existing.revision + 1n : 1n;
        const generationProof = makeGenerationProof(body, partition, {
          id: nextId,
          revision: nextRevision.toString(),
          throughSeq: source.proposal.throughSeq,
          prefixDigest: source.proposal.prefixDigest,
        });

        const write = await writeCheckpointUsing(transaction, {
          partition,
          principalId: input.principalId,
          turn: source.turn,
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
        if (
          write.status === "update_missed" ||
          write.status === "insert_conflict"
        ) {
          return { status: "stale" as const };
        }

        const [savedRow] = await readCheckpointMetadataUsing(
          transaction,
          partition,
        );
        if (!savedRow) return { status: "unavailable" as const };
        const saved = checkpointMetadataFromRow(savedRow, partition);
        if (
          !saved ||
          saved.id !== nextId ||
          saved.revision !== nextRevision ||
          saved.throughSeq !== BigInt(source.proposal.throughSeq) ||
          saved.prefixDigest !== source.proposal.prefixDigest ||
          saved.lastCommitDigest !== lastCommitDigest ||
          !isDeepStrictEqual(saved.sourceRefs, source.proposal.sourceRefs) ||
          !isDeepStrictEqual(saved.generationProof, generationProof)
        ) {
          return { status: "unavailable" as const };
        }
        return {
          status: "committed" as const,
          checkpoint: checkpointFromMetadata(saved, candidate.summary),
          generationProof,
        };
      });
    } catch {
      return { status: "unavailable" as const };
    }
  }

  async function loadWithMode(
    untrustedInput: unknown,
    mode: "source_validated" | "generated",
  ) {
    let capturedInput: unknown;
    try {
      capturedInput = structuredClone(untrustedInput);
    } catch {
      return { status: "invalid_input" as const };
    }
    const parsed = loadInputSchema.safeParse(capturedInput);
    if (!optionsValid || !parsed.success) {
      return { status: "invalid_input" as const };
    }
    const input = parsed.data;
    if (!isOwnerTurn(input.principalId, input.turn)) {
      return { status: "denied" as const };
    }

    try {
      return await options.database.transaction(async (transaction) => {
        const loaded = await loadMappingInTransaction(
          transaction,
          input.principalId,
          input.turn,
        );
        if (loaded.status !== "available") return loaded;
        const assessment = assessCompleteView(
          input.principalId,
          input.turn,
          loaded.view,
        );
        if (assessment.status === "denied") {
          return { status: "denied" as const };
        }
        if (assessment.status === "unavailable") {
          return {
            status:
              assessment.reason === "authority_changed"
                ? ("authority_changed" as const)
                : ("unavailable" as const),
          };
        }
        const readStamp = {
          viewDigest: assessment.viewDigest,
          readThroughSeq: input.turn.readThroughSeq,
        };

        const partition = createPartition(
          fixtureNamespace,
          input.principalId,
          input.turn,
        );
        const [row] = await readCheckpointMetadataUsing(transaction, partition);
        if (!row) {
          return {
            status: "missing" as const,
            expectedRevision: null,
            readStamp,
          };
        }
        const metadata = checkpointMetadataFromRow(row, partition);
        if (!metadata) return { status: "unavailable" as const };
        let generatedProof: PrivateRuntimeCheckpointGenerationProof | null =
          null;
        if (mode === "generated") {
          if (metadata.generationProof === null) {
            return {
              status: "rebuild_required" as const,
              expectedRevision: metadata.revision.toString(),
              reason: "generation_unverified" as const,
              readStamp,
            };
          }
          const stored = storedGenerationProof(metadata, partition);
          if (stored.status !== "valid") {
            return { status: "unavailable" as const };
          }
          generatedProof = stored.proof;
        }
        if (metadata.throughSeq >= BigInt(input.turn.trigger.source.seq)) {
          return {
            status: "rebuild_required" as const,
            expectedRevision: metadata.revision.toString(),
            reason: "trigger_covered" as const,
            readStamp,
          };
        }

        const proof = provePrivateRuntimeCheckpointPrefix(
          loaded.mappingInput,
          metadata.throughSeq.toString(),
        );
        if (proof.status === "denied") {
          return { status: "denied" as const };
        }
        if (proof.status === "unavailable") {
          if (
            proof.reason === "authority_changed" ||
            proof.reason === "execution_unavailable"
          ) {
            return { status: "authority_changed" as const };
          }
          if (proof.reason === "invalid_input") {
            return {
              status: "rebuild_required" as const,
              expectedRevision: metadata.revision.toString(),
              reason: "source_changed" as const,
              readStamp,
            };
          }
          return { status: "unavailable" as const };
        }
        if (
          proof.prefixDigest !== metadata.prefixDigest ||
          !isDeepStrictEqual(proof.sourceRefs, metadata.sourceRefs)
        ) {
          return {
            status: "rebuild_required" as const,
            expectedRevision: metadata.revision.toString(),
            reason: "source_changed" as const,
            readStamp,
          };
        }

        const summary = await readSummaryUsing(
          transaction,
          metadata,
          partition,
          input.principalId,
          input.turn,
        );
        if (summary === null) {
          const claimStatus = await activeClaimStatusUsing(
            transaction,
            fixtureNamespace,
            input.principalId,
            input.turn,
          );
          return claimStatus === "active"
            ? { status: "unavailable" as const }
            : { status: checkpointResultFailure(claimStatus) };
        }
        if (
          mode === "generated" &&
          (generatedProof === null ||
            generatedProof.summaryDigest !==
              privateRuntimeCheckpointSummaryDigest(summary))
        ) {
          return { status: "unavailable" as const };
        }
        if (mode === "generated") {
          return {
            status: "found" as const,
            checkpoint: checkpointFromMetadata(metadata, summary),
            readStamp,
            generationProof: generatedProof,
          };
        }
        return {
          status: "found" as const,
          checkpoint: checkpointFromMetadata(metadata, summary),
          readStamp,
        };
      });
    } catch {
      return { status: "unavailable" as const };
    }
  }

  async function load(untrustedInput: unknown) {
    return loadWithMode(untrustedInput, "source_validated");
  }

  async function loadGenerated(untrustedInput: unknown) {
    return loadWithMode(untrustedInput, "generated");
  }

  return Object.freeze({
    prepare,
    prepareGenerated,
    commit,
    commitGenerated,
    load,
    loadGenerated,
  });
}
