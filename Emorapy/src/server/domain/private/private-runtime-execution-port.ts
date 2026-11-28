import type {
  ConversationRuntimeExecutionPort,
  ConversationRuntimeExecutionReceipt,
} from "@/server/runtime/conversation-runtime-execution-port";
import {
  createPrivateRuntimeExecutionStore,
  type CreatePrivateRuntimeExecutionStoreOptions,
} from "@/server/domain/private/private-runtime-execution-store";
import type { PrivateRuntimeExecutionReceipt } from "@/server/domain/private/private-runtime-execution-store";

function toConversationRuntimeReceipt(
  receipt: PrivateRuntimeExecutionReceipt,
): ConversationRuntimeExecutionReceipt {
  return {
    operationId: receipt.operationId,
    fixtureNamespace: receipt.fixtureNamespace,
    actorId: receipt.ownerUserId,
    threadId: receipt.threadId,
    sourceMessageId: receipt.sourceMessageId,
    operationKey: receipt.operationKey,
    requestDigest: receipt.requestDigest,
    runtimeRevision: receipt.runtimeRevision,
    policyRevision: receipt.policyRevision,
    epoch: receipt.epoch,
    triggerSeq: receipt.triggerSeq,
  };
}

export function createPrivateRuntimeExecutionPort(
  options: CreatePrivateRuntimeExecutionStoreOptions,
): ConversationRuntimeExecutionPort {
  const database = options.database;
  const fixtureNamespace = options.fixtureNamespace;
  const leaseDurationMs = options.leaseDurationMs;
  const executionStore = createPrivateRuntimeExecutionStore({
    database,
    fixtureNamespace,
    leaseDurationMs,
  });

  return Object.freeze({
    async prepareOperation(input) {
      const result = await executionStore.admit({
        principalId: input.actorId,
        threadId: input.threadId,
        operationId: input.operationId,
        operationKey: input.operationKey,
        requestDigest: input.requestDigest,
        runtimeRevision: input.runtimeRevision,
        policyRevision: input.policyRevision,
        expectedEpoch: input.expectedEpoch,
      });
      if (result.status === "admitted") {
        return {
          status: "admitted",
          receipt: toConversationRuntimeReceipt(result.receipt),
        };
      }
      if (result.status === "replayed") {
        return {
          status: "replayed",
          receipt: toConversationRuntimeReceipt(result.receipt),
        };
      }
      switch (result.status) {
        case "authority_changed":
        case "conflict":
        case "denied":
        case "invalid_input":
        case "not_admissible":
        case "unavailable":
          return { status: result.status };
      }
    },

    async acquire(input) {
      return executionStore.acquire({
        principalId: input.actorId,
        threadId: input.threadId,
        operationId: input.operationId,
        workerId: input.workerId,
      });
    },

    async readClaim(input) {
      return executionStore.readClaim({
        principalId: input.actorId,
        turn: input.turn,
      });
    },

    async reconcileOperation(input) {
      return executionStore.reconcileOperation({
        principalId: input.actorId,
        threadId: input.threadId,
        operationId: input.operationId,
        ...(input.ownedContinuationStop === undefined
          ? {}
          : { ownedContinuationStop: input.ownedContinuationStop }),
      });
    },

    async stopOwnedPreparation(input) {
      return executionStore.stopOwnedPreparation({
        principalId: input.actorId,
        turn: input.turn,
        workerId: input.workerId,
      });
    },
  });
}
