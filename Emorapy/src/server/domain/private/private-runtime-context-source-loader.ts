import { isDeepStrictEqual } from "node:util";

import { z } from "zod";

import { assessCanonicalSourceView } from "@/server/ai/conversation-runtime/canonical-source-reader";
import {
  canonicalSourceInspectResultSchema,
  canonicalSourceReadContentsResultSchema,
  type CanonicalSourceAuthorityView,
} from "@/server/ai/conversation-runtime/contracts/source-access";
import {
  scopeProjectionSchema,
  type ContextSnapshot,
  privateMemoryProjectionSchema,
  type PrivateMemoryProjection,
  type ScopeProjection,
} from "@/server/ai/conversation-runtime/contracts/context";
import {
  turnIdentitySchema,
  type SourceRef,
  type TurnIdentity,
} from "@/server/ai/conversation-runtime/contracts/turn";
import type { EmorapyDatabase } from "@/server/data/database";
import {
  personalProfileNoteSchema,
  type PersonalProfileNote,
} from "@/shared/contracts/profile-chat";
import {
  personalWorkspaceExcerptSchema,
  type PersonalWorkspaceExcerpt,
} from "@/shared/contracts/workspace-chat";
import { createPrivateRuntimeCheckpointStore } from "./private-runtime-checkpoint-store";
import type { PrivateRuntimeCheckpointGenerationProof } from "./private-runtime-compaction-contract";
import {
  checkPrivateRuntimeMemoryProjection,
  loadPrivateRuntimeEffectiveMemoryProjection,
} from "./private-runtime-memory-authority";
import {
  emptyPrivateRuntimePreferenceProjection,
  loadPrivateRuntimeEffectivePreferenceProjection,
  type PrivateRuntimeEffectivePreferenceProjectionResult,
} from "./private-runtime-preference-projection";
import {
  supportsPrivateRuntimeMemory,
  supportsPrivateRuntimePreferences,
} from "./private-runtime-capabilities";
import { createPrivateRuntimeSourceReadPort } from "./private-runtime-source-read-port";
import { loadPrivateRuntimeProfileNote } from "./private-runtime-profile-note";
import {
  allowsPrivateRuntimeWorkspaceRead,
  loadPrivateRuntimeWorkspaceExcerpt,
} from "./private-runtime-workspace-authority";

const uuidSchema = z.string().uuid();
const positiveSafeIntegerSchema = z
  .number()
  .int()
  .positive()
  .refine(Number.isSafeInteger);
const digestSchema = z.string().regex(/^[a-f0-9]{64}$/);
const memoryProjectionsSchema = z
  .array(privateMemoryProjectionSchema)
  .superRefine((projections, context) => {
    const ids = projections.map(({ id }) => id);
    if (new Set(ids).size !== ids.length) {
      context.addIssue({ code: "custom", path: [] });
    }
  });

const turnForContextLoadSchema = turnIdentitySchema.superRefine(
  (turn, context) => {
    if (!uuidSchema.safeParse(turn.operationId).success) {
      context.addIssue({ code: "custom", path: ["operationId"] });
    }
    if (!uuidSchema.safeParse(turn.threadId).success) {
      context.addIssue({ code: "custom", path: ["threadId"] });
    }
  },
);

const contextSourceLoadInputSchema = z
  .object({
    principalId: uuidSchema,
    turn: turnForContextLoadSchema,
    scopeId: z.string().min(1),
    capturedMemoryProjections: memoryProjectionsSchema.optional(),
    capturedProfileNote: personalProfileNoteSchema.nullable().optional(),
    capturedWorkspaceExcerpt: personalWorkspaceExcerptSchema
      .nullable()
      .optional(),
  })
  .strict();

type ContextSourceUnavailableReason =
  | "checkpoint_unavailable"
  | "memory_capacity_exceeded"
  | "source_unavailable"
  | "incomplete_view"
  | "invalid_read"
  | "read_failed";

type CheckpointRecovery = Readonly<{
  reason: "source_changed" | "trigger_covered" | "generation_unverified";
  expectedRevision: string;
}> | null;

type ContextSourceLoadResult =
  | Readonly<{
      status: "allowed";
      scope: ScopeProjection;
      checkpoint: ContextSnapshot["checkpoint"];
      checkpointGeneration: PrivateRuntimeCheckpointGenerationProof | null;
      messages: ContextSnapshot["messages"];
      readStamp: Readonly<{ viewDigest: string; readThroughSeq: string }>;
      excludedCount: number;
      checkpointRecovery: CheckpointRecovery;
    }>
  | Readonly<{ status: "invalid_input" | "denied" | "authority_changed" }>
  | Readonly<{
      status: "unavailable";
      reason: ContextSourceUnavailableReason;
    }>;

export type CreatePrivateRuntimeContextSourceLoaderOptions = Readonly<{
  database: EmorapyDatabase;
  fixtureNamespace: string;
  supportedPublicationRuntimeRevisions: readonly string[];
  sourceContentReadBatchSize: number;
  maxMemorySourceRows?: number;
  personalTodoRead?: boolean;
  checkpointMode: "source_validated" | "generated";
}>;

function deepFreeze<T>(value: T): T {
  if (typeof value !== "object" || value === null) return value;
  if (!Object.isFrozen(value)) Object.freeze(value);
  if (Array.isArray(value)) {
    for (const child of value) deepFreeze(child);
  } else {
    for (const child of Object.values(value as Record<string, unknown>)) {
      deepFreeze(child);
    }
  }
  return value;
}

function unavailable(
  reason: ContextSourceUnavailableReason,
): Extract<ContextSourceLoadResult, { status: "unavailable" }> {
  return deepFreeze({ status: "unavailable" as const, reason });
}

function sourceMetadataFailure(reason: string): ContextSourceLoadResult {
  if (reason === "authority_changed") return { status: "authority_changed" };
  if (reason === "incomplete_view") return unavailable("incomplete_view");
  if (reason === "invalid_input" || reason === "invalid_view") {
    return unavailable("invalid_read");
  }
  return unavailable("source_unavailable");
}

function sourceAssessmentFailure(reason: string): ContextSourceLoadResult {
  return sourceMetadataFailure(reason);
}

function sourceBodyFailure(reason: string): ContextSourceLoadResult {
  if (reason === "authority_changed" || reason === "source_changed") {
    return { status: "authority_changed" };
  }
  if (reason === "incomplete_view") return unavailable("incomplete_view");
  if (reason === "invalid_input" || reason === "invalid_view") {
    return unavailable("invalid_read");
  }
  if (reason === "authority_unavailable") {
    return unavailable("source_unavailable");
  }
  return unavailable("read_failed");
}

function messageFor(
  ref: SourceRef,
  content: string,
): ContextSnapshot["messages"][number] {
  return {
    id: ref.sourceId,
    role: ref.author.kind === "human" ? "user" : "assistant",
    sourceRef: structuredClone(ref),
    speakerId: ref.author.kind === "human" ? ref.author.actorId : null,
    content,
    toolCalls: [],
    toolCallId: null,
  };
}

function scopeFor(
  scopeId: string,
  turn: TurnIdentity,
  view: CanonicalSourceAuthorityView,
  dependencyRefs: readonly SourceRef[],
  viewDigest: string,
  preferenceProjection: Extract<
    PrivateRuntimeEffectivePreferenceProjectionResult,
    { status: "allowed" }
  >,
  personalTodoRead: boolean,
  memoryProjections?: readonly PrivateMemoryProjection[],
  personalProfileNote?: PersonalProfileNote,
  personalWorkspaceExcerpt?: PersonalWorkspaceExcerpt,
): ScopeProjection | null {
  const scope = scopeProjectionSchema.safeParse({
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
      profilePolicies: preferenceProjection.profilePolicies.map((policy) =>
        structuredClone(policy),
      ),
    },
    profileProjections: preferenceProjection.profileProjections.map(
      (projection) => structuredClone(projection),
    ),
    ...(personalProfileNote === undefined ? {} : { personalProfileNote }),
    ...(personalWorkspaceExcerpt === undefined
      ? {}
      : { personalWorkspaceExcerpt }),
    ...(personalTodoRead ? { personalTodoRead: true } : {}),
    ...(memoryProjections === undefined
      ? {}
      : {
          memoryProjections: memoryProjections.map((projection) =>
            structuredClone(projection),
          ),
        }),
    result: "allowed",
    dependencyRefs: dependencyRefs.map((ref) => structuredClone(ref)),
    scopeDigest: viewDigest,
  });
  return scope.success ? scope.data : null;
}

function exactTailRefs(
  turn: TurnIdentity,
  eligibleRefs: readonly SourceRef[],
  checkpoint: ContextSnapshot["checkpoint"],
): readonly SourceRef[] | null {
  const triggerOccurrences = eligibleRefs.filter((ref) =>
    isDeepStrictEqual(ref, turn.trigger.source),
  ).length;
  if (triggerOccurrences !== 1) return null;

  if (checkpoint === null) {
    return eligibleRefs.some((ref) =>
      isDeepStrictEqual(ref, turn.trigger.source),
    )
      ? eligibleRefs
      : null;
  }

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

function exactMessages(
  refs: readonly SourceRef[],
  items: readonly Readonly<{ ref: SourceRef; content: string }>[],
): ContextSnapshot["messages"] | null {
  if (items.length !== refs.length) return null;
  const itemsById = new Map<string, (typeof items)[number]>();
  for (const item of items) {
    if (itemsById.has(item.ref.sourceId)) return null;
    itemsById.set(item.ref.sourceId, item);
  }
  if (itemsById.size !== refs.length) return null;

  const messages: ContextSnapshot["messages"] = [];
  for (const ref of refs) {
    const item = itemsById.get(ref.sourceId);
    if (item === undefined || !isDeepStrictEqual(item.ref, ref)) return null;
    messages.push(messageFor(ref, item.content));
  }
  return messages;
}

export function createPrivateRuntimeContextSourceLoader(
  options: CreatePrivateRuntimeContextSourceLoaderOptions,
) {
  const database = options.database;
  const fixtureNamespace = options.fixtureNamespace;
  const supportedPublicationRuntimeRevisions = Object.freeze([
    ...options.supportedPublicationRuntimeRevisions,
  ]);
  const sourceContentReadBatchSize = options.sourceContentReadBatchSize;
  const maxMemorySourceRows = options.maxMemorySourceRows;
  const personalTodoRead = options.personalTodoRead === true;
  const checkpointMode: unknown = options.checkpointMode;
  const memoryCapacityValid =
    maxMemorySourceRows === undefined ||
    (positiveSafeIntegerSchema.safeParse(maxMemorySourceRows).success &&
      Number.isSafeInteger(maxMemorySourceRows + 1));
  const optionsValid =
    fixtureNamespace.trim().length > 0 &&
    (checkpointMode === "source_validated" || checkpointMode === "generated") &&
    positiveSafeIntegerSchema.safeParse(sourceContentReadBatchSize).success &&
    memoryCapacityValid &&
    supportedPublicationRuntimeRevisions.length > 0 &&
    supportedPublicationRuntimeRevisions.every(
      (revision, index) =>
        revision.trim().length > 0 &&
        (index === 0 ||
          supportedPublicationRuntimeRevisions[index - 1]! < revision),
    );

  const checkpointStore = createPrivateRuntimeCheckpointStore({
    database,
    fixtureNamespace,
    supportedPublicationRuntimeRevisions,
  });
  const sourcePort = createPrivateRuntimeSourceReadPort({
    database,
    fixtureNamespace,
    supportedPublicationRuntimeRevisions,
    sourceContentReadBatchSize,
  });

  async function load(
    untrustedInput: unknown,
  ): Promise<ContextSourceLoadResult> {
    let capturedInput: unknown;
    try {
      capturedInput = structuredClone(untrustedInput);
    } catch {
      return { status: "invalid_input" };
    }
    let parsed: ReturnType<typeof contextSourceLoadInputSchema.safeParse>;
    try {
      parsed = contextSourceLoadInputSchema.safeParse(capturedInput);
    } catch {
      return { status: "invalid_input" };
    }
    if (!optionsValid || !parsed.success) return { status: "invalid_input" };
    const input = parsed.data;
    if (
      input.turn.mode !== "personal" ||
      input.principalId !== input.turn.actorId
    ) {
      return { status: "denied" };
    }
    const memoryRuntime = supportsPrivateRuntimeMemory(
      input.turn.runtimeRevision,
    );
    if (
      (!memoryRuntime && input.capturedMemoryProjections !== undefined) ||
      (memoryRuntime &&
        (maxMemorySourceRows === undefined ||
          !positiveSafeIntegerSchema.safeParse(maxMemorySourceRows).success ||
          !Number.isSafeInteger(maxMemorySourceRows + 1)))
    ) {
      return { status: "invalid_input" };
    }

    let checkpointLoad:
      | Awaited<ReturnType<typeof checkpointStore.load>>
      | Awaited<ReturnType<typeof checkpointStore.loadGenerated>>;
    try {
      const loadInput = {
        principalId: input.principalId,
        turn: input.turn,
      };
      checkpointLoad =
        checkpointMode === "generated"
          ? await checkpointStore.loadGenerated(loadInput)
          : await checkpointStore.load(loadInput);
    } catch {
      return unavailable("checkpoint_unavailable");
    }
    if (checkpointLoad.status === "invalid_input") {
      return { status: "invalid_input" };
    }
    if (checkpointLoad.status === "denied") return { status: "denied" };
    if (checkpointLoad.status === "authority_changed") {
      return { status: "authority_changed" };
    }
    if (checkpointLoad.status === "unavailable") {
      return unavailable("checkpoint_unavailable");
    }
    if (!("readStamp" in checkpointLoad)) {
      return unavailable("checkpoint_unavailable");
    }

    const readStamp = checkpointLoad.readStamp;
    if (
      !digestSchema.safeParse(readStamp.viewDigest).success ||
      readStamp.readThroughSeq !== input.turn.readThroughSeq
    ) {
      return unavailable("invalid_read");
    }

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
      return sourceMetadataFailure(inspected.data.reason);
    }
    const view = inspected.data.view;
    const assessment = assessCanonicalSourceView(
      { principalId: input.principalId, turn: input.turn },
      view,
    );
    if (assessment.status === "denied") return { status: "denied" };
    if (assessment.status === "unavailable") {
      return sourceAssessmentFailure(assessment.reason);
    }
    if (assessment.viewDigest !== readStamp.viewDigest) {
      return { status: "authority_changed" };
    }

    let checkpoint: ContextSnapshot["checkpoint"] = null;
    let checkpointGeneration: PrivateRuntimeCheckpointGenerationProof | null =
      null;
    let checkpointRecovery: CheckpointRecovery = null;
    if (checkpointLoad.status === "found") {
      checkpoint = structuredClone(checkpointLoad.checkpoint);
      if ("generationProof" in checkpointLoad) {
        checkpointGeneration = structuredClone(checkpointLoad.generationProof);
      }
    } else if (checkpointLoad.status === "rebuild_required") {
      checkpointRecovery = {
        reason: checkpointLoad.reason,
        expectedRevision: checkpointLoad.expectedRevision,
      };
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
      return sourceBodyFailure(read.data.reason);
    }
    if (read.data.viewDigest !== readStamp.viewDigest) {
      return { status: "authority_changed" };
    }
    const messages = exactMessages(tailRefs, read.data.items);
    if (messages === null) return unavailable("invalid_read");

    let preferenceProjection: PrivateRuntimeEffectivePreferenceProjectionResult;
    if (supportsPrivateRuntimePreferences(input.turn.runtimeRevision)) {
      preferenceProjection =
        await loadPrivateRuntimeEffectivePreferenceProjection(
          database,
          fixtureNamespace,
          input.principalId,
          input.turn.threadId,
          input.turn.epoch,
        );
    } else {
      preferenceProjection = emptyPrivateRuntimePreferenceProjection();
    }
    if (preferenceProjection.status === "authority_changed") {
      return { status: "authority_changed" };
    }
    if (preferenceProjection.status === "not_found") {
      return { status: "denied" };
    }
    if (preferenceProjection.status !== "allowed") {
      return unavailable("source_unavailable");
    }

    let memoryProjections: readonly PrivateMemoryProjection[] | undefined;
    if (memoryRuntime) {
      if (input.capturedMemoryProjections === undefined) {
        if (maxMemorySourceRows === undefined) {
          return { status: "invalid_input" };
        }
        const memoryProjection =
          await loadPrivateRuntimeEffectiveMemoryProjection(database, {
            fixtureNamespace,
            ownerUserId: input.principalId,
            threadId: input.turn.threadId,
            expectedContinuityEpoch: input.turn.epoch,
            maxSourceRows: maxMemorySourceRows,
          });
        if (memoryProjection.status === "authority_changed") {
          return { status: "authority_changed" };
        }
        if (memoryProjection.status === "not_found")
          return { status: "denied" };
        if (memoryProjection.status === "capacity_exceeded") {
          return unavailable("memory_capacity_exceeded");
        }
        if (memoryProjection.status !== "allowed") {
          return unavailable("source_unavailable");
        }
        memoryProjections = memoryProjection.memoryProjections;
      } else {
        const memoryCheck = await checkPrivateRuntimeMemoryProjection(
          database,
          {
            fixtureNamespace,
            ownerUserId: input.principalId,
            threadId: input.turn.threadId,
            expectedContinuityEpoch: input.turn.epoch,
            memoryProjections: input.capturedMemoryProjections,
            lockSources: false,
          },
        );
        if (memoryCheck.status === "changed") {
          return { status: "authority_changed" };
        }
        if (memoryCheck.status !== "current") {
          return unavailable("source_unavailable");
        }
        memoryProjections = input.capturedMemoryProjections;
      }
    }

    const personalProfileNote =
      input.capturedProfileNote === null
        ? undefined
        : await loadPrivateRuntimeProfileNote(
            database,
            fixtureNamespace,
            input.principalId,
            input.turn,
          );
    if (
      input.capturedProfileNote &&
      !isDeepStrictEqual(input.capturedProfileNote, personalProfileNote)
    ) {
      return { status: "authority_changed" };
    }

    const personalWorkspaceExcerpt =
      input.capturedWorkspaceExcerpt === null
        ? undefined
        : await loadPrivateRuntimeWorkspaceExcerpt(
            database,
            fixtureNamespace,
            input.principalId,
            input.turn,
          );
    if (
      input.capturedWorkspaceExcerpt &&
      !isDeepStrictEqual(
        input.capturedWorkspaceExcerpt,
        personalWorkspaceExcerpt,
      )
    ) {
      return { status: "authority_changed" };
    }

    const scope = scopeFor(
      input.scopeId,
      input.turn,
      view,
      assessment.eligibleRefs,
      assessment.viewDigest,
      preferenceProjection,
      personalTodoRead &&
        (await allowsPrivateRuntimeWorkspaceRead(
          database,
          fixtureNamespace,
          input.principalId,
          input.turn,
        ).catch(() => false)),
      memoryProjections,
      personalProfileNote,
      personalWorkspaceExcerpt,
    );
    if (scope === null) return unavailable("invalid_read");

    return deepFreeze(
      structuredClone({
        status: "allowed" as const,
        scope,
        checkpoint,
        checkpointGeneration,
        messages,
        readStamp: {
          viewDigest: assessment.viewDigest,
          readThroughSeq: input.turn.readThroughSeq,
        },
        excludedCount: assessment.excludedCount,
        checkpointRecovery,
      }),
    );
  }

  return Object.freeze({ load });
}
