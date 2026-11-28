import type { PersonalChatModule } from "./personal-chat-module";
import type { PersonalTodoAction } from "./personal-chat-todo";

export const privateResetContinuityPreviewVersion =
  "private_reset_continuity_preview.v1" as const;
export const privateCurrentSegmentOnlyEffectPreviewVersion =
  "private_current_segment_only_effect_preview.v1" as const;
export const privateFutureUseWithdrawalEffectPreviewVersion =
  "private_message_future_use_withdrawal_effect_preview.v1" as const;

export function isAmbiguousPrivateConversationFailure(
  failureKind: string | null | undefined,
) {
  return (
    failureKind === "provider_error" ||
    failureKind === "timeout" ||
    failureKind === "model_invocation_already_reserved"
  );
}

export type PrivateMessageReadModel = Readonly<{
  id: string;
  version: number;
  authorType: "human" | "private_ai";
  content: string;
  personalChatModule?: PersonalChatModule;
  personalTodoAction?: PersonalTodoAction;
  personalInterviewAction?: "open_adaptive_interview";
  createdAt: string;
  rememberedContext: readonly Readonly<{
    itemId: string;
    itemVersion: number;
    exactText: string;
    claimType:
      | "observation"
      | "interpretation"
      | "feeling"
      | "need"
      | "goal"
      | "unknown";
  }>[];
  futureModelUseState:
    "eligible" | "withdrawn" | "deleted_or_ineligible" | "legacy_unknown";
  futureModelUseVersion: number;
  canStructure: boolean;
  canWithdrawFutureUse: boolean;
}>;

export type PrivateModelRunReadModel = Readonly<{
  id: string;
  sourceMessageId: string;
  taskId: "AI-PRI-CONVERSE-001" | "AI-PRI-REFLECT-001";
  status: "validated" | "withheld";
  failureKind: string | null;
  retryable: boolean;
  pendingClaimed?: boolean;
  createdAt?: string;
  completedAt?: string | null;
}>;

export type PrivateThreadSummaryReadModel = Readonly<{
  id: string;
  purpose: "daily_reflection";
  status: "active" | "archived";
  version: number;
  createdAt: string;
  updatedAt: string;
}>;

export type PrivateThreadListReadModel = Readonly<{
  threads: readonly PrivateThreadSummaryReadModel[];
  olderCursor: string | null;
}>;

export type PrivateRunHistoryReadModel = Readonly<{
  runs: readonly PrivateModelRunReadModel[];
  olderCursor: string | null;
}>;

export type PrivateThreadReadModel = Readonly<{
  id: string;
  purpose: "daily_reflection";
  status: "active" | "archived";
  version: number;
  continuityEpoch: number;
  eligibilityEpoch: number;
  currentContextSegmentId: string;
  contextMode: "ordinary" | "current_segment_only";
  contextModeVersion: number;
  lifecycleCapabilities: Readonly<{
    canStartNewConversation: boolean;
    canArchive: boolean;
    canReopen: boolean;
    canResetContinuity: boolean;
    canEnterCurrentSegmentOnly: boolean;
  }>;
  messages: readonly PrivateMessageReadModel[];
  transcriptAsOfMessageSequence?: number | null;
  olderMessagesCursor?: string | null;
  latestRun: PrivateModelRunReadModel | null;
  conversationStatusRun?: PrivateModelRunReadModel | null;
}>;
