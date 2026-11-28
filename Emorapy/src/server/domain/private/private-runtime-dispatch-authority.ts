import { isDeepStrictEqual } from "node:util";

import { and, desc, eq, isNull, sql } from "drizzle-orm";
import { z } from "zod";

import { assessCanonicalSourceView } from "@/server/ai/conversation-runtime/canonical-source-reader";
import {
  contextSnapshotSchema,
  scopeProjectionSchema,
} from "@/server/ai/conversation-runtime/contracts/context";
import {
  conversationRuntimeAuthorityProofSchema,
  type ConversationRuntimeAuthorizeIdentity,
  type ConversationRuntimeAuthorizeWithinResult,
} from "@/server/ai/conversation-runtime/contracts/attempt-admission";
import type { ConversationRuntimeTransaction } from "@/server/runtime/conversation-runtime-authority-port";
import { turnIdentitySchema } from "@/server/ai/conversation-runtime/contracts/turn";
import { contentFreeCanonicalDigest } from "@/server/ai/provider-control/provider-execution-profile";
import { privateConversationOperationAuthorityContract } from "@/server/ai/contracts/private-conversation-operation-authority";
import { privateRuntimeOperations } from "@/server/data/schema/private-runtime";
import { privateModelRuns } from "@/server/data/schema/private";
import { providerRuntimeNodeBindings } from "@/server/data/schema/provider-runtime";
import {
  privateRuntimeCompactionAuthorityDigest,
  privateRuntimeCompactionInputManifestDigest,
  privateRuntimeCheckpointSummaryDigest,
  privateRuntimeCompactionSourceSchema,
  type PrivateRuntimeCheckpointGenerationProof,
  type PrivateRuntimeCompactionPhase,
  type PrivateRuntimeCompactionSource,
} from "./private-runtime-compaction-contract";
import { readPrivateRuntimeCheckpointForCompactionUsing } from "./private-runtime-checkpoint-store";
import {
  loadConversationRuntimeNodeUsing,
  loadRegistrationUsing,
} from "@/server/runtime/conversation-runtime-operation-service";
import { readConversationRuntimeAttemptUsing } from "@/server/runtime/conversation-runtime-attempt-service";
import { loadPrivateSourceViewUsing } from "./private-runtime-source-read-port";
import { provePrivateRuntimeCheckpointPrefix } from "./private-runtime-source-mapping";
import { privateRuntimeProviderScopeKeyDigest } from "./private-runtime-provider-scope";
import { loadPrivateRuntimeEffectivePreferenceProjectionUsing } from "./private-runtime-preference-projection";
import { captureOrMatchPrivateRuntimePreferenceDependenciesUsing } from "./private-runtime-preference-dependencies";
import { checkPrivateRuntimeMemoryProjectionUsing } from "./private-runtime-memory-authority";
import { captureOrMatchPrivateRuntimeMemoryDependenciesUsing } from "./private-runtime-memory-dependencies";
import { loadPrivateRuntimeProfileNote } from "./private-runtime-profile-note";
import { loadPrivateRuntimeWorkspaceExcerpt } from "./private-runtime-workspace-authority";
import {
  supportsPrivateRuntimeMemory,
  supportsPrivateRuntimePreferences,
} from "./private-runtime-capabilities";

const ownerOnlySharingPolicyRef = "personal_context_owner_only_v1";

function hasValidPersonalPreferenceScope(
  scope: z.infer<typeof scopeProjectionSchema>,
  runtimeRevision: string,
  principalId: string,
): boolean {
  if (!supportsPrivateRuntimePreferences(runtimeRevision)) {
    return (
      scope.profileProjections.length === 0 &&
      scope.authorityRevisions.profilePolicies.length === 0
    );
  }
  if (
    scope.profileProjections.length === 0 &&
    scope.authorityRevisions.profilePolicies.length === 0
  ) {
    return true;
  }
  if (
    scope.profileProjections.length !== 1 ||
    scope.authorityRevisions.profilePolicies.length !== 1
  ) {
    return false;
  }
  const projection = scope.profileProjections[0];
  const policy = scope.authorityRevisions.profilePolicies[0];
  return (
    projection !== undefined &&
    policy !== undefined &&
    projection.ownerId === principalId &&
    projection.policyRevision === "1" &&
    policy.ownerId === principalId &&
    policy.revision === projection.policyRevision &&
    projection.entries.every(
      (entry) =>
        entry.kind === "preference" &&
        entry.evidenceRefs.length === 0 &&
        entry.status === "user_confirmed" &&
        entry.sharingPolicyRef === ownerOnlySharingPolicyRef,
    )
  );
}

function hasValidPrivateMemoryScope(
  scope: z.infer<typeof scopeProjectionSchema>,
  runtimeRevision: string,
  principalId: string,
): boolean {
  const memoryProjections = scope.memoryProjections;
  if (!supportsPrivateRuntimeMemory(runtimeRevision)) {
    return memoryProjections === undefined || memoryProjections.length === 0;
  }
  return (
    memoryProjections !== undefined &&
    memoryProjections.every((memory) => memory.ownerId === principalId)
  );
}

function hasValidPrivateMemorySnapshot(
  scope: z.infer<typeof scopeProjectionSchema>,
  snapshot: z.infer<typeof contextSnapshotSchema>,
  runtimeRevision: string,
  principalId: string,
): boolean {
  if (!hasValidPrivateMemoryScope(scope, runtimeRevision, principalId)) {
    return false;
  }
  if (!supportsPrivateRuntimeMemory(runtimeRevision)) {
    return snapshot.blocks.memories.length === 0;
  }
  return (
    scope.memoryProjections !== undefined &&
    isDeepStrictEqual(scope.memoryProjections, snapshot.blocks.memories)
  );
}

async function bindFreshPersonalPreferencesUsing(
  transaction: ConversationRuntimeTransaction,
  input: Readonly<{
    fixtureNamespace: string;
    principalId: string;
    threadId: string;
    operationId: string;
    continuityEpoch: string;
    runtimeRevision: string;
    startedAt: Date | null;
    capture: boolean;
    scope: z.infer<typeof scopeProjectionSchema>;
  }>,
): Promise<"allowed" | "denied" | "unavailable"> {
  if (
    !hasValidPersonalPreferenceScope(
      input.scope,
      input.runtimeRevision,
      input.principalId,
    )
  ) {
    return "denied";
  }
  if (!supportsPrivateRuntimePreferences(input.runtimeRevision)) {
    return "allowed";
  }

  const fresh = await loadPrivateRuntimeEffectivePreferenceProjectionUsing(
    transaction,
    input.fixtureNamespace,
    input.principalId,
    input.threadId,
    input.continuityEpoch,
  );
  if (fresh.status === "unavailable") return "unavailable";
  if (fresh.status !== "allowed") return "denied";
  if (
    !isDeepStrictEqual(
      input.scope.profileProjections,
      fresh.profileProjections,
    ) ||
    !isDeepStrictEqual(
      input.scope.authorityRevisions.profilePolicies,
      fresh.profilePolicies,
    )
  ) {
    return "denied";
  }

  const binding = await captureOrMatchPrivateRuntimePreferenceDependenciesUsing(
    transaction,
    {
      fixtureNamespace: input.fixtureNamespace,
      ownerUserId: input.principalId,
      threadId: input.threadId,
      operationId: input.operationId,
      startedAt: input.startedAt,
      capture: input.capture,
      dependencies: fresh.dependencies,
    },
  );
  if (binding.status === "unavailable") return "unavailable";
  if (binding.status === "changed") return "denied";
  return "allowed";
}

async function bindFreshPersonalMemoryUsing(
  transaction: ConversationRuntimeTransaction,
  input: Readonly<{
    fixtureNamespace: string;
    principalId: string;
    threadId: string;
    operationId: string;
    continuityEpoch: string;
    runtimeRevision: string;
    startedAt: Date | null;
    capture: boolean;
    scope: z.infer<typeof scopeProjectionSchema>;
  }>,
): Promise<"allowed" | "denied" | "unavailable"> {
  if (!supportsPrivateRuntimeMemory(input.runtimeRevision)) return "allowed";
  const memoryProjections = input.scope.memoryProjections;
  if (memoryProjections === undefined) return "denied";

  const sourceStatus = await checkPrivateRuntimeMemoryProjectionUsing(
    transaction,
    {
      fixtureNamespace: input.fixtureNamespace,
      ownerUserId: input.principalId,
      threadId: input.threadId,
      expectedContinuityEpoch: input.continuityEpoch,
      memoryProjections,
      lockSources: true,
    },
  );
  if (sourceStatus.status === "changed") return "denied";
  if (sourceStatus.status !== "current") return "unavailable";

  const binding = await captureOrMatchPrivateRuntimeMemoryDependenciesUsing(
    transaction,
    {
      fixtureNamespace: input.fixtureNamespace,
      ownerUserId: input.principalId,
      threadId: input.threadId,
      operationId: input.operationId,
      startedAt: input.startedAt,
      capture: input.capture,
      memoryProjections,
    },
  );
  if (binding.status === "changed") return "denied";
  if (binding.status === "unavailable") return "unavailable";
  return "allowed";
}

export { privateRuntimeProviderScopeKeyDigest } from "./private-runtime-provider-scope";

const nonemptyTextSchema = z
  .string()
  .min(1)
  .refine((value) => value.trim().length > 0);
const digestSchema = z.string().regex(/^[a-f0-9]{64}$/);
const positiveSafeIntegerSchema = z
  .number()
  .int()
  .positive()
  .refine(Number.isSafeInteger);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

type FoundRegistration = Extract<
  Awaited<ReturnType<typeof loadRegistrationUsing>>,
  { status: "found" }
>["receipt"];

const readStampSchema = z
  .object({
    viewDigest: digestSchema,
    readThroughSeq: z.string().regex(/^(0|[1-9][0-9]*)$/),
  })
  .strict();

const dispatchIdentitySchema = z
  .object({
    operationId: z.string().uuid(),
    graphId: z.string().uuid(),
    nodeId: z.string().uuid(),
    scopeKeyDigest: digestSchema,
    snapshotId: nonemptyTextSchema,
    requestDigest: digestSchema,
    profileDigest: digestSchema,
    expectedAuthorizationRevision: positiveSafeIntegerSchema,
  })
  .strict();

const authorizeInputSchema = z
  .object({
    fixtureNamespace: nonemptyTextSchema.max(128),
    principalId: z.string().uuid(),
    workerId: nonemptyTextSchema,
    turn: turnIdentitySchema,
    scope: scopeProjectionSchema,
    snapshot: contextSnapshotSchema,
    readStamp: readStampSchema,
    supportedPublicationRuntimeRevisions: z.array(nonemptyTextSchema).min(1),
  })
  .strict();

const authorizeCompactionInputSchema = z
  .object({
    fixtureNamespace: nonemptyTextSchema.max(128),
    principalId: z.string().uuid(),
    workerId: nonemptyTextSchema,
    supportedPublicationRuntimeRevisions: z.array(nonemptyTextSchema).min(1),
    source: privateRuntimeCompactionSourceSchema,
    phase: z.enum(["history", "turn_prefix"]),
  })
  .strict();

export type AuthorizePrivateRuntimeDispatchInput = z.infer<
  typeof authorizeInputSchema
>;

export type CapturedPrivateRuntimeDispatch = Readonly<{
  input: AuthorizePrivateRuntimeDispatchInput;
  identity: ConversationRuntimeAuthorizeIdentity;
}>;

async function persistPendingRunInputManifestUsing(
  transaction: ConversationRuntimeTransaction,
  input: Readonly<{
    fixtureNamespace: string;
    principalId: string;
    threadId: string;
    operationId: string;
    sourceMessageId: string;
    startedAt: Date | null;
    manifestDigest: string;
  }>,
): Promise<boolean> {
  if (
    !(input.startedAt instanceof Date) ||
    !digestSchema.safeParse(input.manifestDigest).success
  ) {
    return false;
  }
  const [updatedRun] = await transaction
    .update(privateModelRuns)
    .set({ inputManifestHash: input.manifestDigest })
    .where(
      and(
        eq(privateModelRuns.fixtureNamespace, input.fixtureNamespace),
        eq(privateModelRuns.ownerUserId, input.principalId),
        eq(privateModelRuns.threadId, input.threadId),
        eq(privateModelRuns.id, input.operationId),
        eq(privateModelRuns.sourceMessageId, input.sourceMessageId),
        eq(
          privateModelRuns.taskId,
          privateConversationOperationAuthorityContract.taskId,
        ),
        eq(privateModelRuns.status, "withheld"),
        eq(privateModelRuns.failureKind, "pending_execution"),
        eq(privateModelRuns.startedAt, input.startedAt),
        isNull(privateModelRuns.completedAt),
      ),
    )
    .returning({ id: privateModelRuns.id });
  return updatedRun?.id === input.operationId;
}

function captureDispatch(
  untrustedInput: unknown,
  untrustedIdentity: unknown,
): CapturedPrivateRuntimeDispatch | null {
  let cloned: unknown;
  try {
    cloned = structuredClone({
      input: untrustedInput,
      identity: untrustedIdentity,
    });
  } catch {
    return null;
  }
  if (typeof cloned !== "object" || cloned === null || Array.isArray(cloned)) {
    return null;
  }
  const record = cloned as Record<string, unknown>;
  const input = authorizeInputSchema.safeParse(record.input);
  const identity = dispatchIdentitySchema.safeParse(record.identity);
  if (!input.success || !identity.success) return null;
  return { input: input.data, identity: identity.data };
}

function identityMatchesInput(
  captured: CapturedPrivateRuntimeDispatch,
): boolean {
  const { input, identity } = captured;
  const { turn, scope, snapshot } = input;

  if (
    turn.mode !== "personal" ||
    input.principalId !== turn.actorId ||
    turn.participants.length !== 1 ||
    turn.participants[0] !== input.principalId ||
    turn.trigger.kind !== "personal_send" ||
    turn.trigger.source.author.kind !== "human" ||
    turn.trigger.source.author.actorId !== input.principalId
  ) {
    return false;
  }

  const expectedScopeKeyDigest = privateRuntimeProviderScopeKeyDigest({
    fixtureNamespace: input.fixtureNamespace,
    principalId: input.principalId,
    threadId: turn.threadId,
    epoch: turn.epoch,
  });
  if (
    identity.operationId !== turn.operationId ||
    identity.scopeKeyDigest !== expectedScopeKeyDigest ||
    identity.snapshotId !== snapshot.snapshotId
  ) {
    return false;
  }

  if (
    scope.result !== "allowed" ||
    scope.purpose !== "conversation" ||
    scope.threadId !== turn.threadId ||
    scope.epoch !== turn.epoch ||
    scope.relationshipId !== null ||
    scope.audience.length !== 1 ||
    scope.audience[0] !== input.principalId ||
    scope.authorityRevisions.membership !== turn.authority.membershipRevision ||
    scope.authorityRevisions.eligibility !==
      turn.authority.eligibilityRevision ||
    !hasValidPersonalPreferenceScope(
      scope,
      turn.runtimeRevision,
      input.principalId,
    ) ||
    !hasValidPrivateMemoryScope(
      scope,
      turn.runtimeRevision,
      input.principalId,
    ) ||
    scope.dependencyRefs.length === 0 ||
    input.readStamp.viewDigest !== scope.scopeDigest ||
    input.readStamp.readThroughSeq !== turn.readThroughSeq
  ) {
    return false;
  }

  if (
    snapshot.operationId !== turn.operationId ||
    snapshot.threadId !== turn.threadId ||
    snapshot.epoch !== turn.epoch ||
    snapshot.scopeDigest !== scope.scopeDigest ||
    snapshot.readThroughSeq !== turn.readThroughSeq ||
    snapshot.policy.revision !== turn.policyRevision ||
    snapshot.currentTriggerId !== turn.trigger.source.sourceId ||
    snapshot.availability !== "complete" ||
    snapshot.gaps.length !== 0 ||
    !isDeepStrictEqual(snapshot.blocks.profiles, scope.profileProjections) ||
    !isDeepStrictEqual(
      snapshot.blocks.personalProfileNote,
      scope.personalProfileNote,
    ) ||
    !isDeepStrictEqual(
      snapshot.blocks.personalWorkspaceExcerpt,
      scope.personalWorkspaceExcerpt,
    ) ||
    snapshot.blocks.caseBrief !== null ||
    !hasValidPrivateMemorySnapshot(
      scope,
      snapshot,
      turn.runtimeRevision,
      input.principalId,
    ) ||
    (snapshot.checkpoint !== null && snapshot.checkpoint.gaps.length !== 0)
  ) {
    return false;
  }

  const triggerMessages = snapshot.messages.filter((message) =>
    isDeepStrictEqual(message.sourceRef, turn.trigger.source),
  );
  return (
    isDeepStrictEqual(snapshot.dependencies, scope.dependencyRefs) &&
    triggerMessages.length === 1 &&
    triggerMessages[0]?.role === "user" &&
    triggerMessages[0]?.speakerId === input.principalId
  );
}

export function capturePrivateRuntimeDispatchInput(
  untrustedInput: unknown,
  untrustedIdentity: unknown,
): CapturedPrivateRuntimeDispatch | null {
  const captured = captureDispatch(untrustedInput, untrustedIdentity);
  return captured !== null && identityMatchesInput(captured) ? captured : null;
}

export function privateRuntimeDispatchAuthorityDigest(
  input: AuthorizePrivateRuntimeDispatchInput,
  identity: ConversationRuntimeAuthorizeIdentity,
  executionFence: string,
  leaseExpiresAt: string,
  viewDigest: string,
): string {
  return contentFreeCanonicalDigest(
    "emorapy.ecr_personal_dispatch_authority.v1",
    {
      fixtureNamespace: input.fixtureNamespace,
      principalId: input.principalId,
      workerId: input.workerId,
      turn: input.turn,
      scope: {
        scopeId: input.scope.scopeId,
        scopeDigest: input.scope.scopeDigest,
        dependencyRefs: input.scope.dependencyRefs,
      },
      viewDigest,
      snapshot: {
        snapshotId: input.snapshot.snapshotId,
        manifestDigest: input.snapshot.manifestDigest,
        dependencies: input.snapshot.dependencies,
      },
      identity: {
        operationId: identity.operationId,
        graphId: identity.graphId,
        nodeId: identity.nodeId,
        scopeKeyDigest: identity.scopeKeyDigest,
        snapshotId: identity.snapshotId,
        requestDigest: identity.requestDigest,
        profileDigest: identity.profileDigest,
      },
      executionFence,
      leaseExpiresAt,
    },
  );
}

export async function authorizePrivateRuntimeDispatchUsing(
  transaction: ConversationRuntimeTransaction,
  untrustedInput: unknown,
  untrustedIdentity: unknown,
): Promise<ConversationRuntimeAuthorizeWithinResult> {
  const captured = capturePrivateRuntimeDispatchInput(
    untrustedInput,
    untrustedIdentity,
  );
  if (captured === null) {
    return { status: "denied" };
  }

  const { input, identity } = captured;
  try {
    const registrationLookup = await loadRegistrationUsing(
      transaction,
      input.fixtureNamespace,
      input.turn.operationId,
    );
    if (registrationLookup.status !== "found") {
      return registrationLookup.status === "not_found"
        ? { status: "denied" }
        : { status: "unavailable" };
    }
    const registration = registrationLookup.receipt;
    const nodeLookup = await loadConversationRuntimeNodeUsing(
      transaction,
      input.fixtureNamespace,
      registration,
      identity.nodeId,
    );
    if (nodeLookup.status !== "found") {
      return nodeLookup.status === "not_found"
        ? { status: "denied" }
        : { status: "unavailable" };
    }
    const node = nodeLookup.node;
    const firstNode = node.ordinal === 1;
    const summaryToConversation =
      !firstNode &&
      node.allowedPredecessorOutcome === "ecr_summary" &&
      (node.purpose === "reply" || node.purpose === "tool_continuation");
    if (
      registration.operationId !== identity.operationId ||
      registration.graphId !== identity.graphId ||
      registration.scopeKeyDigest !== identity.scopeKeyDigest ||
      registration.runtimeRevision !== input.turn.runtimeRevision ||
      registration.authorization.revision !==
        identity.expectedAuthorizationRevision ||
      node.snapshotId !== identity.snapshotId ||
      node.binding.requestDigest !== identity.requestDigest ||
      node.profile.digest !== identity.profileDigest ||
      node.binding.profileDigest !== identity.profileDigest ||
      !registration.runPolicy.approvedProfileDigests.includes(
        node.profile.digest,
      ) ||
      node.ordinal > registration.runPolicy.maxProviderAttempts ||
      node.binding.requestKind !== "conversation" ||
      (node.purpose !== "reply" && node.purpose !== "tool_continuation") ||
      (firstNode &&
        (node.nodeId !== registration.firstNode.nodeId ||
          node.purpose !== "reply" ||
          node.binding.requestKind !== "conversation")) ||
      (!firstNode &&
        node.purpose !== "tool_continuation" &&
        !summaryToConversation)
    ) {
      return { status: "denied" };
    }

    const [tail] = await transaction
      .select({ nodeId: providerRuntimeNodeBindings.nodeId })
      .from(providerRuntimeNodeBindings)
      .where(
        and(
          eq(
            providerRuntimeNodeBindings.fixtureNamespace,
            input.fixtureNamespace,
          ),
          eq(providerRuntimeNodeBindings.graphId, registration.graphId),
        ),
      )
      .orderBy(desc(providerRuntimeNodeBindings.ordinal))
      .limit(1);
    if (tail?.nodeId !== node.nodeId) return { status: "denied" };

    if (!firstNode && !summaryToConversation) {
      if (
        node.predecessorNodeId === null ||
        node.allowedPredecessorOutcome !== "ecr_tool_continuation"
      ) {
        return { status: "denied" };
      }
      const predecessor = await validateCompletedToolPredecessorUsing(
        transaction,
        input.fixtureNamespace,
        input.turn.operationId,
        registration,
        node.predecessorNodeId,
        node.ordinal,
      );
      if (predecessor !== "valid") {
        return predecessor === "unavailable"
          ? { status: "unavailable" }
          : { status: "denied" };
      }
    } else if (summaryToConversation) {
      if (
        node.predecessorNodeId === null ||
        node.allowedPredecessorOutcome !== "ecr_summary"
      ) {
        return { status: "denied" };
      }
      const predecessorNode = await loadConversationRuntimeNodeUsing(
        transaction,
        input.fixtureNamespace,
        registration,
        node.predecessorNodeId,
      );
      if (predecessorNode.status !== "found") {
        return predecessorNode.status === "not_found"
          ? { status: "denied" }
          : { status: "unavailable" };
      }
      const predecessorAttempt = await readConversationRuntimeAttemptUsing(
        transaction,
        {
          fixtureNamespace: input.fixtureNamespace,
          operationId: input.turn.operationId,
          nodeId: node.predecessorNodeId,
        },
      );
      const terminal =
        predecessorAttempt.status === "found"
          ? predecessorAttempt.receipt.firstTerminal
          : null;
      if (
        predecessorNode.node.ordinal + 1 !== node.ordinal ||
        predecessorNode.node.purpose !== "compaction" ||
        predecessorNode.node.binding.requestKind !== "summary" ||
        predecessorAttempt.status !== "found" ||
        terminal === null ||
        terminal.sequence !== 1 ||
        terminal.kind !== "result" ||
        terminal.payload.source !== "provider" ||
        terminal.payload.outcomeKind !== "summary" ||
        predecessorAttempt.receipt.admission.purpose !== "compaction" ||
        predecessorAttempt.receipt.admission.ordinal !==
          predecessorNode.node.ordinal ||
        predecessorAttempt.nativeState.providerOutcome !== "runtime_known" ||
        predecessorAttempt.nativeState.validationOutcome !== "validated" ||
        predecessorAttempt.nativeState.publicationOutcome !== "withheld"
      ) {
        return predecessorAttempt.status === "unavailable"
          ? { status: "unavailable" }
          : { status: "denied" };
      }
    }

    const loaded = await loadPrivateSourceViewUsing(transaction, {
      fixtureNamespace: input.fixtureNamespace,
      principalId: input.principalId,
      turn: input.turn,
      supportedPublicationRuntimeRevisions:
        input.supportedPublicationRuntimeRevisions,
      revokedAsChanged: false,
    });
    if (loaded.status === "denied" || loaded.status === "changed") {
      return { status: "denied" };
    }
    if (loaded.status !== "available") {
      return loaded.reason === "authority_changed"
        ? { status: "denied" }
        : { status: "unavailable" };
    }

    const assessment = assessCanonicalSourceView(
      {
        principalId: input.principalId,
        turn: input.turn,
      },
      loaded.view,
    );
    if (assessment.status === "denied") return { status: "denied" };
    if (assessment.status !== "ready") {
      return assessment.reason === "authority_changed"
        ? { status: "denied" }
        : { status: "unavailable" };
    }
    if (
      assessment.viewDigest !== input.readStamp.viewDigest ||
      !isDeepStrictEqual(assessment.eligibleRefs, input.scope.dependencyRefs) ||
      !isDeepStrictEqual(assessment.eligibleRefs, input.snapshot.dependencies)
    ) {
      return { status: "denied" };
    }

    let generationProof: PrivateRuntimeCheckpointGenerationProof | null = null;
    const snapshotCheckpoint = input.snapshot.checkpoint;
    if (snapshotCheckpoint !== null) {
      const checkpointMetadata =
        await readPrivateRuntimeCheckpointForCompactionUsing(transaction, {
          fixtureNamespace: input.fixtureNamespace,
          principalId: input.principalId,
          turn: input.turn,
          includeSummary: false,
        });
      if (checkpointMetadata.status === "unavailable") {
        return { status: "unavailable" };
      }
      if (
        checkpointMetadata.status !== "found" ||
        checkpointMetadata.checkpoint.generationProof === null ||
        snapshotCheckpoint.quality !== "complete" ||
        snapshotCheckpoint.gaps.length !== 0 ||
        checkpointMetadata.checkpoint.id !== snapshotCheckpoint.id ||
        checkpointMetadata.checkpoint.revision !==
          snapshotCheckpoint.revision ||
        checkpointMetadata.checkpoint.throughSeq !==
          snapshotCheckpoint.throughSeq ||
        !isDeepStrictEqual(
          checkpointMetadata.checkpoint.sourceRefs,
          snapshotCheckpoint.sourceRefs,
        )
      ) {
        return { status: "denied" };
      }
      const currentPrefix = provePrivateRuntimeCheckpointPrefix(
        loaded.mappingInput,
        checkpointMetadata.checkpoint.throughSeq,
      );
      if (currentPrefix.status === "denied") return { status: "denied" };
      if (currentPrefix.status === "unavailable") {
        return currentPrefix.reason === "authority_changed"
          ? { status: "denied" }
          : { status: "unavailable" };
      }
      if (
        currentPrefix.prefixDigest !==
          checkpointMetadata.checkpoint.prefixDigest ||
        !isDeepStrictEqual(
          currentPrefix.sourceRefs,
          checkpointMetadata.checkpoint.sourceRefs,
        )
      ) {
        return { status: "denied" };
      }
      const snapshotSummaryDigest = privateRuntimeCheckpointSummaryDigest(
        snapshotCheckpoint.summary,
      );
      if (
        snapshotSummaryDigest !==
        checkpointMetadata.checkpoint.generationProof.summaryDigest
      ) {
        return { status: "denied" };
      }
      const checkpointWithSummary =
        await readPrivateRuntimeCheckpointForCompactionUsing(transaction, {
          fixtureNamespace: input.fixtureNamespace,
          principalId: input.principalId,
          turn: input.turn,
          includeSummary: true,
        });
      if (
        checkpointWithSummary.status === "unavailable" ||
        checkpointWithSummary.status === "missing"
      ) {
        return { status: "unavailable" };
      }
      if (
        checkpointWithSummary.checkpoint.id !== snapshotCheckpoint.id ||
        checkpointWithSummary.checkpoint.revision !==
          snapshotCheckpoint.revision ||
        checkpointWithSummary.checkpoint.throughSeq !==
          snapshotCheckpoint.throughSeq ||
        checkpointWithSummary.checkpoint.summary !==
          snapshotCheckpoint.summary ||
        checkpointWithSummary.checkpoint.generationProof === null ||
        checkpointWithSummary.checkpoint.generationProof.summaryDigest !==
          snapshotSummaryDigest
      ) {
        return { status: "denied" };
      }
      generationProof = checkpointWithSummary.checkpoint.generationProof;
    }

    if (summaryToConversation) {
      const phase = generationProof?.phases.at(-1);
      if (
        generationProof === null ||
        phase === undefined ||
        generationProof.operationId !== input.turn.operationId ||
        phase.nodeId !== node.predecessorNodeId
      ) {
        return { status: "denied" };
      }
      const predecessorAttempt = await readConversationRuntimeAttemptUsing(
        transaction,
        {
          fixtureNamespace: input.fixtureNamespace,
          operationId: input.turn.operationId,
          nodeId: phase.nodeId,
        },
      );
      if (
        predecessorAttempt.status !== "found" ||
        predecessorAttempt.receipt.admission.attemptId !== phase.attemptId ||
        predecessorAttempt.receipt.admission.nodeId !== phase.nodeId ||
        predecessorAttempt.receipt.admission.snapshotId !==
          generationProof.sourceSnapshotId ||
        predecessorAttempt.receipt.admission.purpose !== "compaction" ||
        predecessorAttempt.receipt.eventDigest !== phase.admissionEventDigest ||
        predecessorAttempt.receipt.admission.graphId !== registration.graphId ||
        predecessorAttempt.receipt.admission.operationId !==
          input.turn.operationId ||
        predecessorAttempt.receipt.firstTerminal?.eventDigest !==
          phase.resultEventDigest ||
        predecessorAttempt.receipt.firstTerminal?.payload.resultDigest !==
          phase.resultDigest ||
        predecessorAttempt.receipt.firstTerminal?.sequence !== 1 ||
        predecessorAttempt.receipt.firstTerminal?.kind !== "result" ||
        predecessorAttempt.receipt.firstTerminal.payload.source !==
          "provider" ||
        predecessorAttempt.receipt.firstTerminal.payload.outcomeKind !==
          "summary" ||
        predecessorAttempt.nativeState.providerOutcome !== "runtime_known" ||
        predecessorAttempt.nativeState.validationOutcome !== "validated" ||
        predecessorAttempt.nativeState.publicationOutcome !== "withheld"
      ) {
        return predecessorAttempt.status === "unavailable"
          ? { status: "unavailable" }
          : { status: "denied" };
      }
    }

    const turn = input.turn;
    const [operation] = await transaction
      .select()
      .from(privateRuntimeOperations)
      .where(
        and(
          eq(privateRuntimeOperations.fixtureNamespace, input.fixtureNamespace),
          eq(privateRuntimeOperations.ownerUserId, input.principalId),
          eq(privateRuntimeOperations.threadId, turn.threadId),
          eq(privateRuntimeOperations.operationId, turn.operationId),
        ),
      )
      .for("update")
      .limit(1);

    if (
      !operation ||
      (firstNode && operation.state !== "preparing") ||
      (!firstNode && operation.state !== "effect_pending") ||
      operation.workerId !== input.workerId ||
      operation.fence === null ||
      operation.fence.toString() !== turn.authority.fence ||
      operation.epoch.toString() !== turn.epoch ||
      operation.sourceMessageId !== turn.trigger.source.sourceId ||
      operation.triggerSeq.toString() !== turn.trigger.source.seq ||
      operation.readThroughSeq.toString() !== turn.readThroughSeq ||
      operation.membershipRevision.toString() !==
        turn.authority.membershipRevision ||
      operation.eligibilityRevision.toString() !==
        turn.authority.eligibilityRevision ||
      operation.runtimeRevision !== turn.runtimeRevision ||
      operation.policyRevision !== turn.policyRevision ||
      operation.leaseExpiresAt === null ||
      operation.claimedRunStartedAt === null
    ) {
      return { status: "denied" };
    }

    const [operationLease] = await transaction
      .select({
        current: sql<boolean>`${privateRuntimeOperations.leaseExpiresAt} > clock_timestamp()`,
      })
      .from(privateRuntimeOperations)
      .where(
        and(
          eq(privateRuntimeOperations.fixtureNamespace, input.fixtureNamespace),
          eq(privateRuntimeOperations.ownerUserId, input.principalId),
          eq(privateRuntimeOperations.threadId, turn.threadId),
          eq(privateRuntimeOperations.operationId, turn.operationId),
          eq(privateRuntimeOperations.workerId, input.workerId),
          eq(privateRuntimeOperations.fence, operation.fence),
        ),
      )
      .limit(1);
    if (!operationLease?.current || operation.leaseExpiresAt === null) {
      return { status: "denied" };
    }

    const preferenceBinding = await bindFreshPersonalPreferencesUsing(
      transaction,
      {
        fixtureNamespace: input.fixtureNamespace,
        principalId: input.principalId,
        threadId: turn.threadId,
        operationId: turn.operationId,
        continuityEpoch: turn.epoch,
        runtimeRevision: turn.runtimeRevision,
        startedAt: operation.claimedRunStartedAt,
        capture: firstNode,
        scope: input.scope,
      },
    );
    if (preferenceBinding !== "allowed") {
      return preferenceBinding === "denied"
        ? { status: "denied" }
        : { status: "unavailable" };
    }

    const memoryBinding = await bindFreshPersonalMemoryUsing(transaction, {
      fixtureNamespace: input.fixtureNamespace,
      principalId: input.principalId,
      threadId: turn.threadId,
      operationId: turn.operationId,
      continuityEpoch: turn.epoch,
      runtimeRevision: turn.runtimeRevision,
      startedAt: operation.claimedRunStartedAt,
      capture: firstNode,
      scope: input.scope,
    });
    if (memoryBinding !== "allowed") {
      return memoryBinding === "denied"
        ? { status: "denied" }
        : { status: "unavailable" };
    }

    if (
      input.scope.personalProfileNote !== undefined &&
      !isDeepStrictEqual(
        input.scope.personalProfileNote,
        await loadPrivateRuntimeProfileNote(
          transaction,
          input.fixtureNamespace,
          input.principalId,
          turn,
        ),
      )
    )
      return { status: "denied" };

    if (
      input.scope.personalWorkspaceExcerpt !== undefined &&
      !isDeepStrictEqual(
        input.scope.personalWorkspaceExcerpt,
        await loadPrivateRuntimeWorkspaceExcerpt(
          transaction,
          input.fixtureNamespace,
          input.principalId,
          turn,
        ),
      )
    ) {
      return { status: "denied" };
    }

    let executionFence: string;
    let leaseExpiresAt: string;
    if (firstNode) {
      const [updated] = await transaction
        .update(privateRuntimeOperations)
        .set({
          state: "effect_pending",
          updatedAt: sql`clock_timestamp()`,
        })
        .where(
          and(
            eq(
              privateRuntimeOperations.fixtureNamespace,
              input.fixtureNamespace,
            ),
            eq(privateRuntimeOperations.ownerUserId, input.principalId),
            eq(privateRuntimeOperations.threadId, turn.threadId),
            eq(privateRuntimeOperations.operationId, turn.operationId),
            eq(privateRuntimeOperations.state, "preparing"),
            eq(privateRuntimeOperations.workerId, input.workerId),
            eq(privateRuntimeOperations.fence, operation.fence),
            sql`${privateRuntimeOperations.leaseExpiresAt} > clock_timestamp()`,
          ),
        )
        .returning({
          fence: privateRuntimeOperations.fence,
          leaseExpiresAt: privateRuntimeOperations.leaseExpiresAt,
        });
      if (
        updated?.fence === null ||
        updated?.fence === undefined ||
        !(updated.leaseExpiresAt instanceof Date)
      ) {
        return { status: "denied" };
      }
      executionFence = updated.fence.toString();
      leaseExpiresAt = updated.leaseExpiresAt.toISOString();
    } else {
      executionFence = operation.fence!.toString();
      leaseExpiresAt = operation.leaseExpiresAt.toISOString();
    }

    const proof = conversationRuntimeAuthorityProofSchema.safeParse({
      operationId: turn.operationId,
      scopeKeyDigest: identity.scopeKeyDigest,
      snapshotId: input.snapshot.snapshotId,
      requestDigest: identity.requestDigest,
      executionFence,
      authorityDigest: privateRuntimeDispatchAuthorityDigest(
        input,
        identity,
        executionFence,
        leaseExpiresAt,
        assessment.viewDigest,
      ),
      leaseExpiresAt,
    });
    if (!proof.success) {
      return { status: "unavailable" };
    }

    if (
      !(await persistPendingRunInputManifestUsing(transaction, {
        fixtureNamespace: input.fixtureNamespace,
        principalId: input.principalId,
        threadId: turn.threadId,
        operationId: turn.operationId,
        sourceMessageId: turn.trigger.source.sourceId,
        startedAt: operation.claimedRunStartedAt,
        manifestDigest: input.snapshot.manifestDigest,
      }))
    ) {
      return { status: "unavailable" };
    }
    return { status: "authorized", proof: proof.data };
  } catch {
    return { status: "unavailable" };
  }
}

function captureCompactionDispatch(
  untrustedInput: unknown,
  untrustedIdentity: unknown,
): Readonly<{
  input: z.infer<typeof authorizeCompactionInputSchema>;
  identity: ConversationRuntimeAuthorizeIdentity;
}> | null {
  let cloned: unknown;
  try {
    cloned = structuredClone({
      input: untrustedInput,
      identity: untrustedIdentity,
    });
  } catch {
    return null;
  }
  if (!isRecord(cloned)) return null;
  const input = authorizeCompactionInputSchema.safeParse(cloned.input);
  const identity = dispatchIdentitySchema.safeParse(cloned.identity);
  if (!input.success || !identity.success) return null;
  const { source, phase } = input.data;
  const { turn, scope, readStamp } = source;
  const phaseIndex = source.plannedPhases.indexOf(
    phase as PrivateRuntimeCompactionPhase,
  );
  if (
    phaseIndex < 0 ||
    turn.mode !== "personal" ||
    input.data.principalId !== turn.actorId ||
    turn.participants.length !== 1 ||
    turn.participants[0] !== input.data.principalId ||
    turn.trigger.kind !== "personal_send" ||
    turn.trigger.source.author.kind !== "human" ||
    turn.trigger.source.author.actorId !== input.data.principalId ||
    identity.data.operationId !== turn.operationId ||
    identity.data.snapshotId !== source.sourceSnapshotId ||
    identity.data.scopeKeyDigest !==
      privateRuntimeProviderScopeKeyDigest({
        fixtureNamespace: input.data.fixtureNamespace,
        principalId: input.data.principalId,
        threadId: turn.threadId,
        epoch: turn.epoch,
      }) ||
    scope.result !== "allowed" ||
    scope.purpose !== "conversation" ||
    scope.threadId !== turn.threadId ||
    scope.epoch !== turn.epoch ||
    scope.relationshipId !== null ||
    scope.audience.length !== 1 ||
    scope.audience[0] !== input.data.principalId ||
    scope.authorityRevisions.membership !== turn.authority.membershipRevision ||
    scope.authorityRevisions.eligibility !==
      turn.authority.eligibilityRevision ||
    !hasValidPersonalPreferenceScope(
      scope,
      turn.runtimeRevision,
      input.data.principalId,
    ) ||
    !hasValidPrivateMemoryScope(
      scope,
      turn.runtimeRevision,
      input.data.principalId,
    ) ||
    scope.dependencyRefs.length === 0 ||
    scope.scopeDigest !== readStamp.viewDigest ||
    readStamp.readThroughSeq !== turn.readThroughSeq
  ) {
    return null;
  }
  return { input: input.data, identity: identity.data };
}

async function validateSummaryPredecessorUsing(
  transaction: ConversationRuntimeTransaction,
  fixtureNamespace: string,
  operationId: string,
  registration: FoundRegistration,
  nodeId: string,
  source: PrivateRuntimeCompactionSource,
  workerId: string,
  expectedPhase: PrivateRuntimeCompactionPhase | null,
): Promise<boolean> {
  const node = await loadConversationRuntimeNodeUsing(
    transaction,
    fixtureNamespace,
    registration,
    nodeId,
  );
  if (
    node.status !== "found" ||
    node.node.purpose !== "compaction" ||
    node.node.binding.requestKind !== "summary" ||
    (expectedPhase !== null && node.node.snapshotId !== source.sourceSnapshotId)
  ) {
    return false;
  }
  const attempt = await readConversationRuntimeAttemptUsing(transaction, {
    fixtureNamespace,
    operationId,
    nodeId,
  });
  const terminal =
    attempt.status === "found" ? attempt.receipt.firstTerminal : null;
  if (!(
    attempt.status === "found" &&
    terminal !== null &&
    terminal.sequence === 1 &&
    terminal.kind === "result" &&
    terminal.payload.source === "provider" &&
    terminal.payload.outcomeKind === "summary" &&
    attempt.nativeState.providerOutcome === "runtime_known" &&
    attempt.nativeState.validationOutcome === "validated" &&
    attempt.nativeState.publicationOutcome === "withheld" &&
    attempt.receipt.admission.purpose === "compaction" &&
    attempt.receipt.admission.ordinal === node.node.ordinal
  )) {
    return false;
  }
  if (expectedPhase === null || attempt.status !== "found") return true;
  const admission = attempt.receipt.admission;
  const authorityProof = admission.authorityProof;
  const identity = {
    operationId: admission.operationId,
    graphId: admission.graphId,
    nodeId: admission.nodeId,
    scopeKeyDigest: authorityProof.scopeKeyDigest,
    snapshotId: admission.snapshotId,
    requestDigest: admission.requestDigest,
    profileDigest: admission.profileDigest,
    expectedAuthorizationRevision: admission.authorizationRevision,
  };
  return (
    admission.snapshotId === source.sourceSnapshotId &&
    admission.graphId === registration.graphId &&
    admission.authorizationRevision === registration.authorization.revision &&
    authorityProof.authorityDigest ===
      privateRuntimeCompactionAuthorityDigest({
        fixtureNamespace,
        principalId: source.turn.actorId,
        workerId,
        source,
        phase: expectedPhase,
        identity,
        executionFence: authorityProof.executionFence,
        leaseExpiresAt: authorityProof.leaseExpiresAt,
        viewDigest: source.readStamp.viewDigest,
      })
  );
}

async function validateCompletedToolPredecessorUsing(
  transaction: ConversationRuntimeTransaction,
  fixtureNamespace: string,
  operationId: string,
  registration: FoundRegistration,
  nodeId: string,
  childOrdinal: number,
): Promise<"valid" | "denied" | "unavailable"> {
  const predecessorNode = await loadConversationRuntimeNodeUsing(
    transaction,
    fixtureNamespace,
    registration,
    nodeId,
  );
  if (predecessorNode.status !== "found") {
    return predecessorNode.status === "not_found" ? "denied" : "unavailable";
  }
  const node = predecessorNode.node;
  if (
    node.ordinal + 1 !== childOrdinal ||
    (node.purpose !== "reply" && node.purpose !== "tool_continuation") ||
    node.binding.requestKind !== "conversation"
  ) {
    return "denied";
  }

  const predecessorAttempt = await readConversationRuntimeAttemptUsing(
    transaction,
    { fixtureNamespace, operationId, nodeId },
  );
  if (predecessorAttempt.status !== "found") {
    return predecessorAttempt.status === "unavailable"
      ? "unavailable"
      : "denied";
  }
  const admission = predecessorAttempt.receipt.admission;
  const terminal = predecessorAttempt.receipt.firstTerminal;
  if (
    admission.operationId !== operationId ||
    admission.graphId !== registration.graphId ||
    admission.nodeId !== node.nodeId ||
    admission.ordinal !== node.ordinal ||
    admission.purpose !== node.purpose ||
    admission.snapshotId !== node.snapshotId ||
    admission.profileDigest !== node.profile.digest ||
    admission.requestDigest !== node.binding.requestDigest ||
    terminal === null ||
    terminal.sequence !== 1 ||
    terminal.kind !== "result" ||
    terminal.payload.source !== "provider" ||
    terminal.payload.operationId !== operationId ||
    terminal.payload.graphId !== registration.graphId ||
    terminal.payload.nodeId !== node.nodeId ||
    terminal.payload.attemptId !== admission.attemptId ||
    terminal.payload.outcomeKind !== "tool_continuation" ||
    predecessorAttempt.nativeState.providerOutcome !== "runtime_known" ||
    predecessorAttempt.nativeState.validationOutcome !== "validated" ||
    predecessorAttempt.nativeState.publicationOutcome !== "withheld" ||
    predecessorAttempt.receipt.publicationBinding !== null
  ) {
    return "denied";
  }
  return "valid";
}

export async function authorizePrivateRuntimeCompactionDispatchUsing(
  transaction: ConversationRuntimeTransaction,
  untrustedInput: unknown,
  untrustedIdentity: unknown,
): Promise<ConversationRuntimeAuthorizeWithinResult> {
  const captured = captureCompactionDispatch(untrustedInput, untrustedIdentity);
  if (captured === null) return { status: "denied" };
  const { input, identity } = captured;
  const { source, phase } = input;
  const turn = source.turn;
  const phaseIndex = source.plannedPhases.indexOf(phase);
  let firstPhaseNeedsAdoption = false;

  try {
    const registrationLookup = await loadRegistrationUsing(
      transaction,
      input.fixtureNamespace,
      turn.operationId,
    );
    if (registrationLookup.status !== "found") {
      return registrationLookup.status === "not_found" ||
        registrationLookup.status === "foreign_lane"
        ? { status: "denied" }
        : { status: "unavailable" };
    }
    const registration = registrationLookup.receipt;
    const nodeLookup = await loadConversationRuntimeNodeUsing(
      transaction,
      input.fixtureNamespace,
      registration,
      identity.nodeId,
    );
    if (nodeLookup.status !== "found") {
      return nodeLookup.status === "not_found"
        ? { status: "denied" }
        : { status: "unavailable" };
    }
    const node = nodeLookup.node;
    if (
      registration.operationId !== identity.operationId ||
      registration.graphId !== identity.graphId ||
      registration.scopeKeyDigest !== identity.scopeKeyDigest ||
      registration.runtimeRevision !== turn.runtimeRevision ||
      registration.authorization.revision !==
        identity.expectedAuthorizationRevision ||
      registration.runPolicy.maxProviderAttempts < node.ordinal ||
      !registration.runPolicy.approvedProfileDigests.includes(
        node.profile.digest,
      ) ||
      node.snapshotId !== source.sourceSnapshotId ||
      node.binding.requestDigest !== identity.requestDigest ||
      node.profile.digest !== identity.profileDigest ||
      node.binding.profileDigest !== identity.profileDigest ||
      node.binding.requestKind !== "summary" ||
      node.purpose !== "compaction"
    ) {
      return { status: "denied" };
    }

    const [tail] = await transaction
      .select({ nodeId: providerRuntimeNodeBindings.nodeId })
      .from(providerRuntimeNodeBindings)
      .where(
        and(
          eq(
            providerRuntimeNodeBindings.fixtureNamespace,
            input.fixtureNamespace,
          ),
          eq(providerRuntimeNodeBindings.graphId, registration.graphId),
        ),
      )
      .orderBy(desc(providerRuntimeNodeBindings.ordinal))
      .limit(1);
    if (tail?.nodeId !== node.nodeId) return { status: "denied" };

    if (phaseIndex === 0) {
      if (node.ordinal === 1) {
        if (
          node.nodeId !== registration.firstNode.nodeId ||
          node.predecessorNodeId !== null ||
          node.allowedPredecessorOutcome !== null
        ) {
          return { status: "denied" };
        }
      } else if (node.allowedPredecessorOutcome === "ecr_summary") {
        if (
          node.predecessorNodeId === null ||
          source.previousCheckpoint === null ||
          !(await validateSummaryPredecessorUsing(
            transaction,
            input.fixtureNamespace,
            turn.operationId,
            registration,
            node.predecessorNodeId,
            source,
            input.workerId,
            null,
          ))
        ) {
          return { status: "denied" };
        }
        firstPhaseNeedsAdoption = true;
      } else if (
        node.allowedPredecessorOutcome === "ecr_tool_continuation" &&
        node.predecessorNodeId !== null
      ) {
        const predecessor = await validateCompletedToolPredecessorUsing(
          transaction,
          input.fixtureNamespace,
          turn.operationId,
          registration,
          node.predecessorNodeId,
          node.ordinal,
        );
        if (predecessor !== "valid") {
          return predecessor === "unavailable"
            ? { status: "unavailable" }
            : { status: "denied" };
        }
      } else {
        return { status: "denied" };
      }
    } else {
      if (
        node.predecessorNodeId === null ||
        node.allowedPredecessorOutcome !== "ecr_summary" ||
        !(await validateSummaryPredecessorUsing(
          transaction,
          input.fixtureNamespace,
          turn.operationId,
          registration,
          node.predecessorNodeId,
          source,
          input.workerId,
          source.plannedPhases[phaseIndex - 1] ?? null,
        ))
      ) {
        return { status: "denied" };
      }
      const predecessor = await loadConversationRuntimeNodeUsing(
        transaction,
        input.fixtureNamespace,
        registration,
        node.predecessorNodeId,
      );
      if (
        predecessor.status !== "found" ||
        predecessor.node.ordinal + 1 !== node.ordinal
      ) {
        return { status: "denied" };
      }
    }

    const loaded = await loadPrivateSourceViewUsing(transaction, {
      fixtureNamespace: input.fixtureNamespace,
      principalId: input.principalId,
      turn,
      supportedPublicationRuntimeRevisions:
        input.supportedPublicationRuntimeRevisions,
      revokedAsChanged: false,
    });
    if (loaded.status === "denied" || loaded.status === "changed") {
      return { status: "denied" };
    }
    if (loaded.status !== "available") {
      return loaded.reason === "authority_changed"
        ? { status: "denied" }
        : { status: "unavailable" };
    }
    const assessment = assessCanonicalSourceView(
      { principalId: input.principalId, turn },
      loaded.view,
    );
    if (assessment.status === "denied") return { status: "denied" };
    if (assessment.status !== "ready") {
      return assessment.reason === "authority_changed"
        ? { status: "denied" }
        : { status: "unavailable" };
    }
    if (
      assessment.viewDigest !== source.readStamp.viewDigest ||
      assessment.viewDigest !== source.scope.scopeDigest ||
      !isDeepStrictEqual(assessment.eligibleRefs, source.scope.dependencyRefs)
    ) {
      return { status: "denied" };
    }
    const prefix = provePrivateRuntimeCheckpointPrefix(
      loaded.mappingInput,
      source.proposal.throughSeq,
    );
    if (prefix.status !== "proven") {
      return prefix.status === "denied" ||
        prefix.reason === "authority_changed" ||
        prefix.reason === "execution_unavailable"
        ? { status: "denied" }
        : { status: "unavailable" };
    }
    if (
      prefix.throughSeq !== source.proposal.throughSeq ||
      prefix.prefixDigest !== source.proposal.prefixDigest ||
      !isDeepStrictEqual(prefix.sourceRefs, source.proposal.sourceRefs)
    ) {
      return { status: "denied" };
    }

    let checkpoint = await readPrivateRuntimeCheckpointForCompactionUsing(
      transaction,
      {
        fixtureNamespace: input.fixtureNamespace,
        principalId: input.principalId,
        turn,
        includeSummary: false,
      },
    );
    if (checkpoint.status === "unavailable") return { status: "unavailable" };
    if (checkpoint.status === "missing") {
      if (
        source.previousCheckpoint !== null ||
        source.proposal.expectedRevision !== null
      ) {
        return { status: "denied" };
      }
    } else {
      if (source.proposal.expectedRevision !== checkpoint.checkpoint.revision) {
        return { status: "denied" };
      }
      const storedPrefix = provePrivateRuntimeCheckpointPrefix(
        loaded.mappingInput,
        checkpoint.checkpoint.throughSeq,
      );
      const storedPrefixValid =
        storedPrefix.status === "proven" &&
        storedPrefix.prefixDigest === checkpoint.checkpoint.prefixDigest &&
        isDeepStrictEqual(
          storedPrefix.sourceRefs,
          checkpoint.checkpoint.sourceRefs,
        );
      if (source.previousCheckpoint === null) {
        if (
          BigInt(checkpoint.checkpoint.throughSeq) >=
            BigInt(turn.trigger.source.seq) ||
          (checkpoint.checkpoint.generationProof !== null && storedPrefixValid)
        ) {
          return { status: "denied" };
        }
      } else if (
        !storedPrefixValid ||
        checkpoint.checkpoint.generationProof === null ||
        checkpoint.checkpoint.id !== source.previousCheckpoint.id ||
        checkpoint.checkpoint.revision !== source.previousCheckpoint.revision ||
        checkpoint.checkpoint.generationProof.summaryDigest !==
          source.previousCheckpoint.summaryDigest ||
        BigInt(checkpoint.checkpoint.throughSeq) >
          BigInt(source.proposal.throughSeq)
      ) {
        return { status: "denied" };
      }
    }
    if (source.previousCheckpoint !== null) {
      const checkpointWithSummary =
        await readPrivateRuntimeCheckpointForCompactionUsing(transaction, {
          fixtureNamespace: input.fixtureNamespace,
          principalId: input.principalId,
          turn,
          includeSummary: true,
        });
      if (checkpointWithSummary.status === "unavailable") {
        return { status: "unavailable" };
      }
      if (
        checkpointWithSummary.status !== "found" ||
        checkpoint.status !== "found" ||
        checkpointWithSummary.checkpoint.id !== checkpoint.checkpoint.id ||
        checkpointWithSummary.checkpoint.revision !==
          checkpoint.checkpoint.revision ||
        checkpointWithSummary.checkpoint.generationProof?.summaryDigest !==
          source.previousCheckpoint.summaryDigest ||
        checkpointWithSummary.checkpoint.summary === null ||
        contentFreeCanonicalDigest(
          "emorapy.ecr_checkpoint_summary.v1",
          checkpointWithSummary.checkpoint.summary,
        ) !== source.previousCheckpoint.summaryDigest
      ) {
        return { status: "denied" };
      }
      checkpoint = checkpointWithSummary;
    }
    if (firstPhaseNeedsAdoption) {
      if (
        checkpoint.status !== "found" ||
        source.previousCheckpoint === null ||
        checkpoint.checkpoint.generationProof === null ||
        checkpoint.checkpoint.generationProof.operationId !==
          turn.operationId ||
        checkpoint.checkpoint.generationProof.sourceSnapshotId ===
          source.sourceSnapshotId ||
        checkpoint.checkpoint.generationProof.phases.at(-1)?.nodeId !==
          node.predecessorNodeId
      ) {
        return { status: "denied" };
      }
    }

    const [operation] = await transaction
      .select()
      .from(privateRuntimeOperations)
      .where(
        and(
          eq(privateRuntimeOperations.fixtureNamespace, input.fixtureNamespace),
          eq(privateRuntimeOperations.ownerUserId, input.principalId),
          eq(privateRuntimeOperations.threadId, turn.threadId),
          eq(privateRuntimeOperations.operationId, turn.operationId),
        ),
      )
      .for("update")
      .limit(1);
    const firstNode = node.ordinal === 1;
    if (
      !operation ||
      (firstNode && operation.state !== "preparing") ||
      (!firstNode && operation.state !== "effect_pending") ||
      operation.workerId !== input.workerId ||
      operation.fence === null ||
      operation.fence.toString() !== turn.authority.fence ||
      operation.epoch.toString() !== turn.epoch ||
      operation.sourceMessageId !== turn.trigger.source.sourceId ||
      operation.triggerSeq.toString() !== turn.trigger.source.seq ||
      operation.readThroughSeq.toString() !== turn.readThroughSeq ||
      operation.membershipRevision.toString() !==
        turn.authority.membershipRevision ||
      operation.eligibilityRevision.toString() !==
        turn.authority.eligibilityRevision ||
      operation.runtimeRevision !== turn.runtimeRevision ||
      operation.policyRevision !== turn.policyRevision ||
      operation.leaseExpiresAt === null
    ) {
      return { status: "denied" };
    }
    const [operationLease] = await transaction
      .select({
        current: sql<boolean>`${privateRuntimeOperations.leaseExpiresAt} > clock_timestamp()`,
      })
      .from(privateRuntimeOperations)
      .where(
        and(
          eq(privateRuntimeOperations.fixtureNamespace, input.fixtureNamespace),
          eq(privateRuntimeOperations.ownerUserId, input.principalId),
          eq(privateRuntimeOperations.threadId, turn.threadId),
          eq(privateRuntimeOperations.operationId, turn.operationId),
          eq(privateRuntimeOperations.workerId, input.workerId),
          eq(privateRuntimeOperations.fence, operation.fence),
        ),
      )
      .limit(1);
    if (!operationLease?.current) return { status: "denied" };

    const preferenceBinding = await bindFreshPersonalPreferencesUsing(
      transaction,
      {
        fixtureNamespace: input.fixtureNamespace,
        principalId: input.principalId,
        threadId: turn.threadId,
        operationId: turn.operationId,
        continuityEpoch: turn.epoch,
        runtimeRevision: turn.runtimeRevision,
        startedAt: operation.claimedRunStartedAt,
        capture: firstNode,
        scope: source.scope,
      },
    );
    if (preferenceBinding !== "allowed") {
      return preferenceBinding === "denied"
        ? { status: "denied" }
        : { status: "unavailable" };
    }

    const memoryBinding = await bindFreshPersonalMemoryUsing(transaction, {
      fixtureNamespace: input.fixtureNamespace,
      principalId: input.principalId,
      threadId: turn.threadId,
      operationId: turn.operationId,
      continuityEpoch: turn.epoch,
      runtimeRevision: turn.runtimeRevision,
      startedAt: operation.claimedRunStartedAt,
      capture: firstNode,
      scope: source.scope,
    });
    if (memoryBinding !== "allowed") {
      return memoryBinding === "denied"
        ? { status: "denied" }
        : { status: "unavailable" };
    }

    let executionFence = operation.fence.toString();
    let leaseExpiresAt = operation.leaseExpiresAt.toISOString();
    if (firstNode) {
      const [updated] = await transaction
        .update(privateRuntimeOperations)
        .set({ state: "effect_pending", updatedAt: sql`clock_timestamp()` })
        .where(
          and(
            eq(
              privateRuntimeOperations.fixtureNamespace,
              input.fixtureNamespace,
            ),
            eq(privateRuntimeOperations.ownerUserId, input.principalId),
            eq(privateRuntimeOperations.threadId, turn.threadId),
            eq(privateRuntimeOperations.operationId, turn.operationId),
            eq(privateRuntimeOperations.state, "preparing"),
            eq(privateRuntimeOperations.workerId, input.workerId),
            eq(privateRuntimeOperations.fence, operation.fence),
            sql`${privateRuntimeOperations.leaseExpiresAt} > clock_timestamp()`,
          ),
        )
        .returning({
          fence: privateRuntimeOperations.fence,
          leaseExpiresAt: privateRuntimeOperations.leaseExpiresAt,
        });
      if (
        updated?.fence === null ||
        updated?.fence === undefined ||
        !(updated.leaseExpiresAt instanceof Date)
      ) {
        return { status: "denied" };
      }
      executionFence = updated.fence.toString();
      leaseExpiresAt = updated.leaseExpiresAt.toISOString();
    }

    const proof = conversationRuntimeAuthorityProofSchema.safeParse({
      operationId: turn.operationId,
      scopeKeyDigest: identity.scopeKeyDigest,
      snapshotId: source.sourceSnapshotId,
      requestDigest: identity.requestDigest,
      executionFence,
      authorityDigest: privateRuntimeCompactionAuthorityDigest({
        fixtureNamespace: input.fixtureNamespace,
        principalId: input.principalId,
        workerId: input.workerId,
        source,
        phase,
        identity,
        executionFence,
        leaseExpiresAt,
        viewDigest: assessment.viewDigest,
      }),
      leaseExpiresAt,
    });
    if (!proof.success) return { status: "unavailable" };
    const inputManifestHash = privateRuntimeCompactionInputManifestDigest({
      source,
      phase,
    });
    if (
      inputManifestHash === null ||
      !(await persistPendingRunInputManifestUsing(transaction, {
        fixtureNamespace: input.fixtureNamespace,
        principalId: input.principalId,
        threadId: turn.threadId,
        operationId: turn.operationId,
        sourceMessageId: turn.trigger.source.sourceId,
        startedAt: operation.claimedRunStartedAt,
        manifestDigest: inputManifestHash,
      }))
    ) {
      return { status: "unavailable" };
    }
    return { status: "authorized", proof: proof.data };
  } catch {
    return { status: "unavailable" };
  }
}
