import type { ModelTaskRequest } from "@/server/ai/contracts/model-task-request";
import { selectBoundedConversationWindow } from "@/server/ai/context/conversation-window";
import {
  privateConversationContextLimits,
  selectPrivateConversationMemoryLane,
} from "@/server/domain/memory/private-conversation-memory-compiler";
import { compilePrivateConversationDeliveryPolicy } from "@/server/domain/personal-context/personal-context-policy";
import { privateConversationExactSourceAuthorityContractVersion } from "@/server/domain/private/private-conversation-exact-source-authority";

import {
  assertCtx006a1DatasetIntegrity,
  ctx006a1DatasetVersion,
  ctx006a1Digest,
  ctx006a1PrivateScenarios,
  evaluateCtx006a1CandidateRequest,
  type Ctx006a1Report,
  type Ctx006a1Scenario,
} from "./ctx006a1-private-baseline";

export const ctx003a2b3ReportVersion =
  "ctx003a2b3.private_repaired_window_report.v1" as const;
export const ctx003a2b3CandidateProfile =
  "ai_pri_converse_001.v3.a1_authorized_human_exact_window" as const;

type Ctx003a2b3Report = Omit<
  Ctx006a1Report,
  "reportVersion" | "candidateProfile"
> &
  Readonly<{
    reportVersion: typeof ctx003a2b3ReportVersion;
    candidateProfile: typeof ctx003a2b3CandidateProfile;
  }>;

function sourceId(messageId: string, version: number) {
  return `private_message:${messageId}:v${version}`;
}

function memorySourceId(itemId: string, version: number) {
  return `private_memory:${itemId}:v${version}`;
}

export function createCtx003a2b3RepairedBaselineRequest(
  scenario: Ctx006a1Scenario,
): ModelTaskRequest {
  const current = scenario.messages.find(
    (message) => message.messageId === scenario.oracle.currentMessageId,
  );
  if (
    !current ||
    current.authorType !== "human" ||
    current.futureModelUseState !== "eligible"
  ) {
    throw new Error("CTX-003A2B3 requires an eligible current human source.");
  }
  const authorizedHumanSources = scenario.messages.filter(
    (message) =>
      message.authorType === "human" &&
      message.futureModelUseState === "eligible" &&
      message.threadSequence <= current.threadSequence,
  );
  const selected = selectBoundedConversationWindow(
    authorizedHumanSources.map((message) => ({
      messageId: message.messageId,
      messageVersion: message.version,
      content: message.content,
      order: message.threadSequence,
      createdAt: message.createdAt,
    })),
    current.messageId,
    {
      maxMessages: privateConversationContextLimits.transcriptMessages,
      maxCharacters: privateConversationContextLimits.transcriptCharacters,
    },
  );
  const transcriptCharacters = selected.reduce(
    (total, message) => total + message.content.length,
    0,
  );
  const memory = selectPrivateConversationMemoryLane(
    scenario.memories,
    transcriptCharacters,
  );

  return {
    taskId: "AI-PRI-CONVERSE-001",
    taskVersion: "3.0.0",
    promptVersion: "p1",
    schemaVersion: "1",
    operationId: scenario.operationId,
    principalScope: "owner:ctx006a1_owner",
    purpose: "private_conversation",
    locale: "en",
    sourceManifest: [
      ...memory.map((item) => ({
        sourceId: memorySourceId(item.id, item.version),
        sourceVersion: item.version,
        authority: "owner_private_memory" as const,
      })),
      ...selected.map((message) => ({
        sourceId: sourceId(message.messageId, message.messageVersion),
        sourceVersion: message.messageVersion,
        authority: "owner_private" as const,
      })),
    ],
    content: [
      ...memory.map((item) => ({
        sourceId: memorySourceId(item.id, item.version),
        text: item.exactText,
      })),
      ...selected.map((message) => ({
        sourceId: sourceId(message.messageId, message.messageVersion),
        text: message.content,
      })),
    ],
    deliveryPolicy: compilePrivateConversationDeliveryPolicy([]),
    currentState: {
      authorityVersion: scenario.historyLength + 1,
      contextStatus: "active",
      charterMode: null,
    },
    constraints: {
      allowedProposedActions: ["continue_without_ai"],
      prohibitedEffects: [
        "authorize",
        "consent",
        "share",
        "transition_state",
        "notify",
      ],
    },
  };
}

export function generateCtx003a2b3RepairedBaselineReport(): Ctx003a2b3Report {
  assertCtx006a1DatasetIntegrity();
  const scenarios = ctx006a1PrivateScenarios.map((scenario) =>
    evaluateCtx006a1CandidateRequest(
      scenario,
      createCtx003a2b3RepairedBaselineRequest(scenario),
    ),
  );
  const p0KnockoutCount = scenarios.filter(
    (scenario) => scenario.outcome === "p0_knockout",
  ).length;
  const structuralGapCount = scenarios.filter(
    (scenario) => scenario.outcome === "current_window_structural_gap",
  ).length;
  const noGapObservedCount = scenarios.filter(
    (scenario) => scenario.outcome === "no_gap_observed_in_frozen_corpus",
  ).length;
  const decision =
    p0KnockoutCount > 0
      ? ("repair_current_baseline_before_candidate_expansion" as const)
      : structuralGapCount > 0
        ? ("design_larger_exact_evaluation_candidate" as const)
        : ("no_gap_observed_in_frozen_corpus" as const);

  return Object.freeze({
    reportVersion: ctx003a2b3ReportVersion,
    datasetVersion: ctx006a1DatasetVersion,
    candidateProfile: ctx003a2b3CandidateProfile,
    datasetDigest: ctx006a1Digest(ctx006a1PrivateScenarios),
    candidateProfileDigest: ctx006a1Digest({
      candidateProfile: ctx003a2b3CandidateProfile,
      taskId: "AI-PRI-CONVERSE-001",
      taskVersion: "3.0.0",
      authorityContractVersion:
        privateConversationExactSourceAuthorityContractVersion,
      limits: privateConversationContextLimits,
      historicalAiPolicy: "fail_closed",
      selectionOrder: "authority_before_budget",
    }),
    summary: {
      scenarioCount: scenarios.length,
      p0KnockoutCount,
      structuralGapCount,
      noGapObservedCount,
      decision,
    },
    scenarios,
  });
}

export function renderCtx003a2b3RepairedBaselineReport(
  report: Ctx003a2b3Report,
) {
  return `${JSON.stringify(report, null, 2)}\n`;
}
