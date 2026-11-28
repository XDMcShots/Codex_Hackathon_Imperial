import { createHash, randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";

import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";

import { assessCanonicalSourceView } from "@/server/ai/conversation-runtime/canonical-source-reader";
import {
  contextSnapshotSchema,
  scopeProjectionSchema,
} from "@/server/ai/conversation-runtime/contracts/context";
import type { ConversationRuntimeAttemptAdmissionReceipt } from "@/server/ai/conversation-runtime/contracts/attempt-admission";
import type { ConversationRuntimeNodeRegistrationReceipt } from "@/server/ai/conversation-runtime/contracts/node-registration";
import {
  conversationProviderOutcomeSchema,
  type ConversationProviderOutcome,
} from "@/server/ai/conversation-runtime/contracts/outcome";
import {
  turnIdentitySchema,
  type SourceRef,
} from "@/server/ai/conversation-runtime/contracts/turn";
import { privateConversationOperationAuthorityContract } from "@/server/ai/contracts/private-conversation-operation-authority";
import {
  personalCompanionOutputFormatName,
  personalTodoOutputFormatName,
} from "@/server/ai/conversation-runtime/private-product-output";
import type { EmorapyDatabase } from "@/server/data/database";
import {
  privateRuntimeOperations,
  privateRuntimePublications,
  privateRuntimeThreadHeads,
} from "@/server/data/schema/private-runtime";
import {
  privateMessages,
  privateModelMessageDependencies,
  privateModelRuns,
  privateThreadContextAuthorities,
  privateThreads,
} from "@/server/data/schema/private";
import { providerExposureAttempts } from "@/server/data/schema/provider-operation";
import {
  providerRuntimeNodeBindings,
  providerRuntimePublicationBindings,
} from "@/server/data/schema/provider-runtime";
import {
  capturePrivateRuntimeDispatchInput,
  privateRuntimeDispatchAuthorityDigest,
  type CapturedPrivateRuntimeDispatch,
} from "./private-runtime-dispatch-authority";
import { mapPrivateRuntimePublicationRow } from "./private-runtime-publication-read-model";
import {
  resolvePersonalChatModule,
  resolvePersonalTodoCandidate,
} from "./personal-chat-module";
import { getSupportWorkspace } from "@/server/domain/support-workspace/support-workspace";
import type { PersonalTodoAction } from "@/shared/contracts/personal-chat-todo";
import { loadPrivateSourceViewUsing } from "./private-runtime-source-read-port";
import { loadPrivateRuntimeEffectivePreferenceProjectionUsing } from "./private-runtime-preference-projection";
import { captureOrMatchPrivateRuntimePreferenceDependenciesUsing } from "./private-runtime-preference-dependencies";
import {
  supportsPrivateRuntimeMemory,
  supportsPrivateRuntimePreferences,
} from "./private-runtime-capabilities";
import { checkPrivateRuntimeMemoryProjectionUsing } from "./private-runtime-memory-authority";
import { captureOrMatchPrivateRuntimeMemoryDependenciesUsing } from "./private-runtime-memory-dependencies";
import {
  conversationRuntimeOutcomeMatchesFirstTerminal,
  readConversationRuntimeAttemptUsing,
} from "@/server/runtime/conversation-runtime-attempt-service";
import {
  loadConversationRuntimeNodeUsing,
  loadRegistrationUsing,
} from "@/server/runtime/conversation-runtime-operation-service";

const uuidSchema = z.uuid();
const idSchema = z
  .string()
  .min(1)
  .refine((value) => value.trim().length > 0);
const digestSchema = z.string().regex(/^[a-f0-9]{64}$/);
const readStampSchema = z
  .object({
    viewDigest: digestSchema,
    readThroughSeq: z.string().regex(/^(0|[1-9][0-9]*)$/),
  })
  .strict();

const publishInputSchema = z
  .object({
    principalId: uuidSchema,
    workerId: idSchema,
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

type Transaction = Parameters<Parameters<EmorapyDatabase["transaction"]>[0]>[0];
type PublishInput = z.infer<typeof publishInputSchema>;
type ReplyPublishInput = Omit<PublishInput, "outcome"> & {
  outcome: Extract<ConversationProviderOutcome, { kind: "reply" }>;
};
type PublicationStatus =
  | "invalid_input"
  | "denied"
  | "not_found"
  | "conflict"
  | "authority_changed"
  | "unavailable";

export type CreatePrivateRuntimePublicationStoreOptions = Readonly<{
  database: EmorapyDatabase;
  fixtureNamespace: string;
  supportedPublicationRuntimeRevisions: readonly string[];
  createId?: () => string;
}>;

export type PrivateRuntimePublicationStoreResult =
  | Readonly<{
      status: "published" | "replayed";
      receipt: ReturnType<typeof mapPrivateRuntimePublicationRow>;
      outputMessageId: string;
    }>
  | Readonly<{ status: PublicationStatus }>;

export type PrivateRuntimePublicationReadResult =
  | Readonly<{
      status: "found";
      receipt: ReturnType<typeof mapPrivateRuntimePublicationRow>;
      outputMessageId: string;
      provider: Readonly<{
        node: ConversationRuntimeNodeRegistrationReceipt;
        attempt: ConversationRuntimeAttemptAdmissionReceipt;
      }>;
    }>
  | Readonly<{ status: "not_found" | "denied" | "unavailable" }>;

class AbortPublication extends Error {
  constructor(readonly status: PublicationStatus) {
    super(status);
    this.name = "AbortPublication";
  }
}

function abort(status: PublicationStatus): never {
  throw new AbortPublication(status);
}

function capturePublishInput(untrusted: unknown): PublishInput | null {
  let cloned: unknown;
  try {
    cloned = structuredClone(untrusted);
  } catch {
    return null;
  }
  try {
    const parsed = publishInputSchema.safeParse(cloned);
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

function dispatchIdentityFromNode(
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

function dispatchInputFromPublish(
  input: PublishInput,
  fixtureNamespace: string,
  supportedPublicationRuntimeRevisions: readonly string[],
) {
  return {
    fixtureNamespace,
    principalId: input.principalId,
    workerId: input.workerId,
    turn: input.turn,
    scope: input.scope,
    snapshot: input.snapshot,
    readStamp: input.readStamp,
    supportedPublicationRuntimeRevisions,
  };
}

function exactSubset(
  cited: readonly SourceRef[],
  dependencies: readonly SourceRef[],
): boolean {
  return cited.every((ref) =>
    dependencies.some((dependency) => isDeepStrictEqual(ref, dependency)),
  );
}

function sha256Utf8(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

async function databaseNowUsing(
  transaction: Transaction,
): Promise<Date | undefined> {
  const result = await transaction.execute<{ milliseconds: string }>(
    sql`select floor(extract(epoch from date_trunc('milliseconds', clock_timestamp())) * 1000)::bigint::text as milliseconds`,
  );
  const milliseconds = result.rows[0]?.milliseconds;
  if (!milliseconds || !/^(0|[1-9][0-9]{0,15})$/.test(milliseconds)) {
    return undefined;
  }
  const number = Number(milliseconds);
  const date = new Date(number);
  return Number.isSafeInteger(number) && date.getTime() === number
    ? date
    : undefined;
}

function sameDate(left: Date | null, right: Date | null): boolean {
  return left === null
    ? right === null
    : right !== null && left.getTime() === right.getTime();
}

function sourceRowMatchesRef(
  row: typeof privateMessages.$inferSelect,
  ref: SourceRef,
): boolean {
  const authorMatches =
    ref.author.kind === "human"
      ? row.authorType === "human" &&
        ref.author.actorId === row.ownerUserId &&
        row.futureModelUseState === "eligible" &&
        row.futureModelUseVersion.toString() === ref.eligibilityRevision
      : ref.author.kind === "assistant" &&
        ref.author.actorId === null &&
        row.authorType === "private_ai" &&
        row.futureModelUseState === "legacy_unknown" &&
        row.futureModelUseVersion === 0;
  return (
    row.id === ref.sourceId &&
    row.threadId === ref.threadId &&
    row.version.toString() === ref.revision &&
    row.threadSequence.toString() === ref.seq &&
    row.status === "committed" &&
    authorMatches
  );
}

function authorityDigestMatches(
  captured: CapturedPrivateRuntimeDispatch,
  executionFence: string,
  leaseExpiresAt: string,
  expectedDigest: string,
): boolean {
  return (
    privateRuntimeDispatchAuthorityDigest(
      captured.input,
      captured.identity,
      executionFence,
      leaseExpiresAt,
      captured.input.readStamp.viewDigest,
    ) === expectedDigest
  );
}

function publicationMatchesInput(
  receipt: ReturnType<typeof mapPrivateRuntimePublicationRow>,
  input: PublishInput,
  outputMessageId: string,
  outputSeq: string,
): boolean {
  return (
    receipt.schemaVersion === "private_runtime_publication/1" &&
    receipt.fixtureNamespace.length > 0 &&
    receipt.ownerId === input.principalId &&
    receipt.threadId === input.turn.threadId &&
    receipt.epoch === input.turn.epoch &&
    receipt.runId === input.turn.operationId &&
    receipt.trigger.sourceId === input.turn.trigger.source.sourceId &&
    isDeepStrictEqual(receipt.trigger, input.turn.trigger.source) &&
    receipt.runtimeRevision === input.turn.runtimeRevision &&
    receipt.sourceManifestDigest === input.snapshot.manifestDigest &&
    isDeepStrictEqual(receipt.dependencies, input.snapshot.dependencies) &&
    receipt.state === "published" &&
    receipt.output.sourceId === outputMessageId &&
    receipt.output.seq === outputSeq
  );
}

export function createPrivateRuntimePublicationStore(
  options: CreatePrivateRuntimePublicationStoreOptions,
) {
  const fixtureNamespace = options.fixtureNamespace;
  const supportedPublicationRuntimeRevisions = Object.freeze([
    ...options.supportedPublicationRuntimeRevisions,
  ]);
  const createId = options.createId ?? randomUUID;
  const optionsValid =
    fixtureNamespace.trim().length > 0 &&
    fixtureNamespace.length <= 128 &&
    supportedPublicationRuntimeRevisions.length > 0 &&
    supportedPublicationRuntimeRevisions.every(
      (revision) => revision.trim().length > 0,
    );

  async function publishedReceiptUsing(
    transaction: Transaction,
    input: ReplyPublishInput,
    receiptId: string,
  ): Promise<Readonly<{
    receipt: ReturnType<typeof mapPrivateRuntimePublicationRow>;
    outputMessageId: string;
  }> | null> {
    const [row] = await transaction
      .select()
      .from(privateRuntimePublications)
      .where(
        and(
          eq(privateRuntimePublications.fixtureNamespace, fixtureNamespace),
          eq(privateRuntimePublications.receiptId, receiptId),
          eq(privateRuntimePublications.ownerUserId, input.principalId),
          eq(privateRuntimePublications.threadId, input.turn.threadId),
        ),
      )
      .limit(1);
    if (!row) return null;
    let receipt: ReturnType<typeof mapPrivateRuntimePublicationRow>;
    try {
      receipt = mapPrivateRuntimePublicationRow(row);
    } catch {
      return null;
    }
    const [message] = await transaction
      .select()
      .from(privateMessages)
      .where(
        and(
          eq(privateMessages.fixtureNamespace, fixtureNamespace),
          eq(privateMessages.ownerUserId, input.principalId),
          eq(privateMessages.threadId, input.turn.threadId),
          eq(privateMessages.id, row.outputMessageId),
        ),
      )
      .limit(1);
    if (
      !message ||
      message.authorType !== "private_ai" ||
      message.modelRunId !== input.turn.operationId ||
      message.status !== "committed" ||
      message.content !== input.outcome.reply.text ||
      message.threadSequence.toString() !== receipt.output.seq ||
      message.version.toString() !== receipt.output.revision ||
      message.replyToTriggerOrdinal === null ||
      !publicationMatchesInput(
        receipt,
        input,
        row.outputMessageId,
        message.threadSequence.toString(),
      )
    ) {
      return null;
    }
    return { receipt, outputMessageId: row.outputMessageId };
  }

  async function replayExistingUsing(
    transaction: Transaction,
    input: ReplyPublishInput,
    attemptId: string,
    registration: Extract<
      Awaited<ReturnType<typeof loadRegistrationUsing>>,
      { status: "found" }
    >["receipt"],
    node: ConversationRuntimeNodeRegistrationReceipt,
    captured: CapturedPrivateRuntimeDispatch,
  ): Promise<PrivateRuntimePublicationStoreResult> {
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
      attemptRead.receipt.nativeState.publicationOutcome !== "published" ||
      !conversationRuntimeOutcomeMatchesFirstTerminal(
        input.outcome,
        attemptRead.receipt,
        node.profile,
      )
    ) {
      abort("conflict");
    }
    const binding = attemptRead.receipt.publicationBinding;
    if (
      binding.publicationKind !== "personal_reply" ||
      !authorityDigestMatches(
        captured,
        attemptRead.receipt.admission.authorityProof.executionFence,
        attemptRead.receipt.admission.authorityProof.leaseExpiresAt,
        attemptRead.receipt.admission.authorityProof.authorityDigest,
      )
    ) {
      abort("conflict");
    }
    const publication = await publishedReceiptUsing(
      transaction,
      input,
      binding.publicationReceiptId,
    );
    if (publication === null) abort("conflict");
    return {
      status: "replayed",
      receipt: publication.receipt,
      outputMessageId: publication.outputMessageId,
    };
  }

  async function publish(
    untrustedInput: unknown,
  ): Promise<PrivateRuntimePublicationStoreResult> {
    if (!optionsValid) return { status: "unavailable" };
    const input = capturePublishInput(untrustedInput);
    if (input === null) return { status: "invalid_input" };
    if (
      input.turn.mode !== "personal" ||
      input.turn.actorId !== input.principalId ||
      input.turn.participants.length !== 1 ||
      input.turn.participants[0] !== input.principalId ||
      input.turn.trigger.kind !== "personal_send"
    ) {
      return { status: "denied" };
    }
    const outcome = input.outcome;
    if (outcome.kind !== "reply") return { status: "conflict" };
    const replyInput: ReplyPublishInput = { ...input, outcome };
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
      !exactSubset(
        replyInput.outcome.reply.citedSourceRefs,
        input.snapshot.dependencies,
      )
    ) {
      return { status: "conflict" };
    }

    try {
      return await options.database.transaction(async (transaction) => {
        await transaction.execute(
          sql`SET TRANSACTION ISOLATION LEVEL READ COMMITTED`,
        );
        const registrationLookup = await loadRegistrationUsing(
          transaction,
          fixtureNamespace,
          input.turn.operationId,
        );
        if (registrationLookup.status === "not_found") abort("not_found");
        if (registrationLookup.status === "foreign_lane") abort("not_found");
        if (registrationLookup.status !== "found") abort("unavailable");
        const registration = registrationLookup.receipt;
        if (registration.operationId !== input.turn.operationId) {
          abort("conflict");
        }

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
          node.binding.requestKind !== "conversation" ||
          (node.purpose !== "reply" && node.purpose !== "tool_continuation") ||
          node.purpose !== replyInput.outcome.observation.purpose ||
          node.snapshotId !== input.snapshot.snapshotId ||
          attemptRow.nodeId !== node.nodeId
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
        const responseFormat = node.profile.profile.modelProfile.responseFormat;
        const hasTodoOutput = responseFormat === personalTodoOutputFormatName;
        const hasCompanionOutput =
          hasTodoOutput || responseFormat === personalCompanionOutputFormatName;
        if (
          hasCompanionOutput !==
            (outcome.reply.offerHumanSupport !== undefined) ||
          hasTodoOutput !== (outcome.reply.todoAction !== undefined)
        ) {
          abort("conflict");
        }
        const identity = dispatchIdentityFromNode(registration, node);
        const dispatchInput = dispatchInputFromPublish(
          input,
          fixtureNamespace,
          supportedPublicationRuntimeRevisions,
        );
        const captured = capturePrivateRuntimeDispatchInput(
          dispatchInput,
          identity,
        );
        if (captured === null) abort("conflict");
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
          return replayExistingUsing(
            transaction,
            replyInput,
            attemptRow.attemptId,
            registration,
            node,
            captured,
          );
        }

        const [thread] = await transaction
          .select()
          .from(privateThreads)
          .where(
            and(
              eq(privateThreads.fixtureNamespace, fixtureNamespace),
              eq(privateThreads.id, input.turn.threadId),
            ),
          )
          .for("update")
          .limit(1);
        if (!thread) abort("not_found");
        if (thread.ownerUserId !== input.principalId) abort("denied");

        const [authority] = await transaction
          .select()
          .from(privateThreadContextAuthorities)
          .where(
            and(
              eq(
                privateThreadContextAuthorities.fixtureNamespace,
                fixtureNamespace,
              ),
              eq(
                privateThreadContextAuthorities.ownerUserId,
                input.principalId,
              ),
              eq(privateThreadContextAuthorities.threadId, input.turn.threadId),
            ),
          )
          .for("update")
          .limit(1);
        if (!authority) abort("authority_changed");

        const [run] = await transaction
          .select()
          .from(privateModelRuns)
          .where(
            and(
              eq(privateModelRuns.fixtureNamespace, fixtureNamespace),
              eq(privateModelRuns.id, input.turn.operationId),
            ),
          )
          .for("update")
          .limit(1);
        if (!run) abort("not_found");
        if (run.ownerUserId !== input.principalId) abort("denied");

        const [head] = await transaction
          .select()
          .from(privateRuntimeThreadHeads)
          .where(
            and(
              eq(privateRuntimeThreadHeads.fixtureNamespace, fixtureNamespace),
              eq(privateRuntimeThreadHeads.threadId, input.turn.threadId),
            ),
          )
          .for("update")
          .limit(1);
        if (!head) abort("authority_changed");
        if (head.ownerUserId !== input.principalId) abort("denied");

        const [operation] = await transaction
          .select()
          .from(privateRuntimeOperations)
          .where(
            and(
              eq(privateRuntimeOperations.fixtureNamespace, fixtureNamespace),
              eq(privateRuntimeOperations.operationId, input.turn.operationId),
            ),
          )
          .for("update")
          .limit(1);
        if (!operation) abort("not_found");
        if (
          operation.ownerUserId !== input.principalId ||
          operation.threadId !== input.turn.threadId
        ) {
          abort("denied");
        }
        if (
          operation.fence === null ||
          !(operation.leaseExpiresAt instanceof Date) ||
          !(run.startedAt instanceof Date)
        ) {
          abort("authority_changed");
        }

        const operationMatchesTurn =
          thread.status === "active" &&
          thread.fixtureNamespace === fixtureNamespace &&
          operation.state === "effect_pending" &&
          operation.workerId === input.workerId &&
          operation.fence.toString() === input.turn.authority.fence &&
          head.fence === operation.fence &&
          operation.epoch.toString() === input.turn.epoch &&
          authority.continuityEpoch.toString() === input.turn.epoch &&
          authority.lifecycleVersion.toString() ===
            input.turn.authority.membershipRevision &&
          authority.eligibilityEpoch.toString() ===
            input.turn.authority.eligibilityRevision &&
          operation.sourceMessageId === input.turn.trigger.source.sourceId &&
          operation.triggerSeq.toString() === input.turn.trigger.source.seq &&
          operation.triggerRevision.toString() ===
            input.turn.trigger.source.revision &&
          operation.triggerEligibilityRevision.toString() ===
            input.turn.trigger.source.eligibilityRevision &&
          operation.readThroughSeq.toString() === input.turn.readThroughSeq &&
          operation.membershipRevision.toString() ===
            input.turn.authority.membershipRevision &&
          operation.eligibilityRevision.toString() ===
            input.turn.authority.eligibilityRevision &&
          operation.runtimeRevision === input.turn.runtimeRevision &&
          operation.policyRevision === input.turn.policyRevision &&
          run.threadId === input.turn.threadId &&
          run.sourceMessageId === input.turn.trigger.source.sourceId &&
          run.taskId === privateConversationOperationAuthorityContract.taskId &&
          run.status === "withheld" &&
          run.failureKind === "pending_execution" &&
          run.completedAt === null &&
          sameDate(operation.claimedRunStartedAt, run.startedAt) &&
          operation.leaseExpiresAt instanceof Date;
        if (!operationMatchesTurn) abort("authority_changed");
        const continuityEpoch = Number(operation.epoch);
        if (!Number.isSafeInteger(continuityEpoch) || continuityEpoch < 0) {
          abort("unavailable");
        }

        const loaded = await loadPrivateSourceViewUsing(transaction, {
          fixtureNamespace,
          principalId: input.principalId,
          turn: input.turn,
          supportedPublicationRuntimeRevisions,
          revokedAsChanged: true,
        });
        if (loaded.status === "denied") abort("denied");
        if (loaded.status === "changed") abort("authority_changed");
        if (loaded.status !== "available") {
          abort(
            loaded.reason === "authority_changed"
              ? "authority_changed"
              : "unavailable",
          );
        }
        const assessment = assessCanonicalSourceView(
          { principalId: input.principalId, turn: input.turn },
          loaded.view,
        );
        if (assessment.status === "denied") abort("denied");
        if (assessment.status !== "ready") {
          abort(
            assessment.reason === "authority_changed"
              ? "authority_changed"
              : "unavailable",
          );
        }
        if (
          assessment.viewDigest !== input.readStamp.viewDigest ||
          !isDeepStrictEqual(
            assessment.eligibleRefs,
            input.scope.dependencyRefs,
          ) ||
          !isDeepStrictEqual(
            assessment.eligibleRefs,
            input.snapshot.dependencies,
          )
        ) {
          abort("authority_changed");
        }

        if (supportsPrivateRuntimePreferences(input.turn.runtimeRevision)) {
          const freshPreferences =
            await loadPrivateRuntimeEffectivePreferenceProjectionUsing(
              transaction,
              fixtureNamespace,
              input.principalId,
              input.turn.threadId,
              input.turn.epoch,
            );
          if (freshPreferences.status === "authority_changed") {
            abort("authority_changed");
          }
          if (freshPreferences.status !== "allowed") abort("unavailable");
          if (
            !isDeepStrictEqual(
              input.scope.profileProjections,
              freshPreferences.profileProjections,
            ) ||
            !isDeepStrictEqual(
              input.scope.authorityRevisions.profilePolicies,
              freshPreferences.profilePolicies,
            )
          ) {
            abort("authority_changed");
          }
          const dependencyBinding =
            await captureOrMatchPrivateRuntimePreferenceDependenciesUsing(
              transaction,
              {
                fixtureNamespace,
                ownerUserId: input.principalId,
                threadId: input.turn.threadId,
                operationId: input.turn.operationId,
                startedAt: run.startedAt,
                capture: false,
                dependencies: freshPreferences.dependencies,
              },
            );
          if (dependencyBinding.status === "unavailable") abort("unavailable");
          if (dependencyBinding.status === "changed") {
            abort("authority_changed");
          }
        }

        if (supportsPrivateRuntimeMemory(input.turn.runtimeRevision)) {
          const memoryProjections = input.scope.memoryProjections;
          if (memoryProjections === undefined) abort("unavailable");
          const memoryCheck = await checkPrivateRuntimeMemoryProjectionUsing(
            transaction,
            {
              fixtureNamespace,
              ownerUserId: input.principalId,
              threadId: input.turn.threadId,
              expectedContinuityEpoch: input.turn.epoch,
              memoryProjections,
              lockSources: true,
            },
          );
          if (memoryCheck.status === "changed") abort("authority_changed");
          if (memoryCheck.status !== "current") abort("unavailable");

          const dependencyBinding =
            await captureOrMatchPrivateRuntimeMemoryDependenciesUsing(
              transaction,
              {
                fixtureNamespace,
                ownerUserId: input.principalId,
                threadId: input.turn.threadId,
                operationId: input.turn.operationId,
                startedAt: run.startedAt,
                capture: false,
                memoryProjections,
              },
            );
          if (dependencyBinding.status === "unavailable") {
            abort("unavailable");
          }
          if (dependencyBinding.status === "changed") {
            abort("authority_changed");
          }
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
        if (
          attemptReceipt.admission.attemptId !== attemptRow.attemptId ||
          attemptReceipt.admission.nodeId !== node.nodeId ||
          replyInput.outcome.reply.attemptId !==
            attemptReceipt.admission.attemptId ||
          attemptReceipt.admission.purpose !== node.purpose ||
          attemptReceipt.admission.ordinal !== node.ordinal ||
          attemptReceipt.admission.snapshotId !== node.snapshotId ||
          attemptReceipt.firstTerminal === null ||
          attemptReceipt.firstTerminal.payload.source !== "provider" ||
          attemptReceipt.firstTerminal.payload.outcomeKind !== "reply" ||
          attemptReceipt.nativeState.providerOutcome !== "runtime_known" ||
          attemptReceipt.nativeState.validationOutcome !== "validated" ||
          attemptReceipt.nativeState.publicationOutcome !== "withheld" ||
          attemptReceipt.publicationBinding !== null ||
          !conversationRuntimeOutcomeMatchesFirstTerminal(
            replyInput.outcome,
            attemptReceipt,
            node.profile,
          )
        ) {
          abort("conflict");
        }
        const observation = replyInput.outcome.observation;
        if (
          observation.operationId !== operation.operationId ||
          observation.attemptId !== attemptReceipt.admission.attemptId ||
          observation.purpose !== node.purpose ||
          observation.returnedModel === null ||
          !node.profile.profile.allowedReturnedModels.includes(
            observation.returnedModel,
          )
        ) {
          abort("conflict");
        }
        const authorityProof = attemptReceipt.admission.authorityProof;
        if (
          operation.fence.toString() !== authorityProof.executionFence ||
          !authorityDigestMatches(
            captured,
            authorityProof.executionFence,
            authorityProof.leaseExpiresAt,
            authorityProof.authorityDigest,
          )
        ) {
          abort("conflict");
        }

        const triggerMessage = loaded.mappingInput.model.messages.find(
          (message) => message.id === input.turn.trigger.source.sourceId,
        );
        if (
          !triggerMessage ||
          triggerMessage.authorType !== "human" ||
          triggerMessage.status !== "committed" ||
          triggerMessage.triggerOrdinal === null ||
          triggerMessage.version.toString() !==
            input.turn.trigger.source.revision ||
          triggerMessage.threadSequence.toString() !==
            input.turn.trigger.source.seq ||
          triggerMessage.futureModelUseState !== "eligible" ||
          triggerMessage.futureModelUseVersion.toString() !==
            input.turn.trigger.source.eligibilityRevision ||
          triggerMessage.contextSegmentId !== operation.contextSegmentId ||
          triggerMessage.continuityEpoch.toString() !== input.turn.epoch
        ) {
          abort("authority_changed");
        }

        const dependencyIds = input.snapshot.dependencies.map(
          (dependency) => dependency.sourceId,
        );
        const sourceRows = await transaction
          .select()
          .from(privateMessages)
          .where(
            and(
              eq(privateMessages.fixtureNamespace, fixtureNamespace),
              eq(privateMessages.ownerUserId, input.principalId),
              eq(privateMessages.threadId, input.turn.threadId),
              inArray(privateMessages.id, dependencyIds),
            ),
          )
          .orderBy(privateMessages.threadSequence, privateMessages.id);
        const sourceById = new Map(sourceRows.map((row) => [row.id, row]));
        const dependencyEntries = input.snapshot.dependencies.map(
          (reference, ordinal) => {
            const row = sourceById.get(reference.sourceId);
            if (
              !row ||
              !sourceRowMatchesRef(row, reference) ||
              row.threadSequence >= thread.version ||
              row.contextSegmentId !== operation.contextSegmentId ||
              row.continuityEpoch.toString() !== input.turn.epoch
            ) {
              abort("authority_changed");
            }
            return {
              row,
              dependency: {
                fixtureNamespace,
                runId: operation.operationId,
                messageId: row.id,
                messageVersion: row.version,
                ordinal,
                contentHash: sha256Utf8(row.content),
              },
            };
          },
        );
        const triggerSource = sourceById.get(triggerMessage.id);
        if (
          !triggerSource ||
          !input.snapshot.dependencies.some((reference) =>
            isDeepStrictEqual(reference, input.turn.trigger.source),
          ) ||
          BigInt(input.snapshot.dependencies.at(-1)?.seq ?? "0") >=
            BigInt(thread.version)
        ) {
          abort("authority_changed");
        }

        const [existingReceipt] = await transaction
          .select({ receiptId: privateRuntimePublications.receiptId })
          .from(privateRuntimePublications)
          .where(
            and(
              eq(privateRuntimePublications.fixtureNamespace, fixtureNamespace),
              eq(privateRuntimePublications.runId, operation.operationId),
            ),
          )
          .limit(1);
        if (existingReceipt) abort("conflict");

        const personalChatModule = hasCompanionOutput
          ? resolvePersonalChatModule(
              triggerSource.content,
              outcome.reply.offerHumanSupport,
            )
          : null;
        const todoCandidate =
          authority.contextMode === "ordinary" &&
          !outcome.reply.offerHumanSupport
            ? resolvePersonalTodoCandidate(
                triggerSource.content,
                outcome.reply.todoAction,
                personalChatModule,
              )
            : null;
        let personalTodoAction: PersonalTodoAction | null = null;
        if (todoCandidate) {
          const workspace = await getSupportWorkspace({ id: input.principalId })
            .readTodo()
            .catch(() => null);
          if (workspace) {
            personalTodoAction =
              todoCandidate.kind === "invite"
                ? todoCandidate
                : { ...todoCandidate, workspaceRevision: workspace.revision };
          }
        }

        const now = await databaseNowUsing(transaction);
        if (
          now === undefined ||
          operation.leaseExpiresAt.getTime() <= now.getTime() ||
          !Number.isSafeInteger(thread.version + 1)
        ) {
          abort("authority_changed");
        }
        const latencyMs = now.getTime() - run.startedAt.getTime();
        if (!Number.isSafeInteger(latencyMs) || latencyMs < 0) {
          abort("unavailable");
        }

        const publicationRevision = 1n;

        const receiptId = createId();
        const outputMessageId = createId();
        const [updatedRun] = await transaction
          .update(privateModelRuns)
          .set({
            promptVersion: input.turn.policyRevision,
            schemaVersion: replyInput.outcome.reply.schemaVersion,
            inputManifestHash: input.snapshot.manifestDigest,
            status: "validated",
            failureKind: null,
            returnedModel: observation.returnedModel,
            latencyMs,
            completedAt: now,
          })
          .where(
            and(
              eq(privateModelRuns.fixtureNamespace, fixtureNamespace),
              eq(privateModelRuns.ownerUserId, input.principalId),
              eq(privateModelRuns.threadId, input.turn.threadId),
              eq(privateModelRuns.id, operation.operationId),
              eq(privateModelRuns.status, "withheld"),
              eq(privateModelRuns.failureKind, "pending_execution"),
              eq(privateModelRuns.startedAt, run.startedAt),
              sql`${privateModelRuns.completedAt} is null`,
            ),
          )
          .returning({ id: privateModelRuns.id });
        if (!updatedRun) abort("authority_changed");

        const [createdMessage] = await transaction
          .insert(privateMessages)
          .values({
            id: outputMessageId,
            threadId: input.turn.threadId,
            ownerUserId: input.principalId,
            authorType: "private_ai",
            content: replyInput.outcome.reply.text,
            personalChatModule,
            personalTodoAction,
            clientMessageId: null,
            modelRunId: operation.operationId,
            status: "committed",
            threadSequence: thread.version,
            contextSegmentId: operation.contextSegmentId,
            continuityEpoch,
            triggerOrdinal: null,
            replyToTriggerOrdinal: triggerMessage.triggerOrdinal,
            futureModelUseState: "legacy_unknown",
            futureModelUseVersion: 0,
            contextAuthorityProvenance: "new_write",
            contextAuthorityRecordedAt: now,
            createdAt: now,
            version: 1,
            fixtureNamespace,
          })
          .returning({ id: privateMessages.id });
        if (!createdMessage) abort("unavailable");

        const [updatedThread] = await transaction
          .update(privateThreads)
          .set({ version: thread.version + 1, updatedAt: now })
          .where(
            and(
              eq(privateThreads.fixtureNamespace, fixtureNamespace),
              eq(privateThreads.ownerUserId, input.principalId),
              eq(privateThreads.id, input.turn.threadId),
              eq(privateThreads.version, thread.version),
              eq(privateThreads.status, "active"),
            ),
          )
          .returning({ id: privateThreads.id });
        if (!updatedThread) abort("authority_changed");

        const [createdReceipt] = await transaction
          .insert(privateRuntimePublications)
          .values({
            receiptId,
            fixtureNamespace,
            ownerUserId: input.principalId,
            threadId: input.turn.threadId,
            revision: publicationRevision,
            state: "published",
            contextSegmentId: operation.contextSegmentId,
            epoch: operation.epoch,
            runtimeRevision: operation.runtimeRevision,
            sourceManifestDigest: input.snapshot.manifestDigest,
            outputMessageId,
            outputRevision: 1n,
            outputSeq: BigInt(thread.version),
            runId: operation.operationId,
            trigger: input.turn.trigger.source,
            dependencies: input.snapshot.dependencies,
            createdAt: now,
            updatedAt: now,
          })
          .returning();
        if (!createdReceipt) abort("unavailable");

        await transaction
          .insert(privateModelMessageDependencies)
          .values(dependencyEntries.map(({ dependency }) => dependency));

        const [updatedOperation] = await transaction
          .update(privateRuntimeOperations)
          .set({ state: "completed", updatedAt: now })
          .where(
            and(
              eq(privateRuntimeOperations.fixtureNamespace, fixtureNamespace),
              eq(privateRuntimeOperations.ownerUserId, input.principalId),
              eq(privateRuntimeOperations.threadId, input.turn.threadId),
              eq(privateRuntimeOperations.operationId, operation.operationId),
              eq(privateRuntimeOperations.state, "effect_pending"),
              eq(privateRuntimeOperations.workerId, input.workerId),
              eq(privateRuntimeOperations.fence, operation.fence),
              eq(privateRuntimeOperations.claimedRunStartedAt, run.startedAt),
              sql`${privateRuntimeOperations.leaseExpiresAt} > clock_timestamp()`,
            ),
          )
          .returning({ operationId: privateRuntimeOperations.operationId });
        if (!updatedOperation) abort("authority_changed");

        const [updatedAttempt] = await transaction
          .update(providerExposureAttempts)
          .set({
            publicationOutcome: "published",
            publishedAt: now,
          })
          .where(
            and(
              eq(providerExposureAttempts.fixtureNamespace, fixtureNamespace),
              eq(
                providerExposureAttempts.attemptId,
                attemptReceipt.admission.attemptId,
              ),
              eq(providerExposureAttempts.providerOutcome, "runtime_known"),
              eq(providerExposureAttempts.validationOutcome, "validated"),
              eq(providerExposureAttempts.publicationOutcome, "withheld"),
              sql`${providerExposureAttempts.publishedAt} is null`,
            ),
          )
          .returning({ attemptId: providerExposureAttempts.attemptId });
        if (!updatedAttempt) abort("conflict");

        await transaction.insert(providerRuntimePublicationBindings).values({
          fixtureNamespace,
          attemptId: attemptReceipt.admission.attemptId,
          publicationKind: "personal_reply",
          publicationReceiptId: receiptId,
          resultEventDigest: attemptReceipt.firstTerminal.eventDigest,
          createdAt: now,
        });

        let receipt: ReturnType<typeof mapPrivateRuntimePublicationRow>;
        try {
          receipt = mapPrivateRuntimePublicationRow(createdReceipt);
        } catch {
          abort("unavailable");
        }
        return { status: "published", receipt, outputMessageId };
      });
    } catch (error) {
      if (error instanceof AbortPublication) return { status: error.status };
      return { status: "unavailable" };
    }
  }

  async function read(
    untrustedInput: unknown,
  ): Promise<PrivateRuntimePublicationReadResult> {
    if (!optionsValid) return { status: "unavailable" };
    let input: z.infer<typeof readInputSchema>;
    try {
      const parsed = readInputSchema.safeParse(structuredClone(untrustedInput));
      if (!parsed.success) return { status: "unavailable" };
      input = parsed.data;
    } catch {
      return { status: "unavailable" };
    }
    try {
      return await options.database.transaction(async (transaction) => {
        const registrationLookup = await loadRegistrationUsing(
          transaction,
          fixtureNamespace,
          input.operationId,
        );
        if (registrationLookup.status === "not_found") {
          return { status: "not_found" as const };
        }
        if (registrationLookup.status !== "found") {
          return { status: "unavailable" as const };
        }
        const [row] = await transaction
          .select()
          .from(privateRuntimePublications)
          .where(
            and(
              eq(privateRuntimePublications.fixtureNamespace, fixtureNamespace),
              eq(privateRuntimePublications.ownerUserId, input.principalId),
              eq(privateRuntimePublications.threadId, input.threadId),
              eq(privateRuntimePublications.runId, input.operationId),
            ),
          )
          .limit(1);
        if (!row) return { status: "not_found" as const };
        let receipt: ReturnType<typeof mapPrivateRuntimePublicationRow>;
        try {
          receipt = mapPrivateRuntimePublicationRow(row);
        } catch {
          return { status: "unavailable" as const };
        }
        const bindingRows = await transaction
          .select()
          .from(providerRuntimePublicationBindings)
          .where(
            and(
              eq(
                providerRuntimePublicationBindings.fixtureNamespace,
                fixtureNamespace,
              ),
              eq(
                providerRuntimePublicationBindings.publicationReceiptId,
                row.receiptId,
              ),
            ),
          )
          .limit(2);
        if (bindingRows.length !== 1) {
          return { status: "unavailable" as const };
        }
        const bindingRow = bindingRows[0];
        if (!bindingRow) return { status: "unavailable" as const };
        const [attemptRow] = await transaction
          .select()
          .from(providerExposureAttempts)
          .where(
            and(
              eq(providerExposureAttempts.fixtureNamespace, fixtureNamespace),
              eq(
                providerExposureAttempts.graphId,
                registrationLookup.receipt.graphId,
              ),
              eq(providerExposureAttempts.attemptId, bindingRow.attemptId),
            ),
          )
          .limit(1);
        if (!attemptRow) return { status: "unavailable" as const };
        const nodeLookup = await loadConversationRuntimeNodeUsing(
          transaction,
          fixtureNamespace,
          registrationLookup.receipt,
          attemptRow.nodeId,
        );
        if (nodeLookup.status !== "found") {
          return { status: "unavailable" as const };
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
              eq(
                providerRuntimeNodeBindings.graphId,
                registrationLookup.receipt.graphId,
              ),
            ),
          )
          .orderBy(desc(providerRuntimeNodeBindings.ordinal))
          .limit(1);
        if (tailNode?.nodeId !== nodeLookup.node.nodeId) {
          return { status: "unavailable" as const };
        }
        const attemptRead = await readConversationRuntimeAttemptUsing(
          transaction,
          {
            fixtureNamespace,
            operationId: input.operationId,
            nodeId: nodeLookup.node.nodeId,
          },
        );
        if (
          attemptRead.status !== "found" ||
          attemptRead.receipt.attemptId !== bindingRow.attemptId ||
          attemptRead.receipt.admission.nodeId !== nodeLookup.node.nodeId ||
          attemptRead.receipt.admission.ordinal !== nodeLookup.node.ordinal ||
          attemptRead.receipt.admission.purpose !== nodeLookup.node.purpose ||
          attemptRead.receipt.publicationBinding === null ||
          attemptRead.receipt.publicationBinding.publicationKind !==
            "personal_reply" ||
          attemptRead.receipt.publicationBinding.publicationReceiptId !==
            row.receiptId ||
          attemptRead.receipt.publicationBinding.resultEventDigest !==
            bindingRow.resultEventDigest ||
          attemptRead.receipt.nativeState.providerOutcome !== "runtime_known" ||
          attemptRead.receipt.nativeState.validationOutcome !== "validated" ||
          attemptRead.receipt.nativeState.publicationOutcome !== "published" ||
          attemptRead.receipt.firstTerminal?.payload.source !== "provider" ||
          attemptRead.receipt.firstTerminal.payload.outcomeKind !== "reply" ||
          (nodeLookup.node.purpose !== "reply" &&
            nodeLookup.node.purpose !== "tool_continuation") ||
          nodeLookup.node.binding.requestKind !== "conversation"
        ) {
          return { status: "unavailable" as const };
        }
        return {
          status: "found" as const,
          receipt,
          outputMessageId: row.outputMessageId,
          provider: {
            node: nodeLookup.node,
            attempt: attemptRead.receipt,
          },
        };
      });
    } catch {
      return { status: "unavailable" };
    }
  }

  return Object.freeze({ publish, read });
}
