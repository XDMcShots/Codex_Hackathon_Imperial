import type { ContextSnapshot } from "@/server/ai/conversation-runtime/contracts/context";
import type {
  ConversationRuntimeCompactionCandidate,
  ConversationRuntimeCompactionPhase,
  ConversationRuntimeCompactionSource,
  ConversationRuntimeCheckpointProposal,
} from "@/server/ai/conversation-runtime/contracts/compaction";
import type { SummaryProviderOutcome } from "@/server/ai/conversation-runtime/contracts/outcome";
import type { TurnIdentity } from "@/server/ai/conversation-runtime/contracts/turn";

export type ConversationRuntimeCheckpointPrepareGeneratedInput = Readonly<{
  principalId: string;
  turn: TurnIdentity;
  throughSeq: string;
}>;

export type ConversationRuntimeCheckpointPrepareGeneratedResult =
  | Readonly<{
      status: "prepared";
      proposal: ConversationRuntimeCheckpointProposal;
    }>
  | Readonly<{
      status:
        | "invalid_input"
        | "denied"
        | "authority_changed"
        | "unavailable"
        | "invalid_prefix";
    }>;

export type ConversationRuntimeCheckpointCommitGeneratedInput = Readonly<{
  principalId: string;
  workerId: string;
  source: ConversationRuntimeCompactionSource;
  candidate: ConversationRuntimeCompactionCandidate;
  previousSummary: string | null;
  phases: readonly Readonly<{
    phase: ConversationRuntimeCompactionPhase;
    nodeId: string;
    outcome: SummaryProviderOutcome;
  }>[];
}>;

export type ConversationRuntimeCheckpointCommitGeneratedResult =
  | Readonly<{
      status: "committed" | "noop";
      checkpoint: NonNullable<ContextSnapshot["checkpoint"]>;
    }>
  | Readonly<{
      status:
        | "invalid_input"
        | "denied"
        | "authority_changed"
        | "unavailable"
        | "stale";
    }>;

export type ConversationRuntimeCheckpointPort = Readonly<{
  prepareGenerated: (
    input: ConversationRuntimeCheckpointPrepareGeneratedInput,
  ) => Promise<ConversationRuntimeCheckpointPrepareGeneratedResult>;
  commitGenerated: (
    input: ConversationRuntimeCheckpointCommitGeneratedInput,
  ) => Promise<ConversationRuntimeCheckpointCommitGeneratedResult>;
}>;
