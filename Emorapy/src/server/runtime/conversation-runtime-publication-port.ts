import type {
  ContextSnapshot,
  ScopeProjection,
} from "@/server/ai/conversation-runtime/contracts/context";
import type { ConversationRuntimePublicationBinding } from "@/server/ai/conversation-runtime/contracts/attempt-result";
import type { ConversationRuntimeAttemptAdmissionReceipt } from "@/server/ai/conversation-runtime/contracts/attempt-admission";
import type { ConversationProviderOutcome } from "@/server/ai/conversation-runtime/contracts/outcome";
import type { ConversationRuntimeNodeRegistrationReceipt } from "@/server/ai/conversation-runtime/contracts/node-registration";
import type { TurnIdentity } from "@/server/ai/conversation-runtime/contracts/turn";

export type ConversationRuntimePublicationIdentity = Readonly<{
  receiptId: string;
  fixtureNamespace: string;
  threadId: string;
  runId: string;
  runtimeRevision: string;
  state: "published" | "revoked";
  trigger: Readonly<{ sourceId: string }>;
  output: Readonly<{ sourceId: string }>;
}>;

export type ConversationRuntimePublicationKind =
  ConversationRuntimePublicationBinding["publicationKind"];

export type ConversationRuntimePublicationPublishInput = Readonly<{
  principalId: string;
  workerId: string;
  turn: TurnIdentity;
  scope: ScopeProjection;
  snapshot: ContextSnapshot;
  readStamp: Readonly<{ viewDigest: string; readThroughSeq: string }>;
  outcome: ConversationProviderOutcome;
}>;

export type ConversationRuntimePublicationPublishResult<
  TPublication extends ConversationRuntimePublicationIdentity,
> =
  | Readonly<{
      status: "published" | "replayed";
      receipt: TPublication;
      outputMessageId: string;
    }>
  | Readonly<{
      status:
        | "invalid_input"
        | "denied"
        | "not_found"
        | "conflict"
        | "authority_changed"
        | "unavailable";
    }>;

export type ConversationRuntimePublicationReadInput = Readonly<{
  principalId: string;
  threadId: string;
  operationId: string;
}>;

export type ConversationRuntimePublicationReadResult<
  TPublication extends ConversationRuntimePublicationIdentity,
> =
  | Readonly<{
      status: "found";
      receipt: TPublication;
      outputMessageId: string;
      provider: Readonly<{
        node: ConversationRuntimeNodeRegistrationReceipt;
        attempt: ConversationRuntimeAttemptAdmissionReceipt;
      }>;
    }>
  | Readonly<{ status: "not_found" | "denied" | "unavailable" }>;

export type ConversationRuntimePublicationPort<
  TPublication extends ConversationRuntimePublicationIdentity,
> = Readonly<{
  publicationKind: ConversationRuntimePublicationKind;
  publish: (
    input: ConversationRuntimePublicationPublishInput,
  ) => Promise<ConversationRuntimePublicationPublishResult<TPublication>>;
  read: (
    input: ConversationRuntimePublicationReadInput,
  ) => Promise<ConversationRuntimePublicationReadResult<TPublication>>;
  matchesDomainReceipt: (receipt: TPublication, principalId: string) => boolean;
}>;
