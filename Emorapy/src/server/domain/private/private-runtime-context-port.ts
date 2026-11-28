import { isDeepStrictEqual } from "node:util";

import {
  type PrivateMemoryProjection,
  type ScopeProjection,
} from "@/server/ai/conversation-runtime/contracts/context";
import type { TurnIdentity } from "@/server/ai/conversation-runtime/contracts/turn";
import type { EmorapyDatabase } from "@/server/data/database";
import {
  personalProfileNoteSchema,
  type PersonalProfileNote,
} from "@/shared/contracts/profile-chat";
import {
  personalWorkspaceExcerptSchema,
  type PersonalWorkspaceExcerpt,
} from "@/shared/contracts/workspace-chat";
import { checkPrivateRuntimeMemoryProjection } from "@/server/domain/private/private-runtime-memory-authority";
import {
  supportsPrivateRuntimeMemory,
  supportsPrivateRuntimePreferences,
} from "@/server/domain/private/private-runtime-capabilities";
import {
  emptyPrivateRuntimePreferenceProjection,
  loadPrivateRuntimeEffectivePreferenceProjection,
} from "@/server/domain/private/private-runtime-preference-projection";
import { createPrivateRuntimeContextSourceLoader } from "@/server/domain/private/private-runtime-context-source-loader";
import { createPrivateRuntimeSourceReadPort } from "@/server/domain/private/private-runtime-source-read-port";
import { loadPrivateRuntimeProfileNote } from "./private-runtime-profile-note";
import {
  allowsPrivateRuntimeWorkspaceRead,
  loadPrivateRuntimeWorkspaceExcerpt,
} from "./private-runtime-workspace-authority";
import type {
  ConversationRuntimeContextLoadResult,
  ConversationRuntimeContextPort,
} from "@/server/runtime/conversation-runtime-context-port";

type PrivateCapturedContext = Readonly<{
  memoryProjections: readonly PrivateMemoryProjection[] | undefined;
  profileNote: PersonalProfileNote | null;
  workspaceExcerpt: PersonalWorkspaceExcerpt | null;
}>;

type CreatePrivateRuntimeContextPortOptions = Readonly<{
  database: EmorapyDatabase;
  fixtureNamespace: string;
  supportedPublicationRuntimeRevisions: readonly string[];
  sourceContentReadBatchSize: number;
  maxMemorySourceRows?: number;
  personalTodoRead?: boolean;
}>;

export function isPrivateRuntimeMemoryCapacityValid(
  runtimeRevision: string,
  maxMemorySourceRows: number | undefined,
): boolean {
  return maxMemorySourceRows === undefined
    ? !supportsPrivateRuntimeMemory(runtimeRevision)
    : Number.isSafeInteger(maxMemorySourceRows + 1);
}

export function createPrivateRuntimeContextPort(
  options: CreatePrivateRuntimeContextPortOptions,
): ConversationRuntimeContextPort<PrivateCapturedContext> {
  const database = options.database;
  const fixtureNamespace = options.fixtureNamespace;
  const supportedPublicationRuntimeRevisions = Object.freeze([
    ...options.supportedPublicationRuntimeRevisions,
  ]);
  const sourceContentReadBatchSize = options.sourceContentReadBatchSize;
  const maxMemorySourceRows = options.maxMemorySourceRows;
  const sourceLoader = createPrivateRuntimeContextSourceLoader({
    database,
    fixtureNamespace,
    supportedPublicationRuntimeRevisions,
    sourceContentReadBatchSize,
    ...(options.personalTodoRead === true ? { personalTodoRead: true } : {}),
    ...(maxMemorySourceRows === undefined ? {} : { maxMemorySourceRows }),
    checkpointMode: "generated",
  });
  const sourcePort = createPrivateRuntimeSourceReadPort({
    database,
    fixtureNamespace,
    supportedPublicationRuntimeRevisions,
    sourceContentReadBatchSize,
  });

  async function load(
    untrustedInput: Parameters<
      ConversationRuntimeContextPort<PrivateCapturedContext>["load"]
    >[0],
  ): Promise<ConversationRuntimeContextLoadResult> {
    let principalId: string;
    let turnSnapshot: TurnIdentity;
    let scopeId: string;
    let hasCapturedContext: boolean;
    let capturedContextSnapshot: PrivateCapturedContext | undefined;
    try {
      principalId = untrustedInput.principalId;
      turnSnapshot = structuredClone(untrustedInput.turn);
      scopeId = untrustedInput.scopeId;
      hasCapturedContext = Object.hasOwn(untrustedInput, "capturedContext");
      capturedContextSnapshot = hasCapturedContext
        ? structuredClone(untrustedInput.capturedContext)
        : undefined;
    } catch {
      return { status: "invalid_input" };
    }

    const turn = turnSnapshot;
    let capturedMemoryProjections:
      readonly PrivateMemoryProjection[] | undefined;
    let capturedProfileNote: PersonalProfileNote | null | undefined;
    let capturedWorkspaceExcerpt: PersonalWorkspaceExcerpt | null | undefined;
    if (hasCapturedContext) {
      const captureResult = parsePrivateCapturedContext(
        capturedContextSnapshot,
      );
      if (captureResult === null) return { status: "invalid_input" };
      capturedMemoryProjections = captureResult.memoryProjections;
      capturedProfileNote = captureResult.profileNote;
      capturedWorkspaceExcerpt = captureResult.workspaceExcerpt;
      if (
        supportsPrivateRuntimeMemory(turn.runtimeRevision) &&
        capturedMemoryProjections === undefined
      ) {
        return { status: "invalid_input" };
      }
    }

    const loaded = await sourceLoader.load({
      principalId,
      turn,
      scopeId,
      ...(hasCapturedContext && capturedMemoryProjections !== undefined
        ? { capturedMemoryProjections }
        : {}),
      ...(capturedProfileNote === undefined ? {} : { capturedProfileNote }),
      ...(capturedWorkspaceExcerpt === undefined
        ? {}
        : { capturedWorkspaceExcerpt }),
    });
    if (loaded.status !== "allowed") return loaded;
    return Object.freeze({
      status: "allowed",
      scope: loaded.scope,
      checkpoint: loaded.checkpoint,
      checkpointGeneration:
        loaded.checkpointGeneration === null
          ? null
          : Object.freeze({
              summaryDigest: loaded.checkpointGeneration.summaryDigest,
            }),
      messages: loaded.messages,
      readStamp: loaded.readStamp,
      excludedCount: loaded.excludedCount,
      checkpointRecovery: loaded.checkpointRecovery,
    });
  }

  function captureForReload(
    input: Readonly<{
      turn: TurnIdentity;
      scope: ScopeProjection;
    }>,
  ):
    | Readonly<{
        status: "captured";
        capturedContext: PrivateCapturedContext;
      }>
    | Readonly<{ status: "unavailable" }> {
    let memoryProjections: readonly PrivateMemoryProjection[] | undefined;
    const memoryRuntime = supportsPrivateRuntimeMemory(
      input.turn.runtimeRevision,
    );
    try {
      memoryProjections = memoryRuntime
        ? input.scope.memoryProjections
        : undefined;
    } catch {
      return { status: "unavailable" };
    }
    if (memoryRuntime && memoryProjections === undefined) {
      return { status: "unavailable" };
    }

    let capturedContext: PrivateCapturedContext;
    try {
      capturedContext = deepFreeze(
        structuredClone({
          memoryProjections,
          profileNote: input.scope.personalProfileNote ?? null,
          workspaceExcerpt: input.scope.personalWorkspaceExcerpt ?? null,
        }),
      );
    } catch {
      return { status: "unavailable" };
    }
    return {
      status: "captured",
      capturedContext,
    };
  }

  async function checkContextSources(
    context: Parameters<
      ConversationRuntimeContextPort<PrivateCapturedContext>["checkContextSources"]
    >[0],
  ): Promise<
    Awaited<
      ReturnType<
        ConversationRuntimeContextPort<PrivateCapturedContext>["checkContextSources"]
      >
    >
  > {
    const { principalId, turn, scope } = context;
    const preferenceProjection = supportsPrivateRuntimePreferences(
      turn.runtimeRevision,
    )
      ? await loadPrivateRuntimeEffectivePreferenceProjection(
          database,
          fixtureNamespace,
          principalId,
          turn.threadId,
          turn.epoch,
        )
      : emptyPrivateRuntimePreferenceProjection();
    if (preferenceProjection.status !== "allowed") {
      return {
        status:
          preferenceProjection.status === "authority_changed"
            ? "changed"
            : "unavailable",
      };
    }
    const preferenceStatus =
      isDeepStrictEqual(
        scope.profileProjections,
        preferenceProjection.profileProjections,
      ) &&
      isDeepStrictEqual(
        scope.authorityRevisions.profilePolicies,
        preferenceProjection.profilePolicies,
      )
        ? "current"
        : "changed";
    if (preferenceStatus !== "current") return { status: preferenceStatus };
    if (!supportsPrivateRuntimeMemory(turn.runtimeRevision)) {
      return { status: "current" };
    }
    if (scope.memoryProjections === undefined) {
      return { status: "unavailable" };
    }
    const memoryCheck = await checkPrivateRuntimeMemoryProjection(database, {
      fixtureNamespace,
      ownerUserId: principalId,
      threadId: turn.threadId,
      expectedContinuityEpoch: turn.epoch,
      memoryProjections: scope.memoryProjections,
      lockSources: false,
    });
    if (memoryCheck.status !== "current") return memoryCheck;
    if (
      scope.personalTodoRead &&
      !(await allowsPrivateRuntimeWorkspaceRead(
        database,
        fixtureNamespace,
        principalId,
        turn,
      ).catch(() => false))
    ) {
      return { status: "changed" };
    }
    if (
      scope.personalProfileNote !== undefined &&
      !isDeepStrictEqual(
        scope.personalProfileNote,
        await loadPrivateRuntimeProfileNote(
          database,
          fixtureNamespace,
          principalId,
          turn,
        ),
      )
    )
      return { status: "changed" };
    if (
      scope.personalWorkspaceExcerpt !== undefined &&
      !isDeepStrictEqual(
        scope.personalWorkspaceExcerpt,
        await loadPrivateRuntimeWorkspaceExcerpt(
          database,
          fixtureNamespace,
          principalId,
          turn,
        ),
      )
    ) {
      return { status: "changed" };
    }
    return { status: "current" };
  }

  return Object.freeze({
    sourcePort,
    load,
    captureForReload,
    checkContextSources,
  });
}

function parsePrivateCapturedContext(
  input: PrivateCapturedContext | undefined,
): PrivateCapturedContext | null {
  if (
    input === undefined ||
    typeof input !== "object" ||
    input === null ||
    !Object.hasOwn(input, "memoryProjections") ||
    (input.profileNote !== null &&
      !personalProfileNoteSchema.safeParse(input.profileNote).success) ||
    (input.workspaceExcerpt !== null &&
      !personalWorkspaceExcerptSchema.safeParse(input.workspaceExcerpt)
        .success) ||
    (input.memoryProjections !== undefined &&
      !Array.isArray(input.memoryProjections))
  ) {
    return null;
  }
  return deepFreeze(input);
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
