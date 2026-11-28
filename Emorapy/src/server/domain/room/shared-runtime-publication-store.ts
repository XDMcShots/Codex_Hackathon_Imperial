import { createHash, randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";

import { and, asc, desc, eq, gt, lte, sql } from "drizzle-orm";
import { z } from "zod";

import {
  contextSnapshotSchema,
  scopeProjectionSchema,
} from "@/server/ai/conversation-runtime/contracts/context";
import {
  conversationProviderOutcomeSchema,
  type ConversationProviderOutcome,
} from "@/server/ai/conversation-runtime/contracts/outcome";
import {
  sourceRefSchema,
  turnIdentitySchema,
  type SourceRef,
} from "@/server/ai/conversation-runtime/contracts/turn";
import { type ConversationRuntimeNodeRegistrationReceipt } from "@/server/ai/conversation-runtime/contracts/node-registration";
import type { EmorapyDatabase } from "@/server/data/database";
import { repairCases } from "@/server/data/schema/case";
import { providerExposureAttempts } from "@/server/data/schema/provider-operation";
import {
  providerRuntimePublicationBindings,
  providerRuntimeNodeBindings,
} from "@/server/data/schema/provider-runtime";
import { relationshipRooms } from "@/server/data/schema/relationship-room";
import { roomCharterVersions, roomMessages } from "@/server/data/schema/room";
import { aiInterventions } from "@/server/data/schema/shared-ai";
import {
  sharedRuntimeOperations,
  sharedRuntimePublications,
} from "@/server/data/schema/shared-runtime";
import { lockRelationshipAuthorityForCaseUsing } from "@/server/domain/relationship/relationship-authority-lock";
import { deriveRoomMessageSourceTime } from "@/server/domain/room/shared-ai-source-time-authority";
import { loadRoomAuthoritySnapshotUsing } from "@/server/domain/room/room-authority-snapshot";
import { resolveRoomCapabilities } from "@/server/domain/room/room-capability-resolver";
import { authorizeSharedRuntimePublicationUsing } from "@/server/domain/room/shared-runtime-dispatch-authority";
import type { SharedRuntimeRelationshipSupportDigestReader } from "@/server/domain/room/shared-runtime-relationship-support-authority";
import {
  captureSharedRuntimePublicationReceipt,
  sharedRuntimePublicationProducerDigest,
  sharedRuntimeReplyEnvelopeSchema,
  type SharedRuntimePublicationReceipt,
} from "@/server/domain/room/shared-runtime-publication-contract";
import { mapSharedRuntimePublicationRow } from "@/server/domain/room/shared-runtime-publication-read-model";
import { publishFacilitatorRoomMessageUsing } from "@/server/domain/room/facilitator-room-publication";
import {
  conversationRuntimeOutcomeMatchesFirstTerminal,
  readConversationRuntimeAttemptUsing,
} from "@/server/runtime/conversation-runtime-attempt-service";
import {
  loadConversationRuntimeNodeUsing,
  loadRegistrationUsing,
} from "@/server/runtime/conversation-runtime-operation-service";
import { sharedRuntimeHistoryPolicyRevision } from "@/server/domain/room/shared-runtime-history-policy-store";
import type { ConversationRuntimePublicationReadResult } from "@/server/runtime/conversation-runtime-publication-port";

const uuidSchema = z.uuid();
const digestSchema = z.string().regex(/^[a-f0-9]{64}$/);
const identifierSchema = z
  .string()
  .min(1)
  .refine((value) => value.trim().length > 0);
const readStampSchema = z
  .object({
    viewDigest: digestSchema,
    readThroughSeq: z.string().regex(/^(0|[1-9][0-9]*)$/),
  })
  .strict();
const publishInputSchema = z
  .object({
    principalId: uuidSchema,
    workerId: identifierSchema,
    turn: turnIdentitySchema,
    scope: scopeProjectionSchema,
    snapshot: contextSnapshotSchema,
    readStamp: readStampSchema,
    outcome: conversationProviderOutcomeSchema,
  })
  .strict();
const readInputSchema = z
  .object({
    principalId: uuidSchema,
    threadId: uuidSchema,
    operationId: uuidSchema,
  })
  .strict();
const scopedReadInputSchema = readInputSchema
  .extend({
    fixtureNamespace: z.string().refine((value) => value.trim().length > 0),
  })
  .strict();
const publishedIntakeInputSchema = z
  .object({
    fixtureNamespace: z.string().refine((value) => value.trim().length > 0),
    roomId: uuidSchema,
    caseId: uuidSchema,
    epoch: z.string().regex(/^[1-9][0-9]*$/),
    afterOutputSeq: z.string().regex(/^(0|[1-9][0-9]*)$/),
    throughOutputSeq: z.string().regex(/^(0|[1-9][0-9]*)$/),
    pageSize: z.number().int().min(1).max(8).optional(),
  })
  .strict();

type Transaction = Parameters<Parameters<EmorapyDatabase["transaction"]>[0]>[0];
type PublishInput = z.infer<typeof publishInputSchema>;
type ReplyOutcome = Extract<ConversationProviderOutcome, { kind: "reply" }>;
type ReplyPublishInput = Omit<PublishInput, "outcome"> & {
  outcome: ReplyOutcome;
};
export type SharedRuntimePublishedIntakeMetadata = Readonly<{
  receiptId: string;
  operationId: string;
  actorId: string;
  attemptId: string;
  runtimeRevision: string;
  policyRevision: string;
  outputMessageId: string;
  outputSequence: string;
}>;
export type SharedRuntimePublishedIntakeResult =
  | Readonly<{
      status: "available";
      publications: readonly SharedRuntimePublishedIntakeMetadata[];
      nextAfterOutputSeq: string | null;
    }>
  | Readonly<{ status: "empty" | "invalid_input" | "unavailable" }>;
type PublicationFailure =
  | "invalid_input"
  | "denied"
  | "not_found"
  | "conflict"
  | "authority_changed"
  | "unavailable";
type DependencyHashRow = Readonly<{
  id: string;
  room_id: string | null;
  author_type: string;
  author_user_id: string | null;
  message_type: string;
  facilitator_requested: boolean;
  message_sequence: string | null;
  version: string;
  source_author_future_use_version: string | null;
  status: string;
  invalidated_at: string | null;
  invalidated_by_operation_id: string | null;
  content_hash: string;
}>;

export type CreateSharedRuntimePublicationStoreOptions = Readonly<{
  database: EmorapyDatabase;
  fixtureNamespace: string;
  supportedPublicationRuntimeRevisions: readonly string[];
  createId?: () => string;
  readRelationshipSupportDigestUsing?: SharedRuntimeRelationshipSupportDigestReader;
}>;

export type SharedRuntimePublicationStoreResult =
  | Readonly<{
      status: "published" | "replayed";
      receipt: SharedRuntimePublicationReceipt;
      outputMessageId: string;
    }>
  | Readonly<{ status: PublicationFailure }>;

class AbortPublication extends Error {
  constructor(readonly status: PublicationFailure) {
    super(status);
    this.name = "AbortPublication";
  }
}

function abort(status: PublicationFailure): never {
  throw new AbortPublication(status);
}

function capturePublishInput(untrusted: unknown): PublishInput | null {
  try {
    const cloned = structuredClone(untrusted);
    const parsed = publishInputSchema.safeParse(cloned);
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

function sha256Utf8(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function publicationInputMatches(
  receipt: SharedRuntimePublicationReceipt,
  input: ReplyPublishInput,
): boolean {
  const participants = [...input.turn.participants].sort();
  return (
    receipt.fixtureNamespace.length > 0 &&
    receipt.operationId === input.turn.operationId &&
    receipt.roomId === input.turn.threadId &&
    receipt.actorId === input.principalId &&
    receipt.epoch === input.turn.epoch &&
    isDeepStrictEqual(receipt.participantUserIds, participants) &&
    receipt.runtimeRevision === input.turn.runtimeRevision &&
    receipt.policyRevision === input.turn.policyRevision &&
    receipt.snapshotId === input.snapshot.snapshotId &&
    receipt.scopeDigest === input.readStamp.viewDigest &&
    receipt.sourceManifestDigest === input.snapshot.manifestDigest &&
    receipt.readThroughSeq === input.turn.readThroughSeq &&
    isDeepStrictEqual(receipt.trigger, input.turn.trigger.source) &&
    isDeepStrictEqual(receipt.dependencies, input.snapshot.dependencies) &&
    input.scope.result === "allowed" &&
    input.scope.purpose === "conversation" &&
    input.scope.threadId === receipt.roomId &&
    input.scope.epoch === receipt.epoch &&
    input.scope.relationshipId === receipt.relationshipId &&
    isDeepStrictEqual([...input.scope.audience].sort(), participants) &&
    input.scope.authorityRevisions.membership ===
      input.turn.authority.membershipRevision &&
    input.scope.authorityRevisions.eligibility ===
      input.turn.authority.eligibilityRevision &&
    isDeepStrictEqual(input.scope.dependencyRefs, receipt.dependencies) &&
    input.scope.scopeDigest === receipt.scopeDigest &&
    input.outcome.reply.operationId === receipt.operationId &&
    input.outcome.reply.snapshotId === receipt.snapshotId &&
    input.outcome.reply.replyToTriggerId === receipt.trigger.sourceId &&
    input.outcome.reply.text.length > 0 &&
    sha256Utf8(input.outcome.reply.text) === receipt.outputContentHash
  );
}

function sourceRefFromHashRow(row: DependencyHashRow): SourceRef | null {
  if (row.room_id === null || row.message_sequence === null) return null;
  const eligibilityRevision = row.source_author_future_use_version;
  if (
    eligibilityRevision === null ||
    !/^(0|[1-9][0-9]*)$/.test(eligibilityRevision) ||
    !/^[1-9][0-9]*$/.test(row.message_sequence) ||
    !/^[1-9][0-9]*$/.test(row.version)
  ) {
    return null;
  }
  const author =
    row.author_type === "human" && row.author_user_id !== null
      ? { kind: "human" as const, actorId: row.author_user_id }
      : row.author_type === "shared_facilitator" && row.author_user_id === null
        ? { kind: "assistant" as const, actorId: null }
        : null;
  if (author === null) return null;
  const parsed = sourceRefSchema.safeParse({
    threadId: row.room_id,
    sourceId: row.id,
    revision: row.version,
    seq: row.message_sequence,
    author,
    eligibilityRevision,
  });
  return parsed.success ? parsed.data : null;
}

export async function readSharedRuntimeDependencyHashesUsing(
  transaction: Transaction,
  input: Readonly<{
    fixtureNamespace: string;
    caseId: string;
    roomId: string;
    refs: readonly SourceRef[];
  }>,
): Promise<Readonly<Record<string, string>> | null> {
  const hashes: Record<string, string> = {};
  const refsById = new Map(input.refs.map((ref) => [ref.sourceId, ref]));
  if (refsById.size !== input.refs.length) return null;

  for (let offset = 0; offset < input.refs.length; offset += 64) {
    const batch = input.refs.slice(offset, offset + 64);
    if (batch.length === 0) continue;
    const result = await transaction.execute<DependencyHashRow>(sql`
      select id::text as id,
        room_id::text as room_id,
        author_type::text as author_type,
        author_user_id::text as author_user_id,
        message_type,
        facilitator_requested,
        message_sequence::text as message_sequence,
        version::text as version,
        source_author_future_use_version::text as source_author_future_use_version,
        status::text as status,
        invalidated_at::text as invalidated_at,
        invalidated_by_operation_id::text as invalidated_by_operation_id,
        encode(sha256(convert_to(display_content, 'UTF8')), 'hex') as content_hash
      from room_messages
      where fixture_namespace = ${input.fixtureNamespace}
        and case_id = ${input.caseId}::uuid
        and room_id = ${input.roomId}::uuid
        and id in (${sql.join(
          batch.map((ref) => sql`${ref.sourceId}::uuid`),
          sql`, `,
        )})
    `);
    if (result.rows.length !== batch.length) return null;
    for (const row of result.rows) {
      const expected = refsById.get(row.id);
      const actual = sourceRefFromHashRow(row);
      if (
        !expected ||
        !actual ||
        !isDeepStrictEqual(expected, actual) ||
        actual.threadId !== input.roomId ||
        row.status !== "saved" ||
        row.invalidated_at !== null ||
        row.invalidated_by_operation_id !== null ||
        (row.author_type === "human" && row.message_type !== "human") ||
        (row.author_type === "shared_facilitator" &&
          (row.message_type !== "facilitator_intervention" ||
            row.facilitator_requested)) ||
        !digestSchema.safeParse(row.content_hash).success
      ) {
        return null;
      }
      hashes[row.id] = row.content_hash;
    }
  }
  if (Object.keys(hashes).length !== input.refs.length) return null;
  return Object.freeze(hashes);
}

async function databaseNowUsing(
  transaction: Transaction,
): Promise<Date | null> {
  const result = await transaction.execute<{ now: string }>(sql`
    select date_trunc('milliseconds', clock_timestamp())::text as now
  `);
  const value = result.rows[0]?.now;
  if (typeof value !== "string" || !Number.isFinite(Date.parse(value))) {
    return null;
  }
  return new Date(value);
}

function containsSourceRef(
  refs: readonly SourceRef[],
  expected: SourceRef,
): boolean {
  return refs.some((ref) => isDeepStrictEqual(ref, expected));
}

function registrationIdentity(
  registration: Extract<
    Awaited<ReturnType<typeof loadRegistrationUsing>>,
    { status: "found" }
  >["receipt"],
  node: ConversationRuntimeNodeRegistrationReceipt,
) {
  return {
    operationId: registration.operationId,
    graphId: registration.graphId,
    nodeId: node.nodeId,
    scopeKeyDigest: registration.scopeKeyDigest,
    snapshotId: node.snapshotId,
    requestDigest: node.binding.requestDigest,
    profileDigest: node.profile.digest,
    expectedAuthorizationRevision: registration.authorization.revision,
  } as const;
}

async function publishedReceiptUsing(
  transaction: Transaction,
  fixtureNamespace: string,
  input: ReplyPublishInput,
  receiptId: string,
): Promise<Readonly<{
  status: "displayed" | "invalidated";
  receipt: SharedRuntimePublicationReceipt;
  outputMessageId: string;
}> | null> {
  const [row] = await transaction
    .select()
    .from(sharedRuntimePublications)
    .where(
      and(
        eq(sharedRuntimePublications.fixtureNamespace, fixtureNamespace),
        eq(sharedRuntimePublications.receiptId, receiptId),
        eq(sharedRuntimePublications.actorUserId, input.principalId),
        eq(sharedRuntimePublications.roomId, input.turn.threadId),
      ),
    )
    .limit(1);
  if (!row) return null;

  let receipt: SharedRuntimePublicationReceipt;
  try {
    receipt = mapSharedRuntimePublicationRow(row);
  } catch {
    return null;
  }
  const [operation] = await transaction
    .select()
    .from(sharedRuntimeOperations)
    .where(
      and(
        eq(sharedRuntimeOperations.fixtureNamespace, fixtureNamespace),
        eq(sharedRuntimeOperations.operationId, receipt.operationId),
      ),
    )
    .limit(1);
  if (
    !operation ||
    operation.executionKind !== "conversation_runtime" ||
    operation.state !== "completed" ||
    operation.actorUserId !== input.principalId ||
    operation.roomId !== receipt.roomId ||
    operation.caseId !== receipt.caseId ||
    operation.relationshipId !== receipt.relationshipId ||
    operation.operationKey !== input.turn.operationKey ||
    operation.requestDigest !== input.turn.requestDigest ||
    operation.epoch.toString() !== receipt.epoch ||
    operation.historyPolicyRevision !== receipt.historyPolicyRevision ||
    operation.historyStartSequence.toString() !==
      receipt.historyStartSequence ||
    operation.readThroughSeq?.toString() !== receipt.readThroughSeq ||
    operation.runtimeRevision !== receipt.runtimeRevision ||
    operation.policyRevision !== receipt.policyRevision ||
    operation.fence?.toString() !== input.turn.authority.fence ||
    operation.membershipRevision?.toString() !==
      input.turn.authority.membershipRevision ||
    operation.eligibilityRevision?.toString() !==
      input.turn.authority.eligibilityRevision ||
    operation.sourceMessageId !== receipt.trigger.sourceId ||
    operation.triggerSeq.toString() !== receipt.trigger.seq ||
    operation.triggerRevision.toString() !== receipt.trigger.revision ||
    operation.triggerEligibilityRevision.toString() !==
      receipt.trigger.eligibilityRevision ||
    !isDeepStrictEqual(
      [...operation.participantUserIds].sort(),
      receipt.participantUserIds,
    ) ||
    !publicationInputMatches(receipt, input)
  ) {
    return null;
  }
  const [message] = await transaction
    .select()
    .from(roomMessages)
    .where(
      and(
        eq(roomMessages.fixtureNamespace, fixtureNamespace),
        eq(roomMessages.caseId, receipt.caseId),
        eq(roomMessages.roomId, receipt.roomId),
        eq(roomMessages.id, receipt.outputMessageId),
      ),
    )
    .limit(1);
  const [intervention] = await transaction
    .select()
    .from(aiInterventions)
    .where(
      and(
        eq(aiInterventions.fixtureNamespace, fixtureNamespace),
        eq(aiInterventions.id, receipt.operationId),
      ),
    )
    .limit(1);
  if (
    !message ||
    !intervention ||
    message.authorType !== "shared_facilitator" ||
    message.messageType !== "facilitator_intervention" ||
    message.status !== "saved" ||
    message.version.toString() !== receipt.outputRevision ||
    message.messageSequence?.toString() !== receipt.outputSequence ||
    message.displayContent !== input.outcome.reply.text ||
    sha256Utf8(message.displayContent) !== receipt.outputContentHash ||
    message.producingModelCompatibilityDigest !==
      sharedRuntimePublicationProducerDigest(receipt) ||
    intervention.output === null ||
    !isDeepStrictEqual(intervention.output, {
      schemaVersion: "shared_runtime_reply/1",
      receiptId: receipt.receiptId,
      outcome: input.outcome,
    })
  ) {
    return null;
  }
  if (
    message.invalidatedAt !== null ||
    message.invalidatedByOperationId !== null ||
    intervention.status === "invalidated" ||
    intervention.invalidatedAt !== null ||
    intervention.invalidatedByOperationId !== null
  ) {
    return {
      status: "invalidated",
      receipt,
      outputMessageId: receipt.outputMessageId,
    };
  }
  if (intervention.status !== "displayed") return null;
  return {
    status: "displayed",
    receipt,
    outputMessageId: receipt.outputMessageId,
  };
}

function getPostgresCode(error: unknown): string | null {
  const visited = new Set<object>();
  let current: unknown = error;
  while (typeof current === "object" && current !== null) {
    if (visited.has(current)) return null;
    visited.add(current);
    if ("code" in current && typeof current.code === "string") {
      return current.code;
    }
    if (!("cause" in current)) return null;
    current = current.cause;
  }
  return null;
}

export async function readSharedRuntimePublicationUsing(
  transaction: Transaction,
  untrustedInput: unknown,
): Promise<
  ConversationRuntimePublicationReadResult<SharedRuntimePublicationReceipt>
> {
  let input: z.infer<typeof scopedReadInputSchema>;
  try {
    const parsed = scopedReadInputSchema.safeParse(
      structuredClone(untrustedInput),
    );
    if (!parsed.success) return { status: "not_found" };
    input = parsed.data;
  } catch {
    return { status: "not_found" };
  }
  const { fixtureNamespace } = input;

  try {
    const [row] = await transaction
      .select()
      .from(sharedRuntimePublications)
      .where(
        and(
          eq(sharedRuntimePublications.fixtureNamespace, fixtureNamespace),
          eq(sharedRuntimePublications.actorUserId, input.principalId),
          eq(sharedRuntimePublications.roomId, input.threadId),
          eq(sharedRuntimePublications.operationId, input.operationId),
        ),
      )
      .limit(1);
    if (!row) return { status: "not_found" as const };

    let receipt: SharedRuntimePublicationReceipt;
    try {
      receipt = mapSharedRuntimePublicationRow(row);
    } catch {
      return { status: "unavailable" as const };
    }
    const registrationLookup = await loadRegistrationUsing(
      transaction,
      fixtureNamespace,
      receipt.operationId,
    );
    if (registrationLookup.status !== "found") {
      return { status: "unavailable" as const };
    }
    const registration = registrationLookup.receipt;
    if (
      registration.operationId !== receipt.operationId ||
      registration.graphId !== receipt.graphId
    ) {
      return { status: "unavailable" as const };
    }
    const nodeLookup = await loadConversationRuntimeNodeUsing(
      transaction,
      fixtureNamespace,
      registration,
      receipt.nodeId,
    );
    if (nodeLookup.status !== "found") {
      return { status: "unavailable" as const };
    }
    const node = nodeLookup.node;
    const attemptRead = await readConversationRuntimeAttemptUsing(transaction, {
      fixtureNamespace,
      operationId: receipt.operationId,
      nodeId: receipt.nodeId,
    });
    if (attemptRead.status !== "found") {
      return { status: "unavailable" as const };
    }
    const providerReceipt = attemptRead.receipt;
    const admission = providerReceipt.admission;
    const firstTerminal = providerReceipt.firstTerminal;
    const publicationBinding = providerReceipt.publicationBinding;
    const [operation] = await transaction
      .select()
      .from(sharedRuntimeOperations)
      .where(
        and(
          eq(sharedRuntimeOperations.fixtureNamespace, fixtureNamespace),
          eq(sharedRuntimeOperations.operationId, receipt.operationId),
        ),
      )
      .limit(1);
    if (
      !operation ||
      operation.executionKind !== "conversation_runtime" ||
      operation.state !== "completed" ||
      operation.roomId !== receipt.roomId ||
      operation.caseId !== receipt.caseId ||
      operation.relationshipId !== receipt.relationshipId ||
      operation.actorUserId !== receipt.actorId ||
      operation.sourceMessageId !== receipt.trigger.sourceId ||
      operation.epoch.toString() !== receipt.epoch ||
      operation.historyPolicyRevision !== receipt.historyPolicyRevision ||
      operation.historyStartSequence.toString() !==
        receipt.historyStartSequence ||
      operation.readThroughSeq?.toString() !== receipt.readThroughSeq ||
      operation.runtimeRevision !== receipt.runtimeRevision ||
      operation.policyRevision !== receipt.policyRevision ||
      operation.triggerSeq.toString() !== receipt.trigger.seq ||
      operation.triggerRevision.toString() !== receipt.trigger.revision ||
      operation.triggerEligibilityRevision.toString() !==
        receipt.trigger.eligibilityRevision ||
      operation.operationKey !==
        `shared_direct_mention:${receipt.trigger.sourceId}` ||
      operation.fence?.toString() !== admission.authorityProof.executionFence ||
      !isDeepStrictEqual(
        [...operation.participantUserIds].sort(),
        receipt.participantUserIds,
      )
    ) {
      return { status: "unavailable" as const };
    }
    const roomAuthority = await loadRoomAuthoritySnapshotUsing(
      transaction,
      fixtureNamespace,
      input.principalId,
      input.threadId,
    );
    if (
      roomAuthority === null ||
      roomAuthority.caseId !== receipt.caseId ||
      roomAuthority.relationshipId !== receipt.relationshipId ||
      resolveRoomCapabilities(roomAuthority).history.visibility !== "full"
    ) {
      return { status: "denied" as const };
    }

    const [message] = await transaction
      .select()
      .from(roomMessages)
      .where(
        and(
          eq(roomMessages.fixtureNamespace, fixtureNamespace),
          eq(roomMessages.caseId, receipt.caseId),
          eq(roomMessages.roomId, receipt.roomId),
          eq(roomMessages.id, receipt.outputMessageId),
        ),
      )
      .limit(1);
    const [intervention] = await transaction
      .select()
      .from(aiInterventions)
      .where(
        and(
          eq(aiInterventions.fixtureNamespace, fixtureNamespace),
          eq(aiInterventions.id, receipt.operationId),
          eq(aiInterventions.caseId, receipt.caseId),
          eq(aiInterventions.actorUserId, receipt.actorId),
        ),
      )
      .limit(1);
    if (
      !message ||
      !intervention ||
      message.authorType !== "shared_facilitator" ||
      message.authorUserId !== null ||
      message.messageType !== "facilitator_intervention" ||
      message.status !== "saved" ||
      message.version.toString() !== receipt.outputRevision ||
      message.messageSequence?.toString() !== receipt.outputSequence ||
      message.sourceAuthorFutureUseVersion?.toString() !==
        receipt.outputEligibilityRevision ||
      message.producingModelCompatibilityDigest !==
        sharedRuntimePublicationProducerDigest(receipt) ||
      sha256Utf8(message.displayContent) !== receipt.outputContentHash ||
      intervention.executionKind !== "conversation_runtime" ||
      intervention.returnedModel !== null ||
      intervention.latencyMs !== null
    ) {
      return { status: "unavailable" as const };
    }
    const envelope = sharedRuntimeReplyEnvelopeSchema.safeParse(
      intervention.output,
    );
    if (
      !envelope.success ||
      envelope.data.receiptId !== receipt.receiptId ||
      envelope.data.outcome.kind !== "reply" ||
      envelope.data.outcome.reply.text !== message.displayContent ||
      envelope.data.outcome.reply.operationId !== receipt.operationId ||
      envelope.data.outcome.reply.snapshotId !== receipt.snapshotId ||
      envelope.data.outcome.reply.replyToTriggerId !== receipt.trigger.sourceId
    ) {
      return { status: "unavailable" as const };
    }
    if (
      node.nodeId !== receipt.nodeId ||
      node.snapshotId !== receipt.snapshotId ||
      node.binding.requestKind !== "conversation" ||
      (node.purpose !== "reply" && node.purpose !== "tool_continuation") ||
      admission.operationId !== receipt.operationId ||
      admission.graphId !== receipt.graphId ||
      admission.nodeId !== receipt.nodeId ||
      admission.attemptId !== receipt.attemptId ||
      admission.registrationDigest !== registration.registrationDigest ||
      admission.authorizationRevision !== registration.authorization.revision ||
      admission.profileDigest !== node.profile.digest ||
      admission.requestDigest !== node.binding.requestDigest ||
      admission.authorityProof.scopeKeyDigest !== registration.scopeKeyDigest ||
      admission.snapshotId !== receipt.snapshotId ||
      admission.authorityProof.authorityDigest !==
        receipt.dispatchAuthorityDigest ||
      firstTerminal === null ||
      firstTerminal.eventDigest !== receipt.resultEventDigest ||
      firstTerminal.payload.resultDigest !== receipt.resultDigest ||
      firstTerminal.payload.source !== "provider" ||
      firstTerminal.payload.outcomeKind !== "reply" ||
      providerReceipt.eventDigest !== receipt.admissionEventDigest ||
      providerReceipt.nativeState.providerOutcome !== "runtime_known" ||
      providerReceipt.nativeState.validationOutcome !== "validated" ||
      providerReceipt.nativeState.publicationOutcome !== "published" ||
      publicationBinding === null ||
      publicationBinding.publicationKind !== "shared_reply" ||
      publicationBinding.publicationReceiptId !== receipt.receiptId ||
      publicationBinding.resultEventDigest !== receipt.resultEventDigest ||
      !conversationRuntimeOutcomeMatchesFirstTerminal(
        envelope.data.outcome,
        providerReceipt,
        node.profile,
      )
    ) {
      return { status: "unavailable" as const };
    }
    if (
      message.invalidatedAt !== null ||
      message.invalidatedByOperationId !== null ||
      intervention.status === "invalidated" ||
      intervention.invalidatedAt !== null ||
      intervention.invalidatedByOperationId !== null
    ) {
      return { status: "denied" as const };
    }
    if (intervention.status !== "displayed") {
      return { status: "unavailable" as const };
    }
    return {
      status: "found" as const,
      receipt,
      outputMessageId: receipt.outputMessageId,
      provider: { node, attempt: providerReceipt },
    };
  } catch {
    return { status: "unavailable" };
  }
}

/** Reads a bounded page of published Room output metadata without loading text or source references. */
export async function readSharedRuntimePublishedIntakeUsing(
  transaction: Transaction,
  untrustedInput: unknown,
): Promise<SharedRuntimePublishedIntakeResult> {
  let input: z.infer<typeof publishedIntakeInputSchema>;
  let afterOutputSequence: bigint;
  let throughOutputSequence: bigint;
  let epoch: bigint;
  try {
    const parsed = publishedIntakeInputSchema.safeParse(
      structuredClone(untrustedInput),
    );
    if (!parsed.success) return { status: "invalid_input" };
    input = parsed.data;
    afterOutputSequence = BigInt(input.afterOutputSeq);
    throughOutputSequence = BigInt(input.throughOutputSeq);
    epoch = BigInt(input.epoch);
    const maxPostgresBigint = 9_223_372_036_854_775_807n;
    if (
      afterOutputSequence > throughOutputSequence ||
      throughOutputSequence > maxPostgresBigint ||
      epoch > maxPostgresBigint
    ) {
      return { status: "invalid_input" };
    }
    if (afterOutputSequence === throughOutputSequence) {
      return { status: "empty" };
    }
  } catch {
    return { status: "invalid_input" };
  }

  const pageSize = input.pageSize ?? 8;
  try {
    const rows = await transaction
      .select({
        receiptId: sharedRuntimePublications.receiptId,
        operationId: sharedRuntimePublications.operationId,
        actorId: sharedRuntimePublications.actorUserId,
        attemptId: sharedRuntimePublications.attemptId,
        runtimeRevision: sharedRuntimePublications.runtimeRevision,
        policyRevision: sharedRuntimePublications.policyRevision,
        outputMessageId: sharedRuntimePublications.outputMessageId,
        outputSequence: sharedRuntimePublications.outputSequence,
      })
      .from(sharedRuntimePublications)
      .where(
        and(
          eq(
            sharedRuntimePublications.fixtureNamespace,
            input.fixtureNamespace,
          ),
          eq(sharedRuntimePublications.roomId, input.roomId),
          eq(sharedRuntimePublications.caseId, input.caseId),
          eq(sharedRuntimePublications.epoch, epoch),
          gt(sharedRuntimePublications.outputSequence, afterOutputSequence),
          lte(sharedRuntimePublications.outputSequence, throughOutputSequence),
        ),
      )
      .orderBy(asc(sharedRuntimePublications.outputSequence))
      .limit(pageSize + 1);
    if (rows.length === 0) return { status: "empty" };

    const pageRows = rows.slice(0, pageSize);
    const publications: SharedRuntimePublishedIntakeMetadata[] = pageRows.map(
      (row) => ({
        receiptId: row.receiptId,
        operationId: row.operationId,
        actorId: row.actorId,
        attemptId: row.attemptId,
        runtimeRevision: row.runtimeRevision,
        policyRevision: row.policyRevision,
        outputMessageId: row.outputMessageId,
        outputSequence: row.outputSequence.toString(),
      }),
    );
    const nextAfterOutputSeq =
      rows.length > pageSize
        ? (publications.at(-1)?.outputSequence ?? null)
        : null;
    return {
      status: "available",
      publications,
      nextAfterOutputSeq,
    };
  } catch {
    return { status: "unavailable" };
  }
}

export function createSharedRuntimePublicationStore(
  options: CreateSharedRuntimePublicationStoreOptions,
) {
  const database = options.database;
  const fixtureNamespace = options.fixtureNamespace;
  const supportedPublicationRuntimeRevisions = Object.freeze([
    ...options.supportedPublicationRuntimeRevisions,
  ]);
  const createId = options.createId ?? randomUUID;
  const { readRelationshipSupportDigestUsing } = options;
  const optionsValid =
    fixtureNamespace.trim().length > 0 &&
    supportedPublicationRuntimeRevisions.length > 0 &&
    supportedPublicationRuntimeRevisions.every(
      (revision) => revision.trim().length > 0,
    );

  async function replayExistingUsing(
    transaction: Transaction,
    input: ReplyPublishInput,
    attemptId: string,
    node: ConversationRuntimeNodeRegistrationReceipt,
  ): Promise<SharedRuntimePublicationStoreResult> {
    const attemptRead = await readConversationRuntimeAttemptUsing(transaction, {
      fixtureNamespace,
      operationId: input.turn.operationId,
      nodeId: node.nodeId,
    });
    if (
      attemptRead.status !== "found" ||
      attemptRead.receipt.admission.attemptId !== attemptId ||
      attemptRead.receipt.admission.nodeId !== node.nodeId ||
      attemptRead.receipt.publicationBinding === null ||
      attemptRead.receipt.publicationBinding.publicationKind !==
        "shared_reply" ||
      attemptRead.receipt.nativeState.providerOutcome !== "runtime_known" ||
      attemptRead.receipt.nativeState.validationOutcome !== "validated" ||
      attemptRead.receipt.nativeState.publicationOutcome !== "published" ||
      !conversationRuntimeOutcomeMatchesFirstTerminal(
        input.outcome,
        attemptRead.receipt,
        node.profile,
      )
    ) {
      abort("conflict");
    }
    const publication = await publishedReceiptUsing(
      transaction,
      fixtureNamespace,
      input,
      attemptRead.receipt.publicationBinding.publicationReceiptId,
    );
    if (
      publication === null ||
      attemptRead.receipt.publicationBinding.resultEventDigest !==
        attemptRead.receipt.firstTerminal?.eventDigest ||
      publication.receipt.dispatchAuthorityDigest !==
        attemptRead.receipt.admission.authorityProof.authorityDigest
    ) {
      abort("conflict");
    }
    if (publication.status === "invalidated") abort("denied");
    return {
      status: "replayed",
      receipt: publication.receipt,
      outputMessageId: publication.outputMessageId,
    };
  }

  async function publish(
    untrustedInput: unknown,
  ): Promise<SharedRuntimePublicationStoreResult> {
    if (!optionsValid) return { status: "unavailable" };
    const input = capturePublishInput(untrustedInput);
    if (input === null) return { status: "invalid_input" };
    if (
      input.turn.mode !== "shared" ||
      input.turn.actorId !== input.principalId ||
      !supportedPublicationRuntimeRevisions.includes(
        input.turn.runtimeRevision,
      ) ||
      input.turn.participants.length !== 2 ||
      !input.turn.participants.includes(input.principalId) ||
      input.turn.trigger.kind !== "shared_direct_mention"
    ) {
      return { status: "denied" };
    }
    if (input.outcome.kind !== "reply") return { status: "conflict" };
    const replyInput: ReplyPublishInput = { ...input, outcome: input.outcome };
    if (
      replyInput.outcome.observation.schemaVersion !== "attempt/2" ||
      (replyInput.outcome.observation.purpose !== "reply" &&
        replyInput.outcome.observation.purpose !== "tool_continuation") ||
      replyInput.outcome.reply.proposedCaseDelta !== null ||
      replyInput.outcome.reply.operationId !== input.turn.operationId ||
      replyInput.outcome.reply.attemptId.trim().length === 0 ||
      replyInput.outcome.reply.snapshotId !== input.snapshot.snapshotId ||
      replyInput.outcome.reply.replyToTriggerId !==
        input.turn.trigger.source.sourceId ||
      Array.from(replyInput.outcome.reply.text).length > 4000 ||
      !replyInput.outcome.reply.citedSourceRefs.every((ref) =>
        containsSourceRef(input.snapshot.dependencies, ref),
      ) ||
      !isDeepStrictEqual(
        input.snapshot.dependencies,
        input.scope.dependencyRefs,
      )
    ) {
      return { status: "conflict" };
    }

    try {
      return await database.transaction(async (transaction) => {
        await transaction.execute(
          sql`SET TRANSACTION ISOLATION LEVEL READ COMMITTED`,
        );
        const registrationLookup = await loadRegistrationUsing(
          transaction,
          fixtureNamespace,
          input.turn.operationId,
        );
        if (registrationLookup.status === "not_found") abort("not_found");
        if (
          registrationLookup.status === "foreign_lane" ||
          registrationLookup.status !== "found"
        ) {
          abort("unavailable");
        }
        const registration = registrationLookup.receipt;
        const [attemptRow] = await transaction
          .select()
          .from(providerExposureAttempts)
          .where(
            and(
              eq(providerExposureAttempts.fixtureNamespace, fixtureNamespace),
              eq(providerExposureAttempts.graphId, registration.graphId),
              eq(
                providerExposureAttempts.attemptId,
                replyInput.outcome.observation.attemptId,
              ),
            ),
          )
          .limit(1);
        if (!attemptRow) abort("not_found");
        const nodeLookup = await loadConversationRuntimeNodeUsing(
          transaction,
          fixtureNamespace,
          registration,
          attemptRow.nodeId,
        );
        if (nodeLookup.status !== "found") {
          abort(
            nodeLookup.status === "not_found" ? "not_found" : "unavailable",
          );
        }
        const node = nodeLookup.node;
        if (
          attemptRow.attemptId !== replyInput.outcome.observation.attemptId ||
          attemptRow.nodeId !== node.nodeId ||
          node.binding.requestKind !== "conversation" ||
          node.purpose !== replyInput.outcome.observation.purpose ||
          (node.purpose !== "reply" && node.purpose !== "tool_continuation") ||
          node.snapshotId !== input.snapshot.snapshotId
        ) {
          abort("conflict");
        }
        const [tailNode] = await transaction
          .select({ nodeId: providerRuntimeNodeBindings.nodeId })
          .from(providerRuntimeNodeBindings)
          .where(
            and(
              eq(
                providerRuntimeNodeBindings.fixtureNamespace,
                fixtureNamespace,
              ),
              eq(providerRuntimeNodeBindings.graphId, registration.graphId),
            ),
          )
          .orderBy(desc(providerRuntimeNodeBindings.ordinal))
          .limit(1);
        if (tailNode?.nodeId !== node.nodeId) abort("conflict");

        const identity = registrationIdentity(registration, node);
        const [existingBinding] = await transaction
          .select()
          .from(providerRuntimePublicationBindings)
          .where(
            and(
              eq(
                providerRuntimePublicationBindings.fixtureNamespace,
                fixtureNamespace,
              ),
              eq(
                providerRuntimePublicationBindings.attemptId,
                attemptRow.attemptId,
              ),
            ),
          )
          .limit(1);
        if (existingBinding) {
          if (existingBinding.publicationKind !== "shared_reply") {
            abort("conflict");
          }
          const roomAuthority = await loadRoomAuthoritySnapshotUsing(
            transaction,
            fixtureNamespace,
            input.principalId,
            input.turn.threadId,
          );
          if (
            roomAuthority === null ||
            resolveRoomCapabilities(roomAuthority).history.visibility !== "full"
          ) {
            abort("denied");
          }
          return replayExistingUsing(
            transaction,
            replyInput,
            attemptRow.attemptId,
            node,
          );
        }

        const authorization = await authorizeSharedRuntimePublicationUsing(
          transaction,
          {
            fixtureNamespace,
            principalId: input.principalId,
            workerId: input.workerId,
            turn: input.turn,
            scope: input.scope,
            snapshot: input.snapshot,
            readStamp: input.readStamp,
          },
          identity,
          readRelationshipSupportDigestUsing,
        );
        if (authorization.status !== "authorized") {
          abort(authorization.status);
        }
        if (
          authorization.operation.operationId !== input.turn.operationId ||
          authorization.operation.actorUserId !== input.principalId ||
          authorization.operation.workerId !== input.workerId ||
          authorization.operation.state !== "effect_pending" ||
          authorization.operation.fence === null ||
          authorization.operation.leaseExpiresAt === null ||
          authorization.operation.claimedRunStartedAt === null ||
          authorization.operation.executionAuthorityDigest === null ||
          !isDeepStrictEqual(
            authorization.eligibleRefs,
            input.snapshot.dependencies,
          )
        ) {
          abort("authority_changed");
        }

        const relationshipId = await lockRelationshipAuthorityForCaseUsing(
          transaction,
          fixtureNamespace,
          authorization.caseId,
        );
        if (relationshipId !== authorization.relationshipId) {
          abort("authority_changed");
        }
        const [lockedCase] = await transaction
          .select()
          .from(repairCases)
          .where(
            and(
              eq(repairCases.fixtureNamespace, fixtureNamespace),
              eq(repairCases.id, authorization.caseId),
              eq(repairCases.relationshipId, relationshipId),
            ),
          )
          .for("update")
          .limit(1);
        if (!lockedCase) abort("not_found");
        if (lockedCase.status !== "room_active") abort("denied");
        if (
          !Number.isSafeInteger(lockedCase.version) ||
          lockedCase.version <= 0
        ) {
          abort("unavailable");
        }
        const [room] = await transaction
          .select()
          .from(relationshipRooms)
          .where(
            and(
              eq(relationshipRooms.fixtureNamespace, fixtureNamespace),
              eq(relationshipRooms.id, input.turn.threadId),
              eq(relationshipRooms.caseId, lockedCase.id),
              eq(relationshipRooms.relationshipId, relationshipId),
            ),
          )
          .for("update")
          .limit(1);
        if (!room) abort("not_found");
        const [operation] = await transaction
          .select()
          .from(sharedRuntimeOperations)
          .where(
            and(
              eq(sharedRuntimeOperations.fixtureNamespace, fixtureNamespace),
              eq(sharedRuntimeOperations.operationId, input.turn.operationId),
              eq(sharedRuntimeOperations.roomId, room.id),
              eq(sharedRuntimeOperations.caseId, lockedCase.id),
              eq(sharedRuntimeOperations.relationshipId, relationshipId),
              eq(sharedRuntimeOperations.actorUserId, input.principalId),
            ),
          )
          .for("update")
          .limit(1);
        if (!operation) abort("not_found");
        const membershipRevision = operation.membershipRevision;
        const eligibilityRevision = operation.eligibilityRevision;
        const claimedRunStartedAt = operation.claimedRunStartedAt;
        if (
          operation.executionKind !== "conversation_runtime" ||
          operation.state !== "effect_pending" ||
          operation.workerId !== input.workerId ||
          operation.fence?.toString() !== input.turn.authority.fence ||
          operation.epoch.toString() !== input.turn.epoch ||
          operation.historyPolicyRevision !==
            sharedRuntimeHistoryPolicyRevision ||
          operation.historyStartSequence.toString() !==
            authorization.operation.historyStartSequence.toString() ||
          operation.readThroughSeq?.toString() !== input.turn.readThroughSeq ||
          membershipRevision === null ||
          eligibilityRevision === null ||
          claimedRunStartedAt === null ||
          operation.executionAuthorityDigest !==
            authorization.operation.executionAuthorityDigest ||
          !operation.leaseExpiresAt ||
          operation.leaseExpiresAt.getTime() !==
            authorization.operation.leaseExpiresAt.getTime()
        ) {
          abort("authority_changed");
        }

        const roomAuthority = await loadRoomAuthoritySnapshotUsing(
          transaction,
          fixtureNamespace,
          input.principalId,
          room.id,
        );
        if (
          roomAuthority === null ||
          resolveRoomCapabilities(roomAuthority).history.visibility !== "full"
        ) {
          abort("denied");
        }
        const [effectiveCharter] = await transaction
          .select()
          .from(roomCharterVersions)
          .where(
            and(
              eq(roomCharterVersions.fixtureNamespace, fixtureNamespace),
              eq(roomCharterVersions.caseId, lockedCase.id),
              eq(roomCharterVersions.roomId, room.id),
              eq(roomCharterVersions.status, "effective"),
            ),
          )
          .limit(1);
        if (
          !effectiveCharter ||
          (effectiveCharter.mode !== "mention" &&
            effectiveCharter.mode !== "guide") ||
          !Number.isSafeInteger(effectiveCharter.version) ||
          effectiveCharter.version < 1
        ) {
          abort("authority_changed");
        }

        const dependencyHashes = await readSharedRuntimeDependencyHashesUsing(
          transaction,
          {
            fixtureNamespace,
            caseId: lockedCase.id,
            roomId: room.id,
            refs: authorization.eligibleRefs,
          },
        );
        if (dependencyHashes === null) abort("authority_changed");
        const triggerRef = input.turn.trigger.source;
        if (!containsSourceRef(authorization.eligibleRefs, triggerRef)) {
          abort("authority_changed");
        }
        const [trigger] = await transaction
          .select()
          .from(roomMessages)
          .where(
            and(
              eq(roomMessages.fixtureNamespace, fixtureNamespace),
              eq(roomMessages.caseId, lockedCase.id),
              eq(roomMessages.roomId, room.id),
              eq(roomMessages.id, triggerRef.sourceId),
            ),
          )
          .limit(1);
        if (
          !trigger ||
          trigger.authorType !== "human" ||
          trigger.authorUserId !== input.principalId ||
          trigger.messageType !== "human" ||
          !trigger.facilitatorRequested ||
          trigger.status !== "saved" ||
          trigger.invalidatedAt !== null ||
          trigger.invalidatedByOperationId !== null ||
          trigger.roomVersion > lockedCase.version ||
          trigger.messageSequence?.toString() !== triggerRef.seq ||
          trigger.version.toString() !== triggerRef.revision ||
          trigger.sourceAuthorFutureUseVersion?.toString() !==
            triggerRef.eligibilityRevision ||
          trigger.sourceAuthorFutureUseState !== "eligible" ||
          trigger.futureSharedAiUseStatus !== "eligible" ||
          dependencyHashes[trigger.id] === undefined
        ) {
          abort("authority_changed");
        }

        const attemptRead = await readConversationRuntimeAttemptUsing(
          transaction,
          {
            fixtureNamespace,
            operationId: input.turn.operationId,
            nodeId: node.nodeId,
          },
        );
        if (attemptRead.status !== "found") {
          abort(
            attemptRead.status === "not_found" ? "not_found" : "unavailable",
          );
        }
        const attemptReceipt = attemptRead.receipt;
        const terminal = attemptReceipt.firstTerminal;
        if (
          attemptReceipt.admission.attemptId !== attemptRow.attemptId ||
          attemptReceipt.admission.nodeId !== node.nodeId ||
          attemptReceipt.admission.purpose !== node.purpose ||
          attemptReceipt.admission.ordinal !== node.ordinal ||
          attemptReceipt.admission.snapshotId !== input.snapshot.snapshotId ||
          terminal === null ||
          terminal.payload.source !== "provider" ||
          terminal.payload.outcomeKind !== "reply" ||
          attemptReceipt.nativeState.providerOutcome !== "runtime_known" ||
          attemptReceipt.nativeState.validationOutcome !== "validated" ||
          attemptReceipt.nativeState.publicationOutcome !== "withheld" ||
          attemptReceipt.publicationBinding !== null ||
          !isDeepStrictEqual(
            attemptReceipt.admission.authorityProof,
            authorization.proof,
          ) ||
          !conversationRuntimeOutcomeMatchesFirstTerminal(
            replyInput.outcome,
            attemptReceipt,
            node.profile,
          )
        ) {
          abort("conflict");
        }

        const now = await databaseNowUsing(transaction);
        if (
          now === null ||
          operation.leaseExpiresAt.getTime() <= now.getTime() ||
          !Number.isSafeInteger(room.messageSequence + 1) ||
          !Number.isSafeInteger(lockedCase.version + 1)
        ) {
          abort("authority_changed");
        }
        const outputMessageId = createId();
        const receiptId = createId();
        const outputContentHash = sha256Utf8(replyInput.outcome.reply.text);
        const dispatchAuthorityDigest =
          attemptReceipt.admission.authorityProof.authorityDigest;
        const producerDigest = sharedRuntimePublicationProducerDigest({
          fixtureNamespace,
          operationId: operation.operationId,
          receiptId,
          roomId: room.id,
          caseId: lockedCase.id,
          relationshipId,
          actorId: input.principalId,
          graphId: registration.graphId,
          nodeId: node.nodeId,
          attemptId: attemptReceipt.admission.attemptId,
          resultEventDigest: terminal.eventDigest,
          resultDigest: terminal.payload.resultDigest,
          runtimeRevision: input.turn.runtimeRevision,
          policyRevision: input.turn.policyRevision,
          sourceManifestDigest: input.snapshot.manifestDigest,
          outputMessageId,
          outputRevision: "1",
          outputContentHash,
        });
        const envelope = sharedRuntimeReplyEnvelopeSchema.parse({
          schemaVersion: "shared_runtime_reply/1",
          receiptId,
          outcome: replyInput.outcome,
        });
        const publication = await publishFacilitatorRoomMessageUsing(
          transaction,
          {
            fixtureNamespace,
            caseId: lockedCase.id,
            roomId: room.id,
            operationId: operation.operationId,
            expectedCaseVersion: lockedCase.version,
            displayMessageId: outputMessageId,
            eventId: createId(),
            displayContent: replyInput.outcome.reply.text,
            output: envelope,
            sourceTime: deriveRoomMessageSourceTime({
              version: effectiveCharter.version,
              mode: effectiveCharter.mode,
            }),
            producingModelCompatibilityDigest: producerDigest,
            changedAt: now,
            execution: {
              executionKind: "conversation_runtime",
              returnedModel: null,
              latencyMs: null,
            },
          },
        );
        if (publication.roomVersion !== lockedCase.version + 1) {
          abort("unavailable");
        }
        const [outputRow] = await transaction
          .select({
            roomId: roomMessages.roomId,
            sequence: roomMessages.messageSequence,
            version: roomMessages.version,
            eligibilityRevision: roomMessages.sourceAuthorFutureUseVersion,
            authorType: roomMessages.authorType,
            authorUserId: roomMessages.authorUserId,
            messageType: roomMessages.messageType,
            status: roomMessages.status,
            displayContent: roomMessages.displayContent,
            producingDigest: roomMessages.producingModelCompatibilityDigest,
          })
          .from(roomMessages)
          .where(
            and(
              eq(roomMessages.fixtureNamespace, fixtureNamespace),
              eq(roomMessages.caseId, lockedCase.id),
              eq(roomMessages.roomId, room.id),
              eq(roomMessages.id, outputMessageId),
            ),
          )
          .limit(1);
        if (
          !outputRow ||
          outputRow.roomId !== room.id ||
          outputRow.sequence === null ||
          outputRow.version !== 1 ||
          outputRow.eligibilityRevision !== 1 ||
          outputRow.authorType !== "shared_facilitator" ||
          outputRow.authorUserId !== null ||
          outputRow.messageType !== "facilitator_intervention" ||
          outputRow.status !== "saved" ||
          outputRow.displayContent !== replyInput.outcome.reply.text ||
          outputRow.producingDigest !== producerDigest
        ) {
          abort("unavailable");
        }
        const outputRef: SourceRef = {
          threadId: room.id,
          sourceId: outputMessageId,
          revision: outputRow.version.toString(),
          seq: outputRow.sequence.toString(),
          author: { kind: "assistant", actorId: null },
          eligibilityRevision: outputRow.eligibilityRevision.toString(),
        };
        const receiptInput = {
          schemaVersion: "shared_runtime_publication/1",
          receiptId,
          revision: "1",
          fixtureNamespace,
          operationId: operation.operationId,
          threadId: room.id,
          roomId: room.id,
          caseId: lockedCase.id,
          relationshipId,
          actorId: input.principalId,
          participantUserIds: [
            ...authorization.operation.participantUserIds,
          ].sort(),
          epoch: operation.epoch.toString(),
          historyPolicyRevision: sharedRuntimeHistoryPolicyRevision,
          historyStartSequence: operation.historyStartSequence.toString(),
          readThroughSeq: input.turn.readThroughSeq,
          runtimeRevision: operation.runtimeRevision,
          policyRevision: operation.policyRevision,
          trigger: triggerRef,
          dependencies: authorization.eligibleRefs,
          sourceManifestDigest: input.snapshot.manifestDigest,
          scopeDigest: input.readStamp.viewDigest,
          snapshotId: input.snapshot.snapshotId,
          dependencyContentHashes: dependencyHashes,
          outputMessageId,
          outputRevision: outputRef.revision,
          outputSequence: outputRef.seq,
          outputEligibilityRevision: outputRef.eligibilityRevision,
          output: outputRef,
          outputContentHash,
          graphId: registration.graphId,
          nodeId: node.nodeId,
          attemptId: attemptReceipt.admission.attemptId,
          admissionEventDigest: attemptReceipt.eventDigest,
          resultEventDigest: terminal.eventDigest,
          resultDigest: terminal.payload.resultDigest,
          dispatchAuthorityDigest,
          runId: operation.operationId,
          state: "published",
          createdAt: now.toISOString(),
        };
        let receipt: SharedRuntimePublicationReceipt;
        try {
          receipt = captureSharedRuntimePublicationReceipt(receiptInput);
        } catch {
          abort("unavailable");
        }

        const [created] = await transaction
          .insert(sharedRuntimePublications)
          .values({
            receiptId,
            fixtureNamespace,
            operationId: operation.operationId,
            roomId: room.id,
            caseId: lockedCase.id,
            relationshipId,
            actorUserId: input.principalId,
            participantUserIds: receipt.participantUserIds,
            epoch: operation.epoch,
            historyPolicyRevision: sharedRuntimeHistoryPolicyRevision,
            historyStartSequence: operation.historyStartSequence,
            readThroughSeq: BigInt(input.turn.readThroughSeq),
            runtimeRevision: operation.runtimeRevision,
            policyRevision: operation.policyRevision,
            trigger: triggerRef,
            dependencies: authorization.eligibleRefs,
            sourceManifestDigest: input.snapshot.manifestDigest,
            scopeDigest: input.readStamp.viewDigest,
            snapshotId: input.snapshot.snapshotId,
            dependencyContentHashes: dependencyHashes,
            outputMessageId,
            outputRevision: BigInt(outputRef.revision),
            outputSequence: BigInt(outputRef.seq),
            outputEligibilityRevision: BigInt(outputRef.eligibilityRevision),
            outputContentHash,
            graphId: registration.graphId,
            nodeId: node.nodeId,
            attemptId: attemptReceipt.admission.attemptId,
            admissionEventDigest: attemptReceipt.eventDigest,
            resultEventDigest: terminal.eventDigest,
            resultDigest: terminal.payload.resultDigest,
            dispatchAuthorityDigest,
            createdAt: now,
          })
          .returning();
        if (!created) abort("unavailable");

        const [completedOperation] = await transaction
          .update(sharedRuntimeOperations)
          .set({ state: "completed", updatedAt: now })
          .where(
            and(
              eq(sharedRuntimeOperations.fixtureNamespace, fixtureNamespace),
              eq(sharedRuntimeOperations.operationId, operation.operationId),
              eq(sharedRuntimeOperations.roomId, room.id),
              eq(sharedRuntimeOperations.caseId, lockedCase.id),
              eq(sharedRuntimeOperations.relationshipId, relationshipId),
              eq(sharedRuntimeOperations.actorUserId, input.principalId),
              eq(sharedRuntimeOperations.state, "effect_pending"),
              eq(sharedRuntimeOperations.workerId, input.workerId),
              eq(sharedRuntimeOperations.fence, operation.fence),
              eq(sharedRuntimeOperations.epoch, operation.epoch),
              eq(
                sharedRuntimeOperations.readThroughSeq,
                operation.readThroughSeq,
              ),
              eq(
                sharedRuntimeOperations.membershipRevision,
                membershipRevision,
              ),
              eq(
                sharedRuntimeOperations.eligibilityRevision,
                eligibilityRevision,
              ),
              eq(
                sharedRuntimeOperations.claimedRunStartedAt,
                claimedRunStartedAt,
              ),
              eq(
                sharedRuntimeOperations.executionAuthorityDigest,
                authorization.operation.executionAuthorityDigest,
              ),
              sql`${sharedRuntimeOperations.leaseExpiresAt} = ${operation.leaseExpiresAt}`,
              sql`${sharedRuntimeOperations.leaseExpiresAt} > clock_timestamp()`,
            ),
          )
          .returning({ operationId: sharedRuntimeOperations.operationId });
        if (!completedOperation) abort("authority_changed");

        const [publishedAttempt] = await transaction
          .update(providerExposureAttempts)
          .set({ publicationOutcome: "published", publishedAt: now })
          .where(
            and(
              eq(providerExposureAttempts.fixtureNamespace, fixtureNamespace),
              eq(providerExposureAttempts.attemptId, attemptReceipt.attemptId),
              eq(providerExposureAttempts.graphId, registration.graphId),
              eq(providerExposureAttempts.nodeId, node.nodeId),
              eq(providerExposureAttempts.providerOutcome, "runtime_known"),
              eq(providerExposureAttempts.validationOutcome, "validated"),
              eq(providerExposureAttempts.publicationOutcome, "withheld"),
              sql`${providerExposureAttempts.publishedAt} is null`,
            ),
          )
          .returning({ attemptId: providerExposureAttempts.attemptId });
        if (!publishedAttempt) abort("conflict");
        await transaction.insert(providerRuntimePublicationBindings).values({
          fixtureNamespace,
          attemptId: attemptReceipt.attemptId,
          publicationKind: "shared_reply",
          publicationReceiptId: receiptId,
          resultEventDigest: terminal.eventDigest,
          createdAt: now,
        });
        const persistedReceipt = mapSharedRuntimePublicationRow(created);
        if (!isDeepStrictEqual(persistedReceipt, receipt)) abort("unavailable");
        return { status: "published" as const, receipt, outputMessageId };
      });
    } catch (error) {
      if (error instanceof AbortPublication) return { status: error.status };
      return {
        status: getPostgresCode(error) === "23505" ? "conflict" : "unavailable",
      };
    }
  }

  async function read(
    untrustedInput: unknown,
  ): Promise<
    ConversationRuntimePublicationReadResult<SharedRuntimePublicationReceipt>
  > {
    if (!optionsValid) return { status: "unavailable" };
    let input: z.infer<typeof readInputSchema>;
    try {
      const parsed = readInputSchema.safeParse(structuredClone(untrustedInput));
      if (!parsed.success) return { status: "not_found" };
      input = parsed.data;
    } catch {
      return { status: "not_found" };
    }

    try {
      return await database.transaction((transaction) =>
        readSharedRuntimePublicationUsing(transaction, {
          fixtureNamespace,
          ...input,
        }),
      );
    } catch {
      return { status: "unavailable" };
    }
  }

  return Object.freeze({ publish, read });
}
