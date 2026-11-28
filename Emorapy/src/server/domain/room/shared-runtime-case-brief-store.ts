import { isDeepStrictEqual } from "node:util";

import { and, eq, sql, type SQL } from "drizzle-orm";
import { z } from "zod";

import { assessCanonicalSourceView } from "@/server/ai/conversation-runtime/canonical-source-reader";
import {
  caseBriefSchema,
  caseDeltaSchema,
  caseIssueGroupItemsSchema,
  type CaseBrief,
  type CaseDelta,
  type CaseIssueGroupItem,
} from "@/server/ai/conversation-runtime/contracts/case";
import { scopeProjectionSchema } from "@/server/ai/conversation-runtime/contracts/context";
import {
  sourceRefSchema,
  turnIdentitySchema,
  type SourceRef,
  type TurnIdentity,
} from "@/server/ai/conversation-runtime/contracts/turn";
import { sha256Utf8 } from "@/server/ai/contracts/model-input-vnext-primitives";
import { contentFreeCanonicalDigest } from "@/server/ai/provider-control/provider-execution-profile";
import { createSharedCaseBriefMaintenanceIssueGroupItem } from "@/server/ai/conversation-runtime/shared-case-brief-maintenance-proposal";
import type { EmorapyDatabase } from "@/server/data/database";
import {
  sharedRuntimeCaseBriefMaintenanceReceipts,
  sharedRuntimeCaseBriefs,
  sharedRuntimeRoomHeads,
} from "@/server/data/schema/shared-runtime";
import {
  roomMessageExactContextDependencies,
  roomMessages,
} from "@/server/data/schema/room";
import {
  reduceCaseBriefIssueDelta,
  reducePublishedSharedCaseBriefIssueDelta,
} from "@/server/ai/conversation-runtime/case-brief-delta";
import { sharedRuntimeHistoryPolicyRevision } from "@/server/domain/room/shared-runtime-history-policy-store";
import {
  loadSharedRuntimeSourceViewUsing,
  readSharedRuntimeSourceContentsUsing,
} from "@/server/domain/room/shared-runtime-source-read-port";
import {
  withPublishedSharedCaseBriefMaintenanceUsing,
  type PublishedSharedCaseBriefMaintenanceFreshResult,
  type PublishedSharedCaseBriefRebuildFreshResult,
} from "@/server/domain/room/shared-runtime-case-brief-maintenance-authority";
import {
  sharedRuntimeCaseBriefContentDigest,
  type SharedRuntimeCaseBriefContextReadInput,
  type SharedRuntimeCaseBriefContextReadResult,
  type SharedRuntimeCaseBriefContextCapture,
} from "@/server/domain/room/shared-runtime-case-brief-context";

export {
  sharedRuntimeCaseBriefContextCaptureSchema,
  sharedRuntimeCaseBriefContentDigest,
} from "@/server/domain/room/shared-runtime-case-brief-context";
export type { SharedRuntimeCaseBriefContextCapture } from "@/server/domain/room/shared-runtime-case-brief-context";

type DatabaseTransaction = Parameters<
  Parameters<EmorapyDatabase["transaction"]>[0]
>[0];
type PublishedMaintenanceTransactionRunner = <T>(
  callback: (transaction: DatabaseTransaction) => Promise<T>,
) => Promise<T>;
type AvailableSharedRuntimeSourceView = Extract<
  Awaited<ReturnType<typeof loadSharedRuntimeSourceViewUsing>>,
  { status: "available" }
>;
type ReadyCanonicalSourceAssessment = Extract<
  ReturnType<typeof assessCanonicalSourceView>,
  { status: "ready" }
>;
type GroupEffectEvidence = Readonly<{
  schemaVersion: "ecr_case_maintenance_group_effect_v1";
  issueId: string;
  beforeContentDigest: string;
  afterContentDigest: string;
}>;
type GroupEffectTarget = Readonly<{
  issueId: string;
  beforeContentDigest: string;
}>;

function resolveGroupEffectTarget(
  issueItems: readonly CaseIssueGroupItem[],
  currentBrief: CaseBrief,
  delta: CaseDelta,
):
  | Readonly<{ status: "ready"; target: GroupEffectTarget }>
  | Readonly<{ status: "authority_changed" | "invalid_input" }> {
  for (const issueItem of issueItems) {
    const currentItem = createSharedCaseBriefMaintenanceIssueGroupItem(
      currentBrief,
      issueItem.issueId,
    );
    if (!currentItem || !isDeepStrictEqual(currentItem, issueItem)) {
      return { status: "authority_changed" };
    }
  }

  const change = delta.changes.length === 1 ? delta.changes[0] : undefined;
  if (!change || change.op !== "upsert_issue") {
    return { status: "invalid_input" };
  }
  const issueItem = issueItems.find(
    ({ issueId }) => issueId === change.targetId,
  );
  if (!issueItem) return { status: "invalid_input" };

  return {
    status: "ready",
    target: {
      issueId: issueItem.issueId,
      beforeContentDigest: issueItem.contentDigest,
    },
  };
}

function createGroupEffectEvidence(
  target: GroupEffectTarget,
  resultingBrief: CaseBrief,
): GroupEffectEvidence | null {
  const afterItem = createSharedCaseBriefMaintenanceIssueGroupItem(
    resultingBrief,
    target.issueId,
  );
  if (!afterItem) return null;
  return {
    schemaVersion: "ecr_case_maintenance_group_effect_v1",
    issueId: target.issueId,
    beforeContentDigest: target.beforeContentDigest,
    afterContentDigest: afterItem.contentDigest,
  };
}

const readInputSchema = z
  .object({
    principalId: z.string().min(1).max(200),
    turn: turnIdentitySchema,
  })
  .strict();

const applyInputSchema = readInputSchema
  .extend({ delta: z.unknown() })
  .strict();
const postgresBigintMaximum = 9_223_372_036_854_775_807n;
const publishedRevisionSchema = z
  .string()
  .regex(/^(0|[1-9][0-9]*)$/)
  .refine((value) => BigInt(value) <= postgresBigintMaximum);
const publishedApplyInputSchema = z
  .object({
    principalId: z.uuid(),
    threadId: z.uuid(),
    operationId: z.uuid(),
    publicationReceiptId: z.uuid(),
    attemptId: z.uuid(),
    runtimeRevision: z
      .string()
      .min(1)
      .refine((value) => value.trim().length > 0),
    policyRevision: z
      .string()
      .min(1)
      .refine((value) => value.trim().length > 0),
    expectedBriefRevision: publishedRevisionSchema,
    delta: z.unknown(),
  })
  .strict();
const publishedMaintenanceInputsSchema = publishedApplyInputSchema
  .omit({ delta: true })
  .extend({
    mode: z.enum(["ordinary", "rebuild"]),
    sourceIds: z.array(z.uuid()).min(1),
    replyFocus: z.literal(true).optional(),
  })
  .strict();
const publishedIntakeContinuationSchema = z
  .object({
    sourceIds: z.array(z.uuid()).min(1),
    proofDigest: z.string().regex(/^[a-f0-9]{64}$/u),
  })
  .strict()
  .superRefine((input, context) => {
    if (new Set(input.sourceIds).size !== input.sourceIds.length) {
      context.addIssue({
        code: "custom",
        path: ["sourceIds"],
        message: "Continuation source IDs must be unique.",
      });
    }
  });

type StoreFailureStatus =
  "invalid_input" | "denied" | "authority_changed" | "unavailable";

type AuthorizedBriefRow = Pick<
  typeof sharedRuntimeCaseBriefs.$inferSelect,
  | "fixtureNamespace"
  | "roomId"
  | "caseId"
  | "relationshipId"
  | "epoch"
  | "revision"
  | "throughSeq"
  | "audienceUserIds"
  | "membershipRevision"
  | "eligibilityRevision"
  | "scopeDigest"
  | "sourceRefs"
  | "lastOperationId"
  | "lastBaseRevision"
  | "lastDeltaDigest"
>;

type AuthorizedState = Readonly<{
  status: "authorized";
  turn: TurnIdentity;
  caseId: string;
  relationshipId: string;
  currentRevision: bigint;
  currentBrief: CaseBrief;
  row: AuthorizedBriefRow | null;
  scope: z.infer<typeof scopeProjectionSchema>;
  eligibleHumanRefs: readonly SourceRef[];
  scopeDigest: string;
}>;

type AuthorizedStateResult =
  | AuthorizedState
  | Readonly<{ status: StoreFailureStatus }>
  | Readonly<{
      status: "brief_sources_changed" | "brief_outside_turn";
    }>;

type CandidateWriteState = Readonly<{
  threadId: string;
  caseId: string;
  relationshipId: string;
  epoch: string;
  audience: readonly string[];
  membershipRevision: string;
  eligibilityRevision: string;
  scopeDigest: string;
  operationId: string;
  currentRevision: bigint;
  hasRow: boolean;
}>;

function deepFreeze<T>(value: T): T {
  if (typeof value !== "object" || value === null) return value;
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

function immutableBrief(brief: CaseBrief): CaseBrief {
  return deepFreeze(structuredClone(brief));
}

function canonicalParticipantIds(
  turn: TurnIdentity,
): readonly [string, string] {
  return [...turn.participants].sort() as [string, string];
}

function sourceRefKey(ref: SourceRef): string {
  return JSON.stringify([
    ref.threadId,
    ref.sourceId,
    ref.revision,
    ref.seq,
    ref.author.kind,
    ref.author.actorId,
    ref.eligibilityRevision,
  ]);
}

function refsInBrief(brief: CaseBrief): readonly SourceRef[] | null {
  const refs = [
    ...brief.issues.flatMap((issue) => [
      ...issue.sourceRefs,
      ...issue.perspectives.flatMap((perspective) => perspective.sourceRefs),
      ...issue.hypotheses.flatMap((hypothesis) => hypothesis.sourceRefs),
    ]),
    ...brief.openQuestions.flatMap((question) => question.sourceRefs),
    ...brief.progress.flatMap((entry) => entry.sourceRefs),
  ];
  const unique = new Map<string, SourceRef>();
  for (const ref of refs) {
    const parsed = sourceRefSchema.safeParse(ref);
    if (!parsed.success) return null;
    unique.set(sourceRefKey(parsed.data), parsed.data);
  }
  return Object.freeze(
    [...unique.values()].sort((left, right) => {
      const leftSequence = BigInt(left.seq);
      const rightSequence = BigInt(right.seq);
      if (leftSequence < rightSequence) return -1;
      if (leftSequence > rightSequence) return 1;
      return left.sourceId < right.sourceId
        ? -1
        : left.sourceId > right.sourceId
          ? 1
          : 0;
    }),
  );
}

async function readExactReplyTargetRefUsing(
  transaction: DatabaseTransaction,
  input: Readonly<{
    fixtureNamespace: string;
    caseId: string;
    roomId: string;
    sourceRef: SourceRef;
    verifiedRefs: readonly SourceRef[];
  }>,
): Promise<SourceRef | null> {
  const sourceVersion = Number(input.sourceRef.revision);
  const sourceSequence = Number(input.sourceRef.seq);
  if (
    !Number.isSafeInteger(sourceVersion) ||
    sourceVersion <= 0 ||
    !Number.isSafeInteger(sourceSequence) ||
    sourceSequence <= 0
  ) {
    return null;
  }

  const rows = await transaction
    .select({
      targetId: roomMessages.id,
      targetVersion: roomMessages.version,
      targetSequence: roomMessages.messageSequence,
      targetAuthorType: roomMessages.authorType,
      targetAuthorUserId: roomMessages.authorUserId,
      targetFutureUseVersion: roomMessages.sourceAuthorFutureUseVersion,
      targetInvalidatedAt: roomMessages.invalidatedAt,
      targetInvalidatedBy: roomMessages.invalidatedByOperationId,
      targetStatus: roomMessages.status,
    })
    .from(roomMessageExactContextDependencies)
    .innerJoin(
      roomMessages,
      and(
        eq(
          roomMessages.fixtureNamespace,
          roomMessageExactContextDependencies.fixtureNamespace,
        ),
        eq(roomMessages.caseId, roomMessageExactContextDependencies.caseId),
        eq(roomMessages.roomId, roomMessageExactContextDependencies.roomId),
        eq(
          roomMessages.id,
          roomMessageExactContextDependencies.dependencyMessageId,
        ),
        eq(
          roomMessages.version,
          roomMessageExactContextDependencies.dependencyMessageVersion,
        ),
        eq(
          roomMessages.messageSequence,
          roomMessageExactContextDependencies.dependencyMessageSequence,
        ),
      ),
    )
    .where(
      and(
        eq(
          roomMessageExactContextDependencies.fixtureNamespace,
          input.fixtureNamespace,
        ),
        eq(roomMessageExactContextDependencies.caseId, input.caseId),
        eq(roomMessageExactContextDependencies.roomId, input.roomId),
        eq(
          roomMessageExactContextDependencies.dependentMessageId,
          input.sourceRef.sourceId,
        ),
        eq(
          roomMessageExactContextDependencies.dependentMessageVersion,
          sourceVersion,
        ),
        eq(
          roomMessageExactContextDependencies.dependentMessageSequence,
          sourceSequence,
        ),
        eq(roomMessageExactContextDependencies.dependencyKind, "reply"),
      ),
    )
    .limit(2);
  if (rows.length !== 1) return null;
  const row = rows[0];
  if (
    !row ||
    row.targetStatus !== "saved" ||
    row.targetInvalidatedAt !== null ||
    row.targetInvalidatedBy !== null ||
    row.targetAuthorType !== "human" ||
    row.targetAuthorUserId === null ||
    row.targetSequence === null ||
    !Number.isSafeInteger(row.targetVersion) ||
    row.targetVersion <= 0 ||
    !Number.isSafeInteger(row.targetSequence) ||
    row.targetSequence <= 0 ||
    row.targetFutureUseVersion === null ||
    !Number.isSafeInteger(row.targetFutureUseVersion) ||
    row.targetFutureUseVersion <= 0
  ) {
    return null;
  }

  const targetRef = sourceRefSchema.safeParse({
    threadId: input.roomId,
    sourceId: row.targetId,
    revision: row.targetVersion.toString(),
    seq: row.targetSequence.toString(),
    author: { kind: "human", actorId: row.targetAuthorUserId },
    eligibilityRevision: row.targetFutureUseVersion.toString(),
  });
  if (!targetRef.success) return null;
  const verifiedTarget = input.verifiedRefs.find(
    (ref) => ref.sourceId === targetRef.data.sourceId,
  );
  return verifiedTarget && isDeepStrictEqual(verifiedTarget, targetRef.data)
    ? verifiedTarget
    : null;
}

function refsAreCurrent(
  refs: readonly SourceRef[],
  eligibleRefs: readonly SourceRef[],
): boolean {
  const eligibleByKey = new Map(
    eligibleRefs.map((ref) => [sourceRefKey(ref), ref]),
  );
  return refs.every((ref) => {
    const eligible = eligibleByKey.get(sourceRefKey(ref));
    return eligible !== undefined && isDeepStrictEqual(eligible, ref);
  });
}

function isValidWaterlineContinuationDelta(
  input: Readonly<{
    delta: z.infer<typeof caseDeltaSchema>;
    brief: CaseBrief;
    eligibleRefs: readonly SourceRef[];
    continuationSourceIds: ReadonlySet<string>;
    readThroughSeq: string;
  }>,
): boolean {
  const currentThrough = BigInt(input.brief.throughSeq);
  const readThrough = BigInt(input.readThroughSeq);
  const deltaThrough = BigInt(input.delta.throughSeq);
  if (
    deltaThrough < currentThrough ||
    deltaThrough > readThrough ||
    input.delta.changes.length !== 1
  ) {
    return false;
  }
  const change = input.delta.changes[0];
  if (!change || change.op !== "upsert_issue") return false;
  const currentIssue = input.brief.issues.find(
    ({ id }) => id === change.targetId,
  );
  if (!currentIssue || currentIssue.status === "resolved") return false;

  const { perspectives: currentPerspectives, ...currentFields } = currentIssue;
  const { perspectives: nextPerspectives, ...nextFields } = change.value;
  if (
    !isDeepStrictEqual(currentFields, nextFields) ||
    currentPerspectives.length !== nextPerspectives.length ||
    currentPerspectives.some(
      (perspective, index) =>
        perspective.actorId !== nextPerspectives[index]?.actorId,
    )
  ) {
    return false;
  }
  const changedPerspectives = currentPerspectives.flatMap((previous, index) => {
    const next = nextPerspectives[index];
    return next && !isDeepStrictEqual(previous, next)
      ? [{ previous, next }]
      : [];
  });
  if (changedPerspectives.length !== 1) return false;
  const changed = changedPerspectives[0];
  if (
    !changed ||
    changed.previous.statement === changed.next.statement ||
    changed.next.sourceRefs.length === 0
  ) {
    return false;
  }

  const eligibleById = new Map(
    input.eligibleRefs.map((ref) => [ref.sourceId, ref]),
  );
  for (const sourceId of input.continuationSourceIds) {
    const eligible = eligibleById.get(sourceId);
    if (!eligible || BigInt(eligible.seq) > currentThrough) return false;
  }
  const previousThrough = changed.previous.sourceRefs.reduce(
    (latest, ref) => (BigInt(ref.seq) > latest ? BigInt(ref.seq) : latest),
    0n,
  );
  let hasContinuationRef = false;
  let maximumCitedSequence = currentThrough;
  for (const ref of changed.next.sourceRefs) {
    const eligible = eligibleById.get(ref.sourceId);
    if (
      ref.author.kind !== "human" ||
      ref.author.actorId !== changed.previous.actorId ||
      BigInt(ref.seq) <= previousThrough ||
      !eligible ||
      !isDeepStrictEqual(eligible, ref)
    ) {
      return false;
    }
    const sequence = BigInt(ref.seq);
    if (sequence <= currentThrough) {
      if (!input.continuationSourceIds.has(ref.sourceId)) return false;
      hasContinuationRef = true;
    }
    if (sequence > maximumCitedSequence) maximumCitedSequence = sequence;
  }
  return hasContinuationRef && maximumCitedSequence === deltaThrough;
}

function emptyBrief(turn: Pick<TurnIdentity, "threadId" | "epoch">): CaseBrief {
  return caseBriefSchema.parse({
    schemaVersion: "case/1",
    threadId: turn.threadId,
    revision: "0",
    epoch: turn.epoch,
    throughSeq: "0",
    issues: [],
    openQuestions: [],
    progress: [],
  });
}

function parseReadInput(rawInput: unknown) {
  try {
    const parsed = readInputSchema.safeParse(structuredClone(rawInput));
    if (!parsed.success) return null;
    return parsed.data;
  } catch {
    return null;
  }
}

function parseApplyInput(rawInput: unknown) {
  try {
    const parsed = applyInputSchema.safeParse(structuredClone(rawInput));
    if (!parsed.success) return null;
    const delta = caseDeltaSchema.safeParse(parsed.data.delta);
    if (!delta.success) return null;
    return { ...parsed.data, delta: delta.data };
  } catch {
    return null;
  }
}

function parsePublishedApplyInput(rawInput: unknown) {
  try {
    const parsed = publishedApplyInputSchema.safeParse(
      structuredClone(rawInput),
    );
    if (!parsed.success) return null;
    const delta = caseDeltaSchema.safeParse(parsed.data.delta);
    if (!delta.success) return null;
    if (
      !publishedRevisionSchema.safeParse(delta.data.baseRevision).success ||
      !publishedRevisionSchema.safeParse(delta.data.throughSeq).success
    ) {
      return null;
    }
    return { ...parsed.data, delta: delta.data };
  } catch {
    return null;
  }
}

function parsePublishedMaintenanceInputs(rawInput: unknown) {
  try {
    const parsed = publishedMaintenanceInputsSchema.safeParse(
      structuredClone(rawInput),
    );
    if (
      !parsed.success ||
      new Set(parsed.data.sourceIds).size !== parsed.data.sourceIds.length
    ) {
      return null;
    }
    return parsed.data;
  } catch {
    return null;
  }
}

class PublishedMaintenanceRollback extends Error {
  constructor(
    readonly status: "authority_changed" | "unavailable" | "conflict",
  ) {
    super(status);
  }
}

function publishedMaintenanceRequestDigest(
  fixtureNamespace: string,
  input: NonNullable<ReturnType<typeof parsePublishedApplyInput>>,
): string {
  const { delta, ...origin } = input;
  return contentFreeCanonicalDigest(
    "emorapy.ecr_shared_case_brief_maintenance_request.v1",
    { fixtureNamespace, ...origin, delta },
  );
}

function publishedRebuildRequestDigest(
  fixtureNamespace: string,
  input: NonNullable<ReturnType<typeof parsePublishedApplyInput>>,
): string {
  const { delta, ...origin } = input;
  return contentFreeCanonicalDigest(
    "emorapy.ecr_shared_case_brief_rebuild_request.v1",
    { fixtureNamespace, ...origin, delta },
  );
}

function mapSourceLoadStatus(status: string): StoreFailureStatus {
  if (status === "denied") return "denied";
  if (status === "changed") return "authority_changed";
  return "unavailable";
}

type PublishedAuthority = Extract<
  PublishedSharedCaseBriefMaintenanceFreshResult,
  { status: "available" }
>;
type PublishedRebuildAuthority = Extract<
  PublishedSharedCaseBriefRebuildFreshResult,
  { status: "available" }
>;

type PublishedGrantProofs = PublishedAuthority["grantProofs"];

function grantCommitPredicate(
  fixtureNamespace: string,
  grantProofs: PublishedGrantProofs,
) {
  const versions = new Map<string, string>();
  for (const proof of grantProofs) {
    if (
      proof.eligibility !== "eligible" ||
      !z.uuid().safeParse(proof.grantId).success ||
      !/^[1-9][0-9]*$/.test(proof.grantVersion) ||
      BigInt(proof.grantVersion) > postgresBigintMaximum
    ) {
      return null;
    }
    const previous = versions.get(proof.grantId);
    if (previous !== undefined && previous !== proof.grantVersion) return null;
    versions.set(proof.grantId, proof.grantVersion);
  }

  const checks = [...versions].map(
    ([grantId, grantVersion]) => sql`exists (
      select 1
      from room_message_retrospective_grants as grant_record
      where grant_record.fixture_namespace = ${fixtureNamespace}
        and grant_record.id = ${grantId}::uuid
        and grant_record.version = ${grantVersion}::bigint
        and grant_record.purpose = 'shared_conversation'
        and grant_record.status = 'effective'
        and grant_record.expires_at > clock_timestamp()
    )`,
  );
  return checks.length === 0 ? sql`true` : sql.join(checks, sql` and `);
}

async function insertPublishedMaintenanceReceiptUsing(
  transaction: DatabaseTransaction,
  fixtureNamespace: string,
  input: NonNullable<ReturnType<typeof parsePublishedApplyInput>>,
  grantProofs: PublishedGrantProofs,
  requestDigest: string,
  baseRevision: bigint,
  resultingRevision: bigint,
  outcome: "applied" | "noop",
  groupEffectEvidence: GroupEffectEvidence | null = null,
): Promise<boolean> {
  const grantGuard = grantCommitPredicate(fixtureNamespace, grantProofs);
  if (grantGuard === null) return false;
  const inserted = await transaction.execute<{ operation_id: string }>(sql`
    insert into shared_runtime_case_brief_maintenance_receipts (
      fixture_namespace,
      operation_id,
      request_digest,
      base_revision,
      resulting_revision,
      outcome,
      group_effect_evidence,
      committed_at
    )
    select
      ${fixtureNamespace},
      ${input.operationId}::uuid,
      ${requestDigest},
      ${baseRevision}::bigint,
      ${resultingRevision}::bigint,
      ${outcome},
      ${groupEffectEvidence === null ? null : JSON.stringify(groupEffectEvidence)}::jsonb,
      clock_timestamp()
    where ${grantGuard}
    on conflict (fixture_namespace, operation_id) do nothing
    returning operation_id::text as operation_id
  `);
  return inserted.rows.length === 1;
}

async function loadAuthorizedStateUsing(
  transaction: DatabaseTransaction,
  fixtureNamespace: string,
  input: Readonly<{ principalId: string; turn: TurnIdentity }>,
  sourceView?: AvailableSharedRuntimeSourceView,
  sourceAssessment?: ReadyCanonicalSourceAssessment,
  expectedBriefRevision?: string,
): Promise<AuthorizedStateResult> {
  if (input.turn.mode !== "shared") return { status: "denied" };

  const loaded =
    sourceView ??
    (await loadSharedRuntimeSourceViewUsing(transaction, {
      fixtureNamespace,
      principalId: input.principalId,
      turn: input.turn,
    }));
  if (loaded.status !== "available") {
    return { status: mapSourceLoadStatus(loaded.status) };
  }

  const operation = loaded.mappingInput.authority.operation;
  const relationshipId = loaded.view.relationshipId;
  if (
    relationshipId === null ||
    loaded.view.mode !== "shared" ||
    loaded.view.threadId !== input.turn.threadId ||
    loaded.view.epoch !== input.turn.epoch ||
    loaded.caseId !== operation.caseId ||
    loaded.roomId !== input.turn.threadId ||
    operation.operationId !== input.turn.operationId ||
    operation.fixtureNamespace !== fixtureNamespace ||
    operation.roomId !== input.turn.threadId ||
    operation.relationshipId !== relationshipId ||
    operation.actorUserId !== input.principalId ||
    operation.runtimeRevision !== input.turn.runtimeRevision ||
    operation.policyRevision !== input.turn.policyRevision
  ) {
    return { status: "authority_changed" };
  }

  const assessment =
    sourceAssessment ??
    assessCanonicalSourceView(
      { principalId: input.principalId, turn: input.turn },
      loaded.view,
    );
  if (assessment.status === "denied") return { status: "denied" };
  if (assessment.status !== "ready") {
    return assessment.reason === "authority_changed"
      ? { status: "authority_changed" }
      : { status: "unavailable" };
  }

  const participants = canonicalParticipantIds(input.turn);
  const eligibleHumanRefs = Object.freeze(
    assessment.eligibleRefs.filter((ref) => ref.author.kind === "human"),
  );
  const parsedScope = scopeProjectionSchema.safeParse({
    schemaVersion: "scope/1",
    scopeId: input.turn.operationId,
    threadId: input.turn.threadId,
    epoch: input.turn.epoch,
    audience: participants,
    relationshipId,
    purpose: "conversation",
    authorityRevisions: {
      membership: input.turn.authority.membershipRevision,
      eligibility: input.turn.authority.eligibilityRevision,
      profilePolicies: [],
    },
    profileProjections: [],
    result: "allowed",
    dependencyRefs: eligibleHumanRefs,
    scopeDigest: assessment.viewDigest,
  });
  if (!parsedScope.success) return { status: "unavailable" };

  const headRows = await transaction
    .select({
      fixtureNamespace: sharedRuntimeRoomHeads.fixtureNamespace,
      roomId: sharedRuntimeRoomHeads.roomId,
      caseId: sharedRuntimeRoomHeads.caseId,
      relationshipId: sharedRuntimeRoomHeads.relationshipId,
      historyPolicyRevision: sharedRuntimeRoomHeads.historyPolicyRevision,
      historyStartSequence: sharedRuntimeRoomHeads.historyStartSequence,
      continuityEpoch: sharedRuntimeRoomHeads.continuityEpoch,
      fence: sharedRuntimeRoomHeads.fence,
    })
    .from(sharedRuntimeRoomHeads)
    .where(
      and(
        eq(sharedRuntimeRoomHeads.fixtureNamespace, fixtureNamespace),
        eq(sharedRuntimeRoomHeads.roomId, input.turn.threadId),
      ),
    )
    .for("update")
    .limit(2);
  const head = headRows[0];
  if (
    headRows.length !== 1 ||
    !head ||
    head.caseId !== loaded.caseId ||
    head.relationshipId !== relationshipId ||
    head.historyPolicyRevision !== sharedRuntimeHistoryPolicyRevision ||
    head.historyStartSequence <= 0n ||
    head.continuityEpoch.toString() !== input.turn.epoch ||
    input.turn.authority.continuityEpoch !== input.turn.epoch ||
    head.fence.toString() !== input.turn.authority.fence
  ) {
    return { status: "authority_changed" };
  }

  const rows = await transaction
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
        eq(sharedRuntimeCaseBriefs.fixtureNamespace, fixtureNamespace),
        eq(sharedRuntimeCaseBriefs.roomId, input.turn.threadId),
        eq(sharedRuntimeCaseBriefs.epoch, BigInt(input.turn.epoch)),
      ),
    )
    .for("update")
    .limit(2);
  if (rows.length > 1) return { status: "unavailable" };

  const row = rows[0] ?? null;
  if (!row) {
    if (expectedBriefRevision !== undefined) {
      return { status: "authority_changed" };
    }
    return {
      status: "authorized",
      turn: input.turn,
      caseId: loaded.caseId,
      relationshipId,
      currentRevision: 0n,
      currentBrief: emptyBrief(input.turn),
      row: null,
      scope: parsedScope.data,
      eligibleHumanRefs,
      scopeDigest: assessment.viewDigest,
    };
  }

  const parsedRefs = z.array(sourceRefSchema).safeParse(row.sourceRefs);
  if (
    !parsedRefs.success ||
    row.fixtureNamespace !== fixtureNamespace ||
    row.roomId !== input.turn.threadId ||
    row.caseId !== loaded.caseId ||
    row.relationshipId !== relationshipId ||
    row.epoch !== BigInt(input.turn.epoch) ||
    row.revision <= 0n ||
    row.lastBaseRevision < 0n ||
    row.revision !== row.lastBaseRevision + 1n ||
    row.throughSeq <= 0n ||
    row.membershipRevision <= 0n ||
    row.eligibilityRevision <= 0n ||
    !/^[a-f0-9]{64}$/.test(row.scopeDigest) ||
    !/^[a-f0-9]{64}$/.test(row.lastDeltaDigest) ||
    !/^[0-9a-f-]{36}$/i.test(row.lastOperationId) ||
    !Array.isArray(row.audienceUserIds) ||
    !isDeepStrictEqual(row.audienceUserIds, participants) ||
    parsedRefs.data.length === 0 ||
    new Set(parsedRefs.data.map(({ sourceId }) => sourceId)).size !==
      parsedRefs.data.length ||
    parsedRefs.data.some((ref, index) => {
      const previous = parsedRefs.data[index - 1];
      if (!previous) return false;
      return (
        BigInt(previous.seq) > BigInt(ref.seq) ||
        (previous.seq === ref.seq && previous.sourceId >= ref.sourceId)
      );
    }) ||
    parsedRefs.data.some(
      (ref) =>
        ref.threadId !== input.turn.threadId ||
        ref.author.kind !== "human" ||
        ref.author.actorId === null ||
        !participants.includes(ref.author.actorId) ||
        BigInt(ref.seq) > row.throughSeq,
    )
  ) {
    return { status: "unavailable" };
  }

  if (
    expectedBriefRevision !== undefined &&
    row.revision.toString() !== expectedBriefRevision
  ) {
    return { status: "authority_changed" };
  }

  if (row.throughSeq > BigInt(input.turn.readThroughSeq)) {
    return { status: "brief_outside_turn" };
  }

  if (!refsAreCurrent(parsedRefs.data, eligibleHumanRefs)) {
    return { status: "brief_sources_changed" };
  }

  const briefRows = await transaction
    .select({ caseBrief: sharedRuntimeCaseBriefs.caseBrief })
    .from(sharedRuntimeCaseBriefs)
    .where(
      and(
        eq(sharedRuntimeCaseBriefs.fixtureNamespace, fixtureNamespace),
        eq(sharedRuntimeCaseBriefs.roomId, input.turn.threadId),
        eq(sharedRuntimeCaseBriefs.caseId, loaded.caseId),
        eq(sharedRuntimeCaseBriefs.relationshipId, relationshipId),
        eq(sharedRuntimeCaseBriefs.epoch, BigInt(input.turn.epoch)),
        eq(sharedRuntimeCaseBriefs.revision, row.revision),
      ),
    )
    .limit(2);
  if (briefRows.length !== 1 || !briefRows[0]) {
    return { status: "unavailable" };
  }
  const parsedBrief = caseBriefSchema.safeParse(briefRows[0].caseBrief);
  if (
    !parsedBrief.success ||
    parsedBrief.data.threadId !== input.turn.threadId ||
    parsedBrief.data.epoch !== row.epoch.toString() ||
    parsedBrief.data.revision !== row.revision.toString() ||
    parsedBrief.data.throughSeq !== row.throughSeq.toString()
  ) {
    return { status: "unavailable" };
  }
  const briefRefs = refsInBrief(parsedBrief.data);
  if (!briefRefs || !isDeepStrictEqual(parsedRefs.data, briefRefs)) {
    return { status: "unavailable" };
  }

  return {
    status: "authorized",
    turn: input.turn,
    caseId: loaded.caseId,
    relationshipId,
    currentRevision: row.revision,
    currentBrief: parsedBrief.data,
    row,
    scope: parsedScope.data,
    eligibleHumanRefs,
    scopeDigest: assessment.viewDigest,
  };
}

export async function readSharedRuntimeCaseBriefForContextUsing(
  transaction: DatabaseTransaction,
  input: SharedRuntimeCaseBriefContextReadInput,
): Promise<SharedRuntimeCaseBriefContextReadResult> {
  if (
    input.expectedCapture !== undefined &&
    (!/^(0|[1-9][0-9]*)$/.test(input.expectedCapture.revision) ||
      !/^[a-f0-9]{64}$/.test(input.expectedCapture.contentDigest))
  ) {
    return { status: "unavailable", reason: "invalid_capture" };
  }

  const state = await loadAuthorizedStateUsing(
    transaction,
    input.fixtureNamespace,
    { principalId: input.principalId, turn: input.turn },
    input.sourceView,
    input.sourceAssessment,
    input.expectedCapture?.revision,
  );
  if (
    state.status === "brief_sources_changed" ||
    state.status === "brief_outside_turn"
  ) {
    return input.expectedCapture === undefined
      ? { status: "available", caseBrief: null }
      : { status: "authority_changed" };
  }
  if (state.status === "unavailable") {
    return { status: "unavailable", reason: "case_brief_unavailable" };
  }
  if (state.status === "denied") return { status: "denied" };
  if (state.status === "authority_changed") {
    return { status: "authority_changed" };
  }
  if (state.status !== "authorized") {
    return { status: "unavailable", reason: "case_brief_unavailable" };
  }
  if (state.currentRevision === 0n) {
    return { status: "available", caseBrief: null };
  }

  const caseBrief = {
    brief: state.currentBrief,
    contentDigest: sharedRuntimeCaseBriefContentDigest(state.currentBrief),
  } satisfies SharedRuntimeCaseBriefContextCapture;
  if (
    input.expectedCapture !== undefined &&
    caseBrief.contentDigest !== input.expectedCapture.contentDigest
  ) {
    return { status: "authority_changed" };
  }
  return { status: "available", caseBrief };
}

function activeClaimPredicate(
  fixtureNamespace: string,
  state: AuthorizedState,
) {
  const turn = state.turn;
  const participants = canonicalParticipantIds(turn);
  return sql`exists (
    select 1
    from shared_runtime_operations as operation
    inner join shared_runtime_room_heads as head
      on head.fixture_namespace = operation.fixture_namespace
      and head.room_id = operation.room_id
    where operation.fixture_namespace = ${fixtureNamespace}
      and operation.operation_id = ${turn.operationId}::uuid
      and operation.room_id = ${turn.threadId}::uuid
      and operation.case_id = ${state.caseId}::uuid
      and operation.relationship_id = ${state.relationshipId}::uuid
      and operation.actor_user_id = ${turn.actorId}::uuid
      and operation.source_message_id = ${turn.trigger.source.sourceId}::uuid
      and operation.execution_kind = 'conversation_runtime'
      and operation.participant_user_ids = ${JSON.stringify(participants)}::jsonb
      and operation.trigger_seq = ${turn.trigger.source.seq}::bigint
      and operation.trigger_revision = ${turn.trigger.source.revision}::bigint
      and operation.trigger_eligibility_revision = ${turn.trigger.source.eligibilityRevision}::bigint
      and operation.epoch = ${turn.epoch}::bigint
      and operation.runtime_revision = ${turn.runtimeRevision}
      and operation.policy_revision = ${turn.policyRevision}
      and operation.operation_key = ${turn.operationKey}
      and operation.request_digest = ${turn.requestDigest}
      and operation.state in ('preparing', 'effect_pending')
      and operation.worker_id is not null
      and operation.lease_expires_at > clock_timestamp()
      and operation.fence = ${turn.authority.fence}::bigint
      and operation.read_through_seq = ${turn.readThroughSeq}::bigint
      and operation.membership_revision = ${turn.authority.membershipRevision}::bigint
      and operation.eligibility_revision = ${turn.authority.eligibilityRevision}::bigint
      and operation.execution_authority_digest is not null
      and head.case_id = ${state.caseId}::uuid
      and head.relationship_id = ${state.relationshipId}::uuid
      and head.history_policy_revision = ${sharedRuntimeHistoryPolicyRevision}
      and head.continuity_epoch = ${turn.epoch}::bigint
      and head.fence = ${turn.authority.fence}::bigint
  )`;
}

async function writeCandidateUsing(
  transaction: DatabaseTransaction,
  fixtureNamespace: string,
  state: CandidateWriteState,
  brief: CaseBrief,
  sourceRefs: readonly SourceRef[],
  baseRevision: bigint,
  deltaDigest: string,
  commitPredicate: SQL,
): Promise<boolean> {
  if (!state.hasRow) {
    const result = await transaction.execute<{ revision: string }>(sql`
      insert into shared_runtime_case_briefs (
        fixture_namespace,
        room_id,
        case_id,
        relationship_id,
        epoch,
        revision,
        through_seq,
        audience_user_ids,
        membership_revision,
        eligibility_revision,
        scope_digest,
        case_brief,
        source_refs,
        last_operation_id,
        last_base_revision,
        last_delta_digest,
        created_at,
        updated_at
      )
      select
        ${fixtureNamespace},
        ${state.threadId}::uuid,
        ${state.caseId}::uuid,
        ${state.relationshipId}::uuid,
        ${state.epoch}::bigint,
        ${brief.revision}::bigint,
        ${brief.throughSeq}::bigint,
        ${JSON.stringify(state.audience)}::jsonb,
        ${state.membershipRevision}::bigint,
        ${state.eligibilityRevision}::bigint,
        ${state.scopeDigest},
        ${JSON.stringify(brief)}::jsonb,
        ${JSON.stringify(sourceRefs)}::jsonb,
        ${state.operationId}::uuid,
        ${baseRevision}::bigint,
        ${deltaDigest},
        clock_timestamp(),
        clock_timestamp()
      where ${commitPredicate}
      on conflict (fixture_namespace, room_id, epoch) do nothing
      returning revision::text as revision
    `);
    return result.rows.length === 1;
  }

  const result = await transaction.execute<{ revision: string }>(sql`
    update shared_runtime_case_briefs
    set case_id = ${state.caseId}::uuid,
      relationship_id = ${state.relationshipId}::uuid,
      revision = ${brief.revision}::bigint,
      through_seq = ${brief.throughSeq}::bigint,
      audience_user_ids = ${JSON.stringify(state.audience)}::jsonb,
      membership_revision = ${state.membershipRevision}::bigint,
      eligibility_revision = ${state.eligibilityRevision}::bigint,
      scope_digest = ${state.scopeDigest},
      case_brief = ${JSON.stringify(brief)}::jsonb,
      source_refs = ${JSON.stringify(sourceRefs)}::jsonb,
      last_operation_id = ${state.operationId}::uuid,
      last_base_revision = ${baseRevision}::bigint,
      last_delta_digest = ${deltaDigest},
      updated_at = clock_timestamp()
    where fixture_namespace = ${fixtureNamespace}
      and room_id = ${state.threadId}::uuid
      and epoch = ${state.epoch}::bigint
      and revision = ${state.currentRevision}::bigint
      and ${commitPredicate}
    returning revision::text as revision
  `);
  return result.rows.length === 1;
}

type PublishedCaseBriefBodyReadResult =
  | Readonly<{ status: "available"; caseBrief: CaseBrief | null }>
  | Readonly<{ status: "unavailable" }>;

async function readPublishedCaseBriefBodyUsing(
  transaction: DatabaseTransaction,
  fixtureNamespace: string,
  authority: PublishedAuthority["authority"],
  expectedBriefRefs: readonly SourceRef[],
): Promise<PublishedCaseBriefBodyReadResult> {
  const briefRows = await transaction
    .select({
      caseBrief: sharedRuntimeCaseBriefs.caseBrief,
      throughSeq: sharedRuntimeCaseBriefs.throughSeq,
      revision: sharedRuntimeCaseBriefs.revision,
    })
    .from(sharedRuntimeCaseBriefs)
    .where(
      and(
        eq(sharedRuntimeCaseBriefs.fixtureNamespace, fixtureNamespace),
        eq(sharedRuntimeCaseBriefs.roomId, authority.threadId),
        eq(sharedRuntimeCaseBriefs.caseId, authority.caseId),
        eq(sharedRuntimeCaseBriefs.relationshipId, authority.relationshipId),
        eq(sharedRuntimeCaseBriefs.epoch, BigInt(authority.epoch)),
      ),
    )
    .for("update")
    .limit(2);
  if (briefRows.length > 1) return { status: "unavailable" };

  const currentRow = briefRows[0] ?? null;
  if (currentRow === null) {
    return authority.briefRevision === "0" && expectedBriefRefs.length === 0
      ? { status: "available", caseBrief: null }
      : { status: "unavailable" };
  }

  const parsedBrief = caseBriefSchema.safeParse(currentRow.caseBrief);
  if (
    !parsedBrief.success ||
    currentRow.revision !== BigInt(authority.briefRevision) ||
    currentRow.revision <= 0n ||
    currentRow.throughSeq <= 0n ||
    parsedBrief.data.threadId !== authority.threadId ||
    parsedBrief.data.epoch !== authority.epoch ||
    parsedBrief.data.revision !== authority.briefRevision ||
    parsedBrief.data.throughSeq !== currentRow.throughSeq.toString()
  ) {
    return { status: "unavailable" };
  }
  const briefRefs = refsInBrief(parsedBrief.data);
  if (
    !briefRefs ||
    briefRefs.length === 0 ||
    !isDeepStrictEqual(expectedBriefRefs, briefRefs)
  ) {
    return { status: "unavailable" };
  }
  return { status: "available", caseBrief: parsedBrief.data };
}

export function createSharedRuntimeCaseBriefStore(
  options: Readonly<{
    database: EmorapyDatabase;
    fixtureNamespace: string;
  }>,
) {
  const validOptions =
    typeof options?.fixtureNamespace === "string" &&
    options.fixtureNamespace.trim().length > 0 &&
    options.fixtureNamespace.length <= 200;

  async function read(rawInput: unknown) {
    if (!validOptions) return { status: "invalid_input" as const };
    const input = parseReadInput(rawInput);
    if (!input) return { status: "invalid_input" as const };
    try {
      return await options.database.transaction(async (transaction) => {
        const state = await loadAuthorizedStateUsing(
          transaction,
          options.fixtureNamespace,
          input,
        );
        if (state.status !== "authorized") {
          if (state.status === "brief_sources_changed") {
            return { status: "authority_changed" as const };
          }
          if (state.status === "brief_outside_turn") {
            return { status: "unavailable" as const };
          }
          return state;
        }
        return {
          status: "available" as const,
          brief: immutableBrief(state.currentBrief),
          revision: state.currentRevision.toString(),
          scopeDigest: state.scopeDigest,
        };
      });
    } catch {
      return { status: "unavailable" as const };
    }
  }

  async function readPublishedMaintenanceInputsUsing(
    transaction: DatabaseTransaction,
    rawInput: unknown,
  ) {
    if (!validOptions) return { status: "invalid_input" as const };
    const input = parsePublishedMaintenanceInputs(rawInput);
    if (!input) return { status: "invalid_input" as const };
    const { mode, sourceIds, replyFocus, ...origin } = input;
    if (replyFocus && mode !== "ordinary") {
      return { status: "invalid_input" as const };
    }

    return withPublishedSharedCaseBriefMaintenanceUsing(
      transaction,
      { fixtureNamespace: options.fixtureNamespace, ...origin },
      async ({
        publication,
        readFreshAuthority,
        readFreshRebuildAuthority,
      }) => {
        const fresh =
          mode === "ordinary"
            ? await readFreshAuthority()
            : await readFreshRebuildAuthority();
        if (fresh.status !== "available") return fresh;

        const receipt = publication.receipt;
        const receiptRefsById = new Map(
          receipt.dependencies
            .filter((ref) => ref.author.kind === "human")
            .map((ref) => [ref.sourceId, ref]),
        );
        const refs: SourceRef[] = [];
        for (const sourceId of sourceIds) {
          const receiptRef = receiptRefsById.get(sourceId);
          if (!receiptRef) return { status: "invalid_input" as const };
          refs.push(receiptRef);
        }
        const replyFocusSourceRef = replyFocus
          ? refs.reduce((earliest, ref) =>
              BigInt(ref.seq) < BigInt(earliest.seq) ? ref : earliest,
            )
          : null;

        const contents = await readSharedRuntimeSourceContentsUsing(
          transaction,
          {
            fixtureNamespace: options.fixtureNamespace,
            caseId: fresh.authority.caseId,
            roomId: fresh.authority.threadId,
            refs,
            batchSize: 64,
          },
        );
        if (contents.status !== "read") {
          return { status: "authority_changed" as const };
        }
        for (const item of contents.items) {
          const capturedHash =
            receipt.dependencyContentHashes[item.ref.sourceId];
          if (!/^[a-f0-9]{64}$/.test(capturedHash ?? "")) {
            return { status: "unavailable" as const };
          }
          if (sha256Utf8(item.content) !== capturedHash) {
            return { status: "authority_changed" as const };
          }
        }

        let caseBrief: CaseBrief | null = null;
        let minimumThroughSeq = "0";
        let replyFocusTarget: SourceRef | null = null;
        if (mode === "ordinary") {
          const ordinaryFresh = await readFreshAuthority();
          if (ordinaryFresh.status !== "available") return ordinaryFresh;
          if (replyFocus && replyFocusSourceRef) {
            replyFocusTarget = await readExactReplyTargetRefUsing(transaction, {
              fixtureNamespace: options.fixtureNamespace,
              caseId: ordinaryFresh.authority.caseId,
              roomId: ordinaryFresh.authority.threadId,
              sourceRef: replyFocusSourceRef,
              verifiedRefs: [
                ...ordinaryFresh.authority.sourceRefs,
                ...ordinaryFresh.briefRefs,
              ],
            });
          }
          const briefBody = await readPublishedCaseBriefBodyUsing(
            transaction,
            options.fixtureNamespace,
            ordinaryFresh.authority,
            ordinaryFresh.briefRefs,
          );
          if (briefBody.status !== "available") {
            return { status: "unavailable" as const };
          }
          caseBrief = briefBody.caseBrief;
          minimumThroughSeq = caseBrief?.throughSeq ?? "0";
        } else {
          const rebuildFresh = await readFreshRebuildAuthority();
          if (rebuildFresh.status !== "available") return rebuildFresh;
          minimumThroughSeq = rebuildFresh.oldBriefThroughSeq;
        }

        return {
          status: "available" as const,
          threadId: fresh.authority.threadId,
          epoch: fresh.authority.epoch,
          scopeDigest: fresh.authority.scope.scopeDigest,
          briefRevision: fresh.authority.briefRevision,
          minimumThroughSeq,
          readThroughSeq: fresh.authority.readThroughSeq,
          participantUserIds: fresh.authority.participantUserIds,
          sources: contents.items.map(({ ref, content }) => ({
            ref,
            text: content,
            ...(replyFocus && ref.sourceId === replyFocusSourceRef?.sourceId
              ? { replyTarget: replyFocusTarget }
              : {}),
          })),
          caseBrief,
        };
      },
    );
  }

  async function readPublishedMaintenanceInputs(rawInput: unknown) {
    try {
      return await options.database.transaction((transaction) =>
        readPublishedMaintenanceInputsUsing(transaction, rawInput),
      );
    } catch {
      return { status: "unavailable" as const };
    }
  }

  async function readPublishedMaintenanceInputsWithin(
    transaction: DatabaseTransaction,
    rawInput: unknown,
  ) {
    return readPublishedMaintenanceInputsUsing(transaction, rawInput);
  }

  async function applyDelta(rawInput: unknown) {
    if (!validOptions) return { status: "invalid_input" as const };
    const input = parseApplyInput(rawInput);
    if (!input) return { status: "invalid_input" as const };
    const deltaDigest = sha256Utf8(JSON.stringify(input.delta));
    try {
      return await options.database.transaction(async (transaction) => {
        const state = await loadAuthorizedStateUsing(
          transaction,
          options.fixtureNamespace,
          input,
        );
        if (state.status !== "authorized") {
          if (state.status === "brief_sources_changed") {
            return { status: "authority_changed" as const };
          }
          if (state.status === "brief_outside_turn") {
            return { status: "unavailable" as const };
          }
          return state;
        }

        if (state.row && state.row.lastOperationId === input.turn.operationId) {
          const exactReplay =
            state.row.lastBaseRevision === BigInt(input.delta.baseRevision) &&
            state.row.lastDeltaDigest === deltaDigest &&
            state.row.scopeDigest === state.scopeDigest;
          if (exactReplay) {
            return {
              status: "replayed" as const,
              brief: immutableBrief(state.currentBrief),
              revision: state.currentRevision.toString(),
            };
          }
        }

        if (BigInt(input.delta.baseRevision) !== state.currentRevision) {
          return { status: "stale" as const };
        }

        const reduced = reduceCaseBriefIssueDelta({
          brief: state.currentBrief,
          delta: input.delta,
          turn: input.turn,
          scope: state.scope,
          eligibleRefs: state.eligibleHumanRefs,
        });
        if (reduced.status === "invalid") {
          return { status: "invalid_input" as const };
        }
        if (reduced.status === "stale") return { status: "stale" as const };
        if (reduced.status === "unavailable") {
          return { status: "unavailable" as const };
        }
        if (reduced.status === "noop") {
          return {
            status: "noop" as const,
            brief: immutableBrief(state.currentBrief),
            revision: state.currentRevision.toString(),
          };
        }

        const nextRevision = state.currentRevision + 1n;
        const parsedBrief = caseBriefSchema.safeParse({
          ...reduced.candidate,
          revision: nextRevision.toString(),
        });
        if (!parsedBrief.success) return { status: "invalid_input" as const };
        const sourceRefs = refsInBrief(parsedBrief.data);
        if (
          !sourceRefs ||
          sourceRefs.length === 0 ||
          !refsAreCurrent(sourceRefs, state.eligibleHumanRefs)
        ) {
          return { status: "authority_changed" as const };
        }

        const liveWriteState: CandidateWriteState = {
          threadId: state.turn.threadId,
          caseId: state.caseId,
          relationshipId: state.relationshipId,
          epoch: state.turn.epoch,
          audience: canonicalParticipantIds(state.turn),
          membershipRevision: state.turn.authority.membershipRevision,
          eligibilityRevision: state.turn.authority.eligibilityRevision,
          scopeDigest: state.scopeDigest,
          operationId: state.turn.operationId,
          currentRevision: state.currentRevision,
          hasRow: state.row !== null,
        };
        const written = await writeCandidateUsing(
          transaction,
          options.fixtureNamespace,
          liveWriteState,
          parsedBrief.data,
          sourceRefs,
          BigInt(input.delta.baseRevision),
          deltaDigest,
          activeClaimPredicate(options.fixtureNamespace, state),
        );
        if (!written) {
          return state.row === null
            ? { status: "authority_changed" as const }
            : { status: "stale" as const };
        }
        return {
          status: "applied" as const,
          brief: immutableBrief(parsedBrief.data),
          revision: nextRevision.toString(),
        };
      });
    } catch {
      return { status: "unavailable" as const };
    }
  }

  async function rebuildPublishedCandidateUsing(
    transaction: DatabaseTransaction,
    input: NonNullable<ReturnType<typeof parsePublishedApplyInput>>,
    fresh: PublishedRebuildAuthority,
    requestDigest: string,
    deltaDigest: string,
  ) {
    const { delta } = input;
    const authority = fresh.authority;
    if (
      input.expectedBriefRevision !== delta.baseRevision ||
      authority.briefRevision !== input.expectedBriefRevision
    ) {
      return { status: "stale" as const };
    }

    const oldThrough = publishedRevisionSchema.safeParse(
      fresh.oldBriefThroughSeq,
    );
    if (
      !oldThrough.success ||
      BigInt(oldThrough.data) > BigInt(authority.readThroughSeq)
    ) {
      return { status: "unavailable" as const };
    }
    if (BigInt(delta.throughSeq) < BigInt(oldThrough.data)) {
      return { status: "invalid_input" as const };
    }

    const baseRevision = BigInt(input.expectedBriefRevision);
    if (baseRevision >= postgresBigintMaximum) {
      return { status: "unavailable" as const };
    }
    const currentBrief = caseBriefSchema.parse({
      ...emptyBrief(authority),
      revision: baseRevision.toString(),
    });
    const originKeys = new Set(authority.sourceRefs.map(sourceRefKey));
    if (delta.sourceRefs.some((ref) => !originKeys.has(sourceRefKey(ref)))) {
      return { status: "invalid_input" as const };
    }

    const reduced = reducePublishedSharedCaseBriefIssueDelta({
      brief: currentBrief,
      delta,
      scope: authority.scope,
      eligibleRefs: authority.sourceRefs,
      threadId: authority.threadId,
      epoch: authority.epoch,
      participantUserIds: authority.participantUserIds,
      readThroughSeq: authority.readThroughSeq,
    });
    if (reduced.status === "invalid") {
      return { status: "invalid_input" as const };
    }
    if (reduced.status === "stale") return { status: "stale" as const };
    if (reduced.status === "unavailable") {
      return { status: "unavailable" as const };
    }
    if (reduced.status === "noop") {
      return { status: "invalid_input" as const };
    }

    const nextRevision = baseRevision + 1n;
    const parsedCandidate = caseBriefSchema.safeParse({
      ...reduced.candidate,
      revision: nextRevision.toString(),
    });
    if (!parsedCandidate.success) {
      return { status: "invalid_input" as const };
    }
    const candidateRefs = refsInBrief(parsedCandidate.data);
    if (
      !candidateRefs ||
      candidateRefs.length === 0 ||
      !refsAreCurrent(candidateRefs, authority.sourceRefs)
    ) {
      return { status: "invalid_input" as const };
    }

    const writeState: CandidateWriteState = {
      threadId: authority.threadId,
      caseId: authority.caseId,
      relationshipId: authority.relationshipId,
      epoch: authority.epoch,
      audience: [...authority.participantUserIds].sort(),
      membershipRevision: authority.scope.authorityRevisions.membership,
      eligibilityRevision: authority.scope.authorityRevisions.eligibility,
      scopeDigest: authority.scope.scopeDigest,
      operationId: authority.operationId,
      currentRevision: baseRevision,
      hasRow: true,
    };
    const written = await writeCandidateUsing(
      transaction,
      options.fixtureNamespace,
      writeState,
      parsedCandidate.data,
      candidateRefs,
      baseRevision,
      deltaDigest,
      sql`true`,
    );
    if (!written) return { status: "stale" as const };

    const receiptSaved = await insertPublishedMaintenanceReceiptUsing(
      transaction,
      options.fixtureNamespace,
      input,
      fresh.grantProofs,
      requestDigest,
      baseRevision,
      nextRevision,
      "applied",
    );
    if (!receiptSaved) {
      throw new PublishedMaintenanceRollback("authority_changed");
    }
    return { status: "applied" as const, revision: nextRevision.toString() };
  }

  async function applyPublishedMaintenance(
    rawInput: unknown,
    mode: "ordinary" | "rebuild",
    runTransaction?: PublishedMaintenanceTransactionRunner,
    waterlineContinuationSourceIds?: ReadonlySet<string>,
    rawIssueItems?: unknown,
  ) {
    if (!validOptions) return { status: "invalid_input" as const };
    const input = parsePublishedApplyInput(rawInput);
    if (!input) return { status: "invalid_input" as const };
    let issueItems: readonly CaseIssueGroupItem[] | undefined;
    if (rawIssueItems !== undefined) {
      if (mode !== "ordinary") return { status: "invalid_input" as const };
      try {
        const parsedIssueItems = caseIssueGroupItemsSchema.safeParse(
          structuredClone(rawIssueItems),
        );
        if (!parsedIssueItems.success) {
          return { status: "invalid_input" as const };
        }
        issueItems = parsedIssueItems.data;
      } catch {
        return { status: "invalid_input" as const };
      }
    }
    const { delta, ...origin } = input;
    const requestDigest =
      mode === "ordinary"
        ? publishedMaintenanceRequestDigest(options.fixtureNamespace, input)
        : publishedRebuildRequestDigest(options.fixtureNamespace, input);
    const deltaDigest = sha256Utf8(JSON.stringify(delta));

    try {
      const transactionRunner: PublishedMaintenanceTransactionRunner =
        runTransaction ??
        (<T>(callback: (transaction: DatabaseTransaction) => Promise<T>) =>
          options.database.transaction(callback));
      return await transactionRunner(async (transaction) =>
        withPublishedSharedCaseBriefMaintenanceUsing(
          transaction,
          { fixtureNamespace: options.fixtureNamespace, ...origin },
          async ({
            input: verifiedInput,
            readFreshAuthority,
            readFreshRebuildAuthority,
          }) => {
            const receiptRows = await transaction
              .select()
              .from(sharedRuntimeCaseBriefMaintenanceReceipts)
              .where(
                and(
                  eq(
                    sharedRuntimeCaseBriefMaintenanceReceipts.fixtureNamespace,
                    options.fixtureNamespace,
                  ),
                  eq(
                    sharedRuntimeCaseBriefMaintenanceReceipts.operationId,
                    verifiedInput.operationId,
                  ),
                ),
              )
              .for("update")
              .limit(2);
            if (receiptRows.length > 1) {
              return { status: "unavailable" as const };
            }
            const priorReceipt = receiptRows[0];
            if (priorReceipt) {
              const priorBase = publishedRevisionSchema.safeParse(
                priorReceipt.baseRevision.toString(),
              );
              const priorResult = publishedRevisionSchema.safeParse(
                priorReceipt.resultingRevision.toString(),
              );
              if (
                !priorBase.success ||
                !priorResult.success ||
                !/^[a-f0-9]{64}$/.test(priorReceipt.requestDigest) ||
                (priorReceipt.outcome !== "applied" &&
                  priorReceipt.outcome !== "noop") ||
                (priorReceipt.outcome === "applied" &&
                  BigInt(priorResult.data) !== BigInt(priorBase.data) + 1n) ||
                (priorReceipt.outcome === "noop" &&
                  priorResult.data !== priorBase.data)
              ) {
                return { status: "unavailable" as const };
              }
              if (priorReceipt.requestDigest !== requestDigest) {
                return { status: "conflict" as const };
              }
              if (priorBase.data !== delta.baseRevision) {
                return { status: "unavailable" as const };
              }
              return {
                status: "replayed" as const,
                outcome: priorReceipt.outcome,
                revision: priorResult.data,
              };
            }

            if (mode === "rebuild") {
              const rebuildFresh = await readFreshRebuildAuthority();
              if (rebuildFresh.status !== "available") return rebuildFresh;
              return rebuildPublishedCandidateUsing(
                transaction,
                input,
                rebuildFresh,
                requestDigest,
                deltaDigest,
              );
            }

            const fresh = await readFreshAuthority();
            if (fresh.status !== "available") return fresh;
            const authority = fresh.authority;
            if (
              verifiedInput.expectedBriefRevision !== delta.baseRevision ||
              authority.briefRevision !== verifiedInput.expectedBriefRevision
            ) {
              return { status: "stale" as const };
            }
            const baseRevision = BigInt(verifiedInput.expectedBriefRevision);
            const briefBody = await readPublishedCaseBriefBodyUsing(
              transaction,
              options.fixtureNamespace,
              authority,
              fresh.briefRefs,
            );
            if (briefBody.status !== "available") {
              return { status: "unavailable" as const };
            }
            const currentBrief = briefBody.caseBrief ?? emptyBrief(authority);
            const currentRowExists = briefBody.caseBrief !== null;

            if (delta.baseRevision !== currentBrief.revision) {
              return { status: "stale" as const };
            }
            const originKeys = new Set(authority.sourceRefs.map(sourceRefKey));
            if (
              delta.sourceRefs.some((ref) => !originKeys.has(sourceRefKey(ref)))
            ) {
              if (
                waterlineContinuationSourceIds &&
                delta.sourceRefs.some(
                  (ref) =>
                    waterlineContinuationSourceIds.has(ref.sourceId) &&
                    !originKeys.has(sourceRefKey(ref)),
                )
              ) {
                return { status: "authority_changed" as const };
              }
              return { status: "invalid_input" as const };
            }
            let groupEffectTarget: GroupEffectTarget | null = null;
            if (issueItems !== undefined) {
              const groupTarget = resolveGroupEffectTarget(
                issueItems,
                currentBrief,
                delta,
              );
              if (groupTarget.status !== "ready") return groupTarget;
              groupEffectTarget = groupTarget.target;
            }
            let waterlineContinuationRefs: SourceRef[] | undefined;
            if (waterlineContinuationSourceIds !== undefined) {
              const eligibleById = new Map(
                authority.sourceRefs.map((ref) => [ref.sourceId, ref]),
              );
              waterlineContinuationRefs = [];
              for (const sourceId of waterlineContinuationSourceIds) {
                const ref = eligibleById.get(sourceId);
                if (!ref || BigInt(ref.seq) > BigInt(currentBrief.throughSeq)) {
                  return { status: "authority_changed" as const };
                }
                waterlineContinuationRefs.push(ref);
              }
              if (
                !currentRowExists ||
                !isValidWaterlineContinuationDelta({
                  delta,
                  brief: currentBrief,
                  eligibleRefs: authority.sourceRefs,
                  continuationSourceIds: waterlineContinuationSourceIds,
                  readThroughSeq: authority.readThroughSeq,
                })
              ) {
                return { status: "invalid_input" as const };
              }
            }
            const reduced = reducePublishedSharedCaseBriefIssueDelta({
              brief: currentBrief,
              delta,
              scope: authority.scope,
              eligibleRefs: authority.sourceRefs,
              threadId: authority.threadId,
              epoch: authority.epoch,
              participantUserIds: authority.participantUserIds,
              readThroughSeq: authority.readThroughSeq,
              ...(waterlineContinuationRefs === undefined
                ? {}
                : { waterlineContinuationRefs }),
            });
            if (reduced.status === "invalid") {
              return { status: "invalid_input" as const };
            }
            if (reduced.status === "stale") {
              return { status: "stale" as const };
            }
            if (reduced.status === "unavailable") {
              return { status: "unavailable" as const };
            }
            if (reduced.status === "noop") {
              const groupEffectEvidence =
                groupEffectTarget === null
                  ? null
                  : createGroupEffectEvidence(groupEffectTarget, currentBrief);
              if (groupEffectTarget !== null && !groupEffectEvidence) {
                return { status: "invalid_input" as const };
              }
              const receiptSaved = await insertPublishedMaintenanceReceiptUsing(
                transaction,
                options.fixtureNamespace,
                input,
                fresh.grantProofs,
                requestDigest,
                baseRevision,
                baseRevision,
                "noop",
                groupEffectEvidence,
              );
              if (!receiptSaved) {
                throw new PublishedMaintenanceRollback("authority_changed");
              }
              return {
                status: "noop" as const,
                revision: baseRevision.toString(),
              };
            }

            if (baseRevision >= postgresBigintMaximum) {
              return { status: "unavailable" as const };
            }
            const nextRevision = baseRevision + 1n;
            const parsedCandidate = caseBriefSchema.safeParse({
              ...reduced.candidate,
              revision: nextRevision.toString(),
            });
            if (!parsedCandidate.success) {
              return { status: "invalid_input" as const };
            }
            const groupEffectEvidence =
              groupEffectTarget === null
                ? null
                : createGroupEffectEvidence(
                    groupEffectTarget,
                    parsedCandidate.data,
                  );
            if (groupEffectTarget !== null && !groupEffectEvidence) {
              return { status: "invalid_input" as const };
            }
            const candidateRefs = refsInBrief(parsedCandidate.data);
            const currentThroughSequence = BigInt(currentBrief.throughSeq);
            const candidateRefsByKey = new Map<string, SourceRef>();
            for (const ref of [...fresh.briefRefs, ...authority.sourceRefs]) {
              candidateRefsByKey.set(sourceRefKey(ref), ref);
            }
            const candidateEligibleRefs = [...candidateRefsByKey.values()];
            if (
              !candidateRefs ||
              candidateRefs.length === 0 ||
              !refsAreCurrent(candidateRefs, candidateEligibleRefs) ||
              candidateRefs.some(
                (ref) =>
                  BigInt(ref.seq) > currentThroughSequence &&
                  !originKeys.has(sourceRefKey(ref)),
              )
            ) {
              return { status: "invalid_input" as const };
            }

            const writeState: CandidateWriteState = {
              threadId: authority.threadId,
              caseId: authority.caseId,
              relationshipId: authority.relationshipId,
              epoch: authority.epoch,
              audience: [...authority.participantUserIds].sort(),
              membershipRevision: authority.scope.authorityRevisions.membership,
              eligibilityRevision:
                authority.scope.authorityRevisions.eligibility,
              scopeDigest: authority.scope.scopeDigest,
              operationId: authority.operationId,
              currentRevision: baseRevision,
              hasRow: currentRowExists,
            };
            const written = await writeCandidateUsing(
              transaction,
              options.fixtureNamespace,
              writeState,
              parsedCandidate.data,
              candidateRefs,
              baseRevision,
              deltaDigest,
              sql`true`,
            );
            if (!written) {
              return !currentRowExists
                ? { status: "authority_changed" as const }
                : { status: "stale" as const };
            }
            const receiptSaved = await insertPublishedMaintenanceReceiptUsing(
              transaction,
              options.fixtureNamespace,
              input,
              fresh.grantProofs,
              requestDigest,
              baseRevision,
              nextRevision,
              "applied",
              groupEffectEvidence,
            );
            if (!receiptSaved) {
              throw new PublishedMaintenanceRollback("authority_changed");
            }
            return {
              status: "applied" as const,
              revision: nextRevision.toString(),
            };
          },
        ),
      );
    } catch (error) {
      if (error instanceof PublishedMaintenanceRollback) {
        return { status: error.status };
      }
      return { status: "unavailable" as const };
    }
  }

  async function applyPublishedDelta(rawInput: unknown) {
    return applyPublishedMaintenance(rawInput, "ordinary");
  }

  async function applyPublishedDeltaWithin(
    transaction: DatabaseTransaction,
    rawInput: unknown,
    issueItems?: readonly CaseIssueGroupItem[],
  ) {
    return applyPublishedMaintenance(
      rawInput,
      "ordinary",
      <T>(callback: (transaction: DatabaseTransaction) => Promise<T>) =>
        transaction.transaction(callback),
      undefined,
      issueItems,
    );
  }

  async function applyPublishedIntakeDeltaWithin(
    transaction: DatabaseTransaction,
    rawInput: unknown,
    rawContinuation: unknown,
    issueItems?: readonly CaseIssueGroupItem[],
  ) {
    let continuation: z.infer<typeof publishedIntakeContinuationSchema>;
    try {
      const parsed = publishedIntakeContinuationSchema.safeParse(
        structuredClone(rawContinuation),
      );
      if (!parsed.success) return { status: "invalid_input" as const };
      continuation = parsed.data;
    } catch {
      return { status: "invalid_input" as const };
    }
    return applyPublishedMaintenance(
      rawInput,
      "ordinary",
      <T>(callback: (transaction: DatabaseTransaction) => Promise<T>) =>
        transaction.transaction(callback),
      new Set(continuation.sourceIds),
      issueItems,
    );
  }

  async function rebuildPublishedBrief(rawInput: unknown) {
    return applyPublishedMaintenance(rawInput, "rebuild");
  }

  async function rebuildPublishedBriefWithin(
    transaction: DatabaseTransaction,
    rawInput: unknown,
  ) {
    return applyPublishedMaintenance(
      rawInput,
      "rebuild",
      <T>(callback: (transaction: DatabaseTransaction) => Promise<T>) =>
        transaction.transaction(callback),
    );
  }

  return Object.freeze({
    read,
    readPublishedMaintenanceInputs,
    readPublishedMaintenanceInputsWithin,
    applyDelta,
    applyPublishedDelta,
    applyPublishedDeltaWithin,
    applyPublishedIntakeDeltaWithin,
    rebuildPublishedBrief,
    rebuildPublishedBriefWithin,
  });
}
