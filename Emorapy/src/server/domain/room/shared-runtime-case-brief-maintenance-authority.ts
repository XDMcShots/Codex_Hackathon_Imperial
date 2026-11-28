import { isDeepStrictEqual } from "node:util";

import { and, asc, eq, isNull, sql } from "drizzle-orm";
import { z } from "zod";

import {
  sourceRefSchema,
  type SourceRef,
} from "@/server/ai/conversation-runtime/contracts/turn";
import {
  scopeProjectionSchema,
  type ScopeProjection,
} from "@/server/ai/conversation-runtime/contracts/context";
import { contentFreeCanonicalDigest } from "@/server/ai/provider-control/provider-execution-profile";
import type { EmorapyDatabase } from "@/server/data/database";
import { caseParticipants, repairCases } from "@/server/data/schema/case";
import {
  relationshipParticipants,
  relationships,
} from "@/server/data/schema/relationship";
import { relationshipRooms } from "@/server/data/schema/relationship-room";
import { roomCharterVersions, roomMessages } from "@/server/data/schema/room";
import { aiInterventions } from "@/server/data/schema/shared-ai";
import {
  sharedRuntimeCaseBriefs,
  sharedRuntimeRoomHeads,
} from "@/server/data/schema/shared-runtime";
import {
  hasCompatibleRoomParticipation,
  resolveRoomCapabilities,
} from "@/server/domain/room/room-capability-resolver";
import { loadRoomAuthoritySnapshotUsing } from "@/server/domain/room/room-authority-snapshot";
import {
  readSharedRuntimeDependencyHashesUsing,
  readSharedRuntimePublicationUsing,
} from "@/server/domain/room/shared-runtime-publication-store";
import {
  assessSharedRuntimeHumanSourceMetadataRow,
  type SharedRuntimeGrantCandidate,
  type SharedRuntimeSourceGrantProof,
} from "@/server/domain/room/shared-runtime-source-mapping";
import { readSharedRuntimeSourceMetadataByIdsUsing } from "@/server/domain/room/shared-runtime-source-read-model";
import { readSharedRuntimeGrantProofUsing } from "@/server/domain/room/shared-runtime-grant-proof";
import { sharedRuntimeHistoryPolicyRevision } from "@/server/domain/room/shared-runtime-history-policy-store";
import { lockRelationshipAuthorityUsing } from "@/server/domain/relationship/relationship-authority-lock";

type Transaction = Parameters<Parameters<EmorapyDatabase["transaction"]>[0]>[0];

const postgresBigintMaximum = 9_223_372_036_854_775_807n;
const uuidSchema = z.uuid();
const nonblankSchema = z
  .string()
  .min(1)
  .refine((value) => value.trim().length > 0);
const revisionSchema = z
  .string()
  .regex(/^(?:0|[1-9][0-9]*)$/)
  .refine((value) => BigInt(value) <= postgresBigintMaximum);
const digestSchema = z.string().regex(/^[a-f0-9]{64}$/);

const publicationIdentitySchema = z
  .object({
    fixtureNamespace: nonblankSchema,
    principalId: uuidSchema,
    threadId: uuidSchema,
    operationId: uuidSchema,
    publicationReceiptId: uuidSchema,
    attemptId: uuidSchema,
    runtimeRevision: nonblankSchema,
    policyRevision: nonblankSchema,
  })
  .strict();
const inputSchema = publicationIdentitySchema
  .extend({
    expectedBriefRevision: revisionSchema,
  })
  .strict();
const intakeAuthorityInputSchema = z
  .object({
    fixtureNamespace: nonblankSchema,
    roomId: uuidSchema,
    caseId: uuidSchema,
    epoch: z.string().regex(/^[1-9][0-9]*$/),
    receiptId: uuidSchema,
    operationId: uuidSchema,
    actorId: uuidSchema,
    attemptId: uuidSchema,
    runtimeRevision: nonblankSchema,
    policyRevision: nonblankSchema,
    outputMessageId: uuidSchema,
    outputSequence: z.string().regex(/^[1-9][0-9]*$/),
  })
  .strict();
type ParsedIntakeAuthorityInput = z.infer<typeof intakeAuthorityInputSchema>;

type MaintenanceFailure =
  "invalid_input" | "not_ready" | "authority_changed" | "stale" | "unavailable";

export type PublishedSharedCaseBriefAuthorityResult =
  | Readonly<{
      status: "available";
      operationId: string;
      publicationReceiptId: string;
      attemptId: string;
      principalId: string;
      threadId: string;
      caseId: string;
      relationshipId: string;
      participantUserIds: readonly [string, string];
      runtimeRevision: string;
      policyRevision: string;
      epoch: string;
      historyStartSequence: string;
      readThroughSeq: string;
      briefRevision: string;
      sourceRefs: readonly SourceRef[];
      originalSourceHashBindings: readonly Readonly<{
        ref: SourceRef;
        contentHash: string;
      }>[];
      scope: ScopeProjection;
    }>
  | Readonly<{ status: MaintenanceFailure }>;

export type PublishedSharedCaseBriefIntakeAuthorityResult =
  | (AvailableMaintenanceAuthority &
      Readonly<{
        briefThroughSeq: string;
        outputSequence: string;
        sourceContentHashes: Readonly<Record<string, string>>;
      }>)
  | Readonly<{ status: MaintenanceFailure }>;

function parseInput(value: unknown): z.infer<typeof inputSchema> | null {
  try {
    const parsed = inputSchema.safeParse(structuredClone(value));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

function parseIntakeAuthorityInput(
  value: unknown,
): ParsedIntakeAuthorityInput | null {
  try {
    const parsed = intakeAuthorityInputSchema.safeParse(structuredClone(value));
    if (
      !parsed.success ||
      BigInt(parsed.data.epoch) > postgresBigintMaximum ||
      BigInt(parsed.data.outputSequence) > postgresBigintMaximum
    ) {
      return null;
    }
    return parsed.data;
  } catch {
    return null;
  }
}

type ParsedMaintenanceInput = z.infer<typeof inputSchema>;
type ParsedPublicationIdentity = z.infer<typeof publicationIdentitySchema>;
type FoundPublication = Extract<
  Awaited<ReturnType<typeof readSharedRuntimePublicationUsing>>,
  { status: "found" }
>;
type AvailableMaintenanceAuthority = Extract<
  PublishedSharedCaseBriefAuthorityResult,
  { status: "available" }
>;
type AvailableRebuildAuthority = AvailableMaintenanceAuthority &
  Readonly<{ withdrawnSourceRefs: readonly SourceRef[] }>;

function publicationIdentityFromIntakeInput(
  input: ParsedIntakeAuthorityInput,
): ParsedPublicationIdentity {
  return {
    fixtureNamespace: input.fixtureNamespace,
    principalId: input.actorId,
    threadId: input.roomId,
    operationId: input.operationId,
    publicationReceiptId: input.receiptId,
    attemptId: input.attemptId,
    runtimeRevision: input.runtimeRevision,
    policyRevision: input.policyRevision,
  };
}

function intakeInputMatchesReceipt(
  input: ParsedIntakeAuthorityInput,
  receipt: FoundPublication["receipt"],
): boolean {
  return (
    receipt.caseId === input.caseId &&
    receipt.epoch === input.epoch &&
    receipt.outputMessageId === input.outputMessageId &&
    receipt.outputSequence === input.outputSequence
  );
}

export type PublishedSharedCaseBriefRebuildAuthorityResult =
  | AvailableRebuildAuthority
  | Readonly<{ status: "not_required" }>
  | Readonly<{ status: MaintenanceFailure }>;

export type PublishedSharedCaseBriefRebuildIntakeAuthorityResult =
  | (AvailableRebuildAuthority &
      Readonly<{
        oldBriefThroughSeq: string;
        outputSequence: string;
        newSourceRefs: readonly SourceRef[];
        retainedBriefSourceRefs: readonly SourceRef[];
      }>)
  | Readonly<{ status: "not_required" }>
  | Readonly<{ status: MaintenanceFailure }>;

export type PublishedSharedCaseBriefMaintenanceFreshResult =
  | Readonly<{
      status: "available";
      authority: AvailableMaintenanceAuthority;
      briefThroughSeq: string;
      briefRefs: readonly SourceRef[];
      grantProofs: readonly SharedRuntimeSourceGrantProof[];
    }>
  | Readonly<{ status: MaintenanceFailure }>;

export type PublishedSharedCaseBriefRebuildFreshResult =
  | Readonly<{
      status: "available";
      authority: AvailableRebuildAuthority;
      oldBriefThroughSeq: string;
      grantProofs: readonly SharedRuntimeSourceGrantProof[];
    }>
  | Readonly<{ status: "not_required" }>
  | Readonly<{ status: MaintenanceFailure }>;

export type PublishedSharedCaseBriefRebuildIntakeFreshResult =
  | Readonly<{
      status: "available";
      authority: AvailableRebuildAuthority;
      oldBriefThroughSeq: string;
      outputSequence: string;
      newSourceRefs: readonly SourceRef[];
      retainedBriefSourceRefs: readonly SourceRef[];
      grantProofs: readonly SharedRuntimeSourceGrantProof[];
    }>
  | Readonly<{ status: "not_required" }>
  | Readonly<{ status: MaintenanceFailure }>;

type VerifiedPublishedOrigin = Readonly<{
  receipt: FoundPublication["receipt"];
}>;

type LockedPublicationOrigin = Readonly<{
  input: ParsedPublicationIdentity;
  publication: FoundPublication;
  progressiveRoom: boolean;
  caseStatus: string;
}>;

export type PublishedSharedCaseBriefMaintenanceContext = Readonly<{
  input: ParsedMaintenanceInput;
  publication: VerifiedPublishedOrigin;
  readFreshAuthority: () => Promise<PublishedSharedCaseBriefMaintenanceFreshResult>;
  readFreshRebuildAuthority: () => Promise<PublishedSharedCaseBriefRebuildFreshResult>;
}>;

type PublicationOriginResult =
  LockedPublicationOrigin | Readonly<{ status: MaintenanceFailure }>;

function validatedReceiptHumanSourceRefs(
  receipt: FoundPublication["receipt"],
): readonly SourceRef[] | null {
  const refs = receipt.dependencies.filter(
    (ref) => ref.author.kind === "human",
  );
  if (
    refs.length === 0 ||
    refs.some(
      (ref) =>
        ref.threadId !== receipt.roomId ||
        ref.author.kind !== "human" ||
        ref.author.actorId === null ||
        !receipt.participantUserIds.includes(ref.author.actorId) ||
        BigInt(ref.seq) < BigInt(receipt.historyStartSequence) ||
        BigInt(ref.seq) > BigInt(receipt.readThroughSeq),
    )
  ) {
    return null;
  }
  return refs;
}

async function recheckPublishedOutputUsing(
  transaction: Transaction,
  input: ParsedPublicationIdentity,
  receipt: FoundPublication["receipt"],
): Promise<"retained" | "authority_changed" | "unavailable"> {
  const rows = await transaction
    .select({
      messageId: roomMessages.id,
      messageCaseId: roomMessages.caseId,
      messageRoomId: roomMessages.roomId,
      messageStatus: roomMessages.status,
      messageInvalidatedAt: roomMessages.invalidatedAt,
      messageInvalidatedBy: roomMessages.invalidatedByOperationId,
      interventionCaseId: aiInterventions.caseId,
      interventionActorId: aiInterventions.actorUserId,
      interventionTriggerId: aiInterventions.directMentionMessageId,
      interventionExecutionKind: aiInterventions.executionKind,
      interventionStatus: aiInterventions.status,
      interventionDisplayMessageId: aiInterventions.displayMessageId,
      interventionInvalidatedAt: aiInterventions.invalidatedAt,
      interventionInvalidatedBy: aiInterventions.invalidatedByOperationId,
    })
    .from(roomMessages)
    .innerJoin(
      aiInterventions,
      and(
        eq(aiInterventions.fixtureNamespace, roomMessages.fixtureNamespace),
        eq(aiInterventions.id, receipt.operationId),
        eq(aiInterventions.displayMessageId, roomMessages.id),
      ),
    )
    .where(
      and(
        eq(roomMessages.fixtureNamespace, input.fixtureNamespace),
        eq(roomMessages.caseId, receipt.caseId),
        eq(roomMessages.roomId, receipt.roomId),
        eq(roomMessages.id, receipt.outputMessageId),
        eq(aiInterventions.caseId, receipt.caseId),
        eq(aiInterventions.actorUserId, receipt.actorId),
        eq(aiInterventions.directMentionMessageId, receipt.trigger.sourceId),
      ),
    )
    .for("share")
    .limit(2);
  if (rows.length !== 1 || !rows[0]) return "unavailable";
  const row = rows[0];
  if (
    row.messageInvalidatedAt !== null ||
    row.messageInvalidatedBy !== null ||
    row.interventionInvalidatedAt !== null ||
    row.interventionInvalidatedBy !== null ||
    row.interventionStatus === "invalidated"
  ) {
    return "authority_changed";
  }
  if (
    row.messageId !== receipt.outputMessageId ||
    row.messageCaseId !== receipt.caseId ||
    row.messageRoomId !== receipt.roomId ||
    row.messageStatus !== "saved" ||
    row.interventionCaseId !== receipt.caseId ||
    row.interventionActorId !== receipt.actorId ||
    row.interventionTriggerId !== receipt.trigger.sourceId ||
    row.interventionExecutionKind !== "conversation_runtime" ||
    row.interventionStatus !== "displayed" ||
    row.interventionDisplayMessageId !== receipt.outputMessageId
  ) {
    return "unavailable";
  }
  return "retained";
}

function exactSourceRefs(
  receiptRefs: readonly SourceRef[],
  briefRefs: readonly SourceRef[],
): readonly SourceRef[] | null {
  const refsById = new Map<string, SourceRef>();
  for (const ref of [...receiptRefs, ...briefRefs]) {
    const existing = refsById.get(ref.sourceId);
    if (existing && !isDeepStrictEqual(existing, ref)) return null;
    refsById.set(ref.sourceId, ref);
  }
  return [...refsById.values()].sort((left, right) => {
    const leftSequence = BigInt(left.seq);
    const rightSequence = BigInt(right.seq);
    if (leftSequence < rightSequence) return -1;
    if (leftSequence > rightSequence) return 1;
    return left.sourceId < right.sourceId
      ? -1
      : left.sourceId > right.sourceId
        ? 1
        : 0;
  });
}

/**
 * Revalidates a completed Shared publication for optional CaseBrief maintenance.
 * The caller owns the transaction; publication, relationship, Case, Room, head,
 * and Brief locks are acquired in the same order as the publisher.
 */
async function preparePublishedOriginUsing(
  transaction: Transaction,
  input: ParsedPublicationIdentity,
): Promise<PublicationOriginResult> {
  try {
    const publication = await readSharedRuntimePublicationUsing(transaction, {
      fixtureNamespace: input.fixtureNamespace,
      principalId: input.principalId,
      threadId: input.threadId,
      operationId: input.operationId,
    });
    if (publication.status === "not_found") return { status: "not_ready" };
    if (publication.status === "denied") {
      return { status: "authority_changed" };
    }
    if (publication.status !== "found") return { status: "unavailable" };

    const receipt = publication.receipt;
    if (
      receipt.fixtureNamespace !== input.fixtureNamespace ||
      receipt.actorId !== input.principalId ||
      receipt.threadId !== input.threadId ||
      receipt.operationId !== input.operationId ||
      receipt.receiptId !== input.publicationReceiptId ||
      receipt.attemptId !== input.attemptId ||
      receipt.runtimeRevision !== input.runtimeRevision ||
      receipt.policyRevision !== input.policyRevision ||
      receipt.state !== "published"
    ) {
      return { status: "authority_changed" };
    }

    if (validatedReceiptHumanSourceRefs(receipt) === null) {
      return { status: "unavailable" };
    }

    const caseLocator = await transaction
      .select({ relationshipId: repairCases.relationshipId })
      .from(repairCases)
      .where(
        and(
          eq(repairCases.fixtureNamespace, input.fixtureNamespace),
          eq(repairCases.id, receipt.caseId),
        ),
      )
      .limit(1);
    if (caseLocator.length !== 1 || !caseLocator[0]) {
      return { status: "authority_changed" };
    }
    if (caseLocator[0].relationshipId !== receipt.relationshipId) {
      return { status: "authority_changed" };
    }
    await lockRelationshipAuthorityUsing(
      transaction,
      input.fixtureNamespace,
      receipt.relationshipId,
    );

    const caseRows = await transaction
      .select({
        id: repairCases.id,
        relationshipId: repairCases.relationshipId,
        status: repairCases.status,
        privateTitleIsNull: sql<boolean>`${repairCases.privateTitle} is null`,
        incidentPromptIsNull: sql<boolean>`${repairCases.incidentPromptPrivate} is null`,
        desiredOutcomeIsNull: sql<boolean>`${repairCases.desiredOutcomePrivate} is null`,
      })
      .from(repairCases)
      .where(
        and(
          eq(repairCases.fixtureNamespace, input.fixtureNamespace),
          eq(repairCases.id, receipt.caseId),
          eq(repairCases.relationshipId, receipt.relationshipId),
        ),
      )
      .for("update")
      .limit(2);
    const lockedCase = caseRows[0];
    if (
      caseRows.length !== 1 ||
      !lockedCase ||
      lockedCase.id !== receipt.caseId ||
      lockedCase.relationshipId !== receipt.relationshipId
    ) {
      return { status: "authority_changed" };
    }

    const roomRows = await transaction
      .select({
        id: relationshipRooms.id,
        caseId: relationshipRooms.caseId,
        relationshipId: relationshipRooms.relationshipId,
      })
      .from(relationshipRooms)
      .where(
        and(
          eq(relationshipRooms.fixtureNamespace, input.fixtureNamespace),
          eq(relationshipRooms.id, receipt.roomId),
          eq(relationshipRooms.caseId, receipt.caseId),
          eq(relationshipRooms.relationshipId, receipt.relationshipId),
        ),
      )
      .for("update")
      .limit(2);
    const room = roomRows[0];
    if (
      roomRows.length !== 1 ||
      !room ||
      room.id !== receipt.roomId ||
      room.caseId !== receipt.caseId ||
      room.relationshipId !== receipt.relationshipId
    ) {
      return { status: "authority_changed" };
    }

    const originalActorAuthority = await loadRoomAuthoritySnapshotUsing(
      transaction,
      input.fixtureNamespace,
      receipt.actorId,
      receipt.roomId,
    );
    if (
      originalActorAuthority === null ||
      originalActorAuthority.caseId !== receipt.caseId ||
      originalActorAuthority.relationshipId !== receipt.relationshipId ||
      resolveRoomCapabilities(originalActorAuthority).history.visibility !==
        "full"
    ) {
      return { status: "authority_changed" };
    }

    const outputStatus = await recheckPublishedOutputUsing(
      transaction,
      input,
      receipt,
    );
    if (outputStatus !== "retained") return { status: outputStatus };

    return {
      input,
      publication,
      progressiveRoom:
        lockedCase.privateTitleIsNull &&
        lockedCase.incidentPromptIsNull &&
        lockedCase.desiredOutcomeIsNull,
      caseStatus: lockedCase.status,
    };
  } catch {
    return { status: "unavailable" };
  }
}

/**
 * Passes the exact published origin and a memoized fresh authority read to a
 * Room-domain continuation without releasing its graph and Room locks.
 */
export async function withPublishedSharedCaseBriefMaintenanceUsing<T>(
  transaction: Transaction,
  untrustedInput: unknown,
  continuation: (
    context: PublishedSharedCaseBriefMaintenanceContext,
  ) => Promise<T>,
): Promise<T | Readonly<{ status: MaintenanceFailure }>> {
  const input = parseInput(untrustedInput);
  if (input === null) return { status: "invalid_input" };

  const prepared = await preparePublishedOriginUsing(transaction, input);
  if ("status" in prepared) return prepared;

  let freshResult:
    Promise<PublishedSharedCaseBriefMaintenanceFreshResult> | undefined;
  const readFreshAuthority = () => {
    freshResult ??= readFreshPublishedSharedCaseBriefAuthorityUsing(
      transaction,
      prepared,
      {
        mode: "ordinary",
        expectedBriefRevision: input.expectedBriefRevision,
      },
    );
    return freshResult;
  };
  let rebuildFreshResult:
    Promise<PublishedSharedCaseBriefRebuildFreshResult> | undefined;
  const readFreshRebuildAuthority = () => {
    rebuildFreshResult ??= readFreshPublishedSharedCaseBriefAuthorityUsing(
      transaction,
      prepared,
      { mode: "rebuild", expectedBriefRevision: input.expectedBriefRevision },
    );
    return rebuildFreshResult;
  };

  return continuation({
    input: structuredClone(input),
    publication: { receipt: structuredClone(prepared.publication.receipt) },
    readFreshAuthority,
    readFreshRebuildAuthority,
  });
}

/** Resolves a trusted published-intake candidate against current Room authority. */
export async function readPublishedSharedCaseBriefIntakeAuthorityUsing(
  transaction: Transaction,
  untrustedInput: unknown,
): Promise<PublishedSharedCaseBriefIntakeAuthorityResult> {
  const input = parseIntakeAuthorityInput(untrustedInput);
  if (input === null) return { status: "invalid_input" };

  const prepared = await preparePublishedOriginUsing(
    transaction,
    publicationIdentityFromIntakeInput(input),
  );
  if ("status" in prepared) return prepared;

  const receipt = prepared.publication.receipt;
  if (!intakeInputMatchesReceipt(input, receipt)) {
    return { status: "authority_changed" };
  }

  const fresh = await readFreshPublishedSharedCaseBriefAuthorityUsing(
    transaction,
    prepared,
    { mode: "intake" },
  );
  if (fresh.status !== "available") return fresh;
  const sourceContentHashes: Record<string, string> = {};
  for (const { ref, contentHash } of fresh.authority
    .originalSourceHashBindings) {
    if (
      !fresh.authority.sourceRefs.some((sourceRef) =>
        isDeepStrictEqual(sourceRef, ref),
      ) ||
      sourceContentHashes[ref.sourceId] !== undefined
    ) {
      return { status: "unavailable" };
    }
    sourceContentHashes[ref.sourceId] = contentHash;
  }
  if (
    Object.keys(sourceContentHashes).length !==
    fresh.authority.sourceRefs.length
  ) {
    return { status: "unavailable" };
  }
  return {
    ...fresh.authority,
    briefThroughSeq: fresh.briefThroughSeq,
    outputSequence: receipt.outputSequence,
    sourceContentHashes: Object.freeze(sourceContentHashes),
  };
}

/** Resolves an eligible published rebuild candidate under the original Room locks. */
export async function readPublishedSharedCaseBriefRebuildIntakeAuthorityUsing(
  transaction: Transaction,
  untrustedInput: unknown,
): Promise<PublishedSharedCaseBriefRebuildIntakeAuthorityResult> {
  const input = parseIntakeAuthorityInput(untrustedInput);
  if (input === null) return { status: "invalid_input" };

  const prepared = await preparePublishedOriginUsing(
    transaction,
    publicationIdentityFromIntakeInput(input),
  );
  if ("status" in prepared) return prepared;

  const receipt = prepared.publication.receipt;
  if (!intakeInputMatchesReceipt(input, receipt)) {
    return { status: "authority_changed" };
  }

  const fresh = await readFreshPublishedSharedCaseBriefAuthorityUsing(
    transaction,
    prepared,
    { mode: "rebuild_intake" },
  );
  if (fresh.status !== "available") return fresh;
  return {
    ...fresh.authority,
    oldBriefThroughSeq: fresh.oldBriefThroughSeq,
    outputSequence: fresh.outputSequence,
    newSourceRefs: fresh.newSourceRefs,
    retainedBriefSourceRefs: fresh.retainedBriefSourceRefs,
  };
}

/**
 * Revalidates a completed Shared publication for optional CaseBrief maintenance.
 * The caller owns the transaction; publication, relationship, Case, Room, head,
 * and Brief locks are acquired in the same order as the publisher.
 */
export async function readPublishedSharedCaseBriefAuthorityUsing(
  transaction: Transaction,
  untrustedInput: unknown,
): Promise<PublishedSharedCaseBriefAuthorityResult> {
  return withPublishedSharedCaseBriefMaintenanceUsing(
    transaction,
    untrustedInput,
    async ({ readFreshAuthority }) => {
      const fresh = await readFreshAuthority();
      return fresh.status === "available" ? fresh.authority : fresh;
    },
  );
}

/**
 * Revalidates a published origin for rebuilding a Brief after an exact
 * source-author withdrawal. The returned authority never includes source text.
 */
export async function readPublishedSharedCaseBriefRebuildAuthorityUsing(
  transaction: Transaction,
  untrustedInput: unknown,
): Promise<PublishedSharedCaseBriefRebuildAuthorityResult> {
  const input = parseInput(untrustedInput);
  if (input === null) return { status: "invalid_input" };

  const prepared = await preparePublishedOriginUsing(transaction, input);
  if ("status" in prepared) return prepared;

  const fresh = await readFreshPublishedSharedCaseBriefAuthorityUsing(
    transaction,
    prepared,
    { mode: "rebuild", expectedBriefRevision: input.expectedBriefRevision },
  );
  return fresh.status === "available" ? fresh.authority : fresh;
}

async function readFreshPublishedSharedCaseBriefAuthorityUsing(
  transaction: Transaction,
  origin: LockedPublicationOrigin,
  options: Readonly<{ mode: "ordinary"; expectedBriefRevision: string }>,
): Promise<PublishedSharedCaseBriefMaintenanceFreshResult>;
async function readFreshPublishedSharedCaseBriefAuthorityUsing(
  transaction: Transaction,
  origin: LockedPublicationOrigin,
  options: Readonly<{ mode: "rebuild"; expectedBriefRevision: string }>,
): Promise<PublishedSharedCaseBriefRebuildFreshResult>;
async function readFreshPublishedSharedCaseBriefAuthorityUsing(
  transaction: Transaction,
  origin: LockedPublicationOrigin,
  options: Readonly<{ mode: "intake" }>,
): Promise<PublishedSharedCaseBriefMaintenanceFreshResult>;
async function readFreshPublishedSharedCaseBriefAuthorityUsing(
  transaction: Transaction,
  origin: LockedPublicationOrigin,
  options: Readonly<{ mode: "rebuild_intake" }>,
): Promise<PublishedSharedCaseBriefRebuildIntakeFreshResult>;
async function readFreshPublishedSharedCaseBriefAuthorityUsing(
  transaction: Transaction,
  origin: LockedPublicationOrigin,
  options:
    | Readonly<{ mode: "ordinary" | "rebuild"; expectedBriefRevision: string }>
    | Readonly<{ mode: "intake" }>
    | Readonly<{ mode: "rebuild_intake" }>,
): Promise<
  | PublishedSharedCaseBriefMaintenanceFreshResult
  | PublishedSharedCaseBriefRebuildFreshResult
  | PublishedSharedCaseBriefRebuildIntakeFreshResult
> {
  const rebuilding =
    options.mode === "rebuild" || options.mode === "rebuild_intake";
  const { input, publication, progressiveRoom, caseStatus } = origin;
  const receipt = publication.receipt;

  try {
    const receiptSourceRefs = validatedReceiptHumanSourceRefs(receipt);
    if (receiptSourceRefs === null) return { status: "unavailable" };

    if (caseStatus !== "room_active") return { status: "authority_changed" };

    const roomRows = await transaction
      .select({ messageSequence: relationshipRooms.messageSequence })
      .from(relationshipRooms)
      .where(
        and(
          eq(relationshipRooms.fixtureNamespace, input.fixtureNamespace),
          eq(relationshipRooms.id, receipt.roomId),
          eq(relationshipRooms.caseId, receipt.caseId),
          eq(relationshipRooms.relationshipId, receipt.relationshipId),
        ),
      )
      .limit(2);
    const room = roomRows[0];
    if (
      roomRows.length !== 1 ||
      !room ||
      !Number.isSafeInteger(room.messageSequence) ||
      BigInt(room.messageSequence) < BigInt(receipt.readThroughSeq)
    ) {
      return { status: "authority_changed" };
    }

    const headRows = await transaction
      .select()
      .from(sharedRuntimeRoomHeads)
      .where(
        and(
          eq(sharedRuntimeRoomHeads.fixtureNamespace, input.fixtureNamespace),
          eq(sharedRuntimeRoomHeads.roomId, receipt.roomId),
        ),
      )
      .for("update")
      .limit(2);
    const head = headRows[0];
    if (
      headRows.length !== 1 ||
      !head ||
      head.fixtureNamespace !== input.fixtureNamespace ||
      head.roomId !== receipt.roomId ||
      head.caseId !== receipt.caseId ||
      head.relationshipId !== receipt.relationshipId ||
      head.historyPolicyRevision !== sharedRuntimeHistoryPolicyRevision ||
      head.historyPolicyRevision !== receipt.historyPolicyRevision ||
      head.historyStartSequence.toString() !== receipt.historyStartSequence ||
      head.continuityEpoch.toString() !== receipt.epoch
    ) {
      return { status: "authority_changed" };
    }

    const caseParticipantRows = await transaction
      .select({ userId: caseParticipants.userId })
      .from(caseParticipants)
      .where(
        and(
          eq(caseParticipants.fixtureNamespace, input.fixtureNamespace),
          eq(caseParticipants.caseId, receipt.caseId),
        ),
      )
      .orderBy(asc(caseParticipants.userId))
      .limit(3);
    const currentCaseParticipants = caseParticipantRows.map(
      ({ userId }) => userId,
    );
    const currentRelationshipParticipants = await transaction
      .select({ userId: relationshipParticipants.userId })
      .from(relationshipParticipants)
      .where(
        and(
          eq(relationshipParticipants.fixtureNamespace, input.fixtureNamespace),
          eq(relationshipParticipants.relationshipId, receipt.relationshipId),
          isNull(relationshipParticipants.accessEndedAt),
        ),
      )
      .orderBy(asc(relationshipParticipants.userId))
      .limit(3);
    if (
      caseParticipantRows.length !== 2 ||
      currentRelationshipParticipants.length !== 2 ||
      !isDeepStrictEqual(currentCaseParticipants, receipt.participantUserIds) ||
      !isDeepStrictEqual(
        currentRelationshipParticipants.map(({ userId }) => userId),
        receipt.participantUserIds,
      )
    ) {
      return { status: "authority_changed" };
    }

    for (const participantId of receipt.participantUserIds) {
      const authority = await loadRoomAuthoritySnapshotUsing(
        transaction,
        input.fixtureNamespace,
        participantId,
        receipt.roomId,
      );
      if (
        authority === null ||
        authority.caseId !== receipt.caseId ||
        authority.relationshipId !== receipt.relationshipId ||
        authority.relationshipStatus !== "linked" ||
        authority.actorAccessEnded ||
        authority.pendingCharter ||
        !hasCompatibleRoomParticipation(
          progressiveRoom,
          authority.actorParticipantStatus,
        )
      ) {
        return { status: "authority_changed" };
      }
      const capabilities = resolveRoomCapabilities(authority);
      if (
        capabilities.history.visibility !== "full" ||
        !capabilities.invokeMention.allowed
      ) {
        return { status: "authority_changed" };
      }
    }

    const briefRows = await transaction
      .select({
        fixtureNamespace: sharedRuntimeCaseBriefs.fixtureNamespace,
        roomId: sharedRuntimeCaseBriefs.roomId,
        caseId: sharedRuntimeCaseBriefs.caseId,
        relationshipId: sharedRuntimeCaseBriefs.relationshipId,
        epoch: sharedRuntimeCaseBriefs.epoch,
        revision: sharedRuntimeCaseBriefs.revision,
        throughSeq: sharedRuntimeCaseBriefs.throughSeq,
        audienceUserIds: sharedRuntimeCaseBriefs.audienceUserIds,
        membershipRevision: sharedRuntimeCaseBriefs.membershipRevision,
        eligibilityRevision: sharedRuntimeCaseBriefs.eligibilityRevision,
        scopeDigest: sharedRuntimeCaseBriefs.scopeDigest,
        sourceRefs: sharedRuntimeCaseBriefs.sourceRefs,
        lastOperationId: sharedRuntimeCaseBriefs.lastOperationId,
        lastBaseRevision: sharedRuntimeCaseBriefs.lastBaseRevision,
        lastDeltaDigest: sharedRuntimeCaseBriefs.lastDeltaDigest,
      })
      .from(sharedRuntimeCaseBriefs)
      .where(
        and(
          eq(sharedRuntimeCaseBriefs.fixtureNamespace, input.fixtureNamespace),
          eq(sharedRuntimeCaseBriefs.roomId, receipt.roomId),
          eq(sharedRuntimeCaseBriefs.epoch, BigInt(receipt.epoch)),
        ),
      )
      .for("update")
      .limit(2);
    if (briefRows.length > 1) return { status: "unavailable" };
    const briefRow = briefRows[0] ?? null;
    let briefRevision = "0";
    let briefThroughSeq = "0";
    let briefRefs: readonly SourceRef[] = [];
    if (briefRow) {
      const parsedSourceRefs = z
        .array(sourceRefSchema)
        .safeParse(briefRow.sourceRefs);
      if (
        !parsedSourceRefs.success ||
        briefRow.fixtureNamespace !== input.fixtureNamespace ||
        briefRow.roomId !== receipt.roomId ||
        briefRow.caseId !== receipt.caseId ||
        briefRow.relationshipId !== receipt.relationshipId ||
        briefRow.epoch !== BigInt(receipt.epoch) ||
        briefRow.revision <= 0n ||
        briefRow.lastBaseRevision < 0n ||
        briefRow.revision !== briefRow.lastBaseRevision + 1n ||
        briefRow.throughSeq <= 0n ||
        briefRow.membershipRevision <= 0n ||
        briefRow.eligibilityRevision <= 0n ||
        !digestSchema.safeParse(briefRow.scopeDigest).success ||
        !digestSchema.safeParse(briefRow.lastDeltaDigest).success ||
        !uuidSchema.safeParse(briefRow.lastOperationId).success ||
        !Array.isArray(briefRow.audienceUserIds) ||
        !isDeepStrictEqual(briefRow.audienceUserIds, receipt.participantUserIds)
      ) {
        return { status: "unavailable" };
      }
      briefRevision = briefRow.revision.toString();
      briefThroughSeq = briefRow.throughSeq.toString();
      briefRefs = parsedSourceRefs.data;
      if (briefRefs.length === 0) {
        return { status: "unavailable" };
      }
      if (
        new Set(briefRefs.map(({ sourceId }) => sourceId)).size !==
          briefRefs.length ||
        briefRefs.some((ref, index) => {
          const previous = briefRefs[index - 1];
          if (!previous) return false;
          return (
            BigInt(previous.seq) > BigInt(ref.seq) ||
            (previous.seq === ref.seq && previous.sourceId >= ref.sourceId)
          );
        })
      ) {
        return { status: "unavailable" };
      }
      if (briefRow.throughSeq > BigInt(receipt.readThroughSeq)) {
        return { status: "stale" };
      }
      if (
        briefRefs.some(
          (ref) =>
            ref.threadId !== receipt.roomId ||
            ref.author.kind !== "human" ||
            ref.author.actorId === null ||
            !receipt.participantUserIds.includes(ref.author.actorId) ||
            BigInt(ref.seq) < BigInt(receipt.historyStartSequence) ||
            BigInt(ref.seq) > briefRow.throughSeq,
        )
      ) {
        return { status: "authority_changed" };
      }
    }
    if (
      "expectedBriefRevision" in options &&
      briefRevision !== options.expectedBriefRevision
    ) {
      return { status: "stale" };
    }

    const allRefs = exactSourceRefs(receiptSourceRefs, briefRefs);
    if (allRefs === null) return { status: "authority_changed" };
    const sourceRead = await readSharedRuntimeSourceMetadataByIdsUsing(
      transaction,
      {
        fixtureNamespace: input.fixtureNamespace,
        caseId: receipt.caseId,
        roomId: receipt.roomId,
        sourceIds: allRefs.map(({ sourceId }) => sourceId),
      },
    );
    if (sourceRead.status !== "available") return { status: "unavailable" };
    const rowsById = new Map(sourceRead.rows.map((row) => [row.id, row]));
    const receiptSourceIds = new Set(
      receiptSourceRefs.map(({ sourceId }) => sourceId),
    );
    const briefSourceIds = new Set(briefRefs.map(({ sourceId }) => sourceId));
    const withdrawnSourceRefs: SourceRef[] = [];
    const withdrawnSourceBindings: Array<
      Readonly<{
        sourceRef: SourceRef;
        currentSourceRef: SourceRef;
        futureUseState: "withdrawn";
        futureSharedAiUseStatus: "prohibited";
      }>
    > = [];
    const grantCandidates: SharedRuntimeGrantCandidate[] = [];
    let grantProofs: readonly SharedRuntimeSourceGrantProof[] = [];
    for (const ref of allRefs) {
      const row = rowsById.get(ref.sourceId);
      if (!row) return { status: "unavailable" };
      if (
        row.author_type !== "human" ||
        row.author_user_id !== ref.author.actorId
      ) {
        return { status: "authority_changed" };
      }
      const assessment = assessSharedRuntimeHumanSourceMetadataRow(row, {
        fixtureNamespace: input.fixtureNamespace,
        caseId: receipt.caseId,
        roomId: receipt.roomId,
        participantUserIds: receipt.participantUserIds,
      });
      if (assessment.status === "unavailable") {
        return { status: "unavailable" };
      }
      const currentRef =
        assessment.status === "grant_required"
          ? assessment.candidate.ref
          : assessment.ref;
      if (assessment.status === "excluded") {
        const priorFutureUseVersion = revisionSchema.safeParse(
          ref.eligibilityRevision,
        );
        const currentFutureUseVersion = revisionSchema.safeParse(
          currentRef.eligibilityRevision,
        );
        const priorIdentityAtCurrentVersion = {
          ...ref,
          eligibilityRevision: currentRef.eligibilityRevision,
        };
        if (
          !rebuilding ||
          !briefSourceIds.has(ref.sourceId) ||
          receiptSourceIds.has(ref.sourceId) ||
          !isDeepStrictEqual(currentRef, priorIdentityAtCurrentVersion) ||
          !priorFutureUseVersion.success ||
          !currentFutureUseVersion.success ||
          BigInt(currentFutureUseVersion.data) <=
            BigInt(priorFutureUseVersion.data) ||
          row.status !== "saved" ||
          row.source_author_future_use_version !==
            currentRef.eligibilityRevision ||
          row.source_author_future_use_state !== "withdrawn" ||
          row.future_shared_ai_use_status !== "prohibited" ||
          row.invalidated_at !== null ||
          row.invalidated_by_operation_id !== null ||
          row.retrospective_grant_id !== null ||
          row.retrospective_grant_version !== null
        ) {
          return { status: "authority_changed" };
        }
        withdrawnSourceRefs.push(ref);
        withdrawnSourceBindings.push({
          sourceRef: ref,
          currentSourceRef: currentRef,
          futureUseState: "withdrawn",
          futureSharedAiUseStatus: "prohibited",
        });
        continue;
      }
      if (!isDeepStrictEqual(currentRef, ref)) {
        return { status: "authority_changed" };
      }
      if (assessment.status === "grant_required") {
        grantCandidates.push(assessment.candidate);
      }
    }

    if (grantCandidates.length > 0) {
      const grantProof = await readSharedRuntimeGrantProofUsing(transaction, {
        fixtureNamespace: input.fixtureNamespace,
        caseId: receipt.caseId,
        roomId: receipt.roomId,
        relationshipId: receipt.relationshipId,
        participantUserIds: receipt.participantUserIds,
        candidates: grantCandidates,
      });
      if (grantProof.status !== "available") return { status: "unavailable" };
      if (grantProof.proofs.length !== grantCandidates.length) {
        return { status: "unavailable" };
      }
      if (
        grantProof.proofs.some(({ eligibility }) => eligibility !== "eligible")
      ) {
        return { status: "authority_changed" };
      }
      grantProofs = grantProof.proofs;
    }

    const withdrawnSourceIds = new Set(
      withdrawnSourceRefs.map(({ sourceId }) => sourceId),
    );
    const dependencyHashes = await readSharedRuntimeDependencyHashesUsing(
      transaction,
      {
        fixtureNamespace: input.fixtureNamespace,
        caseId: receipt.caseId,
        roomId: receipt.roomId,
        refs: allRefs.filter(
          ({ sourceId }) => !withdrawnSourceIds.has(sourceId),
        ),
      },
    );
    if (dependencyHashes === null) return { status: "unavailable" };
    const originalSourceHashBindings: {
      ref: SourceRef;
      contentHash: string;
    }[] = [];
    for (const ref of receiptSourceRefs) {
      const capturedHash = receipt.dependencyContentHashes[ref.sourceId];
      const currentHash = dependencyHashes[ref.sourceId];
      if (
        typeof capturedHash !== "string" ||
        !digestSchema.safeParse(capturedHash).success ||
        typeof currentHash !== "string" ||
        !digestSchema.safeParse(currentHash).success
      ) {
        return { status: "unavailable" };
      }
      if (currentHash !== capturedHash) {
        return { status: "authority_changed" };
      }
      originalSourceHashBindings.push({ ref, contentHash: capturedHash });
    }

    const briefSourceHashBindings: {
      ref: SourceRef;
      contentHash: string;
    }[] = [];
    for (const ref of briefRefs) {
      if (withdrawnSourceIds.has(ref.sourceId)) continue;
      const contentHash = dependencyHashes[ref.sourceId];
      if (
        typeof contentHash !== "string" ||
        !digestSchema.safeParse(contentHash).success
      ) {
        return { status: "unavailable" };
      }
      briefSourceHashBindings.push({ ref, contentHash });
    }

    const [relationshipRevisionRow] = await transaction
      .select({
        id: relationships.id,
        status: relationships.status,
        revision: sql<string>`${relationships.version}::text`,
      })
      .from(relationships)
      .where(
        and(
          eq(relationships.fixtureNamespace, input.fixtureNamespace),
          eq(relationships.id, receipt.relationshipId),
        ),
      )
      .limit(2);
    if (
      !relationshipRevisionRow ||
      relationshipRevisionRow.id !== receipt.relationshipId ||
      relationshipRevisionRow.status !== "linked"
    ) {
      return { status: "authority_changed" };
    }
    const membershipRevision = revisionSchema.safeParse(
      relationshipRevisionRow.revision,
    );
    if (!membershipRevision.success || membershipRevision.data === "0") {
      return { status: "unavailable" };
    }

    const effectiveCharterRows = await transaction
      .select({
        version: sql<string>`${roomCharterVersions.version}::text`,
      })
      .from(roomCharterVersions)
      .where(
        and(
          eq(roomCharterVersions.fixtureNamespace, input.fixtureNamespace),
          eq(roomCharterVersions.caseId, receipt.caseId),
          eq(roomCharterVersions.roomId, receipt.roomId),
          eq(roomCharterVersions.status, "effective"),
        ),
      )
      .limit(2);
    if (effectiveCharterRows.length !== 1 || !effectiveCharterRows[0]) {
      return { status: "authority_changed" };
    }
    const effectiveCharterRevision = revisionSchema.safeParse(
      effectiveCharterRows[0].version,
    );
    if (
      !effectiveCharterRevision.success ||
      effectiveCharterRevision.data === "0"
    ) {
      return { status: "unavailable" };
    }

    const grantProofBindings = grantProofs.map((proof) => ({
      sourceRef: proof.sourceRef,
      grantId: proof.grantId,
      grantVersion: proof.grantVersion,
      eligibility: proof.eligibility,
      authorityDigest: proof.authorityDigest,
    }));
    const audience = [...receipt.participantUserIds].sort();
    const authorityRevisions = {
      membership: membershipRevision.data,
      eligibility: effectiveCharterRevision.data,
      profilePolicies: [],
    } as const;
    const newSourceRefs =
      options.mode === "rebuild_intake"
        ? receiptSourceRefs.filter(
            (ref) => BigInt(ref.seq) > BigInt(briefThroughSeq),
          )
        : [];
    const retainedBriefSourceRefs =
      options.mode === "rebuild_intake"
        ? briefRefs.filter(
            (briefRef) =>
              !withdrawnSourceRefs.some((withdrawnSourceRef) =>
                isDeepStrictEqual(withdrawnSourceRef, briefRef),
              ),
          )
        : [];
    if (
      rebuilding &&
      (withdrawnSourceRefs.length === 0 ||
        (options.mode === "rebuild_intake" && newSourceRefs.length === 0))
    ) {
      return { status: "not_required" };
    }

    const maintenanceScope = {
      fixtureNamespace: input.fixtureNamespace,
      operationId: receipt.operationId,
      publicationReceiptId: receipt.receiptId,
      attemptId: receipt.attemptId,
      actorId: receipt.actorId,
      runtimeRevision: receipt.runtimeRevision,
      policyRevision: receipt.policyRevision,
      historyPolicyRevision: receipt.historyPolicyRevision,
      roomId: receipt.roomId,
      caseId: receipt.caseId,
      relationshipId: receipt.relationshipId,
      audience,
      historyStartSequence: receipt.historyStartSequence,
      readThroughSeq: receipt.readThroughSeq,
      epoch: receipt.epoch,
      authorityRevisions,
      originalHumanSources: originalSourceHashBindings,
      briefRevision,
      briefSources: briefSourceHashBindings,
      grantProofs: grantProofBindings,
    };
    const scopeDigest = rebuilding
      ? contentFreeCanonicalDigest(
          "emorapy.ecr_shared_case_brief_rebuild_scope.v1",
          {
            ...maintenanceScope,
            originalBriefSourceRefs: briefRefs,
            withdrawnSourceBindings,
          },
        )
      : contentFreeCanonicalDigest(
          "emorapy.ecr_shared_case_brief_maintenance_scope.v1",
          maintenanceScope,
        );
    const parsedScope = scopeProjectionSchema.safeParse({
      schemaVersion: "scope/1",
      scopeId: receipt.receiptId,
      threadId: receipt.roomId,
      epoch: receipt.epoch,
      audience,
      relationshipId: receipt.relationshipId,
      purpose: "case_maintenance",
      authorityRevisions,
      profileProjections: [],
      result: "allowed",
      dependencyRefs: receiptSourceRefs,
      scopeDigest,
    });
    if (!parsedScope.success) return { status: "unavailable" };

    const authority: AvailableMaintenanceAuthority = {
      status: "available",
      operationId: receipt.operationId,
      publicationReceiptId: receipt.receiptId,
      attemptId: receipt.attemptId,
      principalId: receipt.actorId,
      threadId: receipt.threadId,
      caseId: receipt.caseId,
      relationshipId: receipt.relationshipId,
      participantUserIds: receipt.participantUserIds,
      runtimeRevision: receipt.runtimeRevision,
      policyRevision: receipt.policyRevision,
      epoch: receipt.epoch,
      historyStartSequence: receipt.historyStartSequence,
      readThroughSeq: receipt.readThroughSeq,
      briefRevision,
      sourceRefs: receiptSourceRefs,
      originalSourceHashBindings: Object.freeze(
        originalSourceHashBindings.map(({ ref, contentHash }) =>
          Object.freeze({
            ref: Object.freeze({
              ...ref,
              author: Object.freeze({ ...ref.author }),
            }),
            contentHash,
          }),
        ),
      ),
      scope: parsedScope.data,
    };
    if (rebuilding) {
      const rebuildAuthority: AvailableRebuildAuthority = {
        ...authority,
        withdrawnSourceRefs,
      };
      if (options.mode === "rebuild_intake") {
        return {
          status: "available",
          authority: rebuildAuthority,
          oldBriefThroughSeq: briefThroughSeq,
          outputSequence: receipt.outputSequence,
          newSourceRefs: Object.freeze(
            newSourceRefs.map((ref) =>
              Object.freeze({
                ...ref,
                author: Object.freeze({ ...ref.author }),
              }),
            ),
          ),
          retainedBriefSourceRefs: Object.freeze(
            retainedBriefSourceRefs.map((ref) =>
              Object.freeze({
                ...ref,
                author: Object.freeze({ ...ref.author }),
              }),
            ),
          ),
          grantProofs,
        };
      }
      return {
        status: "available",
        authority: rebuildAuthority,
        oldBriefThroughSeq: briefThroughSeq,
        grantProofs,
      };
    }

    return {
      status: "available",
      authority,
      briefThroughSeq,
      briefRefs,
      grantProofs,
    };
  } catch {
    return { status: "unavailable" };
  }
}
