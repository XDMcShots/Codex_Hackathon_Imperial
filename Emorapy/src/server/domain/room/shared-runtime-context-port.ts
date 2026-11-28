import { isDeepStrictEqual } from "node:util";
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";

import { assessCanonicalSourceView } from "@/server/ai/conversation-runtime/canonical-source-reader";
import {
  scopeProjectionSchema,
  type ContextSnapshot,
  type SharedCaseMemoryProjection,
  type ScopeProjection,
} from "@/server/ai/conversation-runtime/contracts/context";
import {
  canonicalSourceInspectResultSchema,
  canonicalSourceReadContentsResultSchema,
  type CanonicalSourceAuthorityView,
} from "@/server/ai/conversation-runtime/contracts/source-access";
import type {
  SourceRef,
  TurnIdentity,
} from "@/server/ai/conversation-runtime/contracts/turn";
import {
  freshContextCountCaseBriefCoordinateSchema,
  type FreshContextCountContext,
  type FreshContextCountSourceCheck,
} from "@/server/ai/conversation-runtime/fresh-context-count";
import type { EmorapyDatabase } from "@/server/data/database";
import { observeLivingMemorySupportEnvelopeUsing } from "@/server/domain/living-memory/living-memory-support-envelope-publication-service";
import { sharedRuntimeOperations } from "@/server/data/schema/shared-runtime";
import { observeSharedFixedPreferencesPolicyUsing } from "@/server/domain/room/shared-fixed-preferences-policy";
import {
  listCurrentCaseApprovedSharedMemoryPerspectivesForRoomUsing,
  readCurrentCaseApprovedSharedMemoryPerspectivesForRoomUsing,
  readStoredSharedCaseMemoryAuthorityUsing,
} from "@/server/domain/memory/shared-memory-compiler";
import { createSharedRuntimeCheckpointStore } from "@/server/domain/room/shared-runtime-checkpoint-store";
import {
  sharedRuntimeCompactionReadStampSchema,
  sharedRuntimeCompactionTurnSchema,
} from "@/server/domain/room/shared-runtime-compaction-contract";
import {
  createSharedRuntimeSourceReadPort,
  loadSharedRuntimeSourceViewUsing,
  type SharedRuntimeSourceViewLoadResult,
} from "@/server/domain/room/shared-runtime-source-read-port";
import {
  readSharedRuntimeCaseBriefForContextUsing,
  sharedRuntimeCaseBriefContextCaptureSchema,
  sharedRuntimeCaseBriefContentDigest,
  type SharedRuntimeCaseBriefContextCapture,
} from "@/server/domain/room/shared-runtime-case-brief-store";
import { sharedRuntimeRequiresCaseMemory } from "@/server/domain/room/shared-runtime-revisions";
import type {
  ConversationRuntimeContextLoadResult,
  ConversationRuntimeContextPort,
} from "@/server/runtime/conversation-runtime-context-port";

import type { SharedRuntimeCheckpointLoadGeneratedResult } from "./shared-runtime-checkpoint-store";

type SharedCheckpointRecovery = Extract<
  ConversationRuntimeContextLoadResult,
  { status: "allowed" }
>["checkpointRecovery"];
type DatabaseTransaction = Parameters<
  Parameters<EmorapyDatabase["transaction"]>[0]
>[0];
type AvailableSharedRuntimeSourceView = Extract<
  SharedRuntimeSourceViewLoadResult,
  { status: "available" }
>;
type ReadyCanonicalSourceAssessment = Extract<
  ReturnType<typeof assessCanonicalSourceView>,
  { status: "ready" }
>;
type ContextSourceLoadResult =
  | Readonly<{
      status: "available";
      view: CanonicalSourceAuthorityView;
      sharedCaseMemory?: readonly SharedCaseMemoryProjection[];
      caseBrief?: SharedRuntimeCaseBriefContextCapture | null;
      assessment?: ReadyCanonicalSourceAssessment;
    }>
  | Readonly<{ status: "denied" }>
  | Readonly<{ status: "authority_changed" }>
  | Readonly<{ status: "unavailable"; reason: string }>;

const uuidSchema = z.uuid();
const emptyProfilePoliciesSchema =
  scopeProjectionSchema.shape.authorityRevisions.shape.profilePolicies.max(0);
const emptyProfileProjectionsSchema =
  scopeProjectionSchema.shape.profileProjections.max(0);
const emptyMemoryProjectionsSchema =
  scopeProjectionSchema.shape.memoryProjections.unwrap().max(0);
const sharedScopeProjectionSchema = scopeProjectionSchema.safeExtend({
  authorityRevisions: scopeProjectionSchema.shape.authorityRevisions.safeExtend(
    {
      profilePolicies: emptyProfilePoliciesSchema,
    },
  ),
  profileProjections: emptyProfileProjectionsSchema,
  memoryProjections: emptyMemoryProjectionsSchema.optional(),
});
const capturedContextSchema = z
  .object({
    turn: sharedRuntimeCompactionTurnSchema,
    profilePolicies: emptyProfilePoliciesSchema,
    profileProjections: emptyProfileProjectionsSchema,
    sharedCaseMemory: scopeProjectionSchema.shape.sharedCaseMemory,
    relationshipSupportPolicyDigest:
      scopeProjectionSchema.shape.relationshipSupportPolicyDigest,
    relationshipSupportPolicy:
      scopeProjectionSchema.shape.relationshipSupportPolicy,
    caseBrief: sharedRuntimeCaseBriefContextCaptureSchema.nullable().optional(),
  })
  .strict();
type SharedCapturedContext = z.infer<typeof capturedContextSchema>;
const loadInputSchema = z
  .object({
    principalId: uuidSchema,
    turn: sharedRuntimeCompactionTurnSchema,
    scopeId: scopeProjectionSchema.shape.scopeId,
    capturedContext: capturedContextSchema.optional(),
  })
  .strict();
const captureInputSchema = z
  .object({
    turn: sharedRuntimeCompactionTurnSchema,
    scope: sharedScopeProjectionSchema,
    caseBrief: sharedRuntimeCaseBriefContextCaptureSchema.nullable().optional(),
  })
  .strict();
const sourceCheckInputSchema = z
  .object({
    principalId: uuidSchema,
    turn: sharedRuntimeCompactionTurnSchema,
    scope: sharedScopeProjectionSchema,
    caseBrief: freshContextCountCaseBriefCoordinateSchema.nullable().optional(),
  })
  .strict();
function caseMemoryDependencies(
  captures: readonly SharedCaseMemoryProjection[],
) {
  return captures.map(
    ({ itemId, itemVersion, approvalReceiptId, contentHash }) => ({
      itemId,
      itemVersion,
      approvalReceiptId,
      contentHash,
    }),
  );
}

async function readDatabaseTimeUsing(
  transaction: DatabaseTransaction,
): Promise<Date | null> {
  const clock = await transaction.execute<{ milliseconds: string }>(
    sql`select floor(extract(epoch from clock_timestamp()) * 1000)::bigint::text as milliseconds`,
  );
  const millisecondsText = clock.rows[0]?.milliseconds;
  if (!millisecondsText || !/^(0|[1-9]\d{0,15})$/.test(millisecondsText)) {
    return null;
  }
  const milliseconds = Number(millisecondsText);
  const currentTime = new Date(milliseconds);
  return Number.isSafeInteger(milliseconds) &&
    currentTime.getTime() === milliseconds
    ? currentTime
    : null;
}

function deepFreeze<T>(value: T): T {
  if (typeof value !== "object" || value === null || Object.isFrozen(value)) {
    return value;
  }
  Object.freeze(value);
  if (Array.isArray(value)) {
    for (const child of value) deepFreeze(child);
  } else {
    for (const child of Object.values(value)) deepFreeze(child);
  }
  return value;
}

function cloneAndFreeze<T>(value: T): T {
  return deepFreeze(structuredClone(value));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function unavailable(
  reason: string,
): Extract<ConversationRuntimeContextLoadResult, { status: "unavailable" }> {
  return { status: "unavailable", reason };
}

function metadataFailure(reason: string): ConversationRuntimeContextLoadResult {
  return reason === "authority_changed"
    ? { status: "authority_changed" }
    : unavailable(reason);
}

function checkpointFailure(
  result: Extract<
    SharedRuntimeCheckpointLoadGeneratedResult,
    { status: "invalid_input" | "denied" | "authority_changed" | "unavailable" }
  >,
): ConversationRuntimeContextLoadResult {
  if (result.status === "invalid_input") return { status: "invalid_input" };
  if (result.status === "denied") return { status: "denied" };
  if (result.status === "authority_changed") {
    return { status: "authority_changed" };
  }
  return unavailable("checkpoint_unavailable");
}

function contextScopeMatchesTurn(
  turn: TurnIdentity,
  scope: ScopeProjection,
): boolean {
  return (
    turn.mode === "shared" &&
    scope.threadId === turn.threadId &&
    scope.epoch === turn.epoch &&
    scope.audience.length === turn.participants.length &&
    isDeepStrictEqual(scope.audience, [...turn.participants].sort()) &&
    scope.relationshipId !== null &&
    scope.purpose === "conversation" &&
    scope.result === "allowed" &&
    scope.authorityRevisions.membership === turn.authority.membershipRevision &&
    scope.authorityRevisions.eligibility ===
      turn.authority.eligibilityRevision &&
    scope.authorityRevisions.profilePolicies.length === 0 &&
    scope.profileProjections.length === 0 &&
    (scope.memoryProjections === undefined ||
      scope.memoryProjections.length === 0)
  );
}

function exactTailRefs(
  turn: TurnIdentity,
  eligibleRefs: readonly SourceRef[],
  checkpoint: ContextSnapshot["checkpoint"],
): readonly SourceRef[] | null {
  if (
    eligibleRefs.filter((ref) => isDeepStrictEqual(ref, turn.trigger.source))
      .length !== 1
  ) {
    return null;
  }
  if (checkpoint === null) return eligibleRefs;

  const throughSeq = BigInt(checkpoint.throughSeq);
  const prefixRefs = eligibleRefs.filter(
    (ref) => BigInt(ref.seq) <= throughSeq,
  );
  if (!isDeepStrictEqual(prefixRefs, checkpoint.sourceRefs)) return null;
  const tailRefs = eligibleRefs.filter((ref) => BigInt(ref.seq) > throughSeq);
  return tailRefs.filter((ref) => isDeepStrictEqual(ref, turn.trigger.source))
    .length === 1
    ? tailRefs
    : null;
}

function messagesForExactRead(
  refs: readonly SourceRef[],
  items: readonly Readonly<{ ref: SourceRef; content: string }>[],
): ContextSnapshot["messages"] | null {
  if (items.length !== refs.length) return null;
  const messages: ContextSnapshot["messages"] = [];
  for (const [index, ref] of refs.entries()) {
    const item = items[index];
    if (!item || !isDeepStrictEqual(item.ref, ref)) return null;
    messages.push({
      id: ref.sourceId,
      role: ref.author.kind === "human" ? "user" : "assistant",
      sourceRef: structuredClone(ref),
      speakerId: ref.author.kind === "human" ? ref.author.actorId : null,
      content: item.content,
      toolCalls: [],
      toolCallId: null,
    });
  }
  return messages;
}

function scopeFor(
  scopeId: string,
  turn: TurnIdentity,
  view: CanonicalSourceAuthorityView,
  dependencyRefs: readonly SourceRef[],
  viewDigest: string,
): ScopeProjection | null {
  const parsed = scopeProjectionSchema.safeParse({
    schemaVersion: "scope/1",
    scopeId,
    threadId: turn.threadId,
    epoch: turn.epoch,
    audience: [...turn.participants].sort(),
    relationshipId: view.relationshipId,
    purpose: "conversation",
    authorityRevisions: {
      membership: turn.authority.membershipRevision,
      eligibility: turn.authority.eligibilityRevision,
      profilePolicies: [],
    },
    profileProjections: [],
    result: "allowed",
    dependencyRefs: dependencyRefs.map((ref) => structuredClone(ref)),
    scopeDigest: viewDigest,
  });
  return parsed.success ? parsed.data : null;
}

function validReadStamp(
  value: unknown,
): value is Readonly<{ viewDigest: string; readThroughSeq: string }> {
  return sharedRuntimeCompactionReadStampSchema.safeParse(value).success;
}

function assessmentFailure(
  result: Extract<
    ReturnType<typeof assessCanonicalSourceView>,
    { status: "unavailable" }
  >,
): ConversationRuntimeContextLoadResult {
  return metadataFailure(result.reason);
}

export function createSharedRuntimeContextPort(
  options: Readonly<{
    database: EmorapyDatabase;
    fixtureNamespace: string;
    sourceContentReadBatchSize: number;
    sharedCaseMemoryProjection?: "case_approved_perspectives_v1";
    loadCaseBrief?: true;
    sharedRelationshipSupportProjection?:
      "approved_style_v1" | "fixed_preferences_v1";
  }>,
): ConversationRuntimeContextPort<SharedCapturedContext> {
  const database = options.database;
  const fixtureNamespace = options.fixtureNamespace;
  const sourceContentReadBatchSize = options.sourceContentReadBatchSize;
  const validOptions =
    isRecord(database) &&
    typeof fixtureNamespace === "string" &&
    fixtureNamespace.trim().length > 0 &&
    Number.isSafeInteger(sourceContentReadBatchSize) &&
    sourceContentReadBatchSize > 0 &&
    (options.sharedCaseMemoryProjection === undefined ||
      options.sharedCaseMemoryProjection === "case_approved_perspectives_v1") &&
    (options.loadCaseBrief === undefined || options.loadCaseBrief === true) &&
    (options.sharedRelationshipSupportProjection === undefined ||
      options.sharedRelationshipSupportProjection === "approved_style_v1" ||
      options.sharedRelationshipSupportProjection === "fixed_preferences_v1");
  const caseMemoryEnabledForTurn = (turn: TurnIdentity) =>
    options.sharedCaseMemoryProjection === "case_approved_perspectives_v1" &&
    sharedRuntimeRequiresCaseMemory(turn.runtimeRevision);
  const caseBriefEnabled = options.loadCaseBrief === true;
  const relationshipSupportProjection =
    options.sharedRelationshipSupportProjection;
  const relationshipSupportEnabled =
    relationshipSupportProjection !== undefined;
  const sourcePort = createSharedRuntimeSourceReadPort({
    database,
    fixtureNamespace,
    sourceContentReadBatchSize,
  });
  const checkpointStore = createSharedRuntimeCheckpointStore({
    database,
    fixtureNamespace,
  });

  async function verifyCaseMemoryCaptureUsing(
    transaction: DatabaseTransaction,
    input: Readonly<{
      roomId: string;
      relationshipId: string;
      caseId: string;
      participantUserIds: readonly [string, string];
      captures: readonly SharedCaseMemoryProjection[];
      currentTime: Date;
    }>,
  ): Promise<"current" | "changed" | "unavailable"> {
    const dependencies = caseMemoryDependencies(input.captures);
    if (input.captures.length === 0) {
      return readStoredSharedCaseMemoryAuthorityUsing(transaction, {
        fixtureNamespace,
        roomId: input.roomId,
        relationshipId: input.relationshipId,
        caseId: input.caseId,
        participantUserIds: input.participantUserIds,
        dependencies,
        currentTime: input.currentTime,
      });
    }

    const verified =
      await readCurrentCaseApprovedSharedMemoryPerspectivesForRoomUsing(
        transaction,
        {
          fixtureNamespace,
          roomId: input.roomId,
          relationshipId: input.relationshipId,
          caseId: input.caseId,
          participantUserIds: input.participantUserIds,
          captures: input.captures,
          currentTime: input.currentTime,
        },
      );
    if (verified && isDeepStrictEqual(verified, input.captures)) {
      return "current";
    }
    const storedStatus = await readStoredSharedCaseMemoryAuthorityUsing(
      transaction,
      {
        fixtureNamespace,
        roomId: input.roomId,
        relationshipId: input.relationshipId,
        caseId: input.caseId,
        participantUserIds: input.participantUserIds,
        dependencies,
        currentTime: input.currentTime,
      },
    );
    return storedStatus === "changed" ? "changed" : "unavailable";
  }

  async function loadCaseMemoryViewUsing(
    transaction: DatabaseTransaction,
    input: Readonly<{
      principalId: string;
      turn: TurnIdentity;
      capturedContext?: SharedCapturedContext;
      loadedSourceView?: AvailableSharedRuntimeSourceView;
    }>,
  ): Promise<
    | Readonly<{
        status: "available";
        view: CanonicalSourceAuthorityView;
        projections: readonly SharedCaseMemoryProjection[];
      }>
    | Readonly<{ status: "denied" }>
    | Readonly<{ status: "authority_changed" }>
    | Readonly<{ status: "unavailable"; reason: string }>
  > {
    const loaded =
      input.loadedSourceView ??
      (await loadSharedRuntimeSourceViewUsing(transaction, {
        fixtureNamespace,
        principalId: input.principalId,
        turn: input.turn,
      }));
    if (loaded.status === "denied") return loaded;
    if (loaded.status === "changed") return { status: "authority_changed" };
    if (loaded.status === "unavailable") {
      return { status: "unavailable", reason: loaded.reason };
    }

    const operation = loaded.mappingInput.authority.operation;
    const participants = [...input.turn.participants].sort();
    if (
      operation.operationId !== input.turn.operationId ||
      operation.fixtureNamespace !== fixtureNamespace ||
      operation.roomId !== input.turn.threadId ||
      operation.caseId !== loaded.caseId ||
      operation.relationshipId !== loaded.view.relationshipId ||
      operation.runtimeRevision !== input.turn.runtimeRevision ||
      operation.policyRevision !== input.turn.policyRevision ||
      participants.length !== 2 ||
      !isDeepStrictEqual([...operation.participantUserIds].sort(), participants)
    ) {
      return { status: "authority_changed" };
    }

    const operationRows = await transaction
      .select({
        state: sharedRuntimeOperations.state,
        sharedCaseMemoryDependencies:
          sharedRuntimeOperations.sharedCaseMemoryDependencies,
      })
      .from(sharedRuntimeOperations)
      .where(
        and(
          eq(sharedRuntimeOperations.fixtureNamespace, fixtureNamespace),
          eq(sharedRuntimeOperations.operationId, input.turn.operationId),
          eq(sharedRuntimeOperations.roomId, input.turn.threadId),
          eq(sharedRuntimeOperations.caseId, loaded.caseId),
        ),
      )
      .limit(2);
    const storedOperation = operationRows[0];
    if (
      operationRows.length !== 1 ||
      !storedOperation ||
      storedOperation.state !== operation.state
    ) {
      return { status: "unavailable", reason: "operation_unavailable" };
    }

    const currentTime = await readDatabaseTimeUsing(transaction);
    if (!currentTime) {
      return { status: "unavailable", reason: "clock_unavailable" };
    }

    if (input.capturedContext === undefined) {
      if (
        operation.state !== "preparing" ||
        storedOperation.sharedCaseMemoryDependencies !== null
      ) {
        return { status: "unavailable", reason: "capture_missing" };
      }
      const selected =
        await listCurrentCaseApprovedSharedMemoryPerspectivesForRoomUsing(
          transaction,
          {
            fixtureNamespace,
            roomId: loaded.roomId,
            relationshipId: operation.relationshipId,
            caseId: loaded.caseId,
            participantUserIds: [participants[0]!, participants[1]!],
            currentTime,
          },
        );
      if (selected.status !== "available") {
        return selected.status === "changed"
          ? { status: "authority_changed" }
          : { status: "unavailable", reason: "memory_unavailable" };
      }
      return {
        status: "available",
        view: loaded.view,
        projections: selected.items,
      };
    }

    const captures = input.capturedContext.sharedCaseMemory;
    if (captures === undefined) {
      return { status: "unavailable", reason: "capture_missing" };
    }
    const expectedDependencies = caseMemoryDependencies(captures);
    if (
      operation.state === "preparing" &&
      storedOperation.sharedCaseMemoryDependencies !== null
    ) {
      return { status: "unavailable", reason: "capture_mismatch" };
    }
    if (
      operation.state === "effect_pending" &&
      !isDeepStrictEqual(
        storedOperation.sharedCaseMemoryDependencies,
        expectedDependencies,
      )
    ) {
      return { status: "unavailable", reason: "capture_mismatch" };
    }
    if (
      operation.state !== "preparing" &&
      operation.state !== "effect_pending"
    ) {
      return { status: "authority_changed" };
    }

    const authority = await verifyCaseMemoryCaptureUsing(transaction, {
      roomId: loaded.roomId,
      relationshipId: operation.relationshipId,
      caseId: loaded.caseId,
      participantUserIds: [participants[0]!, participants[1]!],
      captures,
      currentTime,
    });
    if (authority !== "current") {
      return authority === "changed"
        ? { status: "authority_changed" }
        : { status: "unavailable", reason: "memory_unavailable" };
    }
    return { status: "available", view: loaded.view, projections: captures };
  }

  async function checkCaseMemoryCaptureUsing(
    transaction: DatabaseTransaction,
    turn: TurnIdentity,
    captures: readonly SharedCaseMemoryProjection[],
  ): Promise<"current" | "changed" | "unavailable"> {
    const operationRows = await transaction
      .select({
        roomId: sharedRuntimeOperations.roomId,
        caseId: sharedRuntimeOperations.caseId,
        relationshipId: sharedRuntimeOperations.relationshipId,
        participantUserIds: sharedRuntimeOperations.participantUserIds,
        runtimeRevision: sharedRuntimeOperations.runtimeRevision,
        policyRevision: sharedRuntimeOperations.policyRevision,
        state: sharedRuntimeOperations.state,
        sharedCaseMemoryDependencies:
          sharedRuntimeOperations.sharedCaseMemoryDependencies,
      })
      .from(sharedRuntimeOperations)
      .where(
        and(
          eq(sharedRuntimeOperations.fixtureNamespace, fixtureNamespace),
          eq(sharedRuntimeOperations.operationId, turn.operationId),
          eq(sharedRuntimeOperations.roomId, turn.threadId),
        ),
      )
      .limit(2);
    const operation = operationRows[0];
    const participants = z
      .array(uuidSchema)
      .length(2)
      .safeParse(operation?.participantUserIds);
    if (
      operationRows.length !== 1 ||
      !operation ||
      !participants.success ||
      operation.runtimeRevision !== turn.runtimeRevision ||
      operation.policyRevision !== turn.policyRevision ||
      !isDeepStrictEqual(
        [...participants.data].sort(),
        [...turn.participants].sort(),
      )
    ) {
      return "unavailable";
    }

    const expectedDependencies = caseMemoryDependencies(captures);
    if (operation.state === "preparing") {
      if (operation.sharedCaseMemoryDependencies !== null) {
        return "unavailable";
      }
    } else if (operation.state === "effect_pending") {
      if (
        !isDeepStrictEqual(
          operation.sharedCaseMemoryDependencies,
          expectedDependencies,
        )
      ) {
        return "unavailable";
      }
    } else {
      return "changed";
    }

    const currentTime = await readDatabaseTimeUsing(transaction);
    if (!currentTime) return "unavailable";

    return verifyCaseMemoryCaptureUsing(transaction, {
      roomId: operation.roomId,
      relationshipId: operation.relationshipId,
      caseId: operation.caseId,
      participantUserIds: [participants.data[0]!, participants.data[1]!],
      captures,
      currentTime,
    });
  }

  async function load(
    untrustedInput: Parameters<
      ConversationRuntimeContextPort<SharedCapturedContext>["load"]
    >[0],
  ): Promise<ConversationRuntimeContextLoadResult> {
    if (!validOptions) return { status: "invalid_input" };

    let capturedInput: unknown;
    try {
      capturedInput = structuredClone(untrustedInput);
    } catch {
      return { status: "invalid_input" };
    }
    if (!isRecord(capturedInput)) return { status: "invalid_input" };
    const hasCapturedContext = Object.hasOwn(capturedInput, "capturedContext");
    if (hasCapturedContext && capturedInput.capturedContext === undefined) {
      return { status: "invalid_input" };
    }
    const parsedInput = loadInputSchema.safeParse(capturedInput);
    if (!parsedInput.success) return { status: "invalid_input" };
    const input = deepFreeze(parsedInput.data);
    if (
      input.turn.mode !== "shared" ||
      input.principalId !== input.turn.actorId
    ) {
      return { status: "denied" };
    }
    if (
      hasCapturedContext &&
      (!input.capturedContext ||
        !isDeepStrictEqual(input.capturedContext.turn, input.turn))
    ) {
      return { status: "invalid_input" };
    }
    const capturedCaseBrief = input.capturedContext?.caseBrief;
    const hasCapturedCaseBrief =
      input.capturedContext !== undefined &&
      Object.hasOwn(input.capturedContext, "caseBrief");
    if (
      (caseBriefEnabled &&
        hasCapturedContext &&
        (!hasCapturedCaseBrief || capturedCaseBrief === undefined)) ||
      (!caseBriefEnabled && hasCapturedCaseBrief)
    ) {
      return { status: "invalid_input" };
    }
    if (
      caseBriefEnabled &&
      capturedCaseBrief !== undefined &&
      capturedCaseBrief !== null
    ) {
      if (
        capturedCaseBrief.brief.threadId !== input.turn.threadId ||
        capturedCaseBrief.brief.epoch !== input.turn.epoch ||
        BigInt(capturedCaseBrief.brief.throughSeq) >
          BigInt(input.turn.readThroughSeq) ||
        sharedRuntimeCaseBriefContentDigest(capturedCaseBrief.brief) !==
          capturedCaseBrief.contentDigest
      ) {
        return { status: "invalid_input" };
      }
    }

    let checkpointLoad: SharedRuntimeCheckpointLoadGeneratedResult;
    try {
      checkpointLoad = await checkpointStore.loadGenerated({
        principalId: input.principalId,
        turn: input.turn,
      });
    } catch {
      return unavailable("checkpoint_unavailable");
    }
    if (
      checkpointLoad.status === "invalid_input" ||
      checkpointLoad.status === "denied" ||
      checkpointLoad.status === "authority_changed" ||
      checkpointLoad.status === "unavailable"
    ) {
      return checkpointFailure(checkpointLoad);
    }
    if (!("readStamp" in checkpointLoad)) {
      return unavailable("checkpoint_unavailable");
    }
    if (!validReadStamp(checkpointLoad.readStamp)) {
      return unavailable("checkpoint_unavailable");
    }
    const readStamp = cloneAndFreeze(checkpointLoad.readStamp);
    if (readStamp.readThroughSeq !== input.turn.readThroughSeq) {
      return { status: "authority_changed" };
    }

    let view: CanonicalSourceAuthorityView;
    let sharedCaseMemory: readonly SharedCaseMemoryProjection[] | undefined;
    let caseBrief: SharedRuntimeCaseBriefContextCapture | null | undefined;
    let transactionAssessment: ReadyCanonicalSourceAssessment | undefined;
    const caseMemoryEnabled = caseMemoryEnabledForTurn(input.turn);
    if (caseMemoryEnabled || caseBriefEnabled) {
      let loadedSources: ContextSourceLoadResult;
      try {
        loadedSources = await database.transaction(async (transaction) => {
          const loadedSourceView = await loadSharedRuntimeSourceViewUsing(
            transaction,
            {
              fixtureNamespace,
              principalId: input.principalId,
              turn: input.turn,
            },
          );
          if (loadedSourceView.status === "denied") return loadedSourceView;
          if (loadedSourceView.status === "changed") {
            return { status: "authority_changed" } as const;
          }
          if (loadedSourceView.status === "unavailable") {
            return {
              status: "unavailable",
              reason: loadedSourceView.reason,
            } as const;
          }

          let assessment: ReadyCanonicalSourceAssessment | undefined;
          let loadedCaseBrief:
            SharedRuntimeCaseBriefContextCapture | null | undefined;
          if (caseBriefEnabled) {
            const assessed = assessCanonicalSourceView(
              { principalId: input.principalId, turn: input.turn },
              loadedSourceView.view,
            );
            if (assessed.status === "denied") return assessed;
            if (assessed.status === "unavailable") {
              return {
                status: "unavailable",
                reason: assessed.reason,
              } as const;
            }
            assessment = assessed;
            if (assessment.viewDigest !== readStamp.viewDigest) {
              return { status: "authority_changed" } as const;
            }
          }

          let loadedMemory:
            Awaited<ReturnType<typeof loadCaseMemoryViewUsing>> | undefined;
          if (caseMemoryEnabled) {
            loadedMemory = await loadCaseMemoryViewUsing(transaction, {
              principalId: input.principalId,
              turn: input.turn,
              loadedSourceView,
              ...(hasCapturedContext && input.capturedContext
                ? { capturedContext: input.capturedContext }
                : {}),
            });
            if (loadedMemory.status !== "available") return loadedMemory;
          }

          if (caseBriefEnabled) {
            if (assessment === undefined) {
              return { status: "unavailable", reason: "invalid_read" } as const;
            }
            if (hasCapturedContext && capturedCaseBrief === null) {
              loadedCaseBrief = null;
            } else {
              const expectedCapture =
                capturedCaseBrief !== undefined && capturedCaseBrief !== null
                  ? {
                      revision: capturedCaseBrief.brief.revision,
                      contentDigest: capturedCaseBrief.contentDigest,
                    }
                  : undefined;
              const briefRead = await readSharedRuntimeCaseBriefForContextUsing(
                transaction,
                {
                  fixtureNamespace,
                  principalId: input.principalId,
                  turn: input.turn,
                  sourceView: loadedSourceView,
                  sourceAssessment: assessment,
                  ...(expectedCapture === undefined ? {} : { expectedCapture }),
                },
              );
              if (briefRead.status !== "available") return briefRead;
              loadedCaseBrief = briefRead.caseBrief;
            }
          }

          return {
            status: "available",
            view: loadedSourceView.view,
            ...(loadedMemory?.status === "available"
              ? { sharedCaseMemory: loadedMemory.projections }
              : {}),
            ...(caseBriefEnabled ? { caseBrief: loadedCaseBrief ?? null } : {}),
            ...(assessment === undefined ? {} : { assessment }),
          } as const;
        });
      } catch {
        return unavailable("source_unavailable");
      }
      if (loadedSources.status === "denied") return { status: "denied" };
      if (loadedSources.status === "authority_changed") {
        return { status: "authority_changed" };
      }
      if (loadedSources.status === "unavailable") {
        return metadataFailure(loadedSources.reason);
      }
      view = loadedSources.view;
      sharedCaseMemory = loadedSources.sharedCaseMemory;
      caseBrief = loadedSources.caseBrief;
      transactionAssessment = loadedSources.assessment;
    } else {
      let inspectedRaw: unknown;
      try {
        inspectedRaw = await sourcePort.inspect({
          principalId: input.principalId,
          turn: input.turn,
        });
      } catch {
        return unavailable("source_unavailable");
      }
      const inspected =
        canonicalSourceInspectResultSchema.safeParse(inspectedRaw);
      if (!inspected.success) return unavailable("invalid_read");
      if (inspected.data.status === "denied") return { status: "denied" };
      if (inspected.data.status === "unavailable") {
        return metadataFailure(inspected.data.reason);
      }
      view = inspected.data.view;
    }
    let assessment:
      | ReadyCanonicalSourceAssessment
      | Exclude<
          ReturnType<typeof assessCanonicalSourceView>,
          { status: "ready" }
        >;
    if (transactionAssessment !== undefined) {
      assessment = transactionAssessment;
    } else {
      try {
        assessment = assessCanonicalSourceView(
          { principalId: input.principalId, turn: input.turn },
          view,
        );
      } catch {
        return unavailable("invalid_read");
      }
    }
    if (assessment.status === "denied") return { status: "denied" };
    if (assessment.status === "unavailable") {
      return assessmentFailure(assessment);
    }
    if (
      assessment.viewDigest !== readStamp.viewDigest ||
      view.threadId !== input.turn.threadId ||
      view.mode !== "shared" ||
      view.epoch !== input.turn.epoch ||
      view.relationshipId === null
    ) {
      return { status: "authority_changed" };
    }

    let checkpoint: ContextSnapshot["checkpoint"] = null;
    let checkpointGeneration: Readonly<{ summaryDigest: string }> | null = null;
    let checkpointRecovery: SharedCheckpointRecovery = null;
    if (checkpointLoad.status === "found") {
      checkpoint = cloneAndFreeze(checkpointLoad.checkpoint);
      checkpointGeneration = cloneAndFreeze({
        summaryDigest: checkpointLoad.generationProof.summaryDigest,
      });
    } else if (checkpointLoad.status === "rebuild_required") {
      checkpointRecovery = cloneAndFreeze({
        reason: checkpointLoad.reason,
        expectedRevision: checkpointLoad.expectedRevision,
      });
    }

    const tailRefs = exactTailRefs(
      input.turn,
      assessment.eligibleRefs,
      checkpoint,
    );
    if (tailRefs === null) return { status: "authority_changed" };
    let readRaw: unknown;
    try {
      readRaw = await sourcePort.readContents({
        principalId: input.principalId,
        turn: input.turn,
        expectedViewDigest: assessment.viewDigest,
        refs: tailRefs.map((ref) => structuredClone(ref)),
      });
    } catch {
      return unavailable("read_failed");
    }
    const read = canonicalSourceReadContentsResultSchema.safeParse(readRaw);
    if (!read.success) return unavailable("invalid_read");
    if (read.data.status === "denied") return { status: "denied" };
    if (read.data.status === "changed") return { status: "authority_changed" };
    if (read.data.status === "unavailable") {
      return metadataFailure(read.data.reason);
    }
    if (read.data.viewDigest !== readStamp.viewDigest) {
      return { status: "authority_changed" };
    }
    const messages = messagesForExactRead(tailRefs, read.data.items);
    if (messages === null) return unavailable("invalid_read");
    const baseScope = scopeFor(
      input.scopeId,
      input.turn,
      view,
      assessment.eligibleRefs,
      assessment.viewDigest,
    );
    if (baseScope === null) return unavailable("invalid_read");
    let relationshipSupportPolicyDigest =
      input.capturedContext?.relationshipSupportPolicyDigest;
    let relationshipSupportPolicy =
      input.capturedContext?.relationshipSupportPolicy;
    if (
      relationshipSupportPolicy !== undefined &&
      !relationshipSupportEnabled
    ) {
      return { status: "invalid_input" };
    }
    if (relationshipSupportEnabled && !hasCapturedContext) {
      const relationshipId = baseScope.relationshipId;
      if (relationshipId === null) return unavailable("invalid_read");
      try {
        const policy = await observeRelationshipSupport(relationshipId);
        if (policy.kind === "available") {
          relationshipSupportPolicy = policy.policy;
          relationshipSupportPolicyDigest = policy.decisionIdentity;
        }
      } catch {
        return unavailable("source_unavailable");
      }
    }
    const parsedScope = scopeProjectionSchema.safeParse({
      ...baseScope,
      ...(sharedCaseMemory === undefined ? {} : { sharedCaseMemory }),
      ...(relationshipSupportPolicyDigest === undefined
        ? {}
        : { relationshipSupportPolicyDigest }),
      ...(relationshipSupportPolicy === undefined
        ? {}
        : { relationshipSupportPolicy }),
    });
    if (!parsedScope.success) return unavailable("invalid_read");

    return cloneAndFreeze({
      status: "allowed" as const,
      scope: parsedScope.data,
      checkpoint,
      checkpointGeneration,
      messages,
      ...(caseBriefEnabled ? { caseBrief: caseBrief ?? null } : {}),
      readStamp: {
        viewDigest: assessment.viewDigest,
        readThroughSeq: input.turn.readThroughSeq,
      },
      excludedCount: assessment.excludedCount,
      checkpointRecovery,
    });
  }

  function captureForReload(
    untrustedInput: Parameters<
      ConversationRuntimeContextPort<SharedCapturedContext>["captureForReload"]
    >[0],
  ):
    | Readonly<{
        status: "captured";
        capturedContext: SharedCapturedContext;
      }>
    | Readonly<{ status: "unavailable" }> {
    if (!validOptions) return { status: "unavailable" };
    let captured: unknown;
    try {
      captured = structuredClone(untrustedInput);
    } catch {
      return { status: "unavailable" };
    }
    const parsed = captureInputSchema.safeParse(captured);
    if (
      !parsed.success ||
      !contextScopeMatchesTurn(parsed.data.turn, parsed.data.scope)
    ) {
      return { status: "unavailable" };
    }
    const hasCaseBrief = Object.hasOwn(captured as object, "caseBrief");
    const caseBrief = parsed.data.caseBrief;
    if (
      caseBriefEnabled !== hasCaseBrief ||
      (caseBriefEnabled && caseBrief === undefined)
    ) {
      return { status: "unavailable" };
    }
    if (caseBrief !== undefined && caseBrief !== null) {
      if (
        caseBrief.brief.threadId !== parsed.data.turn.threadId ||
        caseBrief.brief.epoch !== parsed.data.turn.epoch ||
        BigInt(caseBrief.brief.throughSeq) >
          BigInt(parsed.data.turn.readThroughSeq) ||
        sharedRuntimeCaseBriefContentDigest(caseBrief.brief) !==
          caseBrief.contentDigest
      ) {
        return { status: "unavailable" };
      }
    }
    const caseMemoryEnabled = caseMemoryEnabledForTurn(parsed.data.turn);
    if (caseMemoryEnabled && parsed.data.scope.sharedCaseMemory === undefined) {
      return { status: "unavailable" };
    }
    try {
      const sharedCaseMemory = caseMemoryEnabled
        ? parsed.data.scope.sharedCaseMemory
        : undefined;
      const { relationshipSupportPolicyDigest, relationshipSupportPolicy } =
        parsed.data.scope;
      return {
        status: "captured",
        capturedContext: cloneAndFreeze({
          turn: parsed.data.turn,
          profilePolicies: [],
          profileProjections: [],
          ...(caseBriefEnabled ? { caseBrief } : {}),
          ...(sharedCaseMemory === undefined ? {} : { sharedCaseMemory }),
          ...(relationshipSupportPolicyDigest === undefined
            ? {}
            : { relationshipSupportPolicyDigest }),
          ...(relationshipSupportPolicy === undefined
            ? {}
            : { relationshipSupportPolicy }),
        }),
      };
    } catch {
      return { status: "unavailable" };
    }
  }

  async function observeRelationshipSupport(relationshipId: string) {
    return database.transaction(
      async (transaction) => {
        if (relationshipSupportProjection === "fixed_preferences_v1") {
          return observeSharedFixedPreferencesPolicyUsing(transaction, {
            fixtureNamespace,
            relationshipId,
          });
        }
        const currentTime = await readDatabaseTimeUsing(transaction);
        if (!currentTime)
          throw new Error("Room authority clock is unavailable.");
        return observeLivingMemorySupportEnvelopeUsing(transaction, {
          fixtureNamespace,
          relationshipId,
          currentTime,
        });
      },
      { isolationLevel: "repeatable read", accessMode: "read only" },
    );
  }

  async function checkContextSources(
    untrustedContext: FreshContextCountContext,
  ): Promise<FreshContextCountSourceCheck> {
    if (!validOptions) return { status: "unavailable" };
    let captured: unknown;
    try {
      captured = structuredClone(untrustedContext);
    } catch {
      return { status: "unavailable" };
    }
    const parsed = sourceCheckInputSchema.safeParse(captured);
    if (!parsed.success) return { status: "unavailable" };
    const context = deepFreeze(parsed.data);
    if (
      context.turn.mode !== "shared" ||
      context.principalId !== context.turn.actorId ||
      !contextScopeMatchesTurn(context.turn, context.scope)
    ) {
      return { status: "unavailable" };
    }

    const roomStatus = await checkRoomContextSources(context);
    const {
      relationshipId,
      relationshipSupportPolicyDigest,
      relationshipSupportPolicy,
    } = context.scope;
    if (
      roomStatus.status !== "current" ||
      relationshipSupportPolicyDigest === undefined
    ) {
      return roomStatus;
    }
    if (relationshipId === null) return { status: "unavailable" };
    try {
      const latest = await observeRelationshipSupport(relationshipId);
      return {
        status:
          latest.kind === "available" &&
          latest.decisionIdentity === relationshipSupportPolicyDigest &&
          (relationshipSupportPolicy === undefined ||
            isDeepStrictEqual(latest.policy, relationshipSupportPolicy))
            ? "current"
            : "changed",
      };
    } catch {
      return { status: "unavailable" };
    }
  }

  async function checkRoomContextSources(
    context: z.infer<typeof sourceCheckInputSchema>,
  ): Promise<FreshContextCountSourceCheck> {
    const captures = context.scope.sharedCaseMemory ?? [];
    const caseMemoryEnabled = caseMemoryEnabledForTurn(context.turn);
    const caseBrief = context.caseBrief;
    if (!caseBriefEnabled && caseBrief !== undefined) {
      return { status: "unavailable" };
    }
    if (caseBrief !== undefined && caseBrief !== null) {
      if (caseMemoryEnabled && context.scope.sharedCaseMemory === undefined) {
        return { status: "unavailable" };
      }

      const relationshipId = context.scope.relationshipId;
      const participants = [...context.turn.participants].sort();
      if (
        !caseMemoryEnabled &&
        captures.length > 0 &&
        (relationshipId === null ||
          participants.length !== 2 ||
          participants[0] === participants[1])
      ) {
        return { status: "unavailable" };
      }

      try {
        return await database.transaction(
          async (transaction) => {
            if (caseMemoryEnabled) {
              const status = await checkCaseMemoryCaptureUsing(
                transaction,
                context.turn,
                captures,
              );
              if (status !== "current") return { status };
            } else if (captures.length > 0) {
              const currentTime = await readDatabaseTimeUsing(transaction);
              if (!currentTime) return { status: "unavailable" } as const;

              const verified =
                await readCurrentCaseApprovedSharedMemoryPerspectivesForRoomUsing(
                  transaction,
                  {
                    fixtureNamespace,
                    roomId: context.turn.threadId,
                    relationshipId: relationshipId!,
                    caseId: captures[0]!.caseId,
                    participantUserIds: [participants[0]!, participants[1]!],
                    captures,
                    currentTime,
                  },
                );
              if (verified === null) return { status: "changed" } as const;
            }

            const sourceView = await loadSharedRuntimeSourceViewUsing(
              transaction,
              {
                fixtureNamespace,
                principalId: context.principalId,
                turn: context.turn,
              },
            );
            if (sourceView.status === "changed") {
              return { status: "changed" } as const;
            }
            if (sourceView.status !== "available") {
              return { status: "unavailable" } as const;
            }
            const assessment = assessCanonicalSourceView(
              { principalId: context.principalId, turn: context.turn },
              sourceView.view,
            );
            if (assessment.status !== "ready") {
              return { status: "unavailable" } as const;
            }
            if (
              assessment.viewDigest !== context.scope.scopeDigest ||
              sourceView.view.relationshipId !== context.scope.relationshipId ||
              !isDeepStrictEqual(
                context.scope.dependencyRefs,
                assessment.eligibleRefs,
              )
            ) {
              return { status: "changed" } as const;
            }

            const briefRead = await readSharedRuntimeCaseBriefForContextUsing(
              transaction,
              {
                fixtureNamespace,
                principalId: context.principalId,
                turn: context.turn,
                sourceView,
                sourceAssessment: assessment,
                expectedCapture: caseBrief,
              },
            );
            if (briefRead.status === "authority_changed") {
              return { status: "changed" } as const;
            }
            if (briefRead.status !== "available") {
              return { status: "unavailable" } as const;
            }
            return briefRead.caseBrief === null
              ? { status: "changed" as const }
              : { status: "current" as const };
          },
          { isolationLevel: "repeatable read" },
        );
      } catch {
        return { status: "unavailable" };
      }
    }

    if (caseMemoryEnabled) {
      if (context.scope.sharedCaseMemory === undefined) {
        return { status: "unavailable" };
      }
      try {
        const status = await database.transaction(
          (transaction) =>
            checkCaseMemoryCaptureUsing(transaction, context.turn, captures),
          { isolationLevel: "repeatable read", accessMode: "read only" },
        );
        return { status };
      } catch {
        return { status: "unavailable" };
      }
    }
    if (captures.length === 0) return { status: "current" };

    const relationshipId = context.scope.relationshipId;
    const participants = [...context.turn.participants].sort();
    if (
      relationshipId === null ||
      participants.length !== 2 ||
      participants[0] === participants[1]
    ) {
      return { status: "unavailable" };
    }

    try {
      return await database.transaction(
        async (transaction) => {
          const currentTime = await readDatabaseTimeUsing(transaction);
          if (!currentTime) return { status: "unavailable" } as const;

          const verified =
            await readCurrentCaseApprovedSharedMemoryPerspectivesForRoomUsing(
              transaction,
              {
                fixtureNamespace,
                roomId: context.turn.threadId,
                relationshipId,
                caseId: captures[0]!.caseId,
                participantUserIds: [participants[0]!, participants[1]!],
                captures,
                currentTime,
              },
            );
          return verified === null
            ? { status: "changed" as const }
            : { status: "current" as const };
        },
        { isolationLevel: "repeatable read", accessMode: "read only" },
      );
    } catch {
      return { status: "unavailable" };
    }
  }

  return Object.freeze({
    sourcePort,
    load,
    captureForReload,
    checkContextSources,
  });
}
