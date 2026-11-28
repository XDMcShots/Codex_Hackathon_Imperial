import type { EmorapyDatabase } from "@/server/data/database";
import { createSharedRuntimeExecutionStore } from "@/server/domain/room/shared-runtime-execution-store";
import type { SharedRuntimeRelationshipSupportDigestReader } from "@/server/domain/room/shared-runtime-relationship-support-authority";
import type {
  ConversationRuntimeExecutionPort,
  ConversationRuntimeExecutionPrepareOperationInput,
} from "@/server/runtime/conversation-runtime-execution-port";

export type CreateSharedRuntimeExecutionPortOptions = Readonly<{
  database: EmorapyDatabase;
  fixtureNamespace: string;
  leaseDurationMs: number;
  readRelationshipSupportDigestUsing?: SharedRuntimeRelationshipSupportDigestReader;
}>;

export function createSharedRuntimeExecutionPort(
  options: CreateSharedRuntimeExecutionPortOptions,
): ConversationRuntimeExecutionPort {
  const store = createSharedRuntimeExecutionStore(options);

  return Object.freeze({
    prepareOperation: (
      input: ConversationRuntimeExecutionPrepareOperationInput,
    ) => store.prepareOperation(input),
    async acquire(
      input: Parameters<ConversationRuntimeExecutionPort["acquire"]>[0],
    ) {
      const result = await store.acquire({
        principalId: input.actorId,
        roomId: input.threadId,
        operationId: input.operationId,
        workerId: input.workerId,
      });
      switch (result.status) {
        case "acquired":
        case "replayed":
          return {
            status: result.status,
            turn: result.turn,
            leaseExpiresAt: result.leaseExpiresAt.toISOString(),
          };
        case "queued":
          return {
            status: "queued",
            blockingOperationId: result.blockingOperationId,
          };
        case "busy":
        case "denied":
        case "invalid_input":
        case "not_found":
        case "authority_changed":
        case "terminal":
        case "reconciliation_required":
        case "unavailable":
          return { status: result.status };
      }
    },
    readClaim: (input) =>
      store.readClaim({ principalId: input.actorId, turn: input.turn }),
    reconcileOperation: (input) => store.reconcileOperation(input),
    stopOwnedPreparation: (input) => store.stopOwnedPreparation(input),
  });
}
