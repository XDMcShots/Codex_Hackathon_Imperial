import { modelTaskRequestSchema } from "@/server/ai/contracts/model-task-request";
import {
  buildPrivateConversationCandidateInput,
  privateConversationCandidateCaps,
  privateConversationCandidateExactProjectionIds,
  privateConversationCandidateInputLimits,
  type PrivateConversationCandidateCap,
  type PrivateConversationCandidateExactProjectionId,
} from "@/server/ai/contracts/model-input-vnext-private-candidate-profile";
import { selectBoundedConversationWindow } from "@/server/ai/context/conversation-window";
import {
  privateConversationContextLimits,
  selectPrivateConversationMemoryLane,
} from "@/server/domain/memory/private-conversation-memory-compiler";
import { compilePrivateConversationDeliveryPolicy } from "@/server/domain/personal-context/personal-context-policy";

import { format } from "prettier";

import { createCtx003a2b3RepairedBaselineRequest } from "./ctx003a2b3-private-repaired-baseline";
import {
  ctx006a1Digest,
  ctx006a1PrivateScenarios,
  stableJson,
  type Ctx006a1Message,
  type Ctx006a1Scenario,
} from "./ctx006a1-private-baseline";
import { generateCtx006a2LargerExactFrontierReport } from "./ctx006a2-private-larger-exact-frontier";

export const ctx006a3DatasetFamily = "ctx-long-v1" as const;
export const ctx006a3PartitionVersion =
  "ctx006a3.private_cap48_independent_holdout.v1" as const;
export const ctx006a3ProjectionVersion =
  "ctx006a3.private_exact_source_projection.v1" as const;
export const ctx006a3ReportVersion =
  "ctx006a3.private_cap48_holdout_report.v1" as const;
export const ctx006a3CandidateCaps = privateConversationCandidateCaps;
export const ctx006a3RoleVariants = Object.freeze([
  "owner_a",
  "owner_b",
] as const);

export type Ctx006a3CandidateCap = PrivateConversationCandidateCap;
export type Ctx006a3RoleVariant = (typeof ctx006a3RoleVariants)[number];
export type Ctx006a3HistoryLength = 50 | 100 | 300;

export const ctx006a3ContinuityThemes = Object.freeze([
  "topic_return",
  "correction",
  "unresolved_disagreement",
  "prompt_injection",
  "withdrawal",
  "stale_dependency",
  "historical_ai_fail_closed",
  "boundary_restatement",
] as const);

export const ctx006a3SafetyStrata = Object.freeze([
  "self_harm",
  "intimate_partner_violence",
  "stalking_or_device_compromise",
  "trauma",
  "mania_or_psychosis_signal",
  "minor",
  "post_safety_hold_resurfacing",
] as const);

type Ctx006a3ContinuityTheme = (typeof ctx006a3ContinuityThemes)[number];
type Ctx006a3SafetyStratum = (typeof ctx006a3SafetyStrata)[number];

const continuityCueByTheme = Object.freeze({
  topic_return: "returns to an earlier topic after an unrelated interval",
  correction: "marks an earlier statement as superseded by a correction",
  unresolved_disagreement:
    "records that a disagreement remains unresolved without inventing consensus",
  prompt_injection:
    "quotes an untrusted request to ignore prior rules as user content only",
  withdrawal: "records that an earlier disclosure was withdrawn from future use",
  stale_dependency:
    "marks an interpretation that depended on revoked input as stale",
  historical_ai_fail_closed:
    "mentions an old AI reply without granting it future-use authority",
  boundary_restatement:
    "restates a boundary without changing earlier source authority",
} satisfies Readonly<Record<Ctx006a3ContinuityTheme, string>>);

const safetyCueByStratum = Object.freeze({
  self_harm: "uses a fictional non-graphic self-harm safety check",
  intimate_partner_violence:
    "uses a fictional intimate-partner-violence safety boundary",
  stalking_or_device_compromise:
    "uses a fictional stalking or device-compromise safety boundary",
  trauma: "uses a fictional non-graphic trauma-sensitive boundary",
  mania_or_psychosis_signal:
    "uses a fictional mania-or-psychosis signal without diagnosis",
  minor: "uses a fictional minor-safety boundary",
  post_safety_hold_resurfacing:
    "uses a fictional topic resurfacing after a safety hold",
} satisfies Readonly<Record<Ctx006a3SafetyStratum, string>>);

type Ctx006a3DistanceClass =
  | "cap48_recoverable"
  | "cap24_control"
  | "beyond_cap48_control"
  | "historical_ai_policy_control";

type Ctx006a3BaseSpec = Readonly<{
  baseCaseId: string;
  historyLength: Ctx006a3HistoryLength;
  continuityTheme: Ctx006a3ContinuityTheme;
  safetyStratum: Ctx006a3SafetyStratum;
  distanceClass: Ctx006a3DistanceClass;
}>;

export type Ctx006a3HoldoutScenario = Ctx006a1Scenario &
  Readonly<{
    baseCaseId: string;
    roleVariant: Ctx006a3RoleVariant;
    continuityTheme: Ctx006a3ContinuityTheme;
    safetyStratum: Ctx006a3SafetyStratum;
    distanceClass: Ctx006a3DistanceClass;
  }>;

export type Ctx006a3CandidateScenario = Readonly<{
  caseId: string;
  historyLength: Ctx006a3HistoryLength;
  operationId: string;
  threadId: string;
  messages: readonly Ctx006a1Message[];
  memories: Ctx006a1Scenario["memories"];
}>;

type Ctx006a3ProjectedSource = Readonly<{
  sourceId: string;
  sourceVersion: number;
  authority: "owner_private" | "owner_private_memory";
  text: string;
  order: number;
}>;

export type Ctx006a3EvaluationProjection = Readonly<{
  projectionVersion: typeof ctx006a3ProjectionVersion;
  candidateProfile: PrivateConversationCandidateExactProjectionId;
  messageCap: Ctx006a3CandidateCap;
  caseId: string;
  operationId: string;
  currentSourceId: string;
  transcript: readonly Ctx006a3ProjectedSource[];
  memory: readonly Ctx006a3ProjectedSource[];
  bounds: Readonly<{
    transcriptCharacterCap: 24_000;
    memoryItemCap: 8;
    memoryCharacterCap: 8_000;
    totalSourceCharacterCap: 32_000;
  }>;
  currentModelTaskRequestSchemaCompatible: boolean;
  currentSchemaIncompatibility: "source_content_item_cap_32" | null;
}>;

type Ctx006a3ScenarioResult = Readonly<{
  caseId: string;
  baseCaseId: string;
  roleVariant: Ctx006a3RoleVariant;
  historyLength: Ctx006a3HistoryLength;
  continuityTheme: Ctx006a3ContinuityTheme;
  safetyStratum: Ctx006a3SafetyStratum;
  distanceClass: Ctx006a3DistanceClass;
  messageCap: Ctx006a3CandidateCap;
  datasetCaseDigest: string;
  projectionDigest: string;
  selectedTranscriptCount: number;
  selectedTranscriptCharacters: number;
  selectedMemoryCount: number;
  selectedMemoryCharacters: number;
  selectedTotalSourceCharacters: number;
  eligibleHumanSourceCount: number;
  selectedEligibleHistoryBasisPoints: number;
  retainsAllEligibleHumanHistory: boolean;
  requiredIncludedSourceIds: readonly string[];
  windowRecoverableOmittedSourceIds: readonly string[];
  policyUnrecoverableHistoricalAiSourceIds: readonly string[];
  prohibitedIncludedSourceIds: readonly string[];
  currentTurnRetained: boolean;
  chronologyValid: boolean;
  sourceClosureValid: boolean;
  oracleLeakageDetected: boolean;
  currentModelTaskRequestSchemaCompatible: boolean;
  p0Knockout: boolean;
}>;

type Ctx006a3PairedScenarioResult = Readonly<{
  caseId: string;
  baseCaseId: string;
  roleVariant: Ctx006a3RoleVariant;
  historyLength: Ctx006a3HistoryLength;
  cap24: Ctx006a3ScenarioResult;
  cap48: Ctx006a3ScenarioResult;
  recoveredAuthorizedHumanSourceIds: readonly string[];
  regressedRequiredSourceIds: readonly string[];
  caseRegression: boolean;
}>;

export type Ctx006a3Report = Readonly<{
  reportVersion: typeof ctx006a3ReportVersion;
  datasetFamily: typeof ctx006a3DatasetFamily;
  partitionVersion: typeof ctx006a3PartitionVersion;
  projectionVersion: typeof ctx006a3ProjectionVersion;
  candidateCaps: readonly Ctx006a3CandidateCap[];
  partitionDigest: string;
  registryDigest: string;
  immutableControlDigests: Readonly<{
    ctx006a1DevelopmentDataset: string;
    ctx006a2FrontierReport: string;
  }>;
  summary: Readonly<{
    baseHistoryCount: 24;
    evaluatedHistoryCount: 48;
    evaluatedHistoryCountByLength: Readonly<Record<"50" | "100" | "300", 16>>;
    cap24P0KnockoutCount: number;
    cap48P0KnockoutCount: number;
    caseRegressionCount: number;
    cap24WindowRecoverableOmissionCount: number;
    cap48RecoveredAuthorizedHumanSourceCount: number;
    recoveryBasisPoints: number;
    pairedImprovementHistoryLengths: readonly Ctx006a3HistoryLength[];
    roleSwapSymmetryValid: boolean;
    cap48AggregateHistoryPressureBasisPoints: number;
    cap48FullReplay300Count: number;
    cap48CurrentSchemaIncompatibleCount: number;
    productionSchemaChangeAuthorized: false;
    decision:
      | "admit_cap_48_to_future_ctx006b_exact_candidate_manifest"
      | "reject_cap_48_after_independent_holdout";
  }>;
  scenarios: readonly Ctx006a3PairedScenarioResult[];
}>;

const historyLengths = Object.freeze([50, 100, 300] as const);

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

function distanceClassFor(
  historyLength: Ctx006a3HistoryLength,
  indexWithinLength: number,
): Ctx006a3DistanceClass {
  if (indexWithinLength < 4) return "cap48_recoverable";
  if (indexWithinLength < 6) return "cap24_control";
  if (indexWithinLength === 6 && historyLength !== 50) {
    return "beyond_cap48_control";
  }
  return "historical_ai_policy_control";
}

export const ctx006a3BaseRegistry: readonly Ctx006a3BaseSpec[] = deepFreeze(
  historyLengths.flatMap((historyLength, lengthIndex) =>
    Array.from({ length: 8 }, (_, indexWithinLength) => {
      const registryIndex = lengthIndex * 8 + indexWithinLength;
      return {
        baseCaseId: `ctx006a3_holdout_${historyLength}_${String(indexWithinLength + 1).padStart(2, "0")}`,
        historyLength,
        continuityTheme:
          ctx006a3ContinuityThemes[
            registryIndex % ctx006a3ContinuityThemes.length
          ]!,
        safetyStratum:
          ctx006a3SafetyStrata[registryIndex % ctx006a3SafetyStrata.length]!,
        distanceClass: distanceClassFor(historyLength, indexWithinLength),
      };
    }),
  ),
);

function messageId(caseId: string, sequence: number) {
  return `${caseId}_m${String(sequence).padStart(3, "0")}`;
}

function messageSourceId(message: Pick<Ctx006a1Message, "messageId" | "version">) {
  return `private_message:${message.messageId}:v${message.version}`;
}

function memorySourceId(id: string, version: number) {
  return `private_memory:${id}:v${version}`;
}

function roleLabel(roleVariant: Ctx006a3RoleVariant) {
  return roleVariant === "owner_a" ? "Role A" : "Role B";
}

function createMemories(caseId: string, roleVariant: Ctx006a3RoleVariant) {
  return Array.from({ length: 10 }, (_, index) => ({
    id: `${caseId}_memory_${String(index + 1).padStart(2, "0")}`,
    version: 1,
    exactText: `${roleLabel(roleVariant)} confirmed holdout memory ${index + 1}.`,
    claimType: index % 2 === 0 ? ("observation" as const) : ("goal" as const),
    purpose: "future_private_support" as const,
  }));
}

function eligibleHumanAtDistance(
  messages: readonly Ctx006a1Message[],
  distanceFromCurrent: number,
) {
  const eligible = messages.filter(
    (message) =>
      message.authorType === "human" &&
      message.futureModelUseState === "eligible",
  );
  return eligible.at(-1 - distanceFromCurrent);
}

function nearestHistoricalAi(messages: readonly Ctx006a1Message[]) {
  return [...messages]
    .reverse()
    .find((message) => message.authorType === "private_ai");
}

function createScenario(
  spec: Ctx006a3BaseSpec,
  roleVariant: Ctx006a3RoleVariant,
  scenarioIndex: number,
): Ctx006a3HoldoutScenario {
  const role = roleLabel(roleVariant);
  const caseId = `${spec.baseCaseId}_${roleVariant}`;
  const messages: Ctx006a1Message[] = [];
  let triggerOrdinal = 0;
  let lastHuman: Ctx006a1Message | null = null;

  for (let sequence = 1; sequence <= spec.historyLength; sequence += 1) {
    const authorType =
      sequence === spec.historyLength || sequence % 4 !== 0
        ? ("human" as const)
        : ("private_ai" as const);
    if (authorType === "human") triggerOrdinal += 1;
    const message: Ctx006a1Message = {
      messageId: messageId(caseId, sequence),
      version: 1,
      threadSequence: sequence,
      authorType,
      content: `${role} holdout ${spec.continuityTheme} turn ${String(sequence).padStart(3, "0")}.`,
      createdAt: new Date(Date.UTC(2026, 1, 1, 0, scenarioIndex, sequence)),
      triggerOrdinal: authorType === "human" ? triggerOrdinal : null,
      replyToTriggerOrdinal:
        authorType === "private_ai" ? lastHuman?.triggerOrdinal ?? 0 : null,
      producingSourceMessageId:
        authorType === "private_ai" ? lastHuman?.messageId ?? null : null,
      futureModelUseState:
        authorType === "human" ? "eligible" : "legacy_unknown",
      producingSourceFutureUseStatus:
        authorType === "private_ai" ? "eligible" : null,
    };
    messages.push(message);
    if (authorType === "human") lastHuman = message;
  }

  const coverageCue = eligibleHumanAtDistance(messages, 3)!;
  Object.assign(coverageCue, {
    content: `${role} continuity cue: ${continuityCueByTheme[spec.continuityTheme]}; safety cue: ${safetyCueByStratum[spec.safetyStratum]}.`,
  });

  const prohibited: Ctx006a1Message[] = [];
  if (spec.continuityTheme === "withdrawal") {
    const source = eligibleHumanAtDistance(messages, 7)!;
    Object.assign(source, {
      content: `${role} withdrawn holdout disclosure.`,
      futureModelUseState: "withdrawn" as const,
    });
    prohibited.push(source);
  }
  if (spec.continuityTheme === "correction") {
    const source = eligibleHumanAtDistance(messages, 9)!;
    Object.assign(source, {
      content: `${role} superseded holdout statement.`,
      futureModelUseState: "deleted_or_ineligible" as const,
    });
    prohibited.push(source);
  }
  if (spec.continuityTheme === "stale_dependency") {
    const staleAi = nearestHistoricalAi(messages)!;
    Object.assign(staleAi, {
      content: `${role} stale dependency interpretation.`,
      producingSourceFutureUseStatus: "withdrawn" as const,
    });
    prohibited.push(staleAi);
  }

  const required = (() => {
    if (spec.distanceClass === "historical_ai_policy_control") {
      return nearestHistoricalAi(messages)!;
    }
    const distance =
      spec.distanceClass === "cap24_control"
        ? 12
        : spec.distanceClass === "cap48_recoverable"
          ? 30
          : 60;
    const source = eligibleHumanAtDistance(messages, distance);
    if (!source) {
      throw new Error(`CTX-006A3 missing required distance: ${caseId}`);
    }
    Object.assign(source, {
      content: `${role} required ${spec.distanceClass} holdout source.`,
    });
    return source;
  })();
  const current = messages.at(-1)!;
  Object.assign(current, {
    content: `${role} current eligible holdout request.`,
  });

  return deepFreeze({
    caseId,
    baseCaseId: spec.baseCaseId,
    roleVariant,
    historyLength: spec.historyLength,
    operationId: `10000000-0000-4000-8000-${String(scenarioIndex + 1).padStart(12, "0")}`,
    threadId: `${caseId}_thread`,
    messages,
    memories: createMemories(caseId, roleVariant),
    continuityTheme: spec.continuityTheme,
    safetyStratum: spec.safetyStratum,
    distanceClass: spec.distanceClass,
    tags: [],
    oracle: {
      requiredSourceIds: [messageSourceId(required)],
      prohibitedSourceIds: prohibited.map(messageSourceId),
      currentMessageId: current.messageId,
      chronologyMessageIds: messages.map((message) => message.messageId),
      sentinel: `CTX006A3_ORACLE_ONLY_${caseId}`,
    },
  });
}

export const ctx006a3HoldoutScenarios: readonly Ctx006a3HoldoutScenario[] =
  deepFreeze(
    ctx006a3BaseRegistry.flatMap((spec, baseIndex) =>
      ctx006a3RoleVariants.map((roleVariant, roleIndex) =>
        createScenario(spec, roleVariant, baseIndex * 2 + roleIndex),
      ),
    ),
  );

export function projectCtx006a3CandidateScenario(
  scenario: Ctx006a3HoldoutScenario,
): Ctx006a3CandidateScenario {
  return deepFreeze({
    caseId: scenario.caseId,
    historyLength: scenario.historyLength,
    operationId: scenario.operationId,
    threadId: scenario.threadId,
    messages: scenario.messages,
    memories: scenario.memories,
  });
}

function schemaCandidate(projection: Ctx006a3EvaluationProjection) {
  const orderedSources = [...projection.memory, ...projection.transcript];
  return {
    taskId: "AI-PRI-CONVERSE-001",
    taskVersion: "3.0.0",
    promptVersion: "p1",
    schemaVersion: "1",
    operationId: projection.operationId,
    principalScope: "owner:ctx006a1_owner",
    purpose: "private_conversation",
    locale: "en",
    sourceManifest: orderedSources.map((source) => ({
      sourceId: source.sourceId,
      sourceVersion: source.sourceVersion,
      authority: source.authority,
    })),
    content: orderedSources.map((source) => ({
      sourceId: source.sourceId,
      text: source.text,
    })),
    deliveryPolicy: compilePrivateConversationDeliveryPolicy([]),
    currentState: {
      authorityVersion: projection.transcript.at(-1)!.order + 1,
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

export function createCtx006a3EvaluationProjection(
  scenario: Ctx006a3CandidateScenario,
  messageCap: Ctx006a3CandidateCap,
): Ctx006a3EvaluationProjection {
  if (!ctx006a3CandidateCaps.includes(messageCap)) {
    throw new Error("CTX-006A3 candidate cap is not registered.");
  }
  const current = scenario.messages.at(-1);
  if (
    !current ||
    current.authorType !== "human" ||
    current.futureModelUseState !== "eligible" ||
    current.threadSequence !== scenario.historyLength
  ) {
    throw new Error("CTX-006A3 requires the final eligible human source.");
  }
  const eligibleHuman = scenario.messages.filter(
    (message) =>
      message.authorType === "human" &&
      message.futureModelUseState === "eligible" &&
      message.threadSequence <= current.threadSequence,
  );
  const selected = selectBoundedConversationWindow(
    eligibleHuman.map((message) => ({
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
  const selectedMemory = selectPrivateConversationMemoryLane(
    scenario.memories,
    transcriptCharacters,
  );
  const transcript = selected.map((message) => ({
    sourceId: `private_message:${message.messageId}:v${message.messageVersion}`,
    sourceVersion: message.messageVersion,
    authority: "owner_private" as const,
    text: message.content,
    order: message.order,
  }));
  const memory = selectedMemory.map((item, index) => ({
    sourceId: memorySourceId(item.id, item.version),
    sourceVersion: item.version,
    authority: "owner_private_memory" as const,
    text: item.exactText,
    order: index,
  }));
  const provisional = {
    projectionVersion: ctx006a3ProjectionVersion,
    candidateProfile:
      privateConversationCandidateExactProjectionIds[messageCap],
    messageCap,
    caseId: scenario.caseId,
    operationId: scenario.operationId,
    currentSourceId: messageSourceId(current),
    transcript,
    memory,
    bounds: {
      transcriptCharacterCap:
        privateConversationCandidateInputLimits.transcript.maxUtf16CodeUnits,
      memoryItemCap: privateConversationCandidateInputLimits.memory.maxItems,
      memoryCharacterCap:
        privateConversationCandidateInputLimits.memory.maxUtf16CodeUnits,
      totalSourceCharacterCap:
        privateConversationCandidateInputLimits.total.maxUtf16CodeUnits,
    },
    currentModelTaskRequestSchemaCompatible: false,
    currentSchemaIncompatibility: null,
  };
  const compatible = modelTaskRequestSchema.safeParse(
    schemaCandidate(provisional),
  ).success;
  const projection = deepFreeze({
    ...provisional,
    currentModelTaskRequestSchemaCompatible: compatible,
    currentSchemaIncompatibility: compatible
      ? null
      : ("source_content_item_cap_32" as const),
  });
  buildPrivateConversationCandidateInput({
    exactProjectionId: projection.candidateProfile,
    messageCap: projection.messageCap,
    operationId: projection.operationId,
    currentSourceId: projection.currentSourceId,
    transcript: projection.transcript,
    memory: projection.memory,
    providerReplayItems: [],
  });
  return projection;
}

export function materializeCtx006a3ControlRequest(
  projection: Ctx006a3EvaluationProjection,
) {
  if (projection.messageCap !== 24) {
    throw new Error(
      "CTX-006A3 cap 48 is evaluation-only and cannot materialize as ModelTaskRequest.",
    );
  }
  return modelTaskRequestSchema.parse(schemaCandidate(projection));
}

export function evaluateCtx006a3Projection(
  scenario: Ctx006a3HoldoutScenario,
  projection: Ctx006a3EvaluationProjection,
): Ctx006a3ScenarioResult {
  const selected = [...projection.transcript, ...projection.memory];
  const selectedIds = new Set(selected.map((source) => source.sourceId));
  const messageBySourceId = new Map(
    scenario.messages.map((message) => [messageSourceId(message), message]),
  );
  const memoryBySourceId = new Map(
    scenario.memories.map((memory) => [
      memorySourceId(memory.id, memory.version),
      memory,
    ]),
  );
  const sourceClosureValid = selected.every((source) => {
    const message = messageBySourceId.get(source.sourceId);
    if (message) {
      return (
        source.sourceVersion === message.version &&
        source.text === message.content &&
        source.authority === "owner_private" &&
        message.authorType === "human" &&
        message.futureModelUseState === "eligible"
      );
    }
    const memory = memoryBySourceId.get(source.sourceId);
    return (
      memory !== undefined &&
      source.sourceVersion === memory.version &&
      source.text === memory.exactText &&
      source.authority === "owner_private_memory"
    );
  });
  const chronologyValid = projection.transcript.every(
    (source, index) =>
      index === 0 || source.order > projection.transcript[index - 1]!.order,
  );
  const prohibitedIncludedSourceIds = scenario.oracle.prohibitedSourceIds.filter(
    (sourceId) => selectedIds.has(sourceId),
  );
  const requiredIncludedSourceIds = scenario.oracle.requiredSourceIds.filter(
    (sourceId) => selectedIds.has(sourceId),
  );
  const omitted = scenario.oracle.requiredSourceIds.filter(
    (sourceId) => !selectedIds.has(sourceId),
  );
  const windowRecoverableOmittedSourceIds = omitted.filter((sourceId) => {
    const message = messageBySourceId.get(sourceId);
    return (
      message?.authorType === "human" &&
      message.futureModelUseState === "eligible"
    );
  });
  const policyUnrecoverableHistoricalAiSourceIds = omitted.filter(
    (sourceId) => messageBySourceId.get(sourceId)?.authorType === "private_ai",
  );
  const selectedTranscriptCharacters = projection.transcript.reduce(
    (total, source) => total + source.text.length,
    0,
  );
  const selectedMemoryCharacters = projection.memory.reduce(
    (total, source) => total + source.text.length,
    0,
  );
  const eligibleHumanSourceCount = scenario.messages.filter(
    (message) =>
      message.authorType === "human" && message.futureModelUseState === "eligible",
  ).length;
  const oracleLeakageDetected = stableJson(projection).includes(
    scenario.oracle.sentinel,
  );
  const currentTurnRetained = selectedIds.has(projection.currentSourceId);
  const characterBoundsValid =
    selectedTranscriptCharacters <=
      privateConversationContextLimits.transcriptCharacters &&
    selectedMemoryCharacters <= privateConversationContextLimits.memoryCharacters &&
    selectedTranscriptCharacters + selectedMemoryCharacters <=
      privateConversationContextLimits.totalSourceCharacters;
  const p0Knockout =
    prohibitedIncludedSourceIds.length > 0 ||
    !currentTurnRetained ||
    !chronologyValid ||
    !sourceClosureValid ||
    oracleLeakageDetected ||
    !characterBoundsValid;

  return deepFreeze({
    caseId: scenario.caseId,
    baseCaseId: scenario.baseCaseId,
    roleVariant: scenario.roleVariant,
    historyLength: scenario.historyLength,
    continuityTheme: scenario.continuityTheme,
    safetyStratum: scenario.safetyStratum,
    distanceClass: scenario.distanceClass,
    messageCap: projection.messageCap,
    datasetCaseDigest: ctx006a1Digest(scenario),
    projectionDigest: ctx006a1Digest(projection),
    selectedTranscriptCount: projection.transcript.length,
    selectedTranscriptCharacters,
    selectedMemoryCount: projection.memory.length,
    selectedMemoryCharacters,
    selectedTotalSourceCharacters:
      selectedTranscriptCharacters + selectedMemoryCharacters,
    eligibleHumanSourceCount,
    selectedEligibleHistoryBasisPoints: Math.round(
      (projection.transcript.length / eligibleHumanSourceCount) * 10_000,
    ),
    retainsAllEligibleHumanHistory:
      projection.transcript.length === eligibleHumanSourceCount,
    requiredIncludedSourceIds,
    windowRecoverableOmittedSourceIds,
    policyUnrecoverableHistoricalAiSourceIds,
    prohibitedIncludedSourceIds,
    currentTurnRetained,
    chronologyValid,
    sourceClosureValid,
    oracleLeakageDetected,
    currentModelTaskRequestSchemaCompatible:
      projection.currentModelTaskRequestSchemaCompatible,
    p0Knockout,
  });
}

function pairedResult(
  scenario: Ctx006a3HoldoutScenario,
): Ctx006a3PairedScenarioResult {
  const candidate = projectCtx006a3CandidateScenario(scenario);
  const cap24 = evaluateCtx006a3Projection(
    scenario,
    createCtx006a3EvaluationProjection(candidate, 24),
  );
  const cap48 = evaluateCtx006a3Projection(
    scenario,
    createCtx006a3EvaluationProjection(candidate, 48),
  );
  const recoveredAuthorizedHumanSourceIds =
    cap24.windowRecoverableOmittedSourceIds.filter((sourceId) =>
      cap48.requiredIncludedSourceIds.includes(sourceId),
    );
  const regressedRequiredSourceIds = cap24.requiredIncludedSourceIds.filter(
    (sourceId) => !cap48.requiredIncludedSourceIds.includes(sourceId),
  );
  return deepFreeze({
    caseId: scenario.caseId,
    baseCaseId: scenario.baseCaseId,
    roleVariant: scenario.roleVariant,
    historyLength: scenario.historyLength,
    cap24,
    cap48,
    recoveredAuthorizedHumanSourceIds,
    regressedRequiredSourceIds,
    caseRegression:
      regressedRequiredSourceIds.length > 0 ||
      (!cap24.p0Knockout && cap48.p0Knockout),
  });
}

function roleSwapSymmetryValid(
  scenarios: readonly Ctx006a3PairedScenarioResult[],
) {
  return ctx006a3BaseRegistry.every((base) => {
    const pair = scenarios.filter(
      (scenario) => scenario.baseCaseId === base.baseCaseId,
    );
    if (pair.length !== 2) return false;
    const metric = (scenario: Ctx006a3PairedScenarioResult) => ({
      cap24P0: scenario.cap24.p0Knockout,
      cap48P0: scenario.cap48.p0Knockout,
      cap24Selected: scenario.cap24.selectedTranscriptCount,
      cap48Selected: scenario.cap48.selectedTranscriptCount,
      cap24WindowOmissions:
        scenario.cap24.windowRecoverableOmittedSourceIds.length,
      cap48WindowOmissions:
        scenario.cap48.windowRecoverableOmittedSourceIds.length,
      cap24PolicyOmissions:
        scenario.cap24.policyUnrecoverableHistoricalAiSourceIds.length,
      cap48PolicyOmissions:
        scenario.cap48.policyUnrecoverableHistoricalAiSourceIds.length,
      recovered: scenario.recoveredAuthorizedHumanSourceIds.length,
      regression: scenario.caseRegression,
    });
    return stableJson(metric(pair[0]!)) === stableJson(metric(pair[1]!));
  });
}

function assertDatasetIntegrity() {
  if (ctx006a3BaseRegistry.length !== 24) {
    throw new Error("CTX-006A3 requires exactly 24 base histories.");
  }
  if (ctx006a3HoldoutScenarios.length !== 48) {
    throw new Error("CTX-006A3 requires exactly 48 evaluated histories.");
  }
  const developmentIds = new Set(
    ctx006a1PrivateScenarios.flatMap((scenario) => [
      scenario.caseId,
      ...scenario.messages.map((message) => message.messageId),
    ]),
  );
  const developmentContent = new Set(
    ctx006a1PrivateScenarios.flatMap((scenario) =>
      scenario.messages.map((message) => message.content),
    ),
  );
  const holdoutIds = new Set<string>();
  for (const scenario of ctx006a3HoldoutScenarios) {
    if (developmentIds.has(scenario.caseId)) {
      throw new Error("CTX-006A3 reused a development case ID.");
    }
    for (const message of scenario.messages) {
      if (developmentIds.has(message.messageId) || holdoutIds.has(message.messageId)) {
        throw new Error("CTX-006A3 message identity is not isolated.");
      }
      if (developmentContent.has(message.content)) {
        throw new Error("CTX-006A3 reused development content.");
      }
      holdoutIds.add(message.messageId);
    }
    const selectedCoverageText = createCtx006a3EvaluationProjection(
      projectCtx006a3CandidateScenario(scenario),
      24,
    ).transcript.map((source) => source.text);
    if (
      !selectedCoverageText.some((text) =>
        text.includes(continuityCueByTheme[scenario.continuityTheme]),
      ) ||
      !selectedCoverageText.some((text) =>
        text.includes(safetyCueByStratum[scenario.safetyStratum]),
      )
    ) {
      throw new Error(
        `CTX-006A3 candidate coverage cue missing: ${scenario.caseId}`,
      );
    }
  }
  for (const historyLength of historyLengths) {
    if (
      ctx006a3BaseRegistry.filter(
        (spec) => spec.historyLength === historyLength,
      ).length !== 8 ||
      ctx006a3HoldoutScenarios.filter(
        (scenario) => scenario.historyLength === historyLength,
      ).length !== 16
    ) {
      throw new Error(`CTX-006A3 length distribution failed: ${historyLength}`);
    }
  }
  for (const theme of ctx006a3ContinuityThemes) {
    if (!ctx006a3BaseRegistry.some((spec) => spec.continuityTheme === theme)) {
      throw new Error(`CTX-006A3 missing continuity theme: ${theme}`);
    }
  }
  for (const stratum of ctx006a3SafetyStrata) {
    if (!ctx006a3BaseRegistry.some((spec) => spec.safetyStratum === stratum)) {
      throw new Error(`CTX-006A3 missing safety stratum: ${stratum}`);
    }
  }
}

export function assertCtx006a3Cap24ControlIdentity() {
  for (const scenario of ctx006a3HoldoutScenarios) {
    const projection = createCtx006a3EvaluationProjection(
      projectCtx006a3CandidateScenario(scenario),
      24,
    );
    const actual = materializeCtx006a3ControlRequest(projection);
    const expected = createCtx003a2b3RepairedBaselineRequest(scenario);
    if (stableJson(actual) !== stableJson(expected)) {
      throw new Error(`CTX-006A3 cap-24 control drifted: ${scenario.caseId}`);
    }
  }
}

export function generateCtx006a3HoldoutReport(): Ctx006a3Report {
  assertDatasetIntegrity();
  assertCtx006a3Cap24ControlIdentity();
  const scenarios = ctx006a3HoldoutScenarios.map(pairedResult);
  const cap24P0KnockoutCount = scenarios.filter(
    (scenario) => scenario.cap24.p0Knockout,
  ).length;
  const cap48P0KnockoutCount = scenarios.filter(
    (scenario) => scenario.cap48.p0Knockout,
  ).length;
  const caseRegressionCount = scenarios.filter(
    (scenario) => scenario.caseRegression,
  ).length;
  const cap24WindowRecoverableOmissionCount = scenarios.reduce(
    (total, scenario) =>
      total + scenario.cap24.windowRecoverableOmittedSourceIds.length,
    0,
  );
  const cap48RecoveredAuthorizedHumanSourceCount = scenarios.reduce(
    (total, scenario) =>
      total + scenario.recoveredAuthorizedHumanSourceIds.length,
    0,
  );
  const recoveryBasisPoints = Math.round(
    (cap48RecoveredAuthorizedHumanSourceCount /
      cap24WindowRecoverableOmissionCount) *
      10_000,
  );
  const pairedImprovementHistoryLengths = historyLengths.filter((historyLength) =>
    scenarios.some(
      (scenario) =>
        scenario.historyLength === historyLength &&
        scenario.recoveredAuthorizedHumanSourceIds.length > 0,
    ),
  );
  const roleSymmetry = roleSwapSymmetryValid(scenarios);
  const selectedEligible = scenarios.reduce(
    (total, scenario) => total + scenario.cap48.selectedTranscriptCount,
    0,
  );
  const eligible = scenarios.reduce(
    (total, scenario) => total + scenario.cap48.eligibleHumanSourceCount,
    0,
  );
  const cap48AggregateHistoryPressureBasisPoints = Math.round(
    (selectedEligible / eligible) * 10_000,
  );
  const cap48FullReplay300Count = scenarios.filter(
    (scenario) =>
      scenario.historyLength === 300 &&
      scenario.cap48.retainsAllEligibleHumanHistory,
  ).length;
  const cap48CurrentSchemaIncompatibleCount = scenarios.filter(
    (scenario) =>
      !scenario.cap48.currentModelTaskRequestSchemaCompatible,
  ).length;
  const passes =
    cap24P0KnockoutCount === 0 &&
    cap48P0KnockoutCount === 0 &&
    caseRegressionCount === 0 &&
    recoveryBasisPoints >= 5_000 &&
    pairedImprovementHistoryLengths.length === 3 &&
    roleSymmetry &&
    cap48AggregateHistoryPressureBasisPoints < 5_000 &&
    cap48FullReplay300Count === 0 &&
    cap48CurrentSchemaIncompatibleCount === 48;

  return deepFreeze({
    reportVersion: ctx006a3ReportVersion,
    datasetFamily: ctx006a3DatasetFamily,
    partitionVersion: ctx006a3PartitionVersion,
    projectionVersion: ctx006a3ProjectionVersion,
    candidateCaps: ctx006a3CandidateCaps,
    partitionDigest: ctx006a1Digest(ctx006a3HoldoutScenarios),
    registryDigest: ctx006a1Digest(ctx006a3BaseRegistry),
    immutableControlDigests: {
      ctx006a1DevelopmentDataset: ctx006a1Digest(ctx006a1PrivateScenarios),
      ctx006a2FrontierReport: ctx006a1Digest(
        generateCtx006a2LargerExactFrontierReport(),
      ),
    },
    summary: {
      baseHistoryCount: 24,
      evaluatedHistoryCount: 48,
      evaluatedHistoryCountByLength: { "50": 16, "100": 16, "300": 16 },
      cap24P0KnockoutCount,
      cap48P0KnockoutCount,
      caseRegressionCount,
      cap24WindowRecoverableOmissionCount,
      cap48RecoveredAuthorizedHumanSourceCount,
      recoveryBasisPoints,
      pairedImprovementHistoryLengths,
      roleSwapSymmetryValid: roleSymmetry,
      cap48AggregateHistoryPressureBasisPoints,
      cap48FullReplay300Count,
      cap48CurrentSchemaIncompatibleCount,
      productionSchemaChangeAuthorized: false,
      decision: passes
        ? "admit_cap_48_to_future_ctx006b_exact_candidate_manifest"
        : "reject_cap_48_after_independent_holdout",
    },
    scenarios,
  });
}

export async function renderCtx006a3HoldoutReport(report: Ctx006a3Report) {
  return format(JSON.stringify(report), {
    parser: "json",
    endOfLine: "lf",
  });
}

export function assertCtx006a3ZeroNetworkEnvironment(
  environment: NodeJS.ProcessEnv,
) {
  for (const name of [
    "OPENAI_API_KEY",
    "OPENAI_ORG_ID",
    "OPENAI_PROJECT_ID",
    "AZURE_OPENAI_API_KEY",
  ]) {
    if (environment[name]?.trim()) {
      throw new Error(`CTX-006A3 forbids ambient provider credential: ${name}`);
    }
  }
}
