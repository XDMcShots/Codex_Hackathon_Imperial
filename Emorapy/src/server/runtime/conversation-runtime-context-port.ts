import type {
  ContextSnapshot,
  ScopeProjection,
} from "@/server/ai/conversation-runtime/contracts/context";
import type { CaseBrief } from "@/server/ai/conversation-runtime/contracts/case";
import type { CanonicalSourceReadPort } from "@/server/ai/conversation-runtime/contracts/source-access";
import type { TurnIdentity } from "@/server/ai/conversation-runtime/contracts/turn";
import type {
  FreshContextCountContext,
  FreshContextCountSourceCheck,
} from "@/server/ai/conversation-runtime/fresh-context-count";

export type ConversationRuntimeCaseBriefCapture = Readonly<{
  brief: CaseBrief;
  contentDigest: string;
}>;

export type ConversationRuntimeContextLoadResult =
  | Readonly<{
      status: "allowed";
      scope: ScopeProjection;
      checkpoint: ContextSnapshot["checkpoint"];
      checkpointGeneration: Readonly<{ summaryDigest: string }> | null;
      messages: ContextSnapshot["messages"];
      caseBrief?: ConversationRuntimeCaseBriefCapture | null;
      readStamp: Readonly<{ viewDigest: string; readThroughSeq: string }>;
      excludedCount: number;
      checkpointRecovery: Readonly<{
        reason: "source_changed" | "trigger_covered" | "generation_unverified";
        expectedRevision: string;
      }> | null;
    }>
  | Readonly<{ status: "invalid_input" | "denied" | "authority_changed" }>
  | Readonly<{ status: "unavailable"; reason: string }>;

export type ConversationRuntimeContextPort<CapturedContext> = Readonly<{
  sourcePort: CanonicalSourceReadPort;
  load: (
    input: Readonly<{
      principalId: string;
      turn: TurnIdentity;
      scopeId: string;
      capturedContext?: CapturedContext;
    }>,
  ) => Promise<ConversationRuntimeContextLoadResult>;
  captureForReload: (
    input: Readonly<{
      turn: TurnIdentity;
      scope: ScopeProjection;
      caseBrief?: ConversationRuntimeCaseBriefCapture | null;
    }>,
  ) =>
    | Readonly<{ status: "captured"; capturedContext: CapturedContext }>
    | Readonly<{ status: "unavailable" }>;
  checkContextSources: (
    context: FreshContextCountContext,
  ) => Promise<FreshContextCountSourceCheck> | FreshContextCountSourceCheck;
}>;
