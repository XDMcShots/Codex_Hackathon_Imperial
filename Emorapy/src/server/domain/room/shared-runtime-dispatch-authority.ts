import { isDeepStrictEqual } from "node:util";

import { and, desc, eq, sql } from "drizzle-orm";
import { z } from "zod";

import { assessCanonicalSourceView } from "@/server/ai/conversation-runtime/canonical-source-reader";
import {
  contextSnapshotSchema,
  scopeProjectionSchema,
  type ContextSnapshot,
  type SharedCaseMemoryProjection,
} from "@/server/ai/conversation-runtime/contracts/context";
import {
  conversationRuntimeCompactionPhaseSchema,
  conversationRuntimeCompactionSourceSchema,
  type ConversationRuntimeCompactionPhaseProof,
  type ConversationRuntimeCompactionPhase,
  type ConversationRuntimeCompactionSource,
} from "@/server/ai/conversation-runtime/contracts/compaction";
import {
  type ConversationRuntimeAuthorityProof,
  type ConversationRuntimeAuthorizeIdentity,
} from "@/server/ai/conversation-runtime/contracts/attempt-admission";
import type { ConversationRuntimeTransaction } from "@/server/runtime/conversation-runtime-authority-port";
import {
  checkSharedRuntimeRelationshipSupportUsing,
  type SharedRuntimeRelationshipSupportDigestReader,
} from "@/server/domain/room/shared-runtime-relationship-support-authority";
import { contentFreeCanonicalDigest } from "@/server/ai/provider-control/provider-execution-profile";
import {
  buildConversationInputCountProjection,
  providerRequestPreviewSchema,
} from "@/server/ai/conversation-runtime/conversation-request-preflight";
import { sharedCaseBriefRuntimeContextMatchesSnapshot } from "@/server/ai/conversation-runtime/openai-wire";
import type { EmorapyDatabase } from "@/server/data/database";
import type { SourceRef } from "@/server/ai/conversation-runtime/contracts/turn";
import { providerRuntimeNodeBindings } from "@/server/data/schema/provider-runtime";
import { sharedRuntimeOperations } from "@/server/data/schema/shared-runtime";
import {
  readCurrentCaseApprovedSharedMemoryPerspectivesForRoomUsing,
  readStoredSharedCaseMemoryAuthorityUsing,
} from "@/server/domain/memory/shared-memory-compiler";
import { loadSharedRuntimeSourceViewUsing } from "@/server/domain/room/shared-runtime-source-read-port";
import type { SharedRuntimeAuthoritySnapshot } from "@/server/domain/room/shared-runtime-authority-read-model";
import { sharedRuntimeProviderScopeKeyDigest } from "@/server/domain/room/shared-runtime-provider-scope";
import {
  sharedRuntimeCompactionAuthorityDigest,
  sharedRuntimeCheckpointSummaryDigest,
  type SharedRuntimeCheckpointGenerationProof,
} from "@/server/domain/room/shared-runtime-compaction-contract";
import { readSharedRuntimeCheckpointForCompactionUsing } from "@/server/domain/room/shared-runtime-checkpoint-store";
import {
  sharedRuntimeRequiresCaseBrief,
  sharedRuntimeRequiresCaseMemory,
} from "@/server/domain/room/shared-runtime-revisions";
import { sharedRuntimeCaseBriefContentDigest } from "@/server/domain/room/shared-runtime-case-brief-context";
import type { SharedRuntimeCaseBriefContextReader } from "@/server/domain/room/shared-runtime-case-brief-context";
import {
  sharedRuntimeCompactionReadStampSchema,
  sharedRuntimeCompactionTurnSchema,
} from "@/server/domain/room/shared-runtime-compaction-contract";
import type { ConversationRuntimeAuthorityPortResult } from "@/server/runtime/conversation-runtime-authority-port";
import {
  loadConversationRuntimeNodeUsing,
  loadRegistrationUsing,
  type ConversationRuntimeRegistrationReceipt,
} from "@/server/runtime/conversation-runtime-operation-service";
import type { ConversationRuntimeNodeRegistrationReceipt } from "@/server/ai/conversation-runtime/contracts/node-registration";
import { readConversationRuntimeAttemptUsing } from "@/server/runtime/conversation-runtime-attempt-service";
import { proveSharedRuntimeCheckpointPrefix } from "@/server/domain/room/shared-runtime-source-mapping";

const uuidSchema = z.uuid();
const digestSchema = z.string().regex(/^[a-f0-9]{64}$/);
const identifierSchema = z
  .string()
  .min(1)
  .refine((value) => value.trim().length > 0);
const positiveSafeIntegerSchema = z
  .number()
  .int()
  .positive()
  .refine(Number.isSafeInteger);
const sharedRuntimeDispatchAuthorityInputSchema = z
  .object({
    fixtureNamespace: identifierSchema,
    principalId: uuidSchema,
    workerId: identifierSchema,
    turn: sharedRuntimeCompactionTurnSchema,
    scope: scopeProjectionSchema,
    snapshot: contextSnapshotSchema,
    readStamp: sharedRuntimeCompactionReadStampSchema,
    preview: providerRequestPreviewSchema.optional(),
  })
  .strict();

const sharedRuntimeCompactionDispatchInputSchema = z
  .object({
    fixtureNamespace: identifierSchema,
    principalId: uuidSchema,
    workerId: identifierSchema,
    source: conversationRuntimeCompactionSourceSchema,
    phase: conversationRuntimeCompactionPhaseSchema,
  })
  .strict();

const authorizeIdentitySchema = z
  .object({
    operationId: uuidSchema,
    graphId: uuidSchema,
    nodeId: uuidSchema,
    scopeKeyDigest: digestSchema,
    snapshotId: identifierSchema,
    requestDigest: digestSchema,
    profileDigest: digestSchema,
    expectedAuthorizationRevision: positiveSafeIntegerSchema,
  })
  .strict();

type SharedRuntimeDispatchAuthorityInput = z.infer<
  typeof sharedRuntimeDispatchAuthorityInputSchema
>;
type CapturedDispatchAuthority = Readonly<{
  input: SharedRuntimeDispatchAuthorityInput;
  identity: ConversationRuntimeAuthorizeIdentity;
}>;
type SharedRuntimeCompactionDispatchInput = z.infer<
  typeof sharedRuntimeCompactionDispatchInputSchema
>;
type CapturedCompactionDispatchAuthority = Readonly<{
  input: SharedRuntimeCompactionDispatchInput;
  identity: ConversationRuntimeAuthorizeIdentity;
}>;
type EffectPendingOperationRow = Readonly<{
  fence: string;
  worker_id: string;
  lease_expires_at: string;
}>;
type SharedRuntimeOperation = typeof sharedRuntimeOperations.$inferSelect;
type LoadedSharedRuntimeSource = Extract<
  Awaited<ReturnType<typeof loadSharedRuntimeSourceViewUsing>>,
  { status: "available" }
>;
type SharedCaseMemoryDependency = Readonly<
  Pick<
    SharedCaseMemoryProjection,
    "itemId" | "itemVersion" | "approvalReceiptId" | "contentHash"
  >
>;
type SharedCaseMemoryAuthorization =
  | Readonly<{
      status: "authorized";
      dependencies: readonly SharedCaseMemoryDependency[] | null;
    }>
  | Readonly<{ status: "denied" | "unavailable" }>;
type SharedCaseBriefAuthorityBinding = Readonly<{
  revision: string;
  contentDigest: string;
}>;
type Transaction = Parameters<Parameters<EmorapyDatabase["transaction"]>[0]>[0];
type FoundRuntimeNode = Extract<
  Awaited<ReturnType<typeof loadConversationRuntimeNodeUsing>>,
  { status: "found" }
>["node"];

export type SharedRuntimePublicationAuthorizationResult =
  | Readonly<{
      status: "authorized";
      proof: ConversationRuntimeAuthorityProof;
      caseId: string;
      relationshipId: string;
      operation: SharedRuntimeAuthoritySnapshot["operation"];
      eligibleRefs: readonly SourceRef[];
    }>
  | Readonly<{
      status: "denied" | "authority_changed" | "unavailable";
    }>;

function deepFreeze<T>(value: T, seen = new WeakSet<object>()): T {
  if (typeof value !== "object" || value === null || seen.has(value)) {
    return value;
  }
  seen.add(value);
  for (const nested of Object.values(value)) deepFreeze(nested, seen);
  return Object.freeze(value);
}

function captureDispatchAuthority(
  untrustedInput: unknown,
  untrustedIdentity: unknown,
): CapturedDispatchAuthority | null {
  try {
    const clonedInput = structuredClone(untrustedInput);
    const clonedIdentity = structuredClone(untrustedIdentity);
    const parsedInput =
      sharedRuntimeDispatchAuthorityInputSchema.safeParse(clonedInput);
    const parsedIdentity = authorizeIdentitySchema.safeParse(clonedIdentity);
    if (!parsedInput.success || !parsedIdentity.success) return null;
    return deepFreeze({
      input: parsedInput.data,
      identity: parsedIdentity.data,
    });
  } catch {
    return null;
  }
}

function captureCompactionDispatchAuthority(
  untrustedInput: unknown,
  untrustedIdentity: unknown,
): CapturedCompactionDispatchAuthority | null {
  try {
    const clonedInput = structuredClone(untrustedInput);
    const clonedIdentity = structuredClone(untrustedIdentity);
    const parsedInput =
      sharedRuntimeCompactionDispatchInputSchema.safeParse(clonedInput);
    const parsedIdentity = authorizeIdentitySchema.safeParse(clonedIdentity);
    if (!parsedInput.success || !parsedIdentity.success) return null;
    const { input, identity } = {
      input: parsedInput.data,
      identity: parsedIdentity.data,
    };
    const { source, phase, principalId, fixtureNamespace } = input;
    const { turn, scope, readStamp } = source;
    const participants = [...turn.participants].sort();
    const phaseIndex = source.plannedPhases.indexOf(phase);
    if (
      phaseIndex < 0 ||
      turn.mode !== "shared" ||
      principalId !== turn.actorId ||
      participants.length !== 2 ||
      new Set(participants).size !== participants.length ||
      !participants.includes(principalId) ||
      turn.trigger.kind !== "shared_direct_mention" ||
      turn.trigger.source.author.kind !== "human" ||
      turn.trigger.source.author.actorId !== principalId ||
      identity.operationId !== turn.operationId ||
      identity.snapshotId !== source.sourceSnapshotId ||
      identity.scopeKeyDigest !==
        sharedRuntimeProviderScopeKeyDigest({
          fixtureNamespace,
          roomId: turn.threadId,
          epoch: turn.epoch,
        }) ||
      scope.result !== "allowed" ||
      scope.reason !== undefined ||
      scope.purpose !== "conversation" ||
      scope.threadId !== turn.threadId ||
      scope.epoch !== turn.epoch ||
      scope.relationshipId === null ||
      !isDeepStrictEqual([...scope.audience].sort(), participants) ||
      scope.authorityRevisions.membership !==
        turn.authority.membershipRevision ||
      scope.authorityRevisions.eligibility !==
        turn.authority.eligibilityRevision ||
      scope.authorityRevisions.profilePolicies.length !== 0 ||
      scope.profileProjections.length !== 0 ||
      (scope.memoryProjections !== undefined &&
        scope.memoryProjections.length !== 0) ||
      scope.dependencyRefs.length === 0 ||
      scope.scopeDigest !== readStamp.viewDigest ||
      readStamp.readThroughSeq !== turn.readThroughSeq
    ) {
      return null;
    }
    return deepFreeze({ input, identity });
  } catch {
    return null;
  }
}

function authorityDigest(
  input: SharedRuntimeDispatchAuthorityInput,
  identity: ConversationRuntimeAuthorizeIdentity,
  caseId: string,
  relationshipId: string,
  executionFence: string,
  leaseExpiresAt: string,
  sharedCaseMemoryDependencies?: readonly SharedCaseMemoryDependency[],
): string {
  const authority = {
    fixtureNamespace: input.fixtureNamespace,
    caseId,
    relationshipId,
    roomId: input.turn.threadId,
    principalId: input.principalId,
    workerId: input.workerId,
    turn: input.turn,
    scope: {
      scopeId: input.scope.scopeId,
      scopeDigest: input.scope.scopeDigest,
      dependencyRefs: input.scope.dependencyRefs,
    },
    snapshot: {
      snapshotId: input.snapshot.snapshotId,
      operationId: input.snapshot.operationId,
      threadId: input.snapshot.threadId,
      epoch: input.snapshot.epoch,
      scopeDigest: input.snapshot.scopeDigest,
      readThroughSeq: input.snapshot.readThroughSeq,
      manifestDigest: input.snapshot.manifestDigest,
      dependencies: input.snapshot.dependencies,
    },
    identity,
    executionFence,
    leaseExpiresAt,
  };
  const extensions = {
    ...(input.scope.relationshipSupportPolicyDigest === undefined
      ? {}
      : {
          relationshipSupportPolicyDigest:
            input.scope.relationshipSupportPolicyDigest,
        }),
    ...(input.scope.relationshipSupportPolicy === undefined
      ? {}
      : { relationshipSupportPolicy: input.scope.relationshipSupportPolicy }),
    ...(sharedCaseMemoryDependencies === undefined
      ? {}
      : { sharedCaseMemoryDependencies }),
    ...(sharedRuntimeRequiresCaseBrief(input.turn.runtimeRevision)
      ? {
          caseBrief: sharedCaseBriefAuthorityBinding(input.snapshot),
        }
      : {}),
  };
  return contentFreeCanonicalDigest(
    "emorapy.ecr_shared_dispatch_authority.v1",
    Object.keys(extensions).length === 0
      ? authority
      : { ...authority, ...extensions },
  );
}

function sharedCaseBriefAuthorityBinding(
  snapshot: ContextSnapshot,
): SharedCaseBriefAuthorityBinding | null {
  const brief = snapshot.blocks.caseBrief;
  return brief === null
    ? null
    : {
        revision: brief.revision,
        contentDigest: sharedRuntimeCaseBriefContentDigest(brief),
      };
}

function sharedConversationPreviewMatches(
  input: SharedRuntimeDispatchAuthorityInput,
  identity: ConversationRuntimeAuthorizeIdentity,
): boolean {
  if (input.preview === undefined) return false;
  try {
    const projection = buildConversationInputCountProjection(input.preview);
    if (projection.requestDigest !== identity.requestDigest) return false;
    const firstInput = Array.isArray(projection.request.input)
      ? projection.request.input[0]
      : null;
    if (
      !firstInput ||
      typeof firstInput !== "object" ||
      !("type" in firstInput) ||
      firstInput.type !== "message" ||
      firstInput.role !== "user" ||
      typeof firstInput.content !== "string"
    ) {
      return false;
    }
    const envelope = JSON.parse(firstInput.content) as unknown;
    return sharedCaseBriefRuntimeContextMatchesSnapshot({
      turn: input.turn,
      scope: input.scope,
      snapshot: input.snapshot,
      envelope,
    });
  } catch {
    return false;
  }
}

function summaryContinuationAuthorityDigest(
  input: SharedRuntimeDispatchAuthorityInput,
  identity: ConversationRuntimeAuthorizeIdentity,
  caseId: string,
  relationshipId: string,
  executionFence: string,
  leaseExpiresAt: string,
  checkpoint: NonNullable<ContextSnapshot["checkpoint"]>,
  generationProof: SharedRuntimeCheckpointGenerationProof,
  sharedCaseMemoryDependencies?: readonly SharedCaseMemoryDependency[],
): string {
  return contentFreeCanonicalDigest(
    "emorapy.ecr_shared_summary_continuation_authority.v1",
    {
      dispatchAuthorityDigest: authorityDigest(
        input,
        identity,
        caseId,
        relationshipId,
        executionFence,
        leaseExpiresAt,
        sharedCaseMemoryDependencies,
      ),
      checkpoint: {
        id: checkpoint.id,
        revision: checkpoint.revision,
        throughSeq: checkpoint.throughSeq,
        sourceRefs: checkpoint.sourceRefs,
        summaryDigest: sharedRuntimeCheckpointSummaryDigest(checkpoint.summary),
        generationProof,
      },
    },
  );
}

function registrationMatchesFirstConversation(
  input: SharedRuntimeDispatchAuthorityInput,
  identity: ConversationRuntimeAuthorizeIdentity,
  registration: ConversationRuntimeRegistrationReceipt,
  node: ConversationRuntimeNodeRegistrationReceipt,
): boolean {
  const firstNode = registration.firstNode;
  const registeredNode = node;
  return (
    registration.operationId === identity.operationId &&
    registration.operationId === input.turn.operationId &&
    registration.graphId === identity.graphId &&
    registration.scopeKeyDigest === identity.scopeKeyDigest &&
    registration.scopeKeyDigest ===
      sharedRuntimeProviderScopeKeyDigest({
        fixtureNamespace: input.fixtureNamespace,
        roomId: input.turn.threadId,
        epoch: input.turn.epoch,
      }) &&
    registration.runtimeRevision === input.turn.runtimeRevision &&
    registration.authorization.state === "authorized" &&
    registration.authorization.revision ===
      identity.expectedAuthorizationRevision &&
    firstNode.nodeId === identity.nodeId &&
    firstNode.snapshotId === identity.snapshotId &&
    registeredNode.nodeId === firstNode.nodeId &&
    registeredNode.ordinal === 1 &&
    registeredNode.purpose === "reply" &&
    registeredNode.binding.requestKind === "conversation" &&
    registeredNode.snapshotId === identity.snapshotId &&
    registeredNode.predecessorNodeId === null &&
    registeredNode.allowedPredecessorOutcome === null &&
    registeredNode.binding.requestDigest === identity.requestDigest &&
    registeredNode.binding.profileDigest === identity.profileDigest &&
    registeredNode.profile.digest === identity.profileDigest &&
    registration.runPolicy.approvedProfileDigests.includes(
      registeredNode.profile.digest,
    ) &&
    registeredNode.ordinal <= registration.runPolicy.maxProviderAttempts
  );
}

function registrationMatchesSummaryContinuation(
  input: SharedRuntimeDispatchAuthorityInput,
  identity: ConversationRuntimeAuthorizeIdentity,
  registration: ConversationRuntimeRegistrationReceipt,
  node: ConversationRuntimeNodeRegistrationReceipt,
): boolean {
  return (
    registration.operationId === identity.operationId &&
    registration.operationId === input.turn.operationId &&
    registration.graphId === identity.graphId &&
    registration.scopeKeyDigest === identity.scopeKeyDigest &&
    registration.scopeKeyDigest ===
      sharedRuntimeProviderScopeKeyDigest({
        fixtureNamespace: input.fixtureNamespace,
        roomId: input.turn.threadId,
        epoch: input.turn.epoch,
      }) &&
    registration.runtimeRevision === input.turn.runtimeRevision &&
    registration.authorization.state === "authorized" &&
    registration.authorization.revision ===
      identity.expectedAuthorizationRevision &&
    node.nodeId === identity.nodeId &&
    node.ordinal > 1 &&
    (node.purpose === "reply" || node.purpose === "tool_continuation") &&
    node.binding.requestKind === "conversation" &&
    node.snapshotId === identity.snapshotId &&
    node.predecessorNodeId !== null &&
    node.allowedPredecessorOutcome === "ecr_summary" &&
    node.binding.requestDigest === identity.requestDigest &&
    node.binding.profileDigest === identity.profileDigest &&
    node.profile.digest === identity.profileDigest &&
    registration.runPolicy.approvedProfileDigests.includes(
      node.profile.digest,
    ) &&
    node.ordinal <= registration.runPolicy.maxProviderAttempts
  );
}

function registrationMatchesToolContinuation(
  input: SharedRuntimeDispatchAuthorityInput,
  identity: ConversationRuntimeAuthorizeIdentity,
  registration: ConversationRuntimeRegistrationReceipt,
  node: ConversationRuntimeNodeRegistrationReceipt,
): boolean {
  return (
    registration.operationId === identity.operationId &&
    registration.operationId === input.turn.operationId &&
    registration.graphId === identity.graphId &&
    registration.scopeKeyDigest === identity.scopeKeyDigest &&
    registration.scopeKeyDigest ===
      sharedRuntimeProviderScopeKeyDigest({
        fixtureNamespace: input.fixtureNamespace,
        roomId: input.turn.threadId,
        epoch: input.turn.epoch,
      }) &&
    registration.runtimeRevision === input.turn.runtimeRevision &&
    registration.authorization.state === "authorized" &&
    registration.authorization.revision ===
      identity.expectedAuthorizationRevision &&
    node.nodeId === identity.nodeId &&
    node.ordinal > 1 &&
    node.purpose === "tool_continuation" &&
    node.binding.requestKind === "conversation" &&
    node.snapshotId === identity.snapshotId &&
    node.predecessorNodeId !== null &&
    node.allowedPredecessorOutcome === "ecr_tool_continuation" &&
    node.binding.requestDigest === identity.requestDigest &&
    node.binding.profileDigest === identity.profileDigest &&
    node.profile.digest === identity.profileDigest &&
    registration.runPolicy.approvedProfileDigests.includes(
      node.profile.digest,
    ) &&
    node.ordinal <= registration.runPolicy.maxProviderAttempts
  );
}

function registrationMatchesCompactionNode(
  input: SharedRuntimeCompactionDispatchInput,
  identity: ConversationRuntimeAuthorizeIdentity,
  registration: ConversationRuntimeRegistrationReceipt,
  node: ConversationRuntimeNodeRegistrationReceipt,
): boolean {
  return (
    registration.operationId === identity.operationId &&
    registration.operationId === input.source.turn.operationId &&
    registration.graphId === identity.graphId &&
    registration.scopeKeyDigest === identity.scopeKeyDigest &&
    registration.scopeKeyDigest ===
      sharedRuntimeProviderScopeKeyDigest({
        fixtureNamespace: input.fixtureNamespace,
        roomId: input.source.turn.threadId,
        epoch: input.source.turn.epoch,
      }) &&
    registration.runtimeRevision === input.source.turn.runtimeRevision &&
    registration.authorization.state === "authorized" &&
    registration.authorization.revision ===
      identity.expectedAuthorizationRevision &&
    node.nodeId === identity.nodeId &&
    node.purpose === "compaction" &&
    node.binding.requestKind === "summary" &&
    node.snapshotId === input.source.sourceSnapshotId &&
    node.binding.requestDigest === identity.requestDigest &&
    node.profile.digest === identity.profileDigest &&
    node.binding.profileDigest === identity.profileDigest &&
    registration.runPolicy.approvedProfileDigests.includes(
      node.profile.digest,
    ) &&
    node.ordinal <= registration.runPolicy.maxProviderAttempts
  );
}

async function validateCompletedToolPredecessorUsing(
  transaction: ConversationRuntimeTransaction,
  fixtureNamespace: string,
  operationId: string,
  registration: ConversationRuntimeRegistrationReceipt,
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
  const attempt = await readConversationRuntimeAttemptUsing(transaction, {
    fixtureNamespace,
    operationId,
    nodeId,
  });
  if (attempt.status !== "found") {
    return attempt.status === "unavailable" ? "unavailable" : "denied";
  }
  const terminal = attempt.receipt.firstTerminal;
  const admission = attempt.receipt.admission;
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
    attempt.nativeState.providerOutcome !== "runtime_known" ||
    attempt.nativeState.validationOutcome !== "validated" ||
    attempt.nativeState.publicationOutcome !== "withheld" ||
    attempt.receipt.publicationBinding !== null
  ) {
    return "denied";
  }
  return "valid";
}

async function validateSummaryPredecessorUsing(
  transaction: ConversationRuntimeTransaction,
  input: SharedRuntimeCompactionDispatchInput,
  identity: ConversationRuntimeAuthorizeIdentity,
  registration: ConversationRuntimeRegistrationReceipt,
  nodeId: string,
  expectedPhase: ConversationRuntimeCompactionPhase | null,
): Promise<"valid" | "denied" | "unavailable"> {
  const { source } = input;
  const predecessorNode = await loadConversationRuntimeNodeUsing(
    transaction,
    input.fixtureNamespace,
    registration,
    nodeId,
  );
  if (predecessorNode.status !== "found") {
    return predecessorNode.status === "unavailable" ? "unavailable" : "denied";
  }
  if (
    predecessorNode.node.purpose !== "compaction" ||
    predecessorNode.node.binding.requestKind !== "summary" ||
    (expectedPhase !== null &&
      predecessorNode.node.snapshotId !== source.sourceSnapshotId)
  ) {
    return "denied";
  }
  const attempt = await readConversationRuntimeAttemptUsing(transaction, {
    fixtureNamespace: input.fixtureNamespace,
    operationId: source.turn.operationId,
    nodeId,
  });
  if (attempt.status !== "found") {
    return attempt.status === "unavailable" ? "unavailable" : "denied";
  }
  const terminal = attempt.receipt.firstTerminal;
  const admission = attempt.receipt.admission;
  if (
    terminal === null ||
    terminal.sequence !== 1 ||
    terminal.kind !== "result" ||
    terminal.payload.source !== "provider" ||
    terminal.payload.outcomeKind !== "summary" ||
    attempt.nativeState.providerOutcome !== "runtime_known" ||
    attempt.nativeState.validationOutcome !== "validated" ||
    attempt.nativeState.publicationOutcome !== "withheld" ||
    admission.purpose !== "compaction" ||
    admission.ordinal !== predecessorNode.node.ordinal
  ) {
    return "denied";
  }
  if (expectedPhase === null) return "valid";
  const predecessorIdentity: ConversationRuntimeAuthorizeIdentity = {
    operationId: admission.operationId,
    graphId: admission.graphId,
    nodeId: admission.nodeId,
    scopeKeyDigest: admission.authorityProof.scopeKeyDigest,
    snapshotId: admission.snapshotId,
    requestDigest: admission.requestDigest,
    profileDigest: admission.profileDigest,
    expectedAuthorizationRevision: admission.authorizationRevision,
  };
  return admission.operationId === source.turn.operationId &&
    admission.graphId === registration.graphId &&
    admission.nodeId === predecessorNode.node.nodeId &&
    admission.snapshotId === predecessorNode.node.snapshotId &&
    admission.profileDigest === predecessorNode.node.profile.digest &&
    admission.requestDigest === predecessorNode.node.binding.requestDigest &&
    terminal.payload.operationId === source.turn.operationId &&
    terminal.payload.graphId === registration.graphId &&
    terminal.payload.nodeId === predecessorNode.node.nodeId &&
    terminal.payload.attemptId === admission.attemptId &&
    admission.snapshotId === source.sourceSnapshotId &&
    admission.graphId === registration.graphId &&
    admission.authorizationRevision === registration.authorization.revision &&
    admission.authorityProof.authorityDigest ===
      sharedRuntimeCompactionAuthorityDigest({
        fixtureNamespace: input.fixtureNamespace,
        principalId: input.principalId,
        workerId: input.workerId,
        source,
        phase: expectedPhase,
        identity: predecessorIdentity,
        executionFence: admission.authorityProof.executionFence,
        leaseExpiresAt: admission.authorityProof.leaseExpiresAt,
        viewDigest: source.readStamp.viewDigest,
      }) &&
    predecessorIdentity.operationId === identity.operationId
    ? "valid"
    : "denied";
}

async function validateSummaryContinuationPredecessorUsing(
  transaction: Transaction,
  fixtureNamespace: string,
  turn: ConversationRuntimeCompactionSource["turn"],
  registration: ConversationRuntimeRegistrationReceipt,
  child: FoundRuntimeNode,
  generationProof: Readonly<{
    operationId: string;
    phases: readonly ConversationRuntimeCompactionPhaseProof[];
  }>,
): Promise<"valid" | "denied" | "unavailable"> {
  const phase = generationProof.phases.at(-1);
  const predecessorNodeId = child.predecessorNodeId;
  if (
    predecessorNodeId === null ||
    child.allowedPredecessorOutcome !== "ecr_summary" ||
    child.ordinal < 2 ||
    generationProof.operationId !== turn.operationId ||
    phase === undefined ||
    phase.nodeId !== predecessorNodeId
  ) {
    return "denied";
  }
  const predecessorNode = await loadConversationRuntimeNodeUsing(
    transaction,
    fixtureNamespace,
    registration,
    predecessorNodeId,
  );
  if (predecessorNode.status !== "found") {
    return predecessorNode.status === "unavailable" ? "unavailable" : "denied";
  }
  if (
    predecessorNode.node.ordinal + 1 !== child.ordinal ||
    predecessorNode.node.purpose !== "compaction" ||
    predecessorNode.node.binding.requestKind !== "summary"
  ) {
    return "denied";
  }
  const attempt = await readConversationRuntimeAttemptUsing(transaction, {
    fixtureNamespace,
    operationId: turn.operationId,
    nodeId: predecessorNodeId,
  });
  if (attempt.status !== "found") {
    return attempt.status === "unavailable" ? "unavailable" : "denied";
  }
  const admission = attempt.receipt.admission;
  const terminal = attempt.receipt.firstTerminal;
  return admission.operationId === turn.operationId &&
    admission.graphId === registration.graphId &&
    admission.nodeId === predecessorNode.node.nodeId &&
    admission.ordinal === predecessorNode.node.ordinal &&
    admission.purpose === "compaction" &&
    admission.snapshotId === predecessorNode.node.snapshotId &&
    admission.profileDigest === predecessorNode.node.profile.digest &&
    admission.requestDigest === predecessorNode.node.binding.requestDigest &&
    admission.attemptId === phase.attemptId &&
    attempt.receipt.eventDigest === phase.admissionEventDigest &&
    admission.authorizationRevision === registration.authorization.revision &&
    terminal !== null &&
    terminal.sequence === 1 &&
    terminal.kind === "result" &&
    terminal.eventDigest === phase.resultEventDigest &&
    terminal.payload.source === "provider" &&
    terminal.payload.outcomeKind === "summary" &&
    terminal.payload.operationId === turn.operationId &&
    terminal.payload.graphId === registration.graphId &&
    terminal.payload.nodeId === predecessorNode.node.nodeId &&
    terminal.payload.attemptId === admission.attemptId &&
    terminal.payload.resultDigest === phase.resultDigest &&
    attempt.nativeState.providerOutcome === "runtime_known" &&
    attempt.nativeState.validationOutcome === "validated" &&
    attempt.nativeState.publicationOutcome === "withheld" &&
    attempt.receipt.publicationBinding === null
    ? "valid"
    : "denied";
}

async function readAdoptedSummaryContinuationUsing(
  transaction: Transaction,
  input: SharedRuntimeDispatchAuthorityInput,
  registration: ConversationRuntimeRegistrationReceipt,
  node: FoundRuntimeNode,
): Promise<
  | Readonly<{
      status: "valid";
      checkpoint: NonNullable<ContextSnapshot["checkpoint"]>;
      generationProof: SharedRuntimeCheckpointGenerationProof;
    }>
  | Readonly<{ status: "denied" | "unavailable" }>
> {
  const snapshotCheckpoint = input.snapshot.checkpoint;
  if (
    snapshotCheckpoint === null ||
    node.allowedPredecessorOutcome !== "ecr_summary" ||
    node.predecessorNodeId === null
  ) {
    return { status: "denied" };
  }
  const checkpointMetadata =
    await readSharedRuntimeCheckpointForCompactionUsing(transaction, {
      fixtureNamespace: input.fixtureNamespace,
      principalId: input.principalId,
      turn: input.turn,
      includeSummary: false,
    });
  if (
    checkpointMetadata.status === "unavailable" ||
    checkpointMetadata.status === "invalid_input"
  ) {
    return { status: "unavailable" };
  }
  if (
    checkpointMetadata.status !== "found" ||
    checkpointMetadata.prefixStatus !== "valid" ||
    checkpointMetadata.metadata.id !== snapshotCheckpoint.id ||
    checkpointMetadata.metadata.revision !== snapshotCheckpoint.revision ||
    checkpointMetadata.metadata.throughSeq !== snapshotCheckpoint.throughSeq ||
    !isDeepStrictEqual(
      checkpointMetadata.metadata.sourceRefs,
      snapshotCheckpoint.sourceRefs,
    ) ||
    checkpointMetadata.generationProof.operationId !== input.turn.operationId ||
    checkpointMetadata.generationProof.actorId !== input.principalId ||
    checkpointMetadata.generationProof.sourceSnapshotId ===
      input.snapshot.snapshotId ||
    checkpointMetadata.generationProof.summaryDigest !==
      sharedRuntimeCheckpointSummaryDigest(snapshotCheckpoint.summary) ||
    snapshotCheckpoint.quality !== "complete" ||
    snapshotCheckpoint.gaps.length !== 0 ||
    !isDeepStrictEqual(checkpointMetadata.readStamp, input.readStamp)
  ) {
    return { status: "denied" };
  }
  const predecessorStatus = await validateSummaryContinuationPredecessorUsing(
    transaction,
    input.fixtureNamespace,
    input.turn,
    registration,
    node,
    checkpointMetadata.generationProof,
  );
  if (predecessorStatus !== "valid") {
    return { status: predecessorStatus };
  }

  const checkpointRead = await readSharedRuntimeCheckpointForCompactionUsing(
    transaction,
    {
      fixtureNamespace: input.fixtureNamespace,
      principalId: input.principalId,
      turn: input.turn,
      includeSummary: true,
    },
  );
  if (
    checkpointRead.status === "unavailable" ||
    checkpointRead.status === "invalid_input"
  ) {
    return { status: "unavailable" };
  }
  if (
    checkpointRead.status !== "found" ||
    checkpointRead.prefixStatus !== "valid" ||
    checkpointRead.checkpoint === null ||
    checkpointRead.summary === null ||
    !isDeepStrictEqual(checkpointRead.metadata, checkpointMetadata.metadata) ||
    !isDeepStrictEqual(
      checkpointRead.generationProof,
      checkpointMetadata.generationProof,
    ) ||
    !isDeepStrictEqual(
      checkpointRead.readStamp,
      checkpointMetadata.readStamp,
    ) ||
    !isDeepStrictEqual(checkpointRead.checkpoint, snapshotCheckpoint)
  ) {
    return { status: "denied" };
  }
  return {
    status: "valid",
    checkpoint: checkpointRead.checkpoint,
    generationProof: checkpointRead.generationProof,
  };
}

type AdoptedCheckpointAuthority = Readonly<{
  checkpoint: NonNullable<ContextSnapshot["checkpoint"]>;
  generationProof: SharedRuntimeCheckpointGenerationProof;
}>;

type SharedRuntimeCheckpointAdoption =
  | Readonly<{ status: "valid"; checkpoint: AdoptedCheckpointAuthority | null }>
  | Readonly<{ status: "denied" | "unavailable" }>;

async function readAdoptedCheckpointUsing(
  transaction: Transaction,
  input: SharedRuntimeDispatchAuthorityInput,
): Promise<SharedRuntimeCheckpointAdoption> {
  const snapshotCheckpoint = input.snapshot.checkpoint;
  const metadataRead = await readSharedRuntimeCheckpointForCompactionUsing(
    transaction,
    {
      fixtureNamespace: input.fixtureNamespace,
      principalId: input.principalId,
      turn: input.turn,
      includeSummary: false,
    },
  );
  if (
    metadataRead.status === "unavailable" ||
    metadataRead.status === "invalid_input"
  ) {
    return { status: "unavailable" };
  }
  if (
    metadataRead.status === "denied" ||
    metadataRead.status === "authority_changed"
  ) {
    return { status: "denied" };
  }
  if (metadataRead.status === "missing") {
    return snapshotCheckpoint === null
      ? { status: "valid", checkpoint: null }
      : { status: "denied" };
  }
  if (metadataRead.status !== "found") return { status: "unavailable" };
  if (snapshotCheckpoint === null) {
    return metadataRead.prefixStatus === "source_changed" &&
      isDeepStrictEqual(metadataRead.readStamp, input.readStamp)
      ? { status: "valid", checkpoint: null }
      : { status: "denied" };
  }
  if (
    metadataRead.prefixStatus !== "valid" ||
    metadataRead.metadata.id !== snapshotCheckpoint.id ||
    metadataRead.metadata.revision !== snapshotCheckpoint.revision ||
    metadataRead.metadata.throughSeq !== snapshotCheckpoint.throughSeq ||
    !isDeepStrictEqual(
      metadataRead.metadata.sourceRefs,
      snapshotCheckpoint.sourceRefs,
    ) ||
    metadataRead.generationProof.summaryDigest !==
      sharedRuntimeCheckpointSummaryDigest(snapshotCheckpoint.summary) ||
    snapshotCheckpoint.quality !== "complete" ||
    snapshotCheckpoint.gaps.length !== 0 ||
    !isDeepStrictEqual(metadataRead.readStamp, input.readStamp)
  ) {
    return { status: "denied" };
  }

  const bodyRead = await readSharedRuntimeCheckpointForCompactionUsing(
    transaction,
    {
      fixtureNamespace: input.fixtureNamespace,
      principalId: input.principalId,
      turn: input.turn,
      includeSummary: true,
    },
  );
  if (
    bodyRead.status === "unavailable" ||
    bodyRead.status === "invalid_input"
  ) {
    return { status: "unavailable" };
  }
  if (
    bodyRead.status !== "found" ||
    bodyRead.prefixStatus !== "valid" ||
    bodyRead.checkpoint === null ||
    bodyRead.summary === null ||
    !isDeepStrictEqual(bodyRead.metadata, metadataRead.metadata) ||
    !isDeepStrictEqual(
      bodyRead.generationProof,
      metadataRead.generationProof,
    ) ||
    !isDeepStrictEqual(bodyRead.readStamp, metadataRead.readStamp) ||
    !isDeepStrictEqual(bodyRead.checkpoint, snapshotCheckpoint)
  ) {
    return { status: "denied" };
  }
  return {
    status: "valid",
    checkpoint: {
      checkpoint: bodyRead.checkpoint,
      generationProof: bodyRead.generationProof,
    },
  };
}

function dispatchAuthorityDigestForCheckpoint(
  input: SharedRuntimeDispatchAuthorityInput,
  identity: ConversationRuntimeAuthorizeIdentity,
  caseId: string,
  relationshipId: string,
  executionFence: string,
  leaseExpiresAt: string,
  checkpoint: AdoptedCheckpointAuthority | null,
  sharedCaseMemoryDependencies?: readonly SharedCaseMemoryDependency[],
): string {
  if (checkpoint === null) {
    return authorityDigest(
      input,
      identity,
      caseId,
      relationshipId,
      executionFence,
      leaseExpiresAt,
      sharedCaseMemoryDependencies,
    );
  }
  return summaryContinuationAuthorityDigest(
    input,
    identity,
    caseId,
    relationshipId,
    executionFence,
    leaseExpiresAt,
    checkpoint.checkpoint,
    checkpoint.generationProof,
    sharedCaseMemoryDependencies,
  );
}

function dispatchInputMatchesSourceView(
  input: SharedRuntimeDispatchAuthorityInput,
  identity: ConversationRuntimeAuthorizeIdentity,
  relationshipId: string,
  assessment: Extract<
    ReturnType<typeof assessCanonicalSourceView>,
    { status: "ready" }
  >,
  view: Awaited<ReturnType<typeof loadSharedRuntimeSourceViewUsing>> & {
    status: "available";
  },
  allowCheckpoint: boolean,
  allowSharedCaseMemory = false,
): boolean {
  const { turn, scope, snapshot, readStamp, principalId } = input;
  const participants = [...turn.participants].sort();
  const triggerRef = turn.trigger.source;
  const triggerDependencies = assessment.eligibleRefs.filter((ref) =>
    isDeepStrictEqual(ref, triggerRef),
  );
  const triggerMessages = snapshot.messages.filter(
    (message) => message.sourceRef?.sourceId === triggerRef.sourceId,
  );
  const triggerMetadata = view.view.sources.filter(
    (source) => source.ref.sourceId === triggerRef.sourceId,
  );
  const emptyMemoryProjection =
    scope.memoryProjections === undefined ||
    scope.memoryProjections.length === 0;
  const scopeCaseMemory = scope.sharedCaseMemory;
  const snapshotCaseMemory = snapshot.blocks.sharedCaseMemory;
  const caseMemoryMatches = allowSharedCaseMemory
    ? scopeCaseMemory !== undefined &&
      snapshotCaseMemory !== undefined &&
      isDeepStrictEqual(scopeCaseMemory, snapshotCaseMemory)
    : scopeCaseMemory === undefined && snapshotCaseMemory === undefined
      ? true
      : scopeCaseMemory !== undefined &&
        snapshotCaseMemory !== undefined &&
        scopeCaseMemory.length === 0 &&
        snapshotCaseMemory.length === 0 &&
        isDeepStrictEqual(scopeCaseMemory, snapshotCaseMemory);
  return (
    turn.mode === "shared" &&
    turn.actorId === principalId &&
    turn.trigger.kind === "shared_direct_mention" &&
    turn.threadId === scope.threadId &&
    turn.threadId === snapshot.threadId &&
    turn.epoch === scope.epoch &&
    turn.epoch === snapshot.epoch &&
    turn.operationId === snapshot.operationId &&
    turn.policyRevision === snapshot.policy.revision &&
    turn.readThroughSeq === readStamp.readThroughSeq &&
    turn.readThroughSeq === snapshot.readThroughSeq &&
    readStamp.viewDigest === assessment.viewDigest &&
    readStamp.viewDigest === scope.scopeDigest &&
    scope.result === "allowed" &&
    scope.reason === undefined &&
    scope.purpose === "conversation" &&
    scope.relationshipId === relationshipId &&
    isDeepStrictEqual(scope.audience, participants) &&
    scope.authorityRevisions.membership === turn.authority.membershipRevision &&
    scope.authorityRevisions.eligibility ===
      turn.authority.eligibilityRevision &&
    scope.authorityRevisions.profilePolicies.length === 0 &&
    scope.profileProjections.length === 0 &&
    emptyMemoryProjection &&
    caseMemoryMatches &&
    isDeepStrictEqual(
      scope.relationshipSupportPolicy,
      snapshot.blocks.relationshipSupportPolicy,
    ) &&
    snapshot.scopeDigest === scope.scopeDigest &&
    snapshot.availability === "complete" &&
    snapshot.gaps.length === 0 &&
    (allowCheckpoint || snapshot.checkpoint === null) &&
    snapshot.blocks.profiles.length === 0 &&
    (snapshot.blocks.caseBrief === null ||
      sharedRuntimeRequiresCaseBrief(turn.runtimeRevision)) &&
    snapshot.blocks.memories.length === 0 &&
    snapshot.currentTriggerId === triggerRef.sourceId &&
    isDeepStrictEqual(snapshot.dependencies, assessment.eligibleRefs) &&
    isDeepStrictEqual(scope.dependencyRefs, assessment.eligibleRefs) &&
    isDeepStrictEqual(snapshot.dependencies, scope.dependencyRefs) &&
    triggerDependencies.length === 1 &&
    triggerMessages.length === 1 &&
    triggerMessages[0]?.id === triggerRef.sourceId &&
    triggerMessages[0]?.role === "user" &&
    triggerMessages[0]?.speakerId === principalId &&
    isDeepStrictEqual(triggerMessages[0]?.sourceRef, triggerRef) &&
    triggerMetadata.length === 1 &&
    triggerMetadata[0]?.publication === "human_committed" &&
    triggerMetadata[0]?.eligibility === "eligible" &&
    triggerMetadata[0]?.provenance === "native" &&
    identity.operationId === turn.operationId &&
    identity.snapshotId === snapshot.snapshotId
  );
}

async function authorizeSharedCaseMemoryCapturesUsing(
  transaction: Transaction,
  input: Readonly<{
    fixtureNamespace: string;
    turn: Readonly<{
      threadId: string;
      participants: readonly string[];
    }>;
    scope: Pick<
      SharedRuntimeDispatchAuthorityInput["scope"],
      "relationshipId" | "sharedCaseMemory"
    >;
  }>,
  source: LoadedSharedRuntimeSource,
): Promise<SharedCaseMemoryAuthorization> {
  const captures = input.scope.sharedCaseMemory;
  if (captures === undefined) return { status: "denied" };

  const operation = source.mappingInput.authority.operation;
  const relationshipId = operation.relationshipId.toLowerCase();
  const caseId = source.caseId.toLowerCase();
  const turnParticipants = input.turn.participants
    .map((participantId) => participantId.toLowerCase())
    .sort();
  const operationParticipants = operation.participantUserIds
    .map((participantId) => participantId.toLowerCase())
    .sort();
  if (
    source.view.relationshipId?.toLowerCase() !== relationshipId ||
    operation.caseId.toLowerCase() !== caseId ||
    input.scope.relationshipId?.toLowerCase() !== relationshipId ||
    input.turn.participants.length !== 2 ||
    turnParticipants[0] === turnParticipants[1] ||
    !isDeepStrictEqual(operationParticipants, turnParticipants) ||
    captures.some(
      (capture) =>
        capture.caseId.toLowerCase() !== caseId ||
        capture.relationshipId.toLowerCase() !== relationshipId ||
        !turnParticipants.includes(capture.authorUserId.toLowerCase()),
    )
  ) {
    return { status: "denied" };
  }

  if (captures.length === 0) {
    return { status: "authorized", dependencies: [] };
  }
  return verifyCurrentSharedCaseMemoryUsing(transaction, input, {
    caseId,
    relationshipId,
    participantUserIds: [turnParticipants[0]!, turnParticipants[1]!],
    captures,
  });
}

async function verifyCurrentSharedCaseMemoryUsing(
  transaction: Transaction,
  input: Readonly<{
    fixtureNamespace: string;
    turn: Readonly<{ threadId: string }>;
  }>,
  prepared: Readonly<{
    caseId: string;
    relationshipId: string;
    participantUserIds: readonly [string, string];
    captures: readonly SharedCaseMemoryProjection[];
  }>,
): Promise<SharedCaseMemoryAuthorization> {
  const currentTime = await readDatabaseClockUsing(transaction);
  if (!currentTime) return { status: "unavailable" };

  const verified =
    await readCurrentCaseApprovedSharedMemoryPerspectivesForRoomUsing(
      transaction,
      {
        fixtureNamespace: input.fixtureNamespace,
        roomId: input.turn.threadId,
        relationshipId: prepared.relationshipId,
        caseId: prepared.caseId,
        participantUserIds: prepared.participantUserIds,
        captures: prepared.captures,
        currentTime,
      },
    );
  if (!verified || !isDeepStrictEqual(verified, prepared.captures)) {
    return { status: "denied" };
  }
  return {
    status: "authorized",
    dependencies: verified.map(
      ({ itemId, itemVersion, approvalReceiptId, contentHash }) => ({
        itemId,
        itemVersion,
        approvalReceiptId,
        contentHash,
      }),
    ),
  };
}

async function readDatabaseClockUsing(
  transaction: Transaction,
): Promise<Date | null> {
  const clock = await transaction.execute<{ captured_at: string }>(sql`
    select clock_timestamp()::text as captured_at
  `);
  const capturedAt = clock.rows[0]?.captured_at;
  if (typeof capturedAt !== "string") return null;
  const capturedAtMilliseconds = Date.parse(capturedAt);
  return Number.isFinite(capturedAtMilliseconds)
    ? new Date(capturedAtMilliseconds)
    : null;
}

async function authorizeSharedCaseMemoryForCompactionUsing(
  transaction: Transaction,
  input: SharedRuntimeCompactionDispatchInput,
  loaded: LoadedSharedRuntimeSource,
  operation: SharedRuntimeOperation,
  firstRegisteredNode: boolean,
): Promise<SharedCaseMemoryAuthorization> {
  const { source } = input;
  const captures = source.scope.sharedCaseMemory;
  if (!sharedRuntimeRequiresCaseMemory(source.turn.runtimeRevision)) {
    return captures && captures.length > 0
      ? { status: "denied" }
      : { status: "authorized", dependencies: null };
  }
  if (captures === undefined) return { status: "denied" };
  if (firstRegisteredNode) {
    if (
      operation.state !== "preparing" ||
      operation.sharedCaseMemoryDependencies !== null
    ) {
      return { status: "denied" };
    }
  } else if (
    operation.state !== "effect_pending" ||
    operation.sharedCaseMemoryDependencies === null
  ) {
    return { status: "denied" };
  }

  const verified = await authorizeSharedCaseMemoryCapturesUsing(
    transaction,
    {
      fixtureNamespace: input.fixtureNamespace,
      turn: source.turn,
      scope: source.scope,
    },
    loaded,
  );
  if (verified.status !== "authorized") return verified;
  if (
    !firstRegisteredNode &&
    !isDeepStrictEqual(
      operation.sharedCaseMemoryDependencies,
      verified.dependencies,
    )
  )
    return { status: "denied" };
  return verified;
}

async function authorizeSharedRuntimeCompactionDispatchWithCapturedInput(
  transaction: Transaction,
  input: SharedRuntimeCompactionDispatchInput,
  identity: ConversationRuntimeAuthorizeIdentity,
  readRelationshipSupportDigestUsing?: SharedRuntimeRelationshipSupportDigestReader,
): Promise<ConversationRuntimeAuthorityPortResult> {
  const { source, phase } = input;
  const { turn } = source;
  const caseMemoryRevision = sharedRuntimeRequiresCaseMemory(
    turn.runtimeRevision,
  );
  if (
    (caseMemoryRevision && source.scope.sharedCaseMemory === undefined) ||
    (!caseMemoryRevision && (source.scope.sharedCaseMemory?.length ?? 0) > 0)
  ) {
    return { status: "denied" };
  }
  const phaseIndex = source.plannedPhases.indexOf(phase);
  const registrationLookup = await loadRegistrationUsing(
    transaction,
    input.fixtureNamespace,
    turn.operationId,
  );
  if (registrationLookup.status !== "found") {
    return registrationLookup.status === "unavailable"
      ? { status: "unavailable" }
      : { status: "denied" };
  }
  const registration = registrationLookup.receipt;
  const nodeLookup = await loadConversationRuntimeNodeUsing(
    transaction,
    input.fixtureNamespace,
    registration,
    identity.nodeId,
  );
  if (nodeLookup.status !== "found") {
    return nodeLookup.status === "unavailable"
      ? { status: "unavailable" }
      : { status: "denied" };
  }
  const node = nodeLookup.node;
  if (
    phaseIndex < 0 ||
    !registrationMatchesCompactionNode(input, identity, registration, node)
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
    if (node.nodeId === registration.firstNode.nodeId) {
      if (
        node.ordinal !== 1 ||
        node.predecessorNodeId !== null ||
        node.allowedPredecessorOutcome !== null
      ) {
        return { status: "denied" };
      }
    } else if (node.allowedPredecessorOutcome === "ecr_summary") {
      if (
        node.predecessorNodeId === null ||
        source.previousCheckpoint === null
      ) {
        return { status: "denied" };
      }
      const predecessorStatus = await validateSummaryPredecessorUsing(
        transaction,
        input,
        identity,
        registration,
        node.predecessorNodeId,
        null,
      );
      if (predecessorStatus !== "valid") {
        return { status: predecessorStatus };
      }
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
      node.allowedPredecessorOutcome !== "ecr_summary"
    ) {
      return { status: "denied" };
    }
    const predecessorStatus = await validateSummaryPredecessorUsing(
      transaction,
      input,
      identity,
      registration,
      node.predecessorNodeId,
      source.plannedPhases[phaseIndex - 1] ?? null,
    );
    if (predecessorStatus !== "valid") {
      return { status: predecessorStatus };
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
      return predecessor.status === "unavailable"
        ? { status: "unavailable" }
        : { status: "denied" };
    }
  }

  const loaded = await loadSharedRuntimeSourceViewUsing(transaction, {
    fixtureNamespace: input.fixtureNamespace,
    principalId: input.principalId,
    turn,
  });
  if (loaded.status === "denied" || loaded.status === "changed") {
    return { status: "denied" };
  }
  if (loaded.status !== "available") return { status: "unavailable" };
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
    loaded.view.threadId !== turn.threadId ||
    loaded.view.mode !== "shared" ||
    loaded.view.epoch !== turn.epoch ||
    loaded.view.relationshipId === null ||
    loaded.view.authority.membershipRevision !==
      turn.authority.membershipRevision ||
    loaded.view.authority.eligibilityRevision !==
      turn.authority.eligibilityRevision ||
    loaded.view.authority.continuityEpoch !== turn.authority.continuityEpoch ||
    loaded.view.authority.fence !== turn.authority.fence ||
    assessment.viewDigest !== source.readStamp.viewDigest ||
    assessment.viewDigest !== source.scope.scopeDigest ||
    source.readStamp.readThroughSeq !== turn.readThroughSeq ||
    source.scope.result !== "allowed" ||
    source.scope.reason !== undefined ||
    source.scope.purpose !== "conversation" ||
    source.scope.relationshipId !== loaded.view.relationshipId ||
    !isDeepStrictEqual(
      [...source.scope.audience].sort(),
      [...turn.participants].sort(),
    ) ||
    !isDeepStrictEqual(assessment.eligibleRefs, source.scope.dependencyRefs) ||
    source.scope.authorityRevisions.membership !==
      turn.authority.membershipRevision ||
    source.scope.authorityRevisions.eligibility !==
      turn.authority.eligibilityRevision ||
    source.scope.authorityRevisions.profilePolicies.length !== 0 ||
    source.scope.profileProjections.length !== 0 ||
    (source.scope.memoryProjections !== undefined &&
      source.scope.memoryProjections.length !== 0)
  ) {
    return { status: "denied" };
  }
  const prefix = proveSharedRuntimeCheckpointPrefix({
    mappingInput: loaded.mappingInput,
    principalId: input.principalId,
    throughSeq: source.proposal.throughSeq,
  });
  if (prefix.status !== "proven") {
    return prefix.status === "denied"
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

  const checkpointRead = await readSharedRuntimeCheckpointForCompactionUsing(
    transaction,
    {
      fixtureNamespace: input.fixtureNamespace,
      principalId: input.principalId,
      turn,
      includeSummary: false,
    },
  );
  if (
    checkpointRead.status === "denied" ||
    checkpointRead.status === "authority_changed" ||
    checkpointRead.status === "invalid_input"
  ) {
    return { status: "denied" };
  }
  if (checkpointRead.status === "unavailable") {
    return { status: "unavailable" };
  }
  if (checkpointRead.status === "missing") {
    if (
      source.previousCheckpoint !== null ||
      source.proposal.expectedRevision !== null
    ) {
      return { status: "denied" };
    }
  } else if (checkpointRead.status === "found") {
    if (source.proposal.expectedRevision !== checkpointRead.metadata.revision) {
      return { status: "denied" };
    }
    if (source.previousCheckpoint === null) {
      if (checkpointRead.prefixStatus === "valid") {
        return { status: "denied" };
      }
    } else if (
      checkpointRead.prefixStatus !== "valid" ||
      checkpointRead.metadata.id !== source.previousCheckpoint.id ||
      checkpointRead.metadata.revision !== source.previousCheckpoint.revision ||
      checkpointRead.generationProof.summaryDigest !==
        source.previousCheckpoint.summaryDigest ||
      BigInt(checkpointRead.metadata.throughSeq) >
        BigInt(source.proposal.throughSeq)
    ) {
      return { status: "denied" };
    }
  } else {
    return { status: "denied" };
  }
  if (phaseIndex === 0 && node.allowedPredecessorOutcome === "ecr_summary") {
    if (
      checkpointRead.status !== "found" ||
      source.previousCheckpoint === null ||
      checkpointRead.prefixStatus !== "valid" ||
      checkpointRead.generationProof.operationId !== turn.operationId ||
      checkpointRead.generationProof.sourceSnapshotId ===
        source.sourceSnapshotId ||
      checkpointRead.generationProof.phases.at(-1)?.nodeId !==
        node.predecessorNodeId
    ) {
      return { status: "denied" };
    }
    const predecessorStatus = await validateSummaryContinuationPredecessorUsing(
      transaction,
      input.fixtureNamespace,
      turn,
      registration,
      node,
      checkpointRead.generationProof,
    );
    if (predecessorStatus !== "valid") {
      return { status: predecessorStatus };
    }
  }
  if (source.previousCheckpoint !== null) {
    const checkpointWithSummary =
      await readSharedRuntimeCheckpointForCompactionUsing(transaction, {
        fixtureNamespace: input.fixtureNamespace,
        principalId: input.principalId,
        turn,
        includeSummary: true,
      });
    if (
      checkpointWithSummary.status === "unavailable" ||
      checkpointWithSummary.status === "invalid_input"
    ) {
      return { status: "unavailable" };
    }
    if (
      checkpointWithSummary.status !== "found" ||
      checkpointWithSummary.prefixStatus !== "valid" ||
      checkpointRead.status !== "found" ||
      checkpointWithSummary.summary === null ||
      checkpointWithSummary.checkpoint === null ||
      !isDeepStrictEqual(
        checkpointWithSummary.metadata,
        checkpointRead.metadata,
      ) ||
      !isDeepStrictEqual(
        checkpointWithSummary.generationProof,
        checkpointRead.generationProof,
      ) ||
      !isDeepStrictEqual(
        checkpointWithSummary.readStamp,
        checkpointRead.readStamp,
      ) ||
      sharedRuntimeCheckpointSummaryDigest(checkpointWithSummary.summary) !==
        source.previousCheckpoint.summaryDigest
    ) {
      return { status: "denied" };
    }
  }

  const capturedOperation = loaded.mappingInput.authority.operation;
  const [operation] = await transaction
    .select()
    .from(sharedRuntimeOperations)
    .where(
      and(
        eq(sharedRuntimeOperations.fixtureNamespace, input.fixtureNamespace),
        eq(sharedRuntimeOperations.operationId, turn.operationId),
        eq(sharedRuntimeOperations.roomId, turn.threadId),
        eq(sharedRuntimeOperations.actorUserId, input.principalId),
      ),
    )
    .for("update")
    .limit(1);
  const firstRegisteredNode = node.nodeId === registration.firstNode.nodeId;
  const expectedState = firstRegisteredNode ? "preparing" : "effect_pending";
  if (
    !operation ||
    operation.state !== expectedState ||
    operation.fixtureNamespace !== input.fixtureNamespace ||
    operation.executionKind !== "conversation_runtime" ||
    operation.roomId !== turn.threadId ||
    operation.caseId !== loaded.caseId ||
    operation.relationshipId !== loaded.view.relationshipId ||
    operation.operationId !== turn.operationId ||
    operation.actorUserId !== input.principalId ||
    operation.operationKey !== turn.operationKey ||
    operation.requestDigest !== turn.requestDigest ||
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
    operation.executionAuthorityDigest === null ||
    !(operation.leaseExpiresAt instanceof Date) ||
    !(operation.claimedRunStartedAt instanceof Date) ||
    operation.state !== capturedOperation.state ||
    operation.workerId !== capturedOperation.workerId ||
    operation.fence?.toString() !== capturedOperation.fence?.toString() ||
    operation.leaseExpiresAt.getTime() !==
      capturedOperation.leaseExpiresAt?.getTime() ||
    operation.claimedRunStartedAt.getTime() !==
      capturedOperation.claimedRunStartedAt?.getTime() ||
    operation.executionAuthorityDigest !==
      capturedOperation.executionAuthorityDigest
  ) {
    return { status: "denied" };
  }

  const caseMemory = await authorizeSharedCaseMemoryForCompactionUsing(
    transaction,
    input,
    loaded,
    operation,
    firstRegisteredNode,
  );
  if (caseMemory.status !== "authorized") {
    return { status: caseMemory.status };
  }
  const relationshipSupportPolicyDigest =
    source.scope.relationshipSupportPolicyDigest ?? null;
  if (
    operation.relationshipSupportPolicyDigest !==
      (firstRegisteredNode ? null : relationshipSupportPolicyDigest) ||
    (await checkSharedRuntimeRelationshipSupportUsing(
      transaction,
      operation.relationshipId,
      relationshipSupportPolicyDigest,
      readRelationshipSupportDigestUsing,
    )) !== "current"
  ) {
    return { status: "denied" };
  }
  const sharedCaseMemoryDependencies = caseMemory.dependencies;
  const setSharedCaseMemoryDependencies =
    sharedCaseMemoryDependencies === null
      ? sql.empty()
      : sql`, shared_case_memory_dependencies = ${JSON.stringify(sharedCaseMemoryDependencies)}::jsonb`;
  const sharedCaseMemoryDependenciesMustBeEmpty =
    sharedCaseMemoryDependencies === null
      ? sql.empty()
      : sql`and shared_case_memory_dependencies is null`;

  let executionFence = operation.fence!.toString();
  let leaseExpiresAt = operation.leaseExpiresAt.toISOString();
  if (firstRegisteredNode) {
    const transition = await transaction.execute<EffectPendingOperationRow>(sql`
      update shared_runtime_operations
      set state = 'effect_pending'
        ${setSharedCaseMemoryDependencies},
        relationship_support_policy_digest = ${relationshipSupportPolicyDigest},
        updated_at = clock_timestamp()
      where fixture_namespace = ${input.fixtureNamespace}
        and operation_id = ${turn.operationId}::uuid
        and room_id = ${turn.threadId}::uuid
        and case_id = ${loaded.caseId}::uuid
        and relationship_id = ${loaded.view.relationshipId}::uuid
        and actor_user_id = ${input.principalId}::uuid
        and execution_kind::text = 'conversation_runtime'
        and state = 'preparing'
        and worker_id = ${input.workerId}
        and fence = ${operation.fence!.toString()}::bigint
        and epoch = ${operation.epoch.toString()}::bigint
        and read_through_seq = ${turn.readThroughSeq}::bigint
        and membership_revision = ${turn.authority.membershipRevision}::bigint
        and eligibility_revision = ${turn.authority.eligibilityRevision}::bigint
        and execution_authority_digest = ${operation.executionAuthorityDigest}
        ${sharedCaseMemoryDependenciesMustBeEmpty}
        and relationship_support_policy_digest is null
        and lease_expires_at = ${operation.leaseExpiresAt}
        and lease_expires_at > clock_timestamp()
        and claimed_run_started_at = ${operation.claimedRunStartedAt}
      returning fence::text as fence, worker_id, lease_expires_at::text as lease_expires_at
    `);
    const transitioned = transition.rows[0];
    if (!transitioned) return { status: "denied" };
    const leaseTimestamp = Date.parse(transitioned.lease_expires_at);
    if (
      transitioned.fence !== operation.fence.toString() ||
      transitioned.worker_id !== input.workerId ||
      !Number.isFinite(leaseTimestamp)
    ) {
      return { status: "unavailable" };
    }
    executionFence = transitioned.fence;
    leaseExpiresAt = new Date(leaseTimestamp).toISOString();
  } else {
    const active = await transaction.execute<{ active: boolean }>(sql`
      select lease_expires_at > clock_timestamp() as active
      from shared_runtime_operations
      where fixture_namespace = ${input.fixtureNamespace}
        and operation_id = ${turn.operationId}::uuid
        and room_id = ${turn.threadId}::uuid
        and actor_user_id = ${input.principalId}::uuid
    `);
    if (active.rows[0]?.active !== true) return { status: "denied" };
  }

  const proof: ConversationRuntimeAuthorityProof = {
    operationId: turn.operationId,
    scopeKeyDigest: identity.scopeKeyDigest,
    snapshotId: source.sourceSnapshotId,
    requestDigest: identity.requestDigest,
    executionFence,
    authorityDigest: sharedRuntimeCompactionAuthorityDigest({
      fixtureNamespace: input.fixtureNamespace,
      principalId: input.principalId,
      workerId: input.workerId,
      source,
      phase,
      identity,
      executionFence,
      leaseExpiresAt,
      viewDigest: source.readStamp.viewDigest,
    }),
    leaseExpiresAt,
  };
  return {
    status: "authorized",
    proof,
    operationalQuotaScope: `case:${loaded.caseId}`,
  };
}

async function authorizeSharedRuntimeDispatchWithCapturedInput(
  transaction: Transaction,
  input: SharedRuntimeDispatchAuthorityInput,
  identity: ConversationRuntimeAuthorizeIdentity,
  readCaseBriefForContextUsing: SharedRuntimeCaseBriefContextReader,
  readRelationshipSupportDigestUsing?: SharedRuntimeRelationshipSupportDigestReader,
): Promise<ConversationRuntimeAuthorityPortResult> {
  const registrationLookup = await loadRegistrationUsing(
    transaction,
    input.fixtureNamespace,
    input.turn.operationId,
  );
  if (registrationLookup.status !== "found") {
    return registrationLookup.status === "unavailable"
      ? { status: "unavailable" }
      : { status: "denied" };
  }
  const registration = registrationLookup.receipt;
  const nodeLookup = await loadConversationRuntimeNodeUsing(
    transaction,
    input.fixtureNamespace,
    registration,
    identity.nodeId,
  );
  if (nodeLookup.status !== "found") {
    return nodeLookup.status === "unavailable"
      ? { status: "unavailable" }
      : { status: "denied" };
  }
  const node = nodeLookup.node;
  const firstConversation = registrationMatchesFirstConversation(
    input,
    identity,
    registration,
    node,
  );
  const summaryContinuation = registrationMatchesSummaryContinuation(
    input,
    identity,
    registration,
    node,
  );
  const toolContinuation = registrationMatchesToolContinuation(
    input,
    identity,
    registration,
    node,
  );
  if (!firstConversation && !summaryContinuation && !toolContinuation) {
    return { status: "denied" };
  }

  const tail = await transaction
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
  if (tail[0]?.nodeId !== node.nodeId) {
    return { status: "denied" };
  }
  if (toolContinuation) {
    if (node.predecessorNodeId === null) return { status: "denied" };
    const predecessorStatus = await validateCompletedToolPredecessorUsing(
      transaction,
      input.fixtureNamespace,
      input.turn.operationId,
      registration,
      node.predecessorNodeId,
      node.ordinal,
    );
    if (predecessorStatus !== "valid") {
      return { status: predecessorStatus };
    }
  }

  const loaded = await loadSharedRuntimeSourceViewUsing(transaction, {
    fixtureNamespace: input.fixtureNamespace,
    principalId: input.principalId,
    turn: input.turn,
  });
  if (loaded.status === "denied" || loaded.status === "changed") {
    return { status: "denied" };
  }
  if (loaded.status !== "available") return { status: "unavailable" };
  const assessment = assessCanonicalSourceView(
    { principalId: input.principalId, turn: input.turn },
    loaded.view,
  );
  if (assessment.status === "denied") return { status: "denied" };
  if (assessment.status !== "ready") {
    return assessment.reason === "authority_changed"
      ? { status: "denied" }
      : { status: "unavailable" };
  }
  if (
    loaded.view.threadId !== input.turn.threadId ||
    loaded.view.mode !== "shared" ||
    loaded.view.epoch !== input.turn.epoch ||
    loaded.view.relationshipId === null ||
    loaded.view.authority.membershipRevision !==
      input.turn.authority.membershipRevision ||
    loaded.view.authority.eligibilityRevision !==
      input.turn.authority.eligibilityRevision ||
    loaded.view.authority.continuityEpoch !==
      input.turn.authority.continuityEpoch ||
    loaded.view.authority.fence !== input.turn.authority.fence ||
    !dispatchInputMatchesSourceView(
      input,
      identity,
      loaded.view.relationshipId,
      assessment,
      loaded,
      true,
      sharedRuntimeRequiresCaseMemory(input.turn.runtimeRevision),
    )
  ) {
    return { status: "denied" };
  }
  if (
    (sharedRuntimeRequiresCaseBrief(input.turn.runtimeRevision) ||
      input.scope.relationshipSupportPolicy !== undefined) &&
    !sharedConversationPreviewMatches(input, identity)
  ) {
    return { status: "denied" };
  }
  if (
    sharedRuntimeRequiresCaseBrief(input.turn.runtimeRevision) &&
    input.snapshot.blocks.caseBrief !== null
  ) {
    const capturedBrief = input.snapshot.blocks.caseBrief;
    const currentBrief = await readCaseBriefForContextUsing(transaction, {
      fixtureNamespace: input.fixtureNamespace,
      principalId: input.principalId,
      turn: input.turn,
      sourceView: loaded,
      sourceAssessment: assessment,
      expectedCapture: {
        revision: capturedBrief.revision,
        contentDigest: sharedRuntimeCaseBriefContentDigest(capturedBrief),
      },
    });
    if (
      currentBrief.status === "denied" ||
      currentBrief.status === "authority_changed"
    ) {
      return { status: "denied" };
    }
    if (currentBrief.status !== "available") {
      return { status: "unavailable" };
    }
    if (
      currentBrief.caseBrief === null ||
      currentBrief.caseBrief.brief.revision !== capturedBrief.revision ||
      currentBrief.caseBrief.contentDigest !==
        sharedRuntimeCaseBriefContentDigest(capturedBrief)
    ) {
      return { status: "denied" };
    }
  }

  let adoptedCheckpoint: AdoptedCheckpointAuthority | null;
  if (summaryContinuation) {
    const adopted = await readAdoptedSummaryContinuationUsing(
      transaction,
      input,
      registration,
      node,
    );
    if (adopted.status !== "valid") return { status: adopted.status };
    adoptedCheckpoint = {
      checkpoint: adopted.checkpoint,
      generationProof: adopted.generationProof,
    };
  } else {
    const adopted = await readAdoptedCheckpointUsing(transaction, input);
    if (adopted.status !== "valid") return { status: adopted.status };
    adoptedCheckpoint = adopted.checkpoint;
  }

  const relationshipSupportPolicyDigest =
    input.scope.relationshipSupportPolicyDigest ?? null;
  if (summaryContinuation || toolContinuation) {
    const [operation] = await transaction
      .select()
      .from(sharedRuntimeOperations)
      .where(
        and(
          eq(sharedRuntimeOperations.fixtureNamespace, input.fixtureNamespace),
          eq(sharedRuntimeOperations.operationId, input.turn.operationId),
          eq(sharedRuntimeOperations.roomId, input.turn.threadId),
          eq(sharedRuntimeOperations.actorUserId, input.principalId),
        ),
      )
      .for("update")
      .limit(1);
    const capturedOperation = loaded.mappingInput.authority.operation;
    if (
      !operation ||
      operation.state !== "effect_pending" ||
      operation.relationshipSupportPolicyDigest !==
        relationshipSupportPolicyDigest ||
      operation.executionKind !== "conversation_runtime" ||
      operation.fixtureNamespace !== input.fixtureNamespace ||
      operation.roomId !== input.turn.threadId ||
      operation.caseId !== loaded.caseId ||
      operation.relationshipId !== loaded.view.relationshipId ||
      operation.operationId !== input.turn.operationId ||
      operation.actorUserId !== input.principalId ||
      operation.operationKey !== input.turn.operationKey ||
      operation.requestDigest !== input.turn.requestDigest ||
      operation.workerId !== input.workerId ||
      operation.fence?.toString() !== input.turn.authority.fence ||
      operation.epoch.toString() !== input.turn.epoch ||
      operation.sourceMessageId !== input.turn.trigger.source.sourceId ||
      operation.triggerSeq.toString() !== input.turn.trigger.source.seq ||
      operation.readThroughSeq?.toString() !== input.turn.readThroughSeq ||
      operation.membershipRevision?.toString() !==
        input.turn.authority.membershipRevision ||
      operation.eligibilityRevision?.toString() !==
        input.turn.authority.eligibilityRevision ||
      operation.runtimeRevision !== input.turn.runtimeRevision ||
      operation.policyRevision !== input.turn.policyRevision ||
      operation.executionAuthorityDigest === null ||
      !(operation.leaseExpiresAt instanceof Date) ||
      !(operation.claimedRunStartedAt instanceof Date) ||
      operation.state !== capturedOperation.state ||
      operation.workerId !== capturedOperation.workerId ||
      operation.fence?.toString() !== capturedOperation.fence?.toString() ||
      operation.leaseExpiresAt.getTime() !==
        capturedOperation.leaseExpiresAt?.getTime() ||
      operation.claimedRunStartedAt.getTime() !==
        capturedOperation.claimedRunStartedAt?.getTime() ||
      operation.executionAuthorityDigest !==
        capturedOperation.executionAuthorityDigest
    ) {
      return { status: "denied" };
    }
    let sharedCaseMemoryDependencies:
      readonly SharedCaseMemoryDependency[] | undefined;
    if (sharedRuntimeRequiresCaseMemory(input.turn.runtimeRevision)) {
      const caseMemory = await authorizeSharedCaseMemoryCapturesUsing(
        transaction,
        input,
        loaded,
      );
      if (caseMemory.status !== "authorized") {
        return { status: caseMemory.status };
      }
      if (
        operation.sharedCaseMemoryDependencies === null ||
        !isDeepStrictEqual(
          caseMemory.dependencies,
          operation.sharedCaseMemoryDependencies,
        )
      ) {
        return { status: "denied" };
      }
      sharedCaseMemoryDependencies = operation.sharedCaseMemoryDependencies;
    }
    if (
      (await checkSharedRuntimeRelationshipSupportUsing(
        transaction,
        operation.relationshipId,
        relationshipSupportPolicyDigest,
        readRelationshipSupportDigestUsing,
      )) !== "current"
    ) {
      return { status: "denied" };
    }
    const active = await transaction.execute<{ active: boolean }>(sql`
      select lease_expires_at > clock_timestamp() as active
      from shared_runtime_operations
      where fixture_namespace = ${input.fixtureNamespace}
        and operation_id = ${input.turn.operationId}::uuid
        and room_id = ${input.turn.threadId}::uuid
        and actor_user_id = ${input.principalId}::uuid
    `);
    if (active.rows[0]?.active !== true) return { status: "denied" };
    const fence = operation.fence!.toString();
    const leaseExpiresAt = operation.leaseExpiresAt.toISOString();
    return {
      status: "authorized",
      proof: {
        operationId: identity.operationId,
        scopeKeyDigest: identity.scopeKeyDigest,
        snapshotId: identity.snapshotId,
        requestDigest: identity.requestDigest,
        executionFence: fence,
        authorityDigest: dispatchAuthorityDigestForCheckpoint(
          input,
          identity,
          loaded.caseId,
          loaded.view.relationshipId,
          fence,
          leaseExpiresAt,
          adoptedCheckpoint,
          sharedCaseMemoryDependencies,
        ),
        leaseExpiresAt,
      },
      operationalQuotaScope: `case:${loaded.caseId}`,
    };
  }

  const operation = loaded.mappingInput.authority.operation;
  if (
    operation.state !== "preparing" ||
    operation.fixtureNamespace !== input.fixtureNamespace ||
    operation.roomId !== input.turn.threadId ||
    operation.operationId !== input.turn.operationId ||
    operation.actorUserId !== input.principalId ||
    operation.operationKey !== input.turn.operationKey ||
    operation.requestDigest !== input.turn.requestDigest ||
    operation.workerId !== input.workerId ||
    operation.fence === null ||
    operation.fence.toString() !== input.turn.authority.fence ||
    operation.epoch.toString() !== input.turn.epoch ||
    operation.sourceMessageId !== input.turn.trigger.source.sourceId ||
    operation.triggerSeq.toString() !== input.turn.trigger.source.seq ||
    operation.readThroughSeq?.toString() !== input.turn.readThroughSeq ||
    operation.membershipRevision?.toString() !==
      input.turn.authority.membershipRevision ||
    operation.eligibilityRevision?.toString() !==
      input.turn.authority.eligibilityRevision ||
    operation.runtimeRevision !== input.turn.runtimeRevision ||
    operation.policyRevision !== input.turn.policyRevision ||
    operation.leaseExpiresAt === null ||
    operation.claimedRunStartedAt === null ||
    operation.executionAuthorityDigest === null
  ) {
    return { status: "denied" };
  }

  const caseMemory = sharedRuntimeRequiresCaseMemory(input.turn.runtimeRevision)
    ? await authorizeSharedCaseMemoryCapturesUsing(transaction, input, loaded)
    : { status: "authorized" as const, dependencies: null };
  if (caseMemory.status !== "authorized") {
    return { status: caseMemory.status };
  }
  if (
    (await checkSharedRuntimeRelationshipSupportUsing(
      transaction,
      operation.relationshipId,
      relationshipSupportPolicyDigest,
      readRelationshipSupportDigestUsing,
    )) !== "current"
  ) {
    return { status: "denied" };
  }
  const sharedCaseMemoryDependencies = caseMemory.dependencies;
  const setSharedCaseMemoryDependencies =
    sharedCaseMemoryDependencies === null
      ? sql.empty()
      : sql`, shared_case_memory_dependencies = ${JSON.stringify(sharedCaseMemoryDependencies)}::jsonb`;
  const sharedCaseMemoryDependenciesMustBeEmpty =
    sharedCaseMemoryDependencies === null
      ? sql.empty()
      : sql`and shared_case_memory_dependencies is null`;
  const transition = await transaction.execute<EffectPendingOperationRow>(sql`
    update shared_runtime_operations
    set state = 'effect_pending'
      ${setSharedCaseMemoryDependencies},
      relationship_support_policy_digest = ${relationshipSupportPolicyDigest},
      updated_at = clock_timestamp()
    where fixture_namespace = ${input.fixtureNamespace}
      and operation_id = ${input.turn.operationId}::uuid
      and room_id = ${input.turn.threadId}::uuid
      and case_id = ${loaded.caseId}::uuid
      and relationship_id = ${loaded.view.relationshipId}::uuid
      and actor_user_id = ${input.principalId}::uuid
      and execution_kind::text = 'conversation_runtime'
      and state = 'preparing'
      and worker_id = ${input.workerId}
      and fence = ${operation.fence.toString()}::bigint
      and epoch = ${operation.epoch.toString()}::bigint
      and read_through_seq = ${input.turn.readThroughSeq}::bigint
      and membership_revision = ${input.turn.authority.membershipRevision}::bigint
      and eligibility_revision = ${input.turn.authority.eligibilityRevision}::bigint
      and execution_authority_digest = ${operation.executionAuthorityDigest}
      ${sharedCaseMemoryDependenciesMustBeEmpty}
      and relationship_support_policy_digest is null
      and lease_expires_at = ${operation.leaseExpiresAt}
      and lease_expires_at > clock_timestamp()
      and claimed_run_started_at = ${operation.claimedRunStartedAt}
    returning fence::text as fence,
      worker_id,
      lease_expires_at::text as lease_expires_at
  `);
  const transitioned = transition.rows[0];
  if (!transitioned) return { status: "denied" };
  const leaseTimestamp = Date.parse(transitioned.lease_expires_at);
  if (
    transitioned.fence !== operation.fence.toString() ||
    transitioned.worker_id !== input.workerId ||
    !Number.isFinite(leaseTimestamp)
  ) {
    return { status: "unavailable" };
  }
  const leaseExpiresAt = new Date(leaseTimestamp).toISOString();
  const proof: ConversationRuntimeAuthorityProof = {
    operationId: identity.operationId,
    scopeKeyDigest: identity.scopeKeyDigest,
    snapshotId: identity.snapshotId,
    requestDigest: identity.requestDigest,
    executionFence: transitioned.fence,
    authorityDigest: dispatchAuthorityDigestForCheckpoint(
      input,
      identity,
      loaded.caseId,
      loaded.view.relationshipId,
      transitioned.fence,
      leaseExpiresAt,
      adoptedCheckpoint,
      sharedCaseMemoryDependencies ?? undefined,
    ),
    leaseExpiresAt,
  };
  return {
    status: "authorized",
    proof,
    operationalQuotaScope: `case:${loaded.caseId}`,
  };
}

async function authorizeSharedRuntimePublicationWithCapturedInput(
  transaction: Transaction,
  input: SharedRuntimeDispatchAuthorityInput,
  identity: ConversationRuntimeAuthorizeIdentity,
  readRelationshipSupportDigestUsing?: SharedRuntimeRelationshipSupportDigestReader,
): Promise<SharedRuntimePublicationAuthorizationResult> {
  const registrationLookup = await loadRegistrationUsing(
    transaction,
    input.fixtureNamespace,
    input.turn.operationId,
  );
  if (registrationLookup.status !== "found") {
    return { status: "unavailable" };
  }
  const registration = registrationLookup.receipt;
  const nodeLookup = await loadConversationRuntimeNodeUsing(
    transaction,
    input.fixtureNamespace,
    registration,
    identity.nodeId,
  );
  if (nodeLookup.status !== "found") {
    return { status: "unavailable" };
  }
  const node = nodeLookup.node;
  const firstConversation = registrationMatchesFirstConversation(
    input,
    identity,
    registration,
    node,
  );
  const summaryContinuation = registrationMatchesSummaryContinuation(
    input,
    identity,
    registration,
    node,
  );
  const toolContinuation = registrationMatchesToolContinuation(
    input,
    identity,
    registration,
    node,
  );
  if (!firstConversation && !summaryContinuation && !toolContinuation) {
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
  if (toolContinuation) {
    if (node.predecessorNodeId === null) return { status: "denied" };
    const predecessorStatus = await validateCompletedToolPredecessorUsing(
      transaction,
      input.fixtureNamespace,
      input.turn.operationId,
      registration,
      node.predecessorNodeId,
      node.ordinal,
    );
    if (predecessorStatus === "unavailable") {
      return { status: "unavailable" };
    }
    if (predecessorStatus !== "valid") return { status: "denied" };
  }

  const loaded = await loadSharedRuntimeSourceViewUsing(transaction, {
    fixtureNamespace: input.fixtureNamespace,
    principalId: input.principalId,
    turn: input.turn,
  });
  if (loaded.status === "denied") return { status: "denied" };
  if (loaded.status === "changed") return { status: "authority_changed" };
  if (loaded.status !== "available") return { status: "unavailable" };
  const assessment = assessCanonicalSourceView(
    { principalId: input.principalId, turn: input.turn },
    loaded.view,
  );
  if (assessment.status === "denied") return { status: "denied" };
  if (assessment.status === "unavailable") {
    return assessment.reason === "authority_changed"
      ? { status: "authority_changed" }
      : { status: "unavailable" };
  }
  if (
    loaded.view.threadId !== input.turn.threadId ||
    loaded.view.mode !== "shared" ||
    loaded.view.epoch !== input.turn.epoch ||
    loaded.view.relationshipId === null ||
    loaded.view.authority.membershipRevision !==
      input.turn.authority.membershipRevision ||
    loaded.view.authority.eligibilityRevision !==
      input.turn.authority.eligibilityRevision ||
    loaded.view.authority.continuityEpoch !==
      input.turn.authority.continuityEpoch ||
    loaded.view.authority.fence !== input.turn.authority.fence ||
    !dispatchInputMatchesSourceView(
      input,
      identity,
      loaded.view.relationshipId,
      assessment,
      loaded,
      true,
      sharedRuntimeRequiresCaseMemory(input.turn.runtimeRevision),
    )
  ) {
    return { status: "authority_changed" };
  }

  let adoptedCheckpoint: AdoptedCheckpointAuthority | null;
  if (summaryContinuation) {
    const adopted = await readAdoptedSummaryContinuationUsing(
      transaction,
      input,
      registration,
      node,
    );
    if (adopted.status === "unavailable") return { status: "unavailable" };
    if (adopted.status !== "valid") return { status: "authority_changed" };
    adoptedCheckpoint = {
      checkpoint: adopted.checkpoint,
      generationProof: adopted.generationProof,
    };
  } else {
    const adopted = await readAdoptedCheckpointUsing(transaction, input);
    if (adopted.status === "unavailable") return { status: "unavailable" };
    if (adopted.status !== "valid") return { status: "authority_changed" };
    adoptedCheckpoint = adopted.checkpoint;
  }

  const [operation] = await transaction
    .select()
    .from(sharedRuntimeOperations)
    .where(
      and(
        eq(sharedRuntimeOperations.fixtureNamespace, input.fixtureNamespace),
        eq(sharedRuntimeOperations.operationId, input.turn.operationId),
        eq(sharedRuntimeOperations.roomId, input.turn.threadId),
        eq(sharedRuntimeOperations.actorUserId, input.principalId),
      ),
    )
    .limit(1);
  const capturedOperation = loaded.mappingInput.authority.operation;
  if (
    !operation ||
    operation.state !== "effect_pending" ||
    operation.executionKind !== "conversation_runtime" ||
    operation.fixtureNamespace !== input.fixtureNamespace ||
    operation.roomId !== input.turn.threadId ||
    operation.caseId !== loaded.caseId ||
    operation.relationshipId !== loaded.view.relationshipId ||
    operation.operationId !== input.turn.operationId ||
    operation.actorUserId !== input.principalId ||
    operation.operationKey !== input.turn.operationKey ||
    operation.requestDigest !== input.turn.requestDigest ||
    operation.workerId !== input.workerId ||
    operation.fence?.toString() !== input.turn.authority.fence ||
    operation.epoch.toString() !== input.turn.epoch ||
    operation.sourceMessageId !== input.turn.trigger.source.sourceId ||
    operation.triggerSeq.toString() !== input.turn.trigger.source.seq ||
    operation.readThroughSeq?.toString() !== input.turn.readThroughSeq ||
    operation.membershipRevision?.toString() !==
      input.turn.authority.membershipRevision ||
    operation.eligibilityRevision?.toString() !==
      input.turn.authority.eligibilityRevision ||
    operation.runtimeRevision !== input.turn.runtimeRevision ||
    operation.policyRevision !== input.turn.policyRevision ||
    operation.executionAuthorityDigest === null ||
    !(operation.leaseExpiresAt instanceof Date) ||
    !(operation.claimedRunStartedAt instanceof Date) ||
    operation.state !== capturedOperation.state ||
    operation.workerId !== capturedOperation.workerId ||
    operation.fence?.toString() !== capturedOperation.fence?.toString() ||
    operation.leaseExpiresAt.getTime() !==
      capturedOperation.leaseExpiresAt?.getTime() ||
    operation.claimedRunStartedAt.getTime() !==
      capturedOperation.claimedRunStartedAt?.getTime() ||
    operation.executionAuthorityDigest !==
      capturedOperation.executionAuthorityDigest
  ) {
    return { status: "authority_changed" };
  }
  let sharedCaseMemoryDependencies:
    readonly SharedCaseMemoryDependency[] | undefined;
  if (sharedRuntimeRequiresCaseMemory(input.turn.runtimeRevision)) {
    const captures = input.scope.sharedCaseMemory;
    const dependencies = operation.sharedCaseMemoryDependencies;
    if (captures === undefined) return { status: "denied" };
    if (dependencies === null) return { status: "unavailable" };
    if (
      !isDeepStrictEqual(
        dependencies,
        captures.map(
          ({ itemId, itemVersion, approvalReceiptId, contentHash }) => ({
            itemId,
            itemVersion,
            approvalReceiptId,
            contentHash,
          }),
        ),
      )
    ) {
      return { status: "denied" };
    }
    const currentMemory = await authorizeSharedCaseMemoryCapturesUsing(
      transaction,
      {
        fixtureNamespace: input.fixtureNamespace,
        turn: input.turn,
        scope: input.scope,
      },
      loaded,
    );
    if (currentMemory.status === "unavailable") {
      return { status: "unavailable" };
    }
    if (currentMemory.status !== "authorized") {
      const participantIds = input.turn.participants;
      const firstParticipant = participantIds[0];
      const secondParticipant = participantIds[1];
      if (
        participantIds.length !== 2 ||
        firstParticipant === undefined ||
        secondParticipant === undefined ||
        firstParticipant === secondParticipant
      ) {
        return { status: "denied" };
      }
      const currentTime = await readDatabaseClockUsing(transaction);
      if (!currentTime) return { status: "unavailable" };
      const storedStatus = await readStoredSharedCaseMemoryAuthorityUsing(
        transaction,
        {
          fixtureNamespace: input.fixtureNamespace,
          roomId: input.turn.threadId,
          relationshipId: loaded.view.relationshipId,
          caseId: loaded.caseId,
          participantUserIds: [firstParticipant, secondParticipant],
          dependencies,
          currentTime,
        },
      );
      if (storedStatus === "changed") {
        return { status: "authority_changed" };
      }
      return storedStatus === "unavailable"
        ? { status: "unavailable" }
        : { status: "denied" };
    }
    if (!isDeepStrictEqual(currentMemory.dependencies, dependencies)) {
      return { status: "denied" };
    }
    sharedCaseMemoryDependencies = dependencies;
  }
  const supportDigest = operation.relationshipSupportPolicyDigest;
  if (supportDigest !== (input.scope.relationshipSupportPolicyDigest ?? null)) {
    return { status: "denied" };
  }
  const supportAuthority = await checkSharedRuntimeRelationshipSupportUsing(
    transaction,
    operation.relationshipId,
    supportDigest,
    readRelationshipSupportDigestUsing,
  );
  if (supportAuthority !== "current") {
    return {
      status:
        supportAuthority === "changed" ? "authority_changed" : "unavailable",
    };
  }
  const liveLease = await transaction.execute<{ active: boolean }>(sql`
    select lease_expires_at > clock_timestamp() as active
    from shared_runtime_operations
    where fixture_namespace = ${input.fixtureNamespace}
      and operation_id = ${input.turn.operationId}::uuid
      and room_id = ${input.turn.threadId}::uuid
      and actor_user_id = ${input.principalId}::uuid
      and state = 'effect_pending'
      and worker_id = ${input.workerId}
      and fence = ${operation.fence!.toString()}::bigint
      and claimed_run_started_at = ${operation.claimedRunStartedAt}
  `);
  if (liveLease.rows[0]?.active !== true) {
    return { status: "authority_changed" };
  }
  const executionFence = operation.fence!.toString();
  const leaseExpiresAt = operation.leaseExpiresAt.toISOString();
  return {
    status: "authorized",
    proof: {
      operationId: identity.operationId,
      scopeKeyDigest: identity.scopeKeyDigest,
      snapshotId: identity.snapshotId,
      requestDigest: identity.requestDigest,
      executionFence,
      authorityDigest: dispatchAuthorityDigestForCheckpoint(
        input,
        identity,
        loaded.caseId,
        loaded.view.relationshipId,
        executionFence,
        leaseExpiresAt,
        adoptedCheckpoint,
        sharedCaseMemoryDependencies,
      ),
      leaseExpiresAt,
    },
    caseId: loaded.caseId,
    relationshipId: loaded.view.relationshipId,
    operation: capturedOperation,
    eligibleRefs: assessment.eligibleRefs,
  };
}

export async function authorizeSharedRuntimePublicationUsing(
  transaction: ConversationRuntimeTransaction,
  untrustedInput: unknown,
  untrustedIdentity: unknown,
  readRelationshipSupportDigestUsing?: SharedRuntimeRelationshipSupportDigestReader,
): Promise<SharedRuntimePublicationAuthorizationResult> {
  const captured = captureDispatchAuthority(untrustedInput, untrustedIdentity);
  if (
    captured === null ||
    captured.input.turn.mode !== "shared" ||
    captured.input.principalId !== captured.input.turn.actorId ||
    captured.identity.operationId !== captured.input.turn.operationId
  ) {
    return { status: "denied" };
  }
  try {
    return await authorizeSharedRuntimePublicationWithCapturedInput(
      transaction,
      captured.input,
      captured.identity,
      readRelationshipSupportDigestUsing,
    );
  } catch {
    return { status: "unavailable" };
  }
}

export async function authorizeSharedRuntimeCompactionDispatchUsing(
  transaction: ConversationRuntimeTransaction,
  untrustedInput: unknown,
  untrustedIdentity: unknown,
  readRelationshipSupportDigestUsing?: SharedRuntimeRelationshipSupportDigestReader,
): Promise<ConversationRuntimeAuthorityPortResult> {
  const captured = captureCompactionDispatchAuthority(
    untrustedInput,
    untrustedIdentity,
  );
  if (captured === null) return { status: "denied" };
  try {
    return await authorizeSharedRuntimeCompactionDispatchWithCapturedInput(
      transaction,
      captured.input,
      captured.identity,
      readRelationshipSupportDigestUsing,
    );
  } catch {
    return { status: "unavailable" };
  }
}

export async function authorizeSharedRuntimeDispatchUsing(
  transaction: ConversationRuntimeTransaction,
  untrustedInput: unknown,
  untrustedIdentity: unknown,
  readCaseBriefForContextUsing: SharedRuntimeCaseBriefContextReader,
  readRelationshipSupportDigestUsing?: SharedRuntimeRelationshipSupportDigestReader,
): Promise<ConversationRuntimeAuthorityPortResult> {
  const captured = captureDispatchAuthority(untrustedInput, untrustedIdentity);
  if (captured === null) return { status: "denied" };
  if (
    captured.input.turn.mode !== "shared" ||
    captured.input.principalId !== captured.input.turn.actorId ||
    captured.identity.operationId !== captured.input.turn.operationId
  ) {
    return { status: "denied" };
  }
  try {
    return await authorizeSharedRuntimeDispatchWithCapturedInput(
      transaction,
      captured.input,
      captured.identity,
      readCaseBriefForContextUsing,
      readRelationshipSupportDigestUsing,
    );
  } catch {
    return { status: "unavailable" };
  }
}
