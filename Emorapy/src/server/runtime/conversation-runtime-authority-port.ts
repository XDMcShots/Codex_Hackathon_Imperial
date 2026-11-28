import type {
  ContextSnapshot,
  ScopeProjection,
} from "@/server/ai/conversation-runtime/contracts/context";
import type {
  ConversationRuntimeCostEvidence,
  ConversationRuntimeAuthorizeIdentity,
  ConversationRuntimeAuthorizeWithinResult,
} from "@/server/ai/conversation-runtime/contracts/attempt-admission";
import type { ProviderRequestPreview } from "@/server/ai/conversation-runtime/conversation-request-preflight";
import type {
  ConversationRuntimeCompactionPhase,
  ConversationRuntimeCompactionSource,
} from "@/server/ai/conversation-runtime/contracts/compaction";
import type { CaseDelta } from "@/server/ai/conversation-runtime/contracts/case";
import type { TurnIdentity } from "@/server/ai/conversation-runtime/contracts/turn";
import type { HardenedOpenAIResponsesRawBoundary } from "@/server/ai/openai/hardened-openai-responses-boundary";
import type { EmorapyDatabase } from "@/server/data/database";
import type {
  ConversationRuntimeRequestKind,
  FrozenConversationRuntimeProviderProfile,
} from "@/server/ai/conversation-runtime/provider-request-binding";

export type ConversationRuntimeAuthorityPortResult =
  | (Extract<
      ConversationRuntimeAuthorizeWithinResult,
      { status: "authorized" }
    > &
      Readonly<{ operationalQuotaScope: string }>)
  | Exclude<ConversationRuntimeAuthorizeWithinResult, { status: "authorized" }>;

export type ConversationRuntimeModelBudgetReservationBinding = Readonly<{
  decisionId: string;
  spendScopeHash: string;
}>;

export type ConversationRuntimeBeginDispatchAuthorizationResult =
  | (Extract<
      ConversationRuntimeAuthorizeWithinResult,
      { status: "authorized" }
    > &
      Readonly<{
        modelBudgetReservation?: ConversationRuntimeModelBudgetReservationBinding;
      }>)
  | Exclude<ConversationRuntimeAuthorizeWithinResult, { status: "authorized" }>;

export type ConversationRuntimeAuthorityConversationInput = Readonly<{
  principalId: string;
  workerId: string;
  turn: TurnIdentity;
  scope: ScopeProjection;
  snapshot: ContextSnapshot;
  readStamp: Readonly<{ viewDigest: string; readThroughSeq: string }>;
  preview?: ProviderRequestPreview;
}>;

export type ConversationRuntimeAuthorityCompactionInput = Readonly<{
  principalId: string;
  workerId: string;
  source: ConversationRuntimeCompactionSource;
  phase: ConversationRuntimeCompactionPhase;
}>;

export type ConversationRuntimeAuthorityPort = Readonly<{
  providerScopeKeyDigest: (
    input: Readonly<{
      principalId: string;
      threadId: string;
      epoch: string;
    }>,
  ) => string;
  authorizeConversationWithin: (
    transaction: ConversationRuntimeTransaction,
    input: ConversationRuntimeAuthorityConversationInput,
    identity: ConversationRuntimeAuthorizeIdentity,
  ) => Promise<ConversationRuntimeAuthorityPortResult>;
  authorizeCompactionWithin: (
    transaction: ConversationRuntimeTransaction,
    input: ConversationRuntimeAuthorityCompactionInput,
    identity: ConversationRuntimeAuthorizeIdentity,
  ) => Promise<ConversationRuntimeAuthorityPortResult>;
}>;

export type ConversationRuntimeTransaction = Parameters<
  Parameters<EmorapyDatabase["transaction"]>[0]
>[0];

export type ConversationRuntimeBeginDispatchInput = Readonly<{
  operationId: string;
  nodeId: string;
  snapshotId: string;
  profile: FrozenConversationRuntimeProviderProfile;
  requestKind: ConversationRuntimeRequestKind;
  preview: ProviderRequestPreview;
  expectedAuthorizationRevision: number;
  expectedBudgetRevision: number;
  availability: Readonly<{ gateId: string; revision: number }>;
  semantic: Readonly<{ breakerId: string; revision: number }>;
  costEvidence: ConversationRuntimeCostEvidence;
  boundary: HardenedOpenAIResponsesRawBoundary;
  applyCaseMaintenanceProposalWithin?: (
    transaction: ConversationRuntimeTransaction,
    input: Readonly<{
      delta: CaseDelta;
      operationId: string;
      attemptId: string;
      resultDigest: string;
    }>,
  ) => Promise<void>;
  authorizeWithin: (
    transaction: ConversationRuntimeTransaction,
    identity: ConversationRuntimeAuthorizeIdentity,
  ) => Promise<ConversationRuntimeBeginDispatchAuthorizationResult>;
}>;
