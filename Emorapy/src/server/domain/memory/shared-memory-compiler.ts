import { and, desc, eq, gt, inArray, or } from "drizzle-orm";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";

import {
  sharedCaseMemoryProjectionSchema,
  type SharedCaseMemoryProjection,
} from "@/server/ai/conversation-runtime/contracts/context";
import { sha256Utf8 } from "@/server/ai/contracts/model-input-vnext-primitives";
import type { EmorapyDatabase } from "@/server/data/database";
import {
  caseParticipants,
  privateOutcomes,
  privateLearningProposals,
  privateLearningProposalVersions,
  operationReceipts,
  relationships,
  repairCases,
  relationshipParticipants,
  sharedMemoryItems,
  sharedMemoryItemVersions,
  sharedMemoryProposals,
  sharedMemoryProposalVersions,
  sharedMemoryProposalDecisions,
} from "@/server/data/schema";
import {
  classifySourceApprovalProvenance,
  classifySourceApprovalReceiptProvenance,
} from "@/server/domain/memory/shared-memory-origin-provenance";
import { loadRoomAuthoritySnapshotUsing } from "@/server/domain/room/room-authority-snapshot";
import { resolveRoomCapabilities } from "@/server/domain/room/room-capability-resolver";
import type { SharedFrameMemoryCandidate } from "@/server/domain/room/decision-core-compiler";
import { sharedMemoryContextLimit } from "@/shared/contracts/memory";

type Database =
  | EmorapyDatabase
  | Parameters<Parameters<EmorapyDatabase["transaction"]>[0]>[0];
type Transaction = Parameters<Parameters<EmorapyDatabase["transaction"]>[0]>[0];
type SharedCaseMemoryDependency = Readonly<
  Pick<
    SharedCaseMemoryProjection,
    "itemId" | "itemVersion" | "approvalReceiptId" | "contentHash"
  >
>;

function currentSharedMemoryAuthorityConditions(
  fixtureNamespace: string,
  relationshipId: string,
  caseId: string,
  currentTime: Date,
) {
  return and(
    eq(sharedMemoryItems.fixtureNamespace, fixtureNamespace),
    eq(sharedMemoryItems.relationshipId, relationshipId),
    eq(sharedMemoryItems.currentStatus, "active"),
    eq(sharedMemoryItemVersions.status, "active"),
    eq(relationships.status, "linked"),
    eq(privateOutcomes.currentStatus, "submitted"),
    eq(privateOutcomes.currentVersion, sharedMemoryItems.sourceOutcomeVersion),
    gt(sharedMemoryItemVersions.expiresAt, currentTime),
    or(
      and(
        eq(sharedMemoryItems.target, "case_limited_perspective"),
        eq(sharedMemoryItems.caseId, caseId),
        eq(repairCases.status, "room_active"),
      ),
      or(
        eq(sharedMemoryItems.target, "durable_shared_perspective"),
        eq(sharedMemoryItems.target, "durable_shared_fact"),
        eq(sharedMemoryItems.target, "durable_shared_agreement"),
      ),
    ),
  );
}

async function readCandidates(
  database: Database,
  fixtureNamespace: string,
  relationshipId: string,
  caseId: string,
  currentTime: Date,
  limit: number,
  identity?: Readonly<{ itemId: string; itemVersion: number }>,
  page?: Readonly<{
    offset: number;
    participantUserIds: readonly [string, string];
  }>,
) {
  const query = database
    .select({
      item: sharedMemoryItems,
      itemVersion: sharedMemoryItemVersions,
      outcome: {
        caseId: privateOutcomes.caseId,
        ownerUserId: privateOutcomes.ownerUserId,
      },
      proposal: sharedMemoryProposals,
      approved: sharedMemoryProposalVersions,
      learning: privateLearningProposals,
      learningVersion: {
        proposalId: privateLearningProposalVersions.proposalId,
        version: privateLearningProposalVersions.version,
      },
      decision: sharedMemoryProposalDecisions,
      receipt: operationReceipts,
    })
    .from(sharedMemoryItems)
    .innerJoin(
      sharedMemoryItemVersions,
      and(
        eq(sharedMemoryItemVersions.itemId, sharedMemoryItems.id),
        eq(sharedMemoryItemVersions.version, sharedMemoryItems.currentVersion),
        eq(sharedMemoryItemVersions.fixtureNamespace, fixtureNamespace),
      ),
    )
    .innerJoin(
      privateOutcomes,
      and(
        eq(privateOutcomes.id, sharedMemoryItems.sourceOutcomeId),
        eq(privateOutcomes.fixtureNamespace, fixtureNamespace),
      ),
    )
    .innerJoin(
      relationships,
      and(
        eq(relationships.id, sharedMemoryItems.relationshipId),
        eq(relationships.fixtureNamespace, fixtureNamespace),
      ),
    )
    .innerJoin(
      repairCases,
      and(
        eq(repairCases.id, sharedMemoryItems.caseId),
        eq(repairCases.fixtureNamespace, fixtureNamespace),
      ),
    )
    .leftJoin(
      sharedMemoryProposals,
      and(
        eq(sharedMemoryProposals.id, sharedMemoryItems.proposalId),
        eq(sharedMemoryProposals.fixtureNamespace, fixtureNamespace),
      ),
    )
    .leftJoin(
      sharedMemoryProposalVersions,
      and(
        eq(
          sharedMemoryProposalVersions.proposalId,
          sharedMemoryItems.proposalId,
        ),
        eq(
          sharedMemoryProposalVersions.version,
          sharedMemoryItems.proposalVersion,
        ),
        eq(sharedMemoryProposalVersions.fixtureNamespace, fixtureNamespace),
      ),
    )
    .leftJoin(
      privateLearningProposals,
      and(
        eq(
          privateLearningProposals.id,
          sharedMemoryProposals.sourcePrivateProposalId,
        ),
        eq(privateLearningProposals.fixtureNamespace, fixtureNamespace),
      ),
    )
    .leftJoin(
      privateLearningProposalVersions,
      and(
        eq(
          privateLearningProposalVersions.proposalId,
          sharedMemoryProposals.sourcePrivateProposalId,
        ),
        eq(
          privateLearningProposalVersions.version,
          sharedMemoryProposals.sourcePrivateProposalVersion,
        ),
        eq(privateLearningProposalVersions.fixtureNamespace, fixtureNamespace),
      ),
    )
    .leftJoin(
      sharedMemoryProposalDecisions,
      and(
        eq(
          sharedMemoryProposalDecisions.proposalId,
          sharedMemoryItems.proposalId,
        ),
        eq(
          sharedMemoryProposalDecisions.proposalVersion,
          sharedMemoryItems.proposalVersion,
        ),
        eq(
          sharedMemoryProposalDecisions.actorUserId,
          sharedMemoryItems.sourceUserId,
        ),
        eq(sharedMemoryProposalDecisions.decision, "source_approve"),
        eq(sharedMemoryProposalDecisions.fixtureNamespace, fixtureNamespace),
      ),
    )
    .leftJoin(
      operationReceipts,
      and(
        eq(operationReceipts.id, sharedMemoryProposalDecisions.operationId),
        eq(operationReceipts.fixtureNamespace, fixtureNamespace),
      ),
    )
    .where(
      and(
        currentSharedMemoryAuthorityConditions(
          fixtureNamespace,
          relationshipId,
          caseId,
          currentTime,
        ),
        identity ? eq(sharedMemoryItems.id, identity.itemId) : undefined,
        identity
          ? eq(sharedMemoryItems.currentVersion, identity.itemVersion)
          : undefined,
        page
          ? eq(sharedMemoryItems.target, "case_limited_perspective")
          : undefined,
        page
          ? eq(sharedMemoryItemVersions.target, "case_limited_perspective")
          : undefined,
        page
          ? eq(sharedMemoryItemVersions.purpose, "repair_conversation")
          : undefined,
        page
          ? inArray(sharedMemoryItems.sourceUserId, page.participantUserIds)
          : undefined,
      ),
    )
    .orderBy(desc(sharedMemoryItems.updatedAt), desc(sharedMemoryItems.id))
    .limit(limit);
  return page ? query.offset(page.offset) : query;
}

type CandidateRow = Awaited<ReturnType<typeof readCandidates>>[number];

function admitted(row: CandidateRow, fixtureNamespace: string) {
  const {
    item,
    itemVersion,
    outcome,
    proposal,
    approved,
    learning,
    learningVersion,
    decision,
    receipt,
  } = row;
  if (item.target !== "case_limited_perspective") return true;
  if (
    !proposal ||
    !approved ||
    !learning ||
    !learningVersion ||
    !decision ||
    !receipt
  )
    return false;
  if (
    outcome.caseId !== item.caseId ||
    outcome.ownerUserId !== item.sourceUserId ||
    learning.caseId !== item.caseId ||
    learning.ownerUserId !== item.sourceUserId ||
    learning.sourceOutcomeId !== item.sourceOutcomeId ||
    learning.sourceOutcomeVersion !== item.sourceOutcomeVersion ||
    proposal.currentStatus !== "active" ||
    proposal.currentVersion !== item.proposalVersion ||
    approved.proposalId !== item.proposalId ||
    approved.version !== item.proposalVersion ||
    !["draft", "correction_pending"].includes(approved.status) ||
    approved.exactText !== itemVersion.exactText ||
    approved.target !== itemVersion.target ||
    approved.claimType !== itemVersion.claimType ||
    itemVersion.claimType !== "source_perspective" ||
    itemVersion.authority !== "shared_perspective" ||
    approved.audience !== itemVersion.audience ||
    approved.purpose !== itemVersion.purpose ||
    approved.visibilityScope !== itemVersion.visibilityScope ||
    approved.duration !== itemVersion.duration ||
    approved.expectedEffect !== itemVersion.expectedEffect ||
    approved.reviewAt?.getTime() !== itemVersion.reviewAt?.getTime() ||
    approved.expiresAt.getTime() !== itemVersion.expiresAt.getTime()
  )
    return false;
  return (
    classifySourceApprovalProvenance({
      namespace: fixtureNamespace,
      item,
      itemVersion,
      proposal,
      decisions: [decision],
      receipts: [receipt],
      candidates: [],
    }) === "origin_matched"
  );
}

function toCandidate(row: CandidateRow): SharedFrameMemoryCandidate {
  return {
    itemId: row.item.id,
    itemVersion: row.item.currentVersion,
    sourceUserId: row.item.sourceUserId,
    exactText: row.itemVersion.exactText,
    claimType: row.itemVersion.claimType,
    target: row.item.target,
    authority: row.itemVersion.authority,
  };
}

export async function compileSharedMemoryForCaseUsing(
  database: Database,
  fixtureNamespace: string,
  relationshipId: string,
  caseId: string,
  currentTime: Date,
  limit = sharedMemoryContextLimit,
): Promise<readonly SharedFrameMemoryCandidate[]> {
  if (limit < 0 || limit > sharedMemoryContextLimit) return [];
  const rows = await readCandidates(
    database,
    fixtureNamespace,
    relationshipId,
    caseId,
    currentTime,
    limit,
  );
  return rows.filter((row) => admitted(row, fixtureNamespace)).map(toCandidate);
}

export async function readCurrentSharedMemoryItemByExactIdentityUsing(
  database: Database,
  input: Readonly<{
    fixtureNamespace: string;
    relationshipId: string;
    caseId: string;
    itemId: string;
    itemVersion: number;
    currentTime: Date;
  }>,
) {
  const [row] = await readCandidates(
    database,
    input.fixtureNamespace,
    input.relationshipId,
    input.caseId,
    input.currentTime,
    1,
    input,
  );
  return row && admitted(row, input.fixtureNamespace) ? toCandidate(row) : null;
}

const currentCaseSharedMemoryReaderInputSchema = z
  .object({
    fixtureNamespace: z.string().min(1).max(200),
    roomId: z.string().uuid(),
    relationshipId: z.string().uuid(),
    caseId: z.string().uuid(),
    participantUserIds: z.tuple([z.string().uuid(), z.string().uuid()]),
    itemId: z.string().uuid(),
    itemVersion: z.number().int().positive(),
    currentTime: z.date(),
  })
  .strict();

const currentCaseSharedMemoryCaptureSetSchema = z
  .array(sharedCaseMemoryProjectionSchema)
  .min(1)
  .max(sharedMemoryContextLimit)
  .superRefine((captures, context) => {
    for (let index = 1; index < captures.length; index += 1) {
      const previous = captures[index - 1]?.itemId;
      const current = captures[index]?.itemId;
      if (
        previous === undefined ||
        current === undefined ||
        previous >= current
      ) {
        context.addIssue({
          code: "custom",
          path: [index, "itemId"],
          message: "Shared Case Memory captures must be unique and sorted.",
        });
      }
    }
  });

const currentCaseSharedMemoryCaptureSetReaderInputSchema = z
  .object({
    fixtureNamespace: z.string().min(1).max(200),
    roomId: z.string().uuid(),
    relationshipId: z.string().uuid(),
    caseId: z.string().uuid(),
    participantUserIds: z.tuple([z.string().uuid(), z.string().uuid()]),
    captures: currentCaseSharedMemoryCaptureSetSchema,
    currentTime: z.date(),
  })
  .strict();

const storedSharedCaseMemoryDependencySchema = z
  .object({
    itemId: z.string().uuid(),
    itemVersion: z.number().int().positive().refine(Number.isSafeInteger),
    approvalReceiptId: z.string().uuid(),
    contentHash: z.string().regex(/^[a-f0-9]{64}$/),
  })
  .strict();

const storedSharedCaseMemoryDependencySetSchema = z
  .array(storedSharedCaseMemoryDependencySchema)
  .max(sharedMemoryContextLimit)
  .superRefine((dependencies, context) => {
    for (let index = 1; index < dependencies.length; index += 1) {
      const previous = dependencies[index - 1]?.itemId.toLowerCase();
      const current = dependencies[index]?.itemId.toLowerCase();
      if (
        previous === undefined ||
        current === undefined ||
        previous >= current
      ) {
        context.addIssue({
          code: "custom",
          path: [index, "itemId"],
          message:
            "Stored Shared Case Memory dependencies must be unique and sorted.",
        });
      }
    }
  });

const storedSharedCaseMemoryAuthorityReaderInputSchema = z
  .object({
    fixtureNamespace: z.string().min(1).max(200),
    roomId: z.string().uuid(),
    relationshipId: z.string().uuid(),
    caseId: z.string().uuid(),
    participantUserIds: z.tuple([z.string().uuid(), z.string().uuid()]),
    dependencies: storedSharedCaseMemoryDependencySetSchema.nullable(),
    currentTime: z.date(),
  })
  .strict();

export type CurrentCaseApprovedSharedMemoryPerspective = Readonly<{
  itemId: string;
  itemVersion: number;
  exactText: string;
  authorUserId: string;
  target: "case_limited_perspective";
  claimType: "source_perspective";
  authority: "shared_perspective";
  audience: "case_participants";
  purpose: "repair_conversation";
  visibilityScope: "current_case";
  duration: "30_days_or_case_end";
  expiresAt: string;
  scope: Readonly<{
    roomId: string;
    relationshipId: string;
    caseId: string;
    participantUserIds: readonly [string, string];
  }>;
  approval: Readonly<{
    proposalId: string;
    proposalVersion: number;
    receiptId: string;
  }>;
}>;

function sameCanonicalParticipantPair(
  actual: readonly string[],
  expected: readonly [string, string],
): boolean {
  if (actual.length !== 2) return false;
  const canonical = actual.map((id) => id.toLowerCase()).sort();
  return canonical[0] === expected[0] && canonical[1] === expected[1];
}

type CurrentCaseMemoryReadScope = Readonly<{
  fixtureNamespace: string;
  roomId: string;
  relationshipId: string;
  caseId: string;
  participantUserIds: readonly [string, string];
  currentTime: Date;
}>;

async function currentCaseRoomAuthorityUsing(
  database: Database,
  input: CurrentCaseMemoryReadScope,
): Promise<"current" | "changed" | "unavailable"> {
  const { fixtureNamespace, roomId, relationshipId, caseId } = input;
  const expectedParticipants = input.participantUserIds;
  if (
    expectedParticipants.length !== 2 ||
    expectedParticipants[0] === expectedParticipants[1]
  ) {
    return "unavailable";
  }

  const caseMemberRows = await database
    .select({ userId: caseParticipants.userId })
    .from(caseParticipants)
    .where(
      and(
        eq(caseParticipants.fixtureNamespace, fixtureNamespace),
        eq(caseParticipants.caseId, caseId),
      ),
    );
  if (
    !sameCanonicalParticipantPair(
      caseMemberRows.map((row) => row.userId),
      expectedParticipants,
    )
  ) {
    return "unavailable";
  }

  const relationshipMemberRows = await database
    .select({
      userId: relationshipParticipants.userId,
      accessEndedAt: relationshipParticipants.accessEndedAt,
    })
    .from(relationshipParticipants)
    .where(
      and(
        eq(relationshipParticipants.fixtureNamespace, fixtureNamespace),
        eq(relationshipParticipants.relationshipId, relationshipId),
      ),
    );
  if (
    !sameCanonicalParticipantPair(
      relationshipMemberRows.map((row) => row.userId),
      expectedParticipants,
    )
  ) {
    return "unavailable";
  }
  if (relationshipMemberRows.some((row) => row.accessEndedAt !== null)) {
    return "changed";
  }

  for (const actorUserId of expectedParticipants) {
    const snapshot = await loadRoomAuthoritySnapshotUsing(
      database,
      fixtureNamespace,
      actorUserId,
      roomId,
    );
    if (
      !snapshot ||
      snapshot.roomId !== roomId ||
      snapshot.caseId !== caseId ||
      snapshot.relationshipId !== relationshipId
    ) {
      return "unavailable";
    }
    if (
      snapshot.relationshipStatus !== "linked" ||
      snapshot.actorAccessEnded ||
      snapshot.caseStatus !== "room_active" ||
      !resolveRoomCapabilities(snapshot).invokeMention.allowed
    ) {
      return "changed";
    }
  }
  return "current";
}

type CurrentCaseMemoryReadItem = Readonly<{
  itemId: string;
  itemVersion: number;
  expectedCapture?: SharedCaseMemoryProjection;
}>;

type VerifiedCurrentCaseMemoryRead = Readonly<{
  projection: SharedCaseMemoryProjection;
  proposalId: string;
  proposalVersion: number;
}>;

function verifiedCurrentCaseMemoryRow(
  row: CandidateRow,
  input: CurrentCaseMemoryReadScope,
  expectedCapture?: SharedCaseMemoryProjection,
): VerifiedCurrentCaseMemoryRead | null {
  const { item, itemVersion, proposal, receipt } = row;
  if (
    item.caseId !== input.caseId ||
    item.relationshipId !== input.relationshipId ||
    !input.participantUserIds.includes(item.sourceUserId.toLowerCase()) ||
    item.target !== "case_limited_perspective" ||
    itemVersion.target !== "case_limited_perspective" ||
    itemVersion.claimType !== "source_perspective" ||
    itemVersion.authority !== "shared_perspective" ||
    itemVersion.audience !== "case_participants" ||
    itemVersion.purpose !== "repair_conversation" ||
    itemVersion.visibilityScope !== "current_case" ||
    itemVersion.duration !== "30_days_or_case_end" ||
    itemVersion.expiresAt.getTime() <= input.currentTime.getTime() ||
    !admitted(row, input.fixtureNamespace) ||
    !proposal ||
    !receipt
  ) {
    return null;
  }

  const projection = sharedCaseMemoryProjectionSchema.parse({
    schemaVersion: "shared_case_memory/1",
    itemId: item.id,
    itemVersion: item.currentVersion,
    approvalReceiptId: receipt.id,
    caseId: input.caseId,
    relationshipId: input.relationshipId,
    authorUserId: item.sourceUserId,
    expiresAt: itemVersion.expiresAt.toISOString(),
    exactText: itemVersion.exactText,
    contentHash: sha256Utf8(itemVersion.exactText),
    purpose: "repair_conversation",
  });
  if (expectedCapture && !isDeepStrictEqual(projection, expectedCapture)) {
    return null;
  }
  return Object.freeze({
    projection: Object.freeze(projection),
    proposalId: proposal.id,
    proposalVersion: proposal.currentVersion,
  });
}

async function readCurrentCaseApprovedMemoryItemsUsing(
  database: Database,
  input: CurrentCaseMemoryReadScope,
  items: readonly CurrentCaseMemoryReadItem[],
): Promise<readonly VerifiedCurrentCaseMemoryRead[] | null> {
  if (items.length === 0 || items.length > sharedMemoryContextLimit) {
    return null;
  }

  if ((await currentCaseRoomAuthorityUsing(database, input)) !== "current") {
    return null;
  }

  const { fixtureNamespace, relationshipId, caseId, currentTime } = input;
  const verified: VerifiedCurrentCaseMemoryRead[] = [];
  for (const requested of items) {
    const [row] = await readCandidates(
      database,
      fixtureNamespace,
      relationshipId,
      caseId,
      currentTime,
      1,
      { itemId: requested.itemId, itemVersion: requested.itemVersion },
    );
    if (!row) return null;
    const current = verifiedCurrentCaseMemoryRow(
      row,
      input,
      requested.expectedCapture,
    );
    if (!current) return null;
    verified.push(current);
  }
  return Object.freeze(verified);
}

function canonicalParticipantPair(
  participantUserIds: readonly [string, string],
): readonly [string, string] | null {
  const canonical = participantUserIds.map((id) => id.toLowerCase()).sort();
  if (canonical[0] === canonical[1]) return null;
  return Object.freeze([canonical[0]!, canonical[1]!]);
}

/** Checks an exact captured set in a transaction already owned by the caller. */
export async function readCurrentCaseApprovedSharedMemoryPerspectivesForRoomUsing(
  database: Database,
  rawInput: Readonly<{
    fixtureNamespace: string;
    roomId: string;
    relationshipId: string;
    caseId: string;
    participantUserIds: readonly [string, string];
    captures: readonly SharedCaseMemoryProjection[];
    currentTime: Date;
  }>,
): Promise<readonly SharedCaseMemoryProjection[] | null> {
  const parsed =
    currentCaseSharedMemoryCaptureSetReaderInputSchema.safeParse(rawInput);
  if (!parsed.success || !Number.isFinite(parsed.data.currentTime.getTime())) {
    return null;
  }
  const participantUserIds = canonicalParticipantPair(
    parsed.data.participantUserIds,
  );
  if (!participantUserIds) return null;

  const captures = parsed.data.captures;
  const relationshipId = parsed.data.relationshipId.toLowerCase();
  const caseId = parsed.data.caseId.toLowerCase();
  if (
    captures.some(
      (capture) =>
        capture.caseId.toLowerCase() !== caseId ||
        capture.relationshipId.toLowerCase() !== relationshipId ||
        !participantUserIds.includes(capture.authorUserId.toLowerCase()),
    )
  ) {
    return null;
  }

  const verified = await readCurrentCaseApprovedMemoryItemsUsing(
    database,
    {
      fixtureNamespace: parsed.data.fixtureNamespace,
      roomId: parsed.data.roomId.toLowerCase(),
      relationshipId,
      caseId,
      participantUserIds,
      currentTime: parsed.data.currentTime,
    },
    captures.map((capture) => ({
      itemId: capture.itemId.toLowerCase(),
      itemVersion: capture.itemVersion,
      expectedCapture: capture,
    })),
  );
  return verified?.map(({ projection }) => projection) ?? null;
}

const currentCaseSharedMemoryPerspectiveListReaderInputSchema = z
  .object({
    fixtureNamespace: z.string().min(1).max(200),
    roomId: z.string().uuid(),
    relationshipId: z.string().uuid(),
    caseId: z.string().uuid(),
    participantUserIds: z.tuple([z.string().uuid(), z.string().uuid()]),
    currentTime: z.date(),
  })
  .strict();

export type CurrentCaseApprovedSharedMemoryPerspectiveListResult =
  | Readonly<{
      status: "available";
      items: readonly SharedCaseMemoryProjection[];
    }>
  | Readonly<{ status: "changed" | "unavailable" }>;

/**
 * Lists current approved same-Case perspectives in the caller's Room-authority
 * locks or repeatable-read transaction. Offset paging requires that one stable
 * candidate view for every page.
 */
export async function listCurrentCaseApprovedSharedMemoryPerspectivesForRoomUsing(
  database: Transaction,
  rawInput: Readonly<{
    fixtureNamespace: string;
    roomId: string;
    relationshipId: string;
    caseId: string;
    participantUserIds: readonly [string, string];
    currentTime: Date;
  }>,
): Promise<CurrentCaseApprovedSharedMemoryPerspectiveListResult> {
  const parsed =
    currentCaseSharedMemoryPerspectiveListReaderInputSchema.safeParse(rawInput);
  if (!parsed.success || !Number.isFinite(parsed.data.currentTime.getTime())) {
    return { status: "unavailable" };
  }
  const participantUserIds = canonicalParticipantPair(
    parsed.data.participantUserIds,
  );
  if (!participantUserIds) return { status: "unavailable" };

  const input: CurrentCaseMemoryReadScope = {
    fixtureNamespace: parsed.data.fixtureNamespace,
    roomId: parsed.data.roomId.toLowerCase(),
    relationshipId: parsed.data.relationshipId.toLowerCase(),
    caseId: parsed.data.caseId.toLowerCase(),
    participantUserIds,
    currentTime: parsed.data.currentTime,
  };
  try {
    const authority = await currentCaseRoomAuthorityUsing(database, input);
    if (authority !== "current") return { status: authority };

    const items: SharedCaseMemoryProjection[] = [];
    const pageSize = sharedMemoryContextLimit;
    let offset = 0;
    while (items.length < sharedMemoryContextLimit) {
      const rows = await readCandidates(
        database,
        input.fixtureNamespace,
        input.relationshipId,
        input.caseId,
        input.currentTime,
        pageSize,
        undefined,
        { offset, participantUserIds },
      );
      for (const row of rows) {
        let current: VerifiedCurrentCaseMemoryRead | null;
        try {
          current = verifiedCurrentCaseMemoryRow(row, input);
        } catch (error) {
          if (!(error instanceof z.ZodError)) {
            return { status: "unavailable" };
          }
          current = null;
        }
        if (current) items.push(current.projection);
        if (items.length === sharedMemoryContextLimit) break;
      }
      if (rows.length < pageSize || items.length === sharedMemoryContextLimit) {
        break;
      }
      offset += rows.length;
      if (!Number.isSafeInteger(offset)) return { status: "unavailable" };
    }
    items.sort((left, right) =>
      left.itemId < right.itemId ? -1 : left.itemId > right.itemId ? 1 : 0,
    );
    return { status: "available", items: Object.freeze(items) };
  } catch {
    return { status: "unavailable" };
  }
}

/** Reads one currently qualified same-Case source under both participants' Room authority. */
export async function readCurrentCaseApprovedSharedMemoryPerspectiveForRoomUsing(
  database: EmorapyDatabase,
  rawInput: Readonly<{
    fixtureNamespace: string;
    roomId: string;
    relationshipId: string;
    caseId: string;
    participantUserIds: readonly [string, string];
    itemId: string;
    itemVersion: number;
    currentTime: Date;
  }>,
): Promise<CurrentCaseApprovedSharedMemoryPerspective | null> {
  const parsed = currentCaseSharedMemoryReaderInputSchema.safeParse(rawInput);
  if (!parsed.success || !Number.isFinite(parsed.data.currentTime.getTime())) {
    return null;
  }
  const fixtureNamespace = parsed.data.fixtureNamespace;
  const roomId = parsed.data.roomId.toLowerCase();
  const relationshipId = parsed.data.relationshipId.toLowerCase();
  const caseId = parsed.data.caseId.toLowerCase();
  const itemId = parsed.data.itemId.toLowerCase();
  const participantUserIds = parsed.data.participantUserIds
    .map((id) => id.toLowerCase())
    .sort() as [string, string];
  if (participantUserIds[0] === participantUserIds[1]) return null;
  const expectedParticipants = Object.freeze(participantUserIds) as readonly [
    string,
    string,
  ];
  const currentTime = parsed.data.currentTime;

  return database.transaction(
    async (transaction) => {
      const verifiedItems = await readCurrentCaseApprovedMemoryItemsUsing(
        transaction,
        {
          fixtureNamespace,
          roomId,
          relationshipId,
          caseId,
          participantUserIds: expectedParticipants,
          currentTime,
        },
        [{ itemId, itemVersion: parsed.data.itemVersion }],
      );
      const verified = verifiedItems?.[0];
      if (!verified) return null;
      const { projection } = verified;
      return Object.freeze({
        itemId: projection.itemId,
        itemVersion: projection.itemVersion,
        exactText: projection.exactText,
        authorUserId: projection.authorUserId,
        target: "case_limited_perspective",
        claimType: "source_perspective",
        authority: "shared_perspective",
        audience: "case_participants",
        purpose: "repair_conversation",
        visibilityScope: "current_case",
        duration: "30_days_or_case_end",
        expiresAt: projection.expiresAt,
        scope: Object.freeze({
          roomId,
          relationshipId,
          caseId,
          participantUserIds: expectedParticipants,
        }),
        approval: Object.freeze({
          proposalId: verified.proposalId,
          proposalVersion: verified.proposalVersion,
          receiptId: projection.approvalReceiptId,
        }),
      });
    },
    { isolationLevel: "repeatable read", accessMode: "read only" },
  );
}

async function readHistoricalSharedCaseMemoryDependencyUsing(
  database: Database,
  input: Readonly<{
    fixtureNamespace: string;
    relationshipId: string;
    caseId: string;
    participantUserIds: readonly [string, string];
    currentTime: Date;
  }>,
  dependency: SharedCaseMemoryDependency,
): Promise<Readonly<{
  status: "verified";
  projection: SharedCaseMemoryProjection;
  changed: boolean;
}> | null> {
  const rows = await database
    .select({
      item: sharedMemoryItems,
      itemVersion: sharedMemoryItemVersions,
      proposal: sharedMemoryProposals,
      approved: sharedMemoryProposalVersions,
      outcome: {
        caseId: privateOutcomes.caseId,
        ownerUserId: privateOutcomes.ownerUserId,
        currentStatus: privateOutcomes.currentStatus,
        currentVersion: privateOutcomes.currentVersion,
      },
      learning: {
        caseId: privateLearningProposals.caseId,
        ownerUserId: privateLearningProposals.ownerUserId,
        sourceOutcomeId: privateLearningProposals.sourceOutcomeId,
        sourceOutcomeVersion: privateLearningProposals.sourceOutcomeVersion,
      },
      decision: sharedMemoryProposalDecisions,
      receipt: operationReceipts,
    })
    .from(sharedMemoryItems)
    .innerJoin(
      sharedMemoryItemVersions,
      and(
        eq(sharedMemoryItemVersions.fixtureNamespace, input.fixtureNamespace),
        eq(sharedMemoryItemVersions.itemId, sharedMemoryItems.id),
        eq(sharedMemoryItemVersions.version, dependency.itemVersion),
      ),
    )
    .innerJoin(
      sharedMemoryProposals,
      and(
        eq(sharedMemoryProposals.fixtureNamespace, input.fixtureNamespace),
        eq(sharedMemoryProposals.id, sharedMemoryItems.proposalId),
      ),
    )
    .innerJoin(
      sharedMemoryProposalVersions,
      and(
        eq(
          sharedMemoryProposalVersions.fixtureNamespace,
          input.fixtureNamespace,
        ),
        eq(
          sharedMemoryProposalVersions.proposalId,
          sharedMemoryItemVersions.proposalId,
        ),
        eq(
          sharedMemoryProposalVersions.version,
          sharedMemoryItemVersions.proposalVersion,
        ),
      ),
    )
    .innerJoin(
      privateOutcomes,
      and(
        eq(privateOutcomes.fixtureNamespace, input.fixtureNamespace),
        eq(privateOutcomes.id, sharedMemoryItems.sourceOutcomeId),
      ),
    )
    .innerJoin(
      privateLearningProposals,
      and(
        eq(privateLearningProposals.fixtureNamespace, input.fixtureNamespace),
        eq(
          privateLearningProposals.id,
          sharedMemoryProposals.sourcePrivateProposalId,
        ),
      ),
    )
    .leftJoin(
      sharedMemoryProposalDecisions,
      and(
        eq(
          sharedMemoryProposalDecisions.fixtureNamespace,
          input.fixtureNamespace,
        ),
        eq(
          sharedMemoryProposalDecisions.proposalId,
          sharedMemoryItemVersions.proposalId,
        ),
        eq(
          sharedMemoryProposalDecisions.proposalVersion,
          sharedMemoryItemVersions.proposalVersion,
        ),
        eq(
          sharedMemoryProposalDecisions.actorUserId,
          sharedMemoryItems.sourceUserId,
        ),
        eq(sharedMemoryProposalDecisions.decision, "source_approve"),
      ),
    )
    .leftJoin(
      operationReceipts,
      and(
        eq(operationReceipts.fixtureNamespace, input.fixtureNamespace),
        eq(operationReceipts.id, sharedMemoryProposalDecisions.operationId),
      ),
    )
    .where(
      and(
        eq(sharedMemoryItems.fixtureNamespace, input.fixtureNamespace),
        eq(sharedMemoryItems.id, dependency.itemId),
        eq(sharedMemoryItems.caseId, input.caseId),
        eq(sharedMemoryItems.relationshipId, input.relationshipId),
      ),
    )
    .limit(2);
  if (rows.length !== 1) return null;

  const row = rows[0]!;
  const { item, itemVersion, proposal, approved, outcome, learning } = row;
  const decision = row.decision;
  const receipt = row.receipt;
  if (
    !decision ||
    !receipt ||
    item.id !== dependency.itemId ||
    item.currentVersion < dependency.itemVersion ||
    item.fixtureNamespace !== input.fixtureNamespace ||
    item.caseId !== input.caseId ||
    item.relationshipId !== input.relationshipId ||
    item.target !== "case_limited_perspective" ||
    !item.sourceUserId ||
    !input.participantUserIds.includes(item.sourceUserId.toLowerCase()) ||
    item.sourceOutcomeVersion < 1 ||
    itemVersion.fixtureNamespace !== input.fixtureNamespace ||
    itemVersion.itemId !== item.id ||
    itemVersion.version !== dependency.itemVersion ||
    itemVersion.status !== "active" ||
    itemVersion.proposalId !== item.proposalId ||
    itemVersion.target !== "case_limited_perspective" ||
    itemVersion.claimType !== "source_perspective" ||
    itemVersion.authority !== "shared_perspective" ||
    itemVersion.audience !== "case_participants" ||
    itemVersion.purpose !== "repair_conversation" ||
    itemVersion.visibilityScope !== "current_case" ||
    itemVersion.duration !== "30_days_or_case_end" ||
    !Number.isFinite(itemVersion.expiresAt.getTime()) ||
    proposal.fixtureNamespace !== input.fixtureNamespace ||
    proposal.id !== item.proposalId ||
    proposal.caseId !== item.caseId ||
    proposal.relationshipId !== item.relationshipId ||
    proposal.sourceUserId !== item.sourceUserId ||
    proposal.sourceOutcomeId !== item.sourceOutcomeId ||
    proposal.sourceOutcomeVersion !== item.sourceOutcomeVersion ||
    proposal.target !== item.target ||
    proposal.currentVersion < itemVersion.proposalVersion ||
    approved.fixtureNamespace !== input.fixtureNamespace ||
    approved.proposalId !== itemVersion.proposalId ||
    approved.version !== itemVersion.proposalVersion ||
    !["draft", "correction_pending"].includes(approved.status) ||
    approved.createdByUserId !== item.sourceUserId ||
    approved.target !== itemVersion.target ||
    approved.exactText !== itemVersion.exactText ||
    approved.claimType !== itemVersion.claimType ||
    approved.audience !== itemVersion.audience ||
    approved.purpose !== itemVersion.purpose ||
    approved.visibilityScope !== itemVersion.visibilityScope ||
    approved.duration !== itemVersion.duration ||
    approved.expectedEffect !== itemVersion.expectedEffect ||
    approved.reviewAt?.getTime() !== itemVersion.reviewAt?.getTime() ||
    approved.expiresAt.getTime() !== itemVersion.expiresAt.getTime() ||
    outcome.caseId !== item.caseId ||
    outcome.ownerUserId !== item.sourceUserId ||
    learning.caseId !== item.caseId ||
    learning.ownerUserId !== item.sourceUserId ||
    learning.sourceOutcomeId !== item.sourceOutcomeId ||
    learning.sourceOutcomeVersion !== item.sourceOutcomeVersion ||
    outcome.currentVersion < item.sourceOutcomeVersion ||
    receipt.id !== dependency.approvalReceiptId ||
    sha256Utf8(itemVersion.exactText) !== dependency.contentHash ||
    classifySourceApprovalReceiptProvenance({
      namespace: input.fixtureNamespace,
      caseId: item.caseId,
      relationshipId: item.relationshipId,
      proposalId: itemVersion.proposalId,
      proposalVersion: itemVersion.proposalVersion,
      sourceUserId: item.sourceUserId,
      decisions: [decision],
      receipts: [receipt],
      candidates: [],
    }) !== "origin_matched"
  ) {
    return null;
  }

  const projection = sharedCaseMemoryProjectionSchema.parse({
    schemaVersion: "shared_case_memory/1",
    itemId: item.id,
    itemVersion: itemVersion.version,
    approvalReceiptId: receipt.id,
    caseId: item.caseId,
    relationshipId: item.relationshipId,
    authorUserId: item.sourceUserId,
    expiresAt: itemVersion.expiresAt.toISOString(),
    exactText: itemVersion.exactText,
    contentHash: dependency.contentHash,
    purpose: "repair_conversation",
  });

  return Object.freeze({
    status: "verified",
    projection: Object.freeze(projection),
    changed:
      item.currentVersion > dependency.itemVersion ||
      item.currentStatus !== "active" ||
      proposal.currentVersion > itemVersion.proposalVersion ||
      proposal.currentStatus !== "active" ||
      outcome.currentVersion !== item.sourceOutcomeVersion ||
      outcome.currentStatus !== "submitted" ||
      itemVersion.expiresAt.getTime() <= input.currentTime.getTime(),
  });
}

/** Revalidates persisted four-field Case Memory dependencies in the caller's transaction. */
export async function readStoredSharedCaseMemoryAuthorityUsing(
  database: Transaction,
  rawInput: Readonly<{
    fixtureNamespace: string;
    roomId: string;
    relationshipId: string;
    caseId: string;
    participantUserIds: readonly [string, string];
    dependencies: readonly SharedCaseMemoryDependency[] | null;
    currentTime: Date;
  }>,
): Promise<"current" | "changed" | "unavailable"> {
  const parsed =
    storedSharedCaseMemoryAuthorityReaderInputSchema.safeParse(rawInput);
  if (!parsed.success || !Number.isFinite(parsed.data.currentTime.getTime())) {
    return "unavailable";
  }
  const participantUserIds = canonicalParticipantPair(
    parsed.data.participantUserIds,
  );
  if (!participantUserIds || parsed.data.dependencies === null) {
    return "unavailable";
  }
  if (parsed.data.dependencies.length === 0) return "current";

  const fixtureNamespace = parsed.data.fixtureNamespace;
  const roomId = parsed.data.roomId.toLowerCase();
  const relationshipId = parsed.data.relationshipId.toLowerCase();
  const caseId = parsed.data.caseId.toLowerCase();
  const currentTime = parsed.data.currentTime;
  const scope: CurrentCaseMemoryReadScope = {
    fixtureNamespace,
    roomId,
    relationshipId,
    caseId,
    participantUserIds,
    currentTime,
  };

  try {
    const verifiedDependencies: Array<
      Readonly<{ projection: SharedCaseMemoryProjection; changed: boolean }>
    > = [];
    for (const dependency of parsed.data.dependencies) {
      const verified = await readHistoricalSharedCaseMemoryDependencyUsing(
        database,
        {
          fixtureNamespace,
          relationshipId,
          caseId,
          participantUserIds,
          currentTime,
        },
        {
          ...dependency,
          itemId: dependency.itemId.toLowerCase(),
          approvalReceiptId: dependency.approvalReceiptId.toLowerCase(),
        },
      );
      if (!verified) return "unavailable";
      verifiedDependencies.push(verified);
    }

    if (verifiedDependencies.some((dependency) => dependency.changed)) {
      const roomAuthority = await currentCaseRoomAuthorityUsing(
        database,
        scope,
      );
      if (roomAuthority !== "current") return roomAuthority;
      return "changed";
    }

    const current = await readCurrentCaseApprovedMemoryItemsUsing(
      database,
      scope,
      verifiedDependencies.map(({ projection }) => ({
        itemId: projection.itemId,
        itemVersion: projection.itemVersion,
        expectedCapture: projection,
      })),
    );
    if (current) return "current";
    const roomAuthority = await currentCaseRoomAuthorityUsing(database, scope);
    return roomAuthority === "changed" ? "changed" : "unavailable";
  } catch {
    return "unavailable";
  }
}
