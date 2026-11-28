import type { ConversationWindowItem } from "@/server/ai/context/conversation-window";
import {
  compileModelInputVNext,
  type CompileModelInputVNextOptions,
} from "@/server/ai/contracts/model-input-vnext-admission";
import {
  modelTaskRequestSchema,
  type ModelTaskRequest,
} from "@/server/ai/contracts/model-task-request";
import {
  privatePersonalSupportContextPolicyVersion,
  privatePersonalSupportContextSchema,
} from "@/server/ai/contracts/model-input-vnext-task-state";
import {
  projectPrivateConversationVNextOptions,
  type PrivateConversationModelInputPreparation,
} from "@/server/domain/private/private-conversation-model-input-preparation";
import type { PrivatePersonalContextCompilation } from "@/server/domain/personal-context/private-personal-context-compiler";
import type { PrivatePersonalProjectionCompilation } from "@/server/domain/private/private-personal-projection-compiler";

type CandidateRequestInput = Readonly<{
  operationId: string;
  ownerUserId: string;
  authorityVersion: number;
  selectedTranscript: readonly ConversationWindowItem[];
  personalContext: PrivatePersonalContextCompilation;
  personalProjection: PrivatePersonalProjectionCompilation;
}>;

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

function messageSourceId(messageId: string, version: number) {
  return `private_message:${messageId}:v${version}`;
}

export function projectPrivatePersonalSupportContext(
  personalProjection: PrivatePersonalProjectionCompilation,
) {
  return deepFreeze(
    privatePersonalSupportContextSchema.parse({
      policyVersion: privatePersonalSupportContextPolicyVersion,
      role: "non_evidence_owner_private_support",
      disclosurePolicy: "do_not_reveal_quote_or_cite",
      entries: personalProjection.entries.map((entry) => ({
        memoryClass: entry.memoryClass,
        statement: entry.statement,
        supportImplication: entry.supportImplication,
        sensitivity: entry.sensitivity,
        assertionAuthority: entry.assertionAuthority,
      })),
    }),
  );
}

export function projectPrivatePersonalSupportRequest(
  input: CandidateRequestInput,
): ModelTaskRequest {
  const request = modelTaskRequestSchema.parse({
    taskId: "AI-PRI-CONVERSE-001",
    taskVersion: "3.0.0",
    promptVersion: "p2",
    schemaVersion: "1",
    operationId: input.operationId,
    principalScope: `owner:${input.ownerUserId}`,
    purpose: "private_conversation",
    locale: "en",
    sourceManifest: input.selectedTranscript.map((item) => ({
      sourceId: messageSourceId(item.messageId, item.messageVersion),
      sourceVersion: item.messageVersion,
      authority: "owner_private" as const,
    })),
    content: input.selectedTranscript.map((item) => ({
      sourceId: messageSourceId(item.messageId, item.messageVersion),
      text: item.content,
    })),
    deliveryPolicy: input.personalContext.deliveryPolicy,
    personalSupportContext: projectPrivatePersonalSupportContext(
      input.personalProjection,
    ),
    currentState: {
      authorityVersion: input.authorityVersion,
      contextStatus: "active",
      charterMode: null,
    },
    constraints: {
      allowedProposedActions: ["continue_without_ai"],
      prohibitedEffects: [
        "authorize",
        "consent",
        "share",
        "diagnose",
        "transition_state",
        "notify",
      ],
    },
  });
  return deepFreeze(request);
}

export function projectPrivatePersonalSupportVNextOptions(
  preparation: PrivateConversationModelInputPreparation,
  personalProjection: PrivatePersonalProjectionCompilation,
): CompileModelInputVNextOptions {
  const legacy = projectPrivateConversationVNextOptions(preparation);
  return deepFreeze({
    ...legacy,
    inputProfileId: "private_conversation_personal_support_v1",
    candidates: legacy.candidates.filter(
      (candidate) => candidate.authority !== "owner_private_memory",
    ),
    taskState: {
      inputProfileId: "private_conversation_personal_support_v1",
      deliveryPolicy: preparation.personalContext.deliveryPolicy,
      personalSupportContext:
        projectPrivatePersonalSupportContext(personalProjection),
    },
  });
}

export function compilePrivatePersonalSupportVNextCandidate(
  preparation: PrivateConversationModelInputPreparation,
  personalProjection: PrivatePersonalProjectionCompilation,
) {
  return deepFreeze(
    compileModelInputVNext(
      projectPrivatePersonalSupportVNextOptions(
        preparation,
        personalProjection,
      ),
    ),
  );
}
