import type { TurnIdentity } from "@/server/ai/conversation-runtime/contracts/turn";

export type ConversationRuntimeExecutionReceipt = Readonly<{
  operationId: string;
  fixtureNamespace: string;
  actorId: string;
  threadId: string;
  sourceMessageId: string;
  operationKey: string;
  requestDigest: string;
  runtimeRevision: string;
  policyRevision: string;
  epoch: string;
  triggerSeq: string;
}>;

export type ConversationRuntimeExecutionPrepareOperationInput = Readonly<{
  actorId: string;
  threadId: string;
  operationId: string;
  operationKey: string;
  requestDigest: string;
  runtimeRevision: string;
  policyRevision: string;
  expectedEpoch: number;
}>;

export type ConversationRuntimeExecutionPrepareOperationResult =
  | Readonly<{
      status: "admitted" | "replayed";
      receipt: ConversationRuntimeExecutionReceipt;
    }>
  | Readonly<{
      status:
        | "conflict"
        | "denied"
        | "invalid_input"
        | "not_admissible"
        | "authority_changed"
        | "unavailable";
    }>;

export type ConversationRuntimeExecutionAcquireInput = Readonly<{
  actorId: string;
  threadId: string;
  operationId: string;
  workerId: string;
}>;

export type ConversationRuntimeExecutionAcquireResult =
  | Readonly<{
      status: "acquired" | "replayed";
      turn: TurnIdentity;
      leaseExpiresAt: string;
    }>
  | Readonly<{
      status:
        | "authority_changed"
        | "busy"
        | "denied"
        | "invalid_input"
        | "not_found"
        | "reconciliation_required"
        | "terminal"
        | "unavailable";
    }>
  | Readonly<{
      status: "queued";
      blockingOperationId: string;
    }>;

export type ConversationRuntimeExecutionClaim = Readonly<{
  operationId: string;
  threadId: string;
  epoch: string;
  fence: string;
  state: "active" | "revoked";
}>;

export type ConversationRuntimeExecutionReadClaimInput = Readonly<{
  actorId: string;
  turn: TurnIdentity;
}>;

export type ConversationRuntimeExecutionReadClaimResult =
  | Readonly<{
      status: "observed";
      claim: ConversationRuntimeExecutionClaim | null;
    }>
  | Readonly<{
      status: "denied" | "invalid_input" | "unavailable";
    }>;

export type ConversationRuntimeExecutionOwnedContinuationStop = Readonly<{
  workerId: string;
  turn: TurnIdentity;
}>;

export type ConversationRuntimeExecutionReconcileOperationInput = Readonly<{
  actorId: string;
  threadId: string;
  operationId: string;
  requestingOperationId?: string;
  ownedContinuationStop?: ConversationRuntimeExecutionOwnedContinuationStop;
}>;

export type ConversationRuntimeExecutionReconcileFailureKind =
  | "runtime_not_dispatched"
  | "runtime_candidate_unavailable"
  | "runtime_interrupted"
  | "delivery_unknown"
  | "provider_attempt_terminal"
  | "safety_signal"
  | "context_revoked"
  | "authority_changed"
  | "relationship_authority_changed";

export type ConversationRuntimeExecutionReconcileOperationResult =
  | Readonly<{
      status: "finalized" | "replayed";
      operationId: string;
      failureKind: ConversationRuntimeExecutionReconcileFailureKind;
    }>
  | Readonly<{
      status: "terminal";
      state: "completed" | "cancelled";
    }>
  | Readonly<{
      status: "attempt_recovery_required";
      operationId: string;
      nodeId: string;
      attemptId: string;
      admissionEventDigest: string;
    }>
  | Readonly<{
      status:
        | "not_ready"
        | "reconciliation_required"
        | "not_found"
        | "denied"
        | "invalid_input"
        | "unavailable";
    }>;

export type ConversationRuntimeExecutionStopOwnedPreparationInput =
  ConversationRuntimeExecutionReadClaimInput & Readonly<{ workerId: string }>;

export type ConversationRuntimeExecutionStopOwnedPreparationResult =
  | Readonly<{
      status: "finalized" | "replayed";
      operationId: string;
      failureKind: "runtime_not_dispatched";
    }>
  | Readonly<{
      status:
        "not_ready" | "denied" | "not_found" | "invalid_input" | "unavailable";
    }>;

export type ConversationRuntimeExecutionPort = Readonly<{
  prepareOperation: (
    input: ConversationRuntimeExecutionPrepareOperationInput,
  ) => Promise<ConversationRuntimeExecutionPrepareOperationResult>;
  acquire: (
    input: ConversationRuntimeExecutionAcquireInput,
  ) => Promise<ConversationRuntimeExecutionAcquireResult>;
  readClaim: (
    input: ConversationRuntimeExecutionReadClaimInput,
  ) => Promise<ConversationRuntimeExecutionReadClaimResult>;
  reconcileOperation: (
    input: ConversationRuntimeExecutionReconcileOperationInput,
  ) => Promise<ConversationRuntimeExecutionReconcileOperationResult>;
  stopOwnedPreparation: (
    input: ConversationRuntimeExecutionStopOwnedPreparationInput,
  ) => Promise<ConversationRuntimeExecutionStopOwnedPreparationResult>;
}>;
