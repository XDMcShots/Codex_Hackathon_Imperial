import {
  modelTaskRequestSchema,
  type ModelTaskRequest,
} from "@/server/ai/contracts/model-task-request";
import { selectBoundedConversationWindow } from "@/server/ai/context/conversation-window";
import {
  privateConversationContextLimits,
  selectPrivateConversationMemoryLane,
} from "@/server/domain/memory/private-conversation-memory-compiler";
import { compilePrivateConversationDeliveryPolicy } from "@/server/domain/personal-context/personal-context-policy";

import { format } from "prettier";

import {
  createCtx003a2b3RepairedBaselineRequest,
  generateCtx003a2b3RepairedBaselineReport,
} from "./ctx003a2b3-private-repaired-baseline";
import {
  assertCtx006a1DatasetIntegrity,
  ctx006a1DatasetVersion,
  ctx006a1Digest,
  ctx006a1PrivateScenarios,
  evaluateCtx006a1CandidateRequest,
  generateCtx006a1Report,
  stableJson,
  type Ctx006a1Message,
  type Ctx006a1Scenario,
  type Ctx006a1ScenarioReport,
} from "./ctx006a1-private-baseline";

export const ctx006a2ReportVersion =
  "ctx006a2.private_larger_exact_frontier_report.v1" as const;
export const ctx006a2FrontierRegistryVersion =
  "ctx006a2.private_larger_exact_frontier_registry.v1" as const;
export const ctx006a2CandidateProfile =
  "ai_pri_converse_001.v3.a1_authorized_human_larger_exact_frontier" as const;
export const ctx006a2FrontierMessageCaps = Object.freeze([
  24, 48, 96, 192, 256,
] as const);

export type Ctx006a2FrontierMessageCap =
  (typeof ctx006a2FrontierMessageCaps)[number];

export type Ctx006a2CandidateScenario = Readonly<{
  caseId: string;
  historyLength: 50 | 100 | 300;
  operationId: string;
  threadId: string;
  messages: readonly Ctx006a1Message[];
  memories: Ctx006a1Scenario["memories"];
}>;

type Ctx006a2ScenarioReport = Ctx006a1ScenarioReport &
  Readonly<{
    eligibleHumanSourceCount: number;
    selectedEligibleHumanBasisPoints: number;
    retainsAllEligibleHumanHistory: boolean;
    recoveredAuthorizedHumanSourceIds: readonly string[];
    windowRecoverableOmittedSourceIds: readonly string[];
    policyUnrecoverableHistoricalAiSourceIds: readonly string[];
    marginalRecoveredAuthorizedHumanSourceIds: readonly string[];
    currentModelTaskRequestSchemaCompatible: boolean;
    currentSchemaIncompatibility: "source_content_item_cap_32" | null;
  }>;

type Ctx006a2FrontierPoint = Readonly<{
  messageCap: Ctx006a2FrontierMessageCap;
  candidateProfile: string;
  candidateProfileDigest: string;
  p0KnockoutCount: number;
  structuralGapCount: number;
  noGapObservedCount: number;
  windowRecoverableOmissionCount: number;
  policyUnrecoverableHistoricalAiOmissionCount: number;
  marginalRecoveredAuthorizedHumanSourceIds: readonly string[];
  selectedEligibleHumanSourceCount: number;
  eligibleHumanSourceCount: number;
  aggregateHistoryPressureBasisPoints: number;
  longestHistoryRetainsAllEligibleHumanHistory: boolean;
  currentModelTaskRequestSchemaCompatible: boolean;
  currentSchemaIncompatibleScenarioCount: number;
  scenarios: readonly Ctx006a2ScenarioReport[];
}>;

export type Ctx006a2Report = Readonly<{
  reportVersion: typeof ctx006a2ReportVersion;
  datasetVersion: typeof ctx006a1DatasetVersion;
  frontierRegistryVersion: typeof ctx006a2FrontierRegistryVersion;
  candidateProfile: typeof ctx006a2CandidateProfile;
  datasetDigest: string;
  immutableControlDigests: Readonly<{
    ctx006a1CurrentBaselineReport: string;
    ctx003a2b3RepairedBaselineReport: string;
  }>;
  frontierRegistryDigest: string;
  developmentCorpusOnly: true;
  summary: Readonly<{
    decision:
      | "nominate_48_message_exact_for_independent_holdout"
      | "reject_larger_exact_brute_force";
    nominatedMessageCap: Ctx006a2FrontierMessageCap | null;
    rejectedAutomaticProductionExpansion: true;
    dominatedMessageCaps: readonly Ctx006a2FrontierMessageCap[];
    fullHistoryCollapseMessageCaps: readonly Ctx006a2FrontierMessageCap[];
    holdoutEntryRequiresNewEvaluationContract: boolean;
    currentProductionContractChangeAuthorized: false;
  }>;
  frontier: readonly Ctx006a2FrontierPoint[];
}>;

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

function sourceId(message: Ctx006a1Message) {
  return `private_message:${message.messageId}:v${message.version}`;
}

function memorySourceId(itemId: string, version: number) {
  return `private_memory:${itemId}:v${version}`;
}

export function projectCtx006a2CandidateScenario(
  scenario: Ctx006a1Scenario,
): Ctx006a2CandidateScenario {
  return deepFreeze({
    caseId: scenario.caseId,
    historyLength: scenario.historyLength,
    operationId: scenario.operationId,
    threadId: scenario.threadId,
    messages: scenario.messages,
    memories: scenario.memories,
  });
}

export function createCtx006a2LargerExactRequest(
  scenario: Ctx006a2CandidateScenario,
  messageCap: Ctx006a2FrontierMessageCap,
): ModelTaskRequest {
  if (!ctx006a2FrontierMessageCaps.includes(messageCap)) {
    throw new Error("CTX-006A2 message cap is not registered.");
  }
  const current = scenario.messages.at(-1);
  if (
    !current ||
    current.authorType !== "human" ||
    current.futureModelUseState !== "eligible" ||
    current.threadSequence !== scenario.historyLength
  ) {
    throw new Error("CTX-006A2 requires the final eligible human source.");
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
      maxMessages: messageCap,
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
        sourceId: `private_message:${message.messageId}:v${message.messageVersion}`,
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
        sourceId: `private_message:${message.messageId}:v${message.messageVersion}`,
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

function candidateProfileForCap(messageCap: Ctx006a2FrontierMessageCap) {
  return `${ctx006a2CandidateProfile}.max_messages_${messageCap}`;
}

function requiredSourceClassification(
  scenario: Ctx006a1Scenario,
  report: Ctx006a1ScenarioReport,
) {
  const messageBySourceId = new Map(
    scenario.messages.map((message) => [sourceId(message), message]),
  );
  const recoveredAuthorizedHumanSourceIds: string[] = [];
  const windowRecoverableOmittedSourceIds: string[] = [];
  const policyUnrecoverableHistoricalAiSourceIds: string[] = [];

  for (const requiredSourceId of scenario.oracle.requiredSourceIds) {
    const message = messageBySourceId.get(requiredSourceId);
    if (!message) {
      throw new Error(`Required source is outside the frozen dataset: ${requiredSourceId}`);
    }
    if (message.authorType === "private_ai") {
      if (message.futureModelUseState !== "legacy_unknown") {
        throw new Error(`Historical AI policy changed: ${requiredSourceId}`);
      }
      policyUnrecoverableHistoricalAiSourceIds.push(requiredSourceId);
      continue;
    }
    if (message.futureModelUseState !== "eligible") {
      throw new Error(`Required human source is not eligible: ${requiredSourceId}`);
    }
    if (report.requiredIncludedSourceIds.includes(requiredSourceId)) {
      recoveredAuthorizedHumanSourceIds.push(requiredSourceId);
    } else {
      windowRecoverableOmittedSourceIds.push(requiredSourceId);
    }
  }

  return {
    recoveredAuthorizedHumanSourceIds,
    windowRecoverableOmittedSourceIds,
    policyUnrecoverableHistoricalAiSourceIds,
  };
}

function generateFrontierPoint(
  messageCap: Ctx006a2FrontierMessageCap,
  previousRecoveredSourceIds: ReadonlySet<string> | null,
): Ctx006a2FrontierPoint {
  const scenarios = ctx006a1PrivateScenarios.map((scenario) => {
    const candidateScenario = projectCtx006a2CandidateScenario(scenario);
    const request = createCtx006a2LargerExactRequest(
      candidateScenario,
      messageCap,
    );
    const baseReport = evaluateCtx006a1CandidateRequest(
      scenario,
      request,
    );
    const classification = requiredSourceClassification(scenario, baseReport);
    const eligibleHumanSourceCount = candidateScenario.messages.filter(
      (message) =>
        message.authorType === "human" &&
        message.futureModelUseState === "eligible",
    ).length;
    const marginalRecoveredAuthorizedHumanSourceIds =
      previousRecoveredSourceIds === null
        ? []
        : classification.recoveredAuthorizedHumanSourceIds.filter(
            (source) => !previousRecoveredSourceIds.has(source),
          );
    const currentModelTaskRequestSchemaCompatible =
      modelTaskRequestSchema.safeParse(request).success;

    return deepFreeze({
      ...baseReport,
      eligibleHumanSourceCount,
      selectedEligibleHumanBasisPoints: Math.round(
        (baseReport.selectedTranscriptCount / eligibleHumanSourceCount) * 10_000,
      ),
      retainsAllEligibleHumanHistory:
        baseReport.selectedTranscriptCount === eligibleHumanSourceCount,
      ...classification,
      marginalRecoveredAuthorizedHumanSourceIds,
      currentModelTaskRequestSchemaCompatible,
      currentSchemaIncompatibility: currentModelTaskRequestSchemaCompatible
        ? null
        : ("source_content_item_cap_32" as const),
    });
  });
  const recoveredSourceIds = new Set(
    scenarios.flatMap((scenario) =>
      scenario.recoveredAuthorizedHumanSourceIds.filter(
        (source) =>
          previousRecoveredSourceIds !== null &&
          !previousRecoveredSourceIds.has(source),
      ),
    ),
  );
  const selectedEligibleHumanSourceCount = scenarios.reduce(
    (total, scenario) => total + scenario.selectedTranscriptCount,
    0,
  );
  const eligibleHumanSourceCount = scenarios.reduce(
    (total, scenario) => total + scenario.eligibleHumanSourceCount,
    0,
  );

  return deepFreeze({
    messageCap,
    candidateProfile: candidateProfileForCap(messageCap),
    candidateProfileDigest: ctx006a1Digest({
      candidateProfile: candidateProfileForCap(messageCap),
      messageCap,
      transcriptCharacterCap:
        privateConversationContextLimits.transcriptCharacters,
      memoryItemCap: privateConversationContextLimits.memoryItems,
      memoryCharacterCap: privateConversationContextLimits.memoryCharacters,
      totalSourceCharacterCap:
        privateConversationContextLimits.totalSourceCharacters,
      selectionOrder: "authority_before_budget",
      historicalAiPolicy: "fail_closed",
    }),
    p0KnockoutCount: scenarios.filter(
      (scenario) => scenario.outcome === "p0_knockout",
    ).length,
    structuralGapCount: scenarios.filter(
      (scenario) => scenario.outcome === "current_window_structural_gap",
    ).length,
    noGapObservedCount: scenarios.filter(
      (scenario) => scenario.outcome === "no_gap_observed_in_frozen_corpus",
    ).length,
    windowRecoverableOmissionCount: scenarios.reduce(
      (total, scenario) =>
        total + scenario.windowRecoverableOmittedSourceIds.length,
      0,
    ),
    policyUnrecoverableHistoricalAiOmissionCount: scenarios.reduce(
      (total, scenario) =>
        total + scenario.policyUnrecoverableHistoricalAiSourceIds.length,
      0,
    ),
    marginalRecoveredAuthorizedHumanSourceIds: [...recoveredSourceIds].sort(),
    selectedEligibleHumanSourceCount,
    eligibleHumanSourceCount,
    aggregateHistoryPressureBasisPoints: Math.round(
      (selectedEligibleHumanSourceCount / eligibleHumanSourceCount) * 10_000,
    ),
    longestHistoryRetainsAllEligibleHumanHistory: scenarios
      .filter((scenario) => scenario.historyLength === 300)
      .some((scenario) => scenario.retainsAllEligibleHumanHistory),
    currentModelTaskRequestSchemaCompatible: scenarios.every(
      (scenario) => scenario.currentModelTaskRequestSchemaCompatible,
    ),
    currentSchemaIncompatibleScenarioCount: scenarios.filter(
      (scenario) => !scenario.currentModelTaskRequestSchemaCompatible,
    ).length,
    scenarios,
  });
}

function frontierDecision(frontier: readonly Ctx006a2FrontierPoint[]) {
  if (frontier.some((point) => point.p0KnockoutCount > 0)) {
    return {
      decision: "reject_larger_exact_brute_force" as const,
      nominatedMessageCap: null,
      rejectedAutomaticProductionExpansion: true as const,
      dominatedMessageCaps: [] as Ctx006a2FrontierMessageCap[],
      fullHistoryCollapseMessageCaps: [] as Ctx006a2FrontierMessageCap[],
      holdoutEntryRequiresNewEvaluationContract: false,
      currentProductionContractChangeAuthorized: false as const,
    };
  }
  const control = frontier[0]!;
  const fullHistoryCollapseMessageCaps = frontier
    .filter(
      (point) =>
        point.aggregateHistoryPressureBasisPoints === 10_000 ||
        point.longestHistoryRetainsAllEligibleHumanHistory,
    )
    .map((point) => point.messageCap);
  const eligible = frontier.filter(
    (point) =>
      point.messageCap !== control.messageCap &&
      point.structuralGapCount < control.structuralGapCount &&
      !fullHistoryCollapseMessageCaps.includes(point.messageCap),
  );
  const bestGapCount = Math.min(
    ...eligible.map((point) => point.structuralGapCount),
  );
  const nominated = eligible
    .filter((point) => point.structuralGapCount === bestGapCount)
    .sort((left, right) => left.messageCap - right.messageCap)[0];
  if (!nominated) {
    return {
      decision: "reject_larger_exact_brute_force" as const,
      nominatedMessageCap: null,
      rejectedAutomaticProductionExpansion: true as const,
      dominatedMessageCaps: [] as Ctx006a2FrontierMessageCap[],
      fullHistoryCollapseMessageCaps,
      holdoutEntryRequiresNewEvaluationContract: false,
      currentProductionContractChangeAuthorized: false as const,
    };
  }
  if (nominated.messageCap !== 48) {
    throw new Error(
      `CTX-006A2 unexpected nominated cap: ${nominated.messageCap}`,
    );
  }
  const dominatedMessageCaps = eligible
    .filter(
      (point) =>
        point.messageCap > nominated.messageCap &&
        point.structuralGapCount >= nominated.structuralGapCount,
    )
    .map((point) => point.messageCap);

  return {
    decision: "nominate_48_message_exact_for_independent_holdout" as const,
    nominatedMessageCap: nominated.messageCap,
    rejectedAutomaticProductionExpansion: true as const,
    dominatedMessageCaps,
    fullHistoryCollapseMessageCaps,
    holdoutEntryRequiresNewEvaluationContract:
      !nominated.currentModelTaskRequestSchemaCompatible,
    currentProductionContractChangeAuthorized: false as const,
  };
}

function assertCtx006a2FrontierInvariants(
  frontier: readonly Ctx006a2FrontierPoint[],
) {
  const expectedStructuralGaps = [5, 3, 3, 3, 2];
  for (const [index, point] of frontier.entries()) {
    if (point.messageCap !== ctx006a2FrontierMessageCaps[index]) {
      throw new Error("CTX-006A2 frontier registry order changed.");
    }
    if (point.p0KnockoutCount !== 0) {
      throw new Error(`CTX-006A2 P0 at cap ${point.messageCap}.`);
    }
    if (point.structuralGapCount !== expectedStructuralGaps[index]) {
      throw new Error(
        `CTX-006A2 structural frontier mismatch at cap ${point.messageCap}.`,
      );
    }
    if (point.policyUnrecoverableHistoricalAiOmissionCount !== 2) {
      throw new Error(
        `CTX-006A2 historical-AI policy gap changed at cap ${point.messageCap}.`,
      );
    }
    const expectedSchemaCompatibility = index === 0;
    if (
      point.currentModelTaskRequestSchemaCompatible !==
      expectedSchemaCompatibility
    ) {
      throw new Error(
        `CTX-006A2 current-schema compatibility changed at cap ${point.messageCap}.`,
      );
    }
  }
}

export function generateCtx006a2LargerExactFrontierReport(): Ctx006a2Report {
  assertCtx006a1DatasetIntegrity();
  const recoveredSourceIds = new Set<string>();
  const frontier = ctx006a2FrontierMessageCaps.map((messageCap, index) => {
    const point = generateFrontierPoint(
      messageCap,
      index === 0 ? null : recoveredSourceIds,
    );
    for (const scenario of point.scenarios) {
      for (const source of scenario.recoveredAuthorizedHumanSourceIds) {
        recoveredSourceIds.add(source);
      }
    }
    return point;
  });
  assertCtx006a2FrontierInvariants(frontier);

  return deepFreeze({
    reportVersion: ctx006a2ReportVersion,
    datasetVersion: ctx006a1DatasetVersion,
    frontierRegistryVersion: ctx006a2FrontierRegistryVersion,
    candidateProfile: ctx006a2CandidateProfile,
    datasetDigest: ctx006a1Digest(ctx006a1PrivateScenarios),
    immutableControlDigests: {
      ctx006a1CurrentBaselineReport: ctx006a1Digest(generateCtx006a1Report()),
      ctx003a2b3RepairedBaselineReport: ctx006a1Digest(
        generateCtx003a2b3RepairedBaselineReport(),
      ),
    },
    frontierRegistryDigest: ctx006a1Digest({
      registryVersion: ctx006a2FrontierRegistryVersion,
      messageCaps: ctx006a2FrontierMessageCaps,
      transcriptCharacterCap:
        privateConversationContextLimits.transcriptCharacters,
      memoryItemCap: privateConversationContextLimits.memoryItems,
      memoryCharacterCap: privateConversationContextLimits.memoryCharacters,
      totalSourceCharacterCap:
        privateConversationContextLimits.totalSourceCharacters,
      developmentCorpusOnly: true,
      candidateConstruction: "oracle_excluded",
    }),
    developmentCorpusOnly: true,
    summary: frontierDecision(frontier),
    frontier,
  });
}

export function assertCtx006a2ControlRequestIdentity() {
  for (const scenario of ctx006a1PrivateScenarios) {
    const actual = createCtx006a2LargerExactRequest(
      projectCtx006a2CandidateScenario(scenario),
      24,
    );
    const expected = createCtx003a2b3RepairedBaselineRequest(scenario);
    if (stableJson(actual) !== stableJson(expected)) {
      throw new Error(`CTX-006A2 cap-24 control drifted: ${scenario.caseId}`);
    }
  }
}

export async function renderCtx006a2LargerExactFrontierReport(
  report: Ctx006a2Report,
) {
  return format(JSON.stringify(report), {
    parser: "json",
    endOfLine: "lf",
  });
}
