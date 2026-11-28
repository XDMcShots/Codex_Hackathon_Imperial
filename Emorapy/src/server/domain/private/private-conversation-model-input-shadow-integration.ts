import type { ModelTaskExecutionResult } from "@/server/ai/pipeline/execute-model-task";
import type { ConversationWindowItem } from "@/server/ai/context/conversation-window";
import type { CompileModelInputVNextResult } from "@/server/ai/contracts/model-input-vnext-admission";
import { buildPrivateConversationShadowComparisonEvent } from "@/server/ai/contracts/model-input-vnext-shadow-comparison";
import { sha256Utf8 } from "@/server/ai/contracts/model-input-vnext-primitives";
import type { PrivateConversationMemoryDependency } from "@/server/domain/memory/private-conversation-memory-compiler";
import type { PrivateConversationModelInputAuthoritySnapshot } from "@/server/domain/private/private-conversation-model-input-authority-read-model";
import {
  compilePrivateConversationPreparedShadow,
  createPrivateConversationModelInputPreparation,
  projectPrivateConversationLegacyRequest,
  type PrivateConversationModelInputPreparation,
  type PrivateConversationShadowComparison,
} from "@/server/domain/private/private-conversation-model-input-preparation";
import type { PrivatePersonalContextCompilation } from "@/server/domain/personal-context/private-personal-context-compiler";

type AvailableMessage = Readonly<{
  id: string;
  content: string;
  version: number;
  threadSequence: number;
}>;

type IntegrationInput = Readonly<{
  namespace: string;
  operationId: string;
  ownerUserId: string;
  threadId: string;
  currentMessageId: string;
  legacyAuthorityVersion: number;
  selectedTranscript: readonly ConversationWindowItem[];
  availableMessages: readonly AvailableMessage[];
  confirmedMemory: readonly PrivateConversationMemoryDependency[];
  personalContext: PrivatePersonalContextCompilation;
  authoritySnapshot: PrivateConversationModelInputAuthoritySnapshot;
}>;

export type PrivateConversationShadowIntegrationPlan =
  | Readonly<{
      kind: "prepared";
      preparation: PrivateConversationModelInputPreparation;
      legacyRequest: ReturnType<typeof projectPrivateConversationLegacyRequest>;
      modelInputResult: CompileModelInputVNextResult;
      comparison: PrivateConversationShadowComparison;
    }>
  | Readonly<{ kind: "stale_operation" }>
  | Readonly<{ kind: "shadow_internal_error" }>;

function effectiveFutureUseStatus(
  message: PrivateConversationModelInputAuthoritySnapshot["contextAuthority"]["messages"][number],
) {
  if (message.effectiveFutureUse.eligible) return "eligible" as const;
  if (message.futureModelUseState === "withdrawn") return "withdrawn" as const;
  if (message.futureModelUseState === "legacy_unknown") {
    return "legacy_unknown" as const;
  }
  return "deleted_or_ineligible" as const;
}

function snapshotIsStale(input: IntegrationInput) {
  const authority = input.authoritySnapshot.contextAuthority;
  if (
    input.authoritySnapshot.operation.id !== input.operationId ||
    input.authoritySnapshot.operation.ownerUserId !== input.ownerUserId ||
    input.authoritySnapshot.operation.threadId !== input.threadId ||
    input.authoritySnapshot.operation.sourceMessageId !==
      input.currentMessageId ||
    input.authoritySnapshot.operation.fixtureNamespace !== input.namespace ||
    authority.thread.id !== input.threadId ||
    authority.thread.ownerUserId !== input.ownerUserId ||
    authority.thread.fixtureNamespace !== input.namespace ||
    authority.thread.status !== "active" ||
    authority.thread.version !== input.legacyAuthorityVersion
  ) {
    return true;
  }

  const authorityById = new Map(
    authority.messages.map((message) => [message.id, message]),
  );
  return input.selectedTranscript.some((selected) => {
    const authority = authorityById.get(selected.messageId);
    return (
      !authority ||
      authority.status !== "committed" ||
      authority.version !== selected.messageVersion ||
      authority.threadSequence !== selected.order
    );
  });
}

export function preparePrivateConversationShadowIntegration(
  input: IntegrationInput,
): PrivateConversationShadowIntegrationPlan {
  if (snapshotIsStale(input)) return { kind: "stale_operation" };
  const authority = input.authoritySnapshot.contextAuthority;

  const authorityById = new Map(
    authority.messages.map((message) => [message.id, message]),
  );
  const availableById = new Map(
    input.availableMessages.map((message) => [message.id, message]),
  );
  const runBindingById = new Map(
    authority.modelRunSourceBindings.map((binding) => [binding.runId, binding]),
  );

  try {
    const preparation = createPrivateConversationModelInputPreparation({
      namespace: input.namespace,
      operationId: input.operationId,
      ownerUserId: input.ownerUserId,
      threadId: input.threadId,
      currentMessageId: input.currentMessageId,
      selectedTranscript: input.selectedTranscript.map((item, index) => ({
        messageId: item.messageId,
        messageVersion: item.messageVersion,
        content: item.content,
        contentHash: item.contentHash,
        selectionOrdinal: index,
        threadSequence: item.order,
      })),
      confirmedMemory: input.confirmedMemory.map((item) => ({ ...item })),
      personalContext: {
        deliveryPolicy: { ...input.personalContext.deliveryPolicy },
        dependencies: input.personalContext.dependencies.map((item) => ({
          ...item,
        })),
      },
      continuityEligibility:
        input.authoritySnapshot.continuityDecision.state ===
        "resolved_exact_only"
          ? {
              status: "resolved",
              ceiling: "exact_only",
              policyVersion:
                input.authoritySnapshot.continuityDecision.policyVersion,
            }
          : {
              status: "unresolved",
              ceiling: null,
              policyVersion: null,
              reason: "verified_continuity_eligibility_unavailable",
            },
      authorityProjection: {
        contractVersion: authority.contractVersion,
        thread: {
          threadId: authority.thread.id,
          ownerUserId: authority.thread.ownerUserId,
          fixtureNamespace: authority.thread.fixtureNamespace,
          status: "active",
          version: authority.thread.version,
        },
        authority: {
          currentContextSegmentId: authority.authority.currentContextSegmentId,
          continuityEpoch: authority.authority.continuityEpoch,
          eligibilityEpoch: authority.authority.eligibilityEpoch,
          lastTriggerOrdinal: authority.authority.lastTriggerOrdinal,
          authorityVersion: authority.authority.authorityVersion,
          lifecycleVersion: authority.authority.lifecycleVersion,
          correctionVersion: authority.authority.correctionVersion,
          safetyVersion: authority.authority.safetyVersion,
          contextMode: authority.authority.contextMode,
          contextModeVersion: authority.authority.contextModeVersion,
        },
        currentSegment: {
          segmentId: authority.currentSegment.id,
          contextSegmentDigest: authority.currentSegment.contextSegmentDigest,
        },
        messages: input.selectedTranscript.map((selected) => {
          const message = authorityById.get(selected.messageId)!;
          const common = {
            messageId: message.id,
            threadId: message.threadId,
            ownerUserId: message.ownerUserId,
            fixtureNamespace: message.fixtureNamespace,
            status: message.status,
            version: message.version,
            threadSequence: message.threadSequence,
            contextSegmentId: message.contextSegmentId,
            continuityEpoch: message.continuityEpoch,
            futureModelUseState: message.futureModelUseState,
            futureModelUseVersion: message.futureModelUseVersion,
            effectiveFutureUse: message.effectiveFutureUse,
          };
          if (message.authorType === "human") {
            if (
              message.modelRunId !== null ||
              message.triggerOrdinal === null ||
              message.replyToTriggerOrdinal !== null
            ) {
              throw new Error("Human authority shape is unavailable.");
            }
            return {
              ...common,
              authorType: "human" as const,
              modelRunId: null,
              triggerOrdinal: message.triggerOrdinal,
              replyToTriggerOrdinal: null,
              producingSource: null,
            };
          }

          if (
            message.modelRunId === null ||
            message.triggerOrdinal !== null ||
            message.replyToTriggerOrdinal === null ||
            message.futureModelUseState !== "legacy_unknown"
          ) {
            throw new Error("Historical AI authority shape is unavailable.");
          }
          const binding = runBindingById.get(message.modelRunId);
          const producingMessage = binding
            ? availableById.get(binding.sourceMessageId)
            : undefined;
          const producingAuthority = binding
            ? authorityById.get(binding.sourceMessageId)
            : undefined;
          if (
            !binding ||
            binding.status !== "validated" ||
            !producingMessage ||
            !producingAuthority ||
            producingMessage.version !== producingAuthority.version
          ) {
            throw new Error("Historical AI dependency is unavailable.");
          }
          return {
            ...common,
            authorType: "private_ai" as const,
            modelRunId: message.modelRunId,
            triggerOrdinal: null,
            replyToTriggerOrdinal: message.replyToTriggerOrdinal,
            futureModelUseState: "legacy_unknown" as const,
            producingSource: {
              runId: binding.runId,
              sourceMessageId: producingMessage.id,
              sourceMessageVersion: producingMessage.version,
              sourceContentHash: sha256Utf8(producingMessage.content),
              futureUseStatus: effectiveFutureUseStatus(producingAuthority),
            },
          };
        }),
      },
    });
    const compiled = compilePrivateConversationPreparedShadow(preparation);
    if (!compiled.result) return { kind: "shadow_internal_error" };
    return {
      kind: "prepared",
      preparation,
      legacyRequest: projectPrivateConversationLegacyRequest(preparation),
      modelInputResult: compiled.result,
      comparison: compiled.comparison,
    };
  } catch {
    return { kind: "shadow_internal_error" };
  }
}

function executionIsStale(execution: ModelTaskExecutionResult) {
  return (
    execution.status === "withheld" &&
    (execution.failureKind === "authority_changed" ||
      execution.failureKind === "context_revoked")
  );
}

export function finalizePrivateConversationShadowComparison(
  plan: PrivateConversationShadowIntegrationPlan,
  input: Readonly<{
    namespace: string;
    operationId: string;
    legacySelectedCount: number;
    execution: ModelTaskExecutionResult;
  }>,
) {
  const stale =
    plan.kind === "stale_operation" || executionIsStale(input.execution);
  if (plan.kind === "prepared") {
    if (!stale) return plan.comparison.event;
    return buildPrivateConversationShadowComparisonEvent({
      namespace: input.namespace,
      operationId: input.operationId,
      comparisonClass: "not_compared_stale_operation",
      legacySelectedCount: input.legacySelectedCount,
      shadowSelectedCount: 0,
      shadowOmittedCount: 0,
      reasonClasses: ["stale_operation"],
    });
  }
  return buildPrivateConversationShadowComparisonEvent({
    namespace: input.namespace,
    operationId: input.operationId,
    comparisonClass: stale
      ? "not_compared_stale_operation"
      : "shadow_internal_error",
    legacySelectedCount: input.legacySelectedCount,
    shadowSelectedCount: 0,
    shadowOmittedCount: 0,
    reasonClasses: stale ? ["stale_operation"] : ["shadow_internal_error"],
  });
}
