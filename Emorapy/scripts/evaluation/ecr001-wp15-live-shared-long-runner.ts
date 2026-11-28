import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { relative, resolve } from "node:path";

import { parseTestDatabaseEnvironment } from "@/server/config/database-environment";
import type { DatabaseConnection } from "@/server/data/database";
import { readConversationRuntimeAttemptUsing } from "@/server/runtime/conversation-runtime-attempt-service";
import {
  createEcr001Wp15BudgetGate,
  ecr001Wp15BudgetSlots,
} from "./ecr001-wp15-budget";
import {
  buildEcr001Wp15SharedLongCandidate,
  matchEcr001Wp15SharedLongExpectedIdentity,
  type Ecr001Wp15SharedLongCandidate,
  type Ecr001Wp15SharedLongExpectedIdentity,
  type Ecr001Wp15SharedLongExpectedScope,
} from "./ecr001-wp15-shared-long-candidate";
import {
  ecr001Wp15SharedLongCandidatePolicy,
  ecr001Wp15SharedLongCaseId,
  ecr001Wp15SharedLongExactSourceCaseId,
} from "./ecr001-wp15-shared-long-case-material";
import {
  executeEcr001Wp15SharedLongHistoryTurn,
  type Ecr001Wp15SharedLongHistoryMaterial,
} from "./ecr001-wp15-shared-long-execution";
import { Ecr001Wp15NativeCountStop } from "./ecr001-wp15-native-fetch";
import type { Ecr001Wp15SharedVerifiedNativeCount } from "./ecr001-wp15-shared-pair";
import {
  ecr001Wp15LiveSharedLongAcceptedLimits,
  openEcr001Wp15LiveSharedLongReceipt,
  validateEcr001Wp15LiveSharedLongApproval,
  type Ecr001Wp15LiveSharedLongApprovalInput,
  type Ecr001Wp15LiveSharedLongAuthorizedScope,
} from "./ecr001-wp15-live-shared-long-preflight";
import {
  createEcr001Wp15LiveSharedLongDispatchGuard,
  createEcr001Wp15LiveProviderProfile,
  isEcr001Wp15LiveAuthorizationWindowOpen,
  isEcr001Wp15LiveDatabaseAttestationValid,
  safeEcr001Wp15LiveFailureCode,
  type Ecr001Wp15LiveDatabaseAttestation,
  type Ecr001Wp15LiveShortDispatchGuard,
  type Ecr001Wp15LiveShortRunnerDependencies,
  type Ecr001Wp15LiveShortTransportSnapshot,
} from "./ecr001-wp15-live-short-runner";
import type { Ecr001Wp15LiveTargetIdentity } from "./ecr001-wp15-live-short-candidate";
import { createEcr001Wp15OutboundFetch } from "./ecr001-wp15-outbound-fetch";
import type { Ecr001Wp15OutboundFetchProfiles } from "./ecr001-wp15-outbound-fetch";
import { createEcr001Wp15ShortProviderObservation } from "./ecr001-wp15-short-provider-observation";
import type { Ecr001Wp15ShortProviderObservationRecord } from "./ecr001-wp15-short-provider-observation";
import {
  writeEcr001Wp15LiveSharedLongBlindArtifact,
  writeEcr001Wp15LiveShortBatchMetadata,
  type Ecr001Wp15SharedLongBlindArtifact,
} from "./ecr001-wp15-short-batch-output";
import { createEcr001Wp15LiveSharedLongConfiguration } from "./ecr001-wp15-shared-long-execution";
import {
  captureEcr001Wp15SharedLongCount,
  captureEcr001Wp15SharedLongGeneration,
  verifyEcr001Wp15SharedLongCheckpointEvidence,
  type Ecr001Wp15SharedLongCheckpointEvidence,
  type Ecr001Wp15SharedLongCountCapture,
  type Ecr001Wp15SharedLongGenerationCapture,
} from "./ecr001-wp15-shared-long-checkpoint-evidence";

const fixedOutboundProfiles = Object.freeze({
  personal: Object.freeze({
    model: ecr001Wp15BudgetSlots[0].model,
    reasoningEffort: "high",
  }),
  shared: Object.freeze({
    model: ecr001Wp15SharedLongCandidatePolicy.model,
    reasoningEffort: ecr001Wp15SharedLongCandidatePolicy.reasoningEffort,
  }),
}) satisfies Ecr001Wp15OutboundFetchProfiles;

type EnvironmentSource = Readonly<Record<string, string | undefined>>;

export type Ecr001Wp15LiveSharedLongPreflightInput = Readonly<{
  repositoryRoot: string;
  targetIdentity: Ecr001Wp15LiveTargetIdentity;
  expectedIdentity: Ecr001Wp15SharedLongExpectedIdentity;
  approvalRecordBytes: Uint8Array;
  trustedApprovalDigest: string;
  caseSelection?: typeof ecr001Wp15SharedLongExactSourceCaseId;
}>;

export type Ecr001Wp15LiveSharedLongRunnerInput =
  Ecr001Wp15LiveSharedLongPreflightInput &
    Readonly<{
      environmentSource: EnvironmentSource;
      expectedDatabaseSystemId: string;
    }>;

export type Ecr001Wp15LiveSharedLongCaseArguments = Readonly<{
  modeArguments: readonly string[];
  caseSelection?: typeof ecr001Wp15SharedLongExactSourceCaseId;
}>;

export function parseEcr001Wp15LiveSharedLongCaseArguments(
  args: readonly string[],
): Ecr001Wp15LiveSharedLongCaseArguments {
  const modeArguments: string[] = [];
  let caseSelection: typeof ecr001Wp15SharedLongExactSourceCaseId | undefined;
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    if (argument !== "--case") {
      modeArguments.push(argument ?? "");
      continue;
    }
    const value = args[index + 1];
    if (
      caseSelection !== undefined ||
      value !== ecr001Wp15SharedLongExactSourceCaseId
    ) {
      throw new Error("ecr001_wp15_live_cli_arguments_rejected");
    }
    caseSelection = value;
    index += 1;
  }
  return Object.freeze({
    modeArguments: Object.freeze(modeArguments),
    ...(caseSelection === undefined ? {} : { caseSelection }),
  });
}

export type Ecr001Wp15LiveSharedLongPreflightOutcome =
  | Readonly<{
      status: "ready";
      candidate: Ecr001Wp15SharedLongCandidate;
      expectedScope: Ecr001Wp15SharedLongExpectedScope;
      authorizedScope: Ecr001Wp15LiveSharedLongAuthorizedScope;
    }>
  | Readonly<{
      status: "blocked";
      stage: "candidate" | "identity" | "approval";
      reason: string;
    }>;

type SharedLongExecution = Awaited<
  ReturnType<typeof executeEcr001Wp15SharedLongHistoryTurn>
>;

type SharedLongExecutionSummary = Readonly<{
  status: string;
  reason: string | null;
  fixtureNamespace: string;
  roomId: string;
  caseId: string;
  operationId: string | null;
  triggerId: string | null;
  outputMessageId: string | null;
  answerDigest: string | null;
  replayNoIo: boolean;
  priorReplyObserved: boolean | null;
  requestsUsed: number | null;
  sources: readonly Readonly<{
    role: string;
    purpose: string;
    sourceId: string;
    revision: string;
  }>[];
  mentionSourceId: string | null;
  readback: Readonly<{
    mayaVisible: boolean;
    danielVisible: boolean;
    sameAnswer: boolean;
    triggerVisible: Readonly<{ maya: boolean; daniel: boolean }>;
    triggerStatus: Readonly<{ maya: string | null; daniel: string | null }>;
  }>;
  budget: Readonly<{
    status: string;
    stopReason: string | null;
    countCallsStarted: number;
    countedInputs: readonly Readonly<{
      slotId: string;
      countId: string;
      inputTokens: number;
      projectionDigest: string;
    }>[];
    generatedSlots: readonly string[];
    reservedNanoUsd: number;
    maxBudgetNanoUsd: number;
  }>;
  verifiedAdmissions: readonly Readonly<{
    countId: string;
    slotId: string;
    operationId: string;
    graphId: string;
    nodeId: string;
    attemptId: string;
    clientRequestId: string;
    requestDigest: string;
    projectionDigest: string;
    inputTokens: number;
    outputTokenLimit: number;
  }>[];
}>;

type VerifiedFirstCount = Readonly<{
  schemaVersion: "ecr001_wp15_verified_first_count/1";
  fixtureNamespace: string;
  roomId: string;
  caseId: string;
  actorId: string;
  sourceMessageId: string;
  operationId: string;
  countId: string;
  slotId: "shared_long_history_1";
  countRequestDigest: string;
  projectionDigest: string;
  inputTokens: number;
  runtimeContextSchemaVersion: "runtime_context/2";
  checkpoint: null;
}>;

type VerifiedUnknownTerminal = Readonly<{
  operationId: string;
  graphId: string;
  nodeId: string;
  attemptId: string;
  clientRequestId: string;
  admissionEventDigest: string;
  firstTerminalEventDigest: string;
  ordinal: number;
  purpose: "compaction" | "reply" | "tool_continuation";
  sendState: "sent" | "unknown";
  providerOutcome: "delivery_unknown";
  validationOutcome: "rejected";
  publicationOutcome: "withheld";
  reason: "provider_transport";
}>;

export type Ecr001Wp15LiveSharedLongBatchResult = Readonly<{
  status: "completed" | "stopped" | "blocked" | "failed";
  stage: string;
  reason: string | null;
  batchId: string | null;
  receiptPath: string | null;
  metadataPath: string | null;
  blindArtifact: Ecr001Wp15SharedLongBlindArtifact | null;
  scopeFingerprint: string | null;
  fixtureNamespace: string | null;
  database: Readonly<{ major: 18; journalCount: string }> | null;
  transport: Ecr001Wp15LiveShortTransportSnapshot;
  observations: readonly Ecr001Wp15ShortProviderObservationRecord[];
  verifiedFirstCount: VerifiedFirstCount | null;
  verifiedUnknownTerminal: VerifiedUnknownTerminal | null;
  verifiedCheckpointEvidence: Ecr001Wp15SharedLongCheckpointEvidence | null;
  execution: SharedLongExecutionSummary | null;
}>;

const emptyTransport: Ecr001Wp15LiveShortTransportSnapshot = Object.freeze({
  requestCount: 0,
  countCalls: 0,
  generations: 0,
  countByModel: Object.freeze({
    [ecr001Wp15BudgetSlots[0].model]: 0,
    [ecr001Wp15BudgetSlots[4].model]: 0,
  }),
  generationsByModel: Object.freeze({
    [ecr001Wp15BudgetSlots[0].model]: 0,
    [ecr001Wp15BudgetSlots[4].model]: 0,
  }),
});

function validDate(value: Date): boolean {
  return value instanceof Date && Number.isFinite(value.getTime());
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function verifiedInitialRuntimeContext(
  count: Ecr001Wp15SharedVerifiedNativeCount,
): Record<string, unknown> | null {
  const request: unknown = count.preview.request;
  if (!isRecord(request) || !Array.isArray(request.input)) return null;
  const runtimeContexts: Record<string, unknown>[] = [];
  for (const item of request.input) {
    if (
      !isRecord(item) ||
      item.type !== "message" ||
      item.role !== "user" ||
      typeof item.content !== "string"
    ) {
      continue;
    }
    try {
      const envelope: unknown = JSON.parse(item.content);
      if (isRecord(envelope) && envelope.kind === "runtime_context") {
        runtimeContexts.push(envelope);
      }
    } catch {
      // The count projection is already structurally validated; this reader
      // only locates its opaque initial runtime context.
    }
  }
  if (runtimeContexts.length !== 1) return null;
  const [envelope] = runtimeContexts;
  return envelope ?? null;
}

function verifiedFirstCountMetadata(input: Readonly<{
  count: Ecr001Wp15SharedVerifiedNativeCount;
  fixtureNamespace: string;
  model: string;
}>): VerifiedFirstCount | null {
  const { count } = input;
  const request: unknown = count.preview.request;
  const envelope = verifiedInitialRuntimeContext(count);
  const replyToTrigger =
    envelope && isRecord(envelope.replyToTrigger)
      ? envelope.replyToTrigger
      : null;
  if (
    !isRecord(request) ||
    !envelope ||
    count.slotId !== "shared_long_history_1" ||
    count.scope.fixtureNamespace !== input.fixtureNamespace ||
    count.scope.roomId.trim().length === 0 ||
    count.scope.actorId.trim().length === 0 ||
    count.scope.sourceMessageId.trim().length === 0 ||
    count.scope.operationId.trim().length === 0 ||
    count.scope.operationKey.trim().length === 0 ||
    count.countId.trim().length === 0 ||
    !/^[a-f0-9]{64}$/.test(count.countRequestDigest) ||
    count.countRequestDigest !== count.preview.requestDigest ||
    count.projectionDigest !== count.preview.projectionDigest ||
    !Number.isSafeInteger(count.inputTokens) ||
    count.inputTokens < 0 ||
    request.model !== input.model ||
    envelope.schemaVersion !== "runtime_context/2" ||
    envelope.threadId !== count.scope.roomId ||
    envelope.operationId !== count.scope.operationId ||
    envelope.checkpoint !== null ||
    !replyToTrigger ||
    replyToTrigger.sourceId !== count.scope.sourceMessageId
  ) {
    return null;
  }
  return Object.freeze({
    schemaVersion: "ecr001_wp15_verified_first_count/1",
    fixtureNamespace: count.scope.fixtureNamespace,
    roomId: count.scope.roomId,
    caseId: count.scope.caseId,
    actorId: count.scope.actorId,
    sourceMessageId: count.scope.sourceMessageId,
    operationId: count.scope.operationId,
    countId: count.countId,
    slotId: count.slotId,
    countRequestDigest: count.countRequestDigest,
    projectionDigest: count.projectionDigest,
    inputTokens: count.inputTokens,
    runtimeContextSchemaVersion: "runtime_context/2",
    checkpoint: null,
  });
}

function sha256(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function environmentForBatch(
  databaseUrl: string,
  namespace: string,
): EnvironmentSource {
  return Object.freeze({
    APP_ENV: "test",
    APP_BASE_URL: "http://127.0.0.1:3000",
    DATABASE_URL: databaseUrl,
    DEMO_FIXTURE_NAMESPACE: namespace,
    LOG_LEVEL: "error",
  });
}

function approvalInput(
  input: Ecr001Wp15LiveSharedLongPreflightInput,
  expectedScope: Ecr001Wp15SharedLongExpectedScope,
  now: Date,
): Ecr001Wp15LiveSharedLongApprovalInput {
  return Object.freeze({
    approvalRecordBytes: input.approvalRecordBytes,
    trustedApprovalDigest: input.trustedApprovalDigest,
    observedAt: now.toISOString(),
    expectedScope,
  });
}

function failedResult(input: Readonly<{
  status?: "blocked" | "failed" | "stopped";
  stage: string;
  reason: string;
  batchId?: string | null;
  receiptPath?: string | null;
  metadataPath?: string | null;
  blindArtifact?: Ecr001Wp15SharedLongBlindArtifact | null;
  scopeFingerprint?: string | null;
  fixtureNamespace?: string | null;
  database?: Readonly<{ major: 18; journalCount: string }> | null;
  transport?: Ecr001Wp15LiveShortTransportSnapshot;
  observations?: readonly Ecr001Wp15ShortProviderObservationRecord[];
  verifiedFirstCount?: VerifiedFirstCount | null;
  verifiedUnknownTerminal?: VerifiedUnknownTerminal | null;
  verifiedCheckpointEvidence?: Ecr001Wp15SharedLongCheckpointEvidence | null;
  execution?: SharedLongExecutionSummary | null;
}>): Ecr001Wp15LiveSharedLongBatchResult {
  return Object.freeze({
    status: input.status ?? "failed",
    stage: input.stage,
    reason: input.reason,
    batchId: input.batchId ?? null,
    receiptPath: input.receiptPath ?? null,
    metadataPath: input.metadataPath ?? null,
    blindArtifact: input.blindArtifact ?? null,
    scopeFingerprint: input.scopeFingerprint ?? null,
    fixtureNamespace: input.fixtureNamespace ?? null,
    database: input.database ?? null,
    transport: input.transport ?? emptyTransport,
    observations: input.observations ?? Object.freeze([]),
    verifiedFirstCount: input.verifiedFirstCount ?? null,
    verifiedUnknownTerminal: input.verifiedUnknownTerminal ?? null,
    verifiedCheckpointEvidence: input.verifiedCheckpointEvidence ?? null,
    execution: input.execution ?? null,
  });
}

function scopeFingerprint(scope: Ecr001Wp15LiveSharedLongAuthorizedScope): string {
  return sha256(
    JSON.stringify({
      caseId: scope.caseId,
      materialDigest: scope.materialDigest,
      policyDigest: scope.policyDigest,
      sourceManifestDigest: scope.sourceManifestDigest,
      projectKeyDigest: scope.projectKeyDigest,
      credentialProfileLocatorDigest: scope.credentialProfileLocatorDigest,
      priceVersion: scope.priceVersion,
    }),
  );
}

function safeTurnReason(turn: SharedLongExecution["turn"]): string | null {
  if (!("reason" in turn) || typeof turn.reason !== "string") return null;
  const parts = turn.reason.split(":");
  if (
    parts[0] === "unknown" &&
    parts.length >= 2 &&
    parts.length <= 3 &&
    parts.slice(1).every((part) => /^[a-z0-9_]{1,64}$/.test(part))
  ) {
    return turn.reason;
  }
  if (turn.reason === "withheld:known_terminal") return turn.reason;
  const roomStatuses = new Set([
    "no_work",
    "revision_mismatch",
    "live_lease",
    "invalid_input",
    "not_found",
    "revision_unavailable",
    "unavailable",
    "published",
    "cancelled",
    "recovered",
    "replayed",
    "not_completed",
  ]);
  if (
    parts[0] === "driver" &&
    parts.length === 3 &&
    ["ok", "invalid_input", "unavailable"].includes(parts[1] ?? "") &&
    (parts[2] === "" ||
      parts[2]
        ?.split(",")
        .every((status) => roomStatuses.has(status)))
  ) {
    return turn.reason;
  }
  return null;
}

type Ecr001Wp15LiveSharedLongDescribeInput = Readonly<{
  repositoryRoot: string;
  targetIdentity: Ecr001Wp15LiveTargetIdentity;
  now: Date;
  caseSelection?: typeof ecr001Wp15SharedLongExactSourceCaseId;
}>;

type Ecr001Wp15LiveSharedLongDescribeResultFor<
  Candidate extends Ecr001Wp15SharedLongCandidate,
> =
  | Readonly<{
      status: "ready";
      summary: Readonly<{
        sourceManifestDigest: string;
        sourceFileCount: number;
        caseId: Candidate["caseId"];
        materialDigest: Candidate["materialDigest"];
        policyDigest: string;
        projectKeyDigest: string;
        credentialProfileLocatorDigest: string;
        priceVersion: Candidate["priceVersion"];
        priceExpiresAt: string;
        model: typeof ecr001Wp15LiveSharedLongAcceptedLimits.model;
        reasoningEffort: typeof ecr001Wp15LiveSharedLongAcceptedLimits.reasoningEffort;
        maxCountCalls: typeof ecr001Wp15LiveSharedLongAcceptedLimits.maxCountCalls;
        maxGenerations: typeof ecr001Wp15LiveSharedLongAcceptedLimits.maxGenerations;
        maxSpendNanoUsd: typeof ecr001Wp15LiveSharedLongAcceptedLimits.maxSpendNanoUsd;
      }>;
    }>
  | Readonly<{ status: "blocked"; stage: "candidate"; reason: string }>;

type Ecr001Wp15LiveSharedLongDefaultCandidate = Extract<
  Ecr001Wp15SharedLongCandidate,
  { caseId: typeof ecr001Wp15SharedLongCaseId }
>;
type Ecr001Wp15LiveSharedLongExactSourceCandidate = Extract<
  Ecr001Wp15SharedLongCandidate,
  { caseSelection: typeof ecr001Wp15SharedLongExactSourceCaseId }
>;
type Ecr001Wp15LiveSharedLongDescribeResult =
  Ecr001Wp15LiveSharedLongDescribeResultFor<Ecr001Wp15SharedLongCandidate>;

export function describeEcr001Wp15LiveSharedLongBatch(
  input: Ecr001Wp15LiveSharedLongDescribeInput & { caseSelection?: undefined },
): Ecr001Wp15LiveSharedLongDescribeResultFor<Ecr001Wp15LiveSharedLongDefaultCandidate>;
export function describeEcr001Wp15LiveSharedLongBatch(
  input: Ecr001Wp15LiveSharedLongDescribeInput & {
    caseSelection: typeof ecr001Wp15SharedLongExactSourceCaseId;
  },
): Ecr001Wp15LiveSharedLongDescribeResultFor<Ecr001Wp15LiveSharedLongExactSourceCandidate>;
export function describeEcr001Wp15LiveSharedLongBatch(
  input: Ecr001Wp15LiveSharedLongDescribeInput,
): Ecr001Wp15LiveSharedLongDescribeResult;
export function describeEcr001Wp15LiveSharedLongBatch(
  input: Ecr001Wp15LiveSharedLongDescribeInput,
): Ecr001Wp15LiveSharedLongDescribeResult {
  if (!validDate(input.now)) {
    return Object.freeze({
      status: "blocked",
      stage: "candidate",
      reason: "clock_invalid",
    });
  }
  const built =
    input.caseSelection === undefined
      ? buildEcr001Wp15SharedLongCandidate({
          repositoryRoot: input.repositoryRoot,
          targetIdentity: input.targetIdentity,
          now: input.now,
        })
      : buildEcr001Wp15SharedLongCandidate({
          repositoryRoot: input.repositoryRoot,
          targetIdentity: input.targetIdentity,
          now: input.now,
          caseSelection: input.caseSelection,
        });
  if (built.status !== "ready") {
    return Object.freeze({
      status: "blocked",
      stage: "candidate",
      reason: built.reason,
    });
  }
  const { candidate } = built;
  return Object.freeze({
    status: "ready",
    summary: Object.freeze({
      sourceManifestDigest: candidate.sourceManifestDigest,
      sourceFileCount: candidate.sourceFileCount,
      caseId: candidate.caseId,
      materialDigest: candidate.materialDigest,
      policyDigest: candidate.policyDigest,
      projectKeyDigest: candidate.targetDigest,
      credentialProfileLocatorDigest:
        candidate.identityBinding.credentialProfileLocatorDigest,
      priceVersion: candidate.priceVersion,
      priceExpiresAt: candidate.priceExpiresAt,
      model: ecr001Wp15LiveSharedLongAcceptedLimits.model,
      reasoningEffort: ecr001Wp15LiveSharedLongAcceptedLimits.reasoningEffort,
      maxCountCalls: ecr001Wp15LiveSharedLongAcceptedLimits.maxCountCalls,
      maxGenerations: ecr001Wp15LiveSharedLongAcceptedLimits.maxGenerations,
      maxSpendNanoUsd: ecr001Wp15LiveSharedLongAcceptedLimits.maxSpendNanoUsd,
    }),
  });
}

export function preflightEcr001Wp15LiveSharedLongBatch(
  input: Ecr001Wp15LiveSharedLongPreflightInput,
  now: Date,
): Ecr001Wp15LiveSharedLongPreflightOutcome {
  if (!validDate(now)) {
    return Object.freeze({
      status: "blocked",
      stage: "candidate",
      reason: "clock_invalid",
    });
  }
  const built = buildEcr001Wp15SharedLongCandidate({
    repositoryRoot: input.repositoryRoot,
    targetIdentity: input.targetIdentity,
    now,
    ...(input.caseSelection === undefined
      ? {}
      : { caseSelection: input.caseSelection }),
  });
  if (built.status !== "ready") {
    return Object.freeze({
      status: "blocked",
      stage: "candidate",
      reason: built.reason,
    });
  }
  const identity = matchEcr001Wp15SharedLongExpectedIdentity({
    candidate: built.candidate,
    expected: input.expectedIdentity,
  });
  if (identity.status !== "matched") {
    return Object.freeze({
      status: "blocked",
      stage: "identity",
      reason: identity.reason,
    });
  }
  const approval = validateEcr001Wp15LiveSharedLongApproval(
    approvalInput(input, identity.expectedScope, now),
  );
  if (approval.status !== "ready") {
    return Object.freeze({
      status: "blocked",
      stage: "approval",
      reason: approval.reason,
    });
  }
  return Object.freeze({
    status: "ready",
    candidate: built.candidate,
    expectedScope: identity.expectedScope,
    authorizedScope: approval.scope,
  });
}

function summarizeExecution(
  execution: SharedLongExecution,
): SharedLongExecutionSummary {
  const { turn } = execution;
  const published = turn.status === "published" ? turn : null;
  const mayaMessage = published
    ? execution.readbacks.maya.messages.find(
        ({ id }) => id === published.outputMessageId,
      )
    : undefined;
  const danielMessage = published
    ? execution.readbacks.daniel.messages.find(
        ({ id }) => id === published.outputMessageId,
      )
    : undefined;
  const mayaVisible = mayaMessage?.authorType === "shared_facilitator";
  const danielVisible = danielMessage?.authorType === "shared_facilitator";
  const sameAnswer =
    published !== null &&
    mayaVisible &&
    danielVisible &&
    mayaMessage?.text === published.replyText &&
    danielMessage?.text === published.replyText;
  const triggerId = turn.triggerId ?? null;
  const mayaTrigger = triggerId
    ? execution.readbacks.maya.messages.find(({ id }) => id === triggerId)
    : undefined;
  const danielTrigger = triggerId
    ? execution.readbacks.daniel.messages.find(({ id }) => id === triggerId)
    : undefined;
  const mentionSource = execution.mention.source;
  const isExpectedMention = (
    message: typeof mayaTrigger,
  ): boolean =>
    mentionSource !== null &&
    message?.authorType === "human" &&
    message.id === mentionSource.sourceId &&
    message.authorUserId === mentionSource.authorUserId &&
    message.text === mentionSource.text;
  const triggerVisible = Object.freeze({
    maya: isExpectedMention(mayaTrigger),
    daniel: isExpectedMention(danielTrigger),
  });
  const triggerStatus = Object.freeze({
    maya:
      mayaTrigger?.authorType === "human"
        ? (mayaTrigger.facilitatorRequestStatus ?? null)
        : null,
    daniel:
      danielTrigger?.authorType === "human"
        ? (danielTrigger.facilitatorRequestStatus ?? null)
        : null,
  });
  const safeReason = safeTurnReason(turn);

  return Object.freeze({
    status: turn.status,
    reason: safeReason,
    fixtureNamespace: execution.fixtureNamespace,
    roomId: execution.room.roomId,
    caseId: execution.room.caseId,
    operationId: turn.operationId ?? null,
    triggerId,
    outputMessageId: published?.outputMessageId ?? null,
    answerDigest:
      published && sameAnswer ? sha256(published.replyText) : null,
    replayNoIo: published?.replayNoIo ?? false,
    priorReplyObserved: published?.priorReplyObserved ?? null,
    requestsUsed: published?.requestsUsed ?? null,
    sources: Object.freeze(
      execution.sources.map(({ role, purpose, sourceId, revision }) =>
        Object.freeze({ role, purpose, sourceId, revision }),
      ),
    ),
    mentionSourceId: execution.mention.source?.sourceId ?? null,
    readback: Object.freeze({
      mayaVisible,
      danielVisible,
      sameAnswer,
      triggerVisible,
      triggerStatus,
    }),
    budget: Object.freeze({
      status: execution.budget.status,
      stopReason: execution.budget.stopReason,
      countCallsStarted: execution.budget.countCallsStarted,
      countedInputs: Object.freeze(
        execution.budget.countedInputs.map(
          ({ slotId, countId, inputTokens, projectionDigest }) =>
            Object.freeze({ slotId, countId, inputTokens, projectionDigest }),
        ),
      ),
      generatedSlots: execution.budget.generatedSlots,
      reservedNanoUsd: execution.budget.reservedNanoUsd,
      maxBudgetNanoUsd: execution.budget.maxBudgetNanoUsd,
    }),
    verifiedAdmissions: Object.freeze(
      execution.verifiedAdmissions.map(
        ({ evidence, graphId, nodeId, attemptId, clientRequestId }) =>
        Object.freeze({
          countId: evidence.countId,
          slotId: evidence.slotId,
          operationId: evidence.operationId,
          graphId,
          nodeId,
          attemptId,
          clientRequestId,
          requestDigest: evidence.requestDigest,
          projectionDigest: evidence.projectionDigest,
          inputTokens: evidence.inputTokens,
          outputTokenLimit: evidence.outputTokenLimit,
        }),
      ),
    ),
  });
}

async function verifyUnknownSharedLongGeneration(input: Readonly<{
  connection: DatabaseConnection;
  execution: SharedLongExecution;
  firstCount: VerifiedFirstCount;
  countCaptures: readonly Ecr001Wp15SharedLongCountCapture[];
  generationCaptures: readonly Ecr001Wp15SharedLongGenerationCapture[];
  batchId: string;
  approvalDigest: string;
  receiptPath: string;
  observations: readonly Ecr001Wp15ShortProviderObservationRecord[];
  dispatchGuard: Ecr001Wp15LiveShortDispatchGuard;
}>): Promise<VerifiedUnknownTerminal | null> {
  const { execution } = input;
  const admissions = execution.verifiedAdmissions;
  const attemptCount = admissions.length;
  const slots = [
    "shared_long_history_1",
    "shared_long_history_2",
    "shared_long_history_3",
    "shared_long_history_4",
  ] as const;
  const firstAdmission = admissions[0];
  const readback = summarizeExecution(execution).readback;
  if (
    execution.turn.status !== "not_published" ||
    execution.budget.stopReason !== "generation_unknown" ||
    attemptCount < 1 ||
    attemptCount > slots.length ||
    execution.budget.generatedSlots.length !== attemptCount ||
    readback.triggerVisible.maya !== true ||
    readback.triggerVisible.daniel !== true ||
    readback.triggerStatus.maya !== "pending" ||
    readback.triggerStatus.daniel !== "pending" ||
    execution.budget.reservedNanoUsd <= 0 ||
    !firstAdmission ||
    firstAdmission.evidence.slotId !== "shared_long_history_1" ||
    firstAdmission.evidence.lane !== "shared_long_history" ||
    firstAdmission.evidence.model !==
      ecr001Wp15SharedLongCandidatePolicy.model ||
    firstAdmission.evidence.operationId !== execution.turn.operationId ||
    firstAdmission.evidence.operationId !== input.firstCount.operationId ||
    execution.fixtureNamespace !== input.firstCount.fixtureNamespace ||
    execution.room.roomId !== input.firstCount.roomId ||
    execution.room.caseId !== input.firstCount.caseId ||
    execution.mention.source?.sourceId !== input.firstCount.sourceMessageId ||
    execution.mention.source?.authorUserId !== input.firstCount.actorId ||
    execution.turn.triggerId !== input.firstCount.sourceMessageId
  ) {
    return null;
  }

  const dispatch = input.dispatchGuard.snapshot();
  if (
    dispatch.generations !== attemptCount ||
    input.observations.length !== attemptCount ||
    input.generationCaptures.length !== attemptCount
  ) {
    return null;
  }

  const storedAttempts = await input.connection.database.transaction(
    async (transaction) => {
      const reads = [];
      for (const admission of admissions) {
        reads.push(
          await readConversationRuntimeAttemptUsing(transaction, {
            fixtureNamespace: input.firstCount.fixtureNamespace,
            operationId: admission.operationId,
            nodeId: admission.nodeId,
          }),
        );
      }
      return reads;
    },
    { isolationLevel: "repeatable read" },
  );
  if (storedAttempts.length !== attemptCount) return null;

  let finalSendState: "sent" | "unknown" | null = null;
  let finalPurpose: "compaction" | "reply" | "tool_continuation" | null = null;
  let finalOrdinal: number | null = null;
  let finalTerminalEventDigest: string | null = null;

  for (let index = 0; index < attemptCount; index += 1) {
    const admission = admissions[index];
    const capture = input.generationCaptures[index];
    const observation = input.observations[index];
    const storedAttempt = storedAttempts[index];
    const expectedSlot = slots[index];
    const isFinal = index === attemptCount - 1;
    const expectedPurpose: "compaction" | "reply" | "tool_continuation" =
      index === 0
        ? "compaction"
        : index === 1
          ? "reply"
          : "tool_continuation";
    const expectedKind = isFinal
      ? "outcome_unknown"
      : index === 0
        ? "summary"
        : "tool_continuation";
    if (
      !admission ||
      !capture ||
      !observation ||
      !storedAttempt ||
      storedAttempt.status !== "found" ||
      !expectedSlot ||
      admission.evidence.slotId !== expectedSlot ||
      execution.budget.generatedSlots[index] !== expectedSlot ||
      admission.evidence.lane !== "shared_long_history" ||
      admission.evidence.model !== ecr001Wp15SharedLongCandidatePolicy.model ||
      admission.operationId !== firstAdmission.operationId ||
      admission.graphId !== firstAdmission.graphId ||
      capture.clientRequestId !== admission.clientRequestId ||
      capture.requestDigest !== admission.evidence.requestDigest ||
      capture.projectionDigest !== admission.evidence.projectionDigest ||
      capture.model !== ecr001Wp15SharedLongCandidatePolicy.model ||
      capture.kind !== (index === 0 ? "native_summary" : "native_reply") ||
      capture.outputTokenLimit !== admission.evidence.outputTokenLimit ||
      observation.sequence !== index + 1 ||
      observation.clientRequestId !== admission.clientRequestId ||
      observation.requestDigest !== admission.evidence.requestDigest ||
      observation.requestedModel !== ecr001Wp15SharedLongCandidatePolicy.model
    ) {
      return null;
    }

    const count = execution.budget.countedInputs.filter(
      (candidate) =>
        candidate.countId === admission.evidence.countId &&
        candidate.slotId === expectedSlot &&
        candidate.inputTokens === admission.evidence.inputTokens &&
        candidate.projectionDigest === admission.evidence.projectionDigest,
    );
    const countCapture = input.countCaptures.filter(
      (candidate) => candidate.countId === admission.evidence.countId,
    );
    if (
      count.length !== 1 ||
      countCapture.length !== 1 ||
      countCapture[0]?.fixtureNamespace !== input.firstCount.fixtureNamespace ||
      countCapture[0]?.roomId !== input.firstCount.roomId ||
      countCapture[0]?.caseId !== input.firstCount.caseId ||
      countCapture[0]?.actorId !== input.firstCount.actorId ||
      countCapture[0]?.sourceMessageId !== input.firstCount.sourceMessageId ||
      countCapture[0]?.operationId !== admission.operationId ||
      countCapture[0]?.slotId !== expectedSlot ||
      countCapture[0]?.inputTokens !== admission.evidence.inputTokens ||
      countCapture[0]?.projectionDigest !== admission.evidence.projectionDigest
    ) {
      return null;
    }

    const statusMatches = isFinal
      ? (observation.responseKind === "transport_throw" &&
          observation.httpStatus === null) ||
        ((observation.responseKind === "http_response" ||
          observation.responseKind === "unparseable_response") &&
          observation.httpStatus !== null &&
          (observation.httpStatus < 200 || observation.httpStatus >= 300))
      : observation.responseKind === "http_response" &&
        observation.httpStatus !== null &&
        observation.httpStatus >= 200 &&
        observation.httpStatus < 300 &&
        observation.providerStatus === "completed" &&
        observation.returnedModel === ecr001Wp15SharedLongCandidatePolicy.model;
    if (!statusMatches) return null;

    const { receipt, nativeState } = storedAttempt;
    const terminal = receipt.firstTerminal;
    if (
      receipt.operationId !== admission.operationId ||
      receipt.graphId !== admission.graphId ||
      receipt.nodeId !== admission.nodeId ||
      receipt.attemptId !== admission.attemptId ||
      receipt.clientRequestId !== admission.clientRequestId ||
      receipt.admission.requestDigest !== admission.evidence.requestDigest ||
      receipt.admission.projectionDigest !== admission.evidence.projectionDigest ||
      receipt.admission.countEvidence.requestDigest !== admission.evidence.requestDigest ||
      receipt.admission.countEvidence.projectionDigest !== admission.evidence.projectionDigest ||
      receipt.admission.countEvidence.inputTokens !== admission.evidence.inputTokens ||
      receipt.admission.purpose !== expectedPurpose ||
      receipt.admission.ordinal !== index + 1 ||
      receipt.admission.authorityProof.operationId !== admission.operationId ||
      receipt.publicationBinding !== null ||
      terminal === null ||
      terminal.sequence !== 1 ||
      terminal.kind !== "result" ||
      terminal.payload.source !== "provider" ||
      terminal.payload.operationId !== admission.operationId ||
      terminal.payload.graphId !== admission.graphId ||
      terminal.payload.nodeId !== admission.nodeId ||
      terminal.payload.attemptId !== admission.attemptId ||
      terminal.payload.admissionEventDigest !== receipt.eventDigest ||
      terminal.payload.outcomeKind !== expectedKind ||
      terminal.payload.observation.purpose !== expectedPurpose ||
      terminal.payload.observation.ordinal !== index + 1 ||
      terminal.payload.observation.provider !== "openai"
    ) {
      return null;
    }

    if (isFinal) {
      if (
        terminal.payload.reason !== "provider_transport" ||
        terminal.payload.observation.outcome !== "outcome_unknown" ||
        (terminal.payload.observation.sendState !== "sent" &&
          terminal.payload.observation.sendState !== "unknown") ||
        nativeState.providerOutcome !== "delivery_unknown" ||
        nativeState.validationOutcome !== "rejected" ||
        nativeState.publicationOutcome !== "withheld"
      ) {
        return null;
      }
      finalSendState = terminal.payload.observation.sendState;
      finalPurpose = terminal.payload.observation.purpose;
      finalOrdinal = terminal.payload.observation.ordinal;
      finalTerminalEventDigest = terminal.eventDigest;
    } else if (
      terminal.payload.reason !== null ||
      terminal.payload.observation.outcome !== "completed" ||
      terminal.payload.observation.sendState !== "sent" ||
      nativeState.providerOutcome !== "runtime_known" ||
      nativeState.validationOutcome !== "validated" ||
      nativeState.publicationOutcome !== "withheld"
    ) {
      return null;
    }
  }

  const lastStoredAttempt = storedAttempts.at(-1);
  if (
    !lastStoredAttempt ||
    lastStoredAttempt.status !== "found" ||
    finalSendState === null ||
    finalPurpose === null ||
    finalOrdinal === null ||
    finalTerminalEventDigest === null
  ) {
    return null;
  }

  let receiptRecords: unknown[];
  try {
    receiptRecords = readFileSync(input.receiptPath, "utf8")
      .trimEnd()
      .split("\n")
      .map((line) => JSON.parse(line) as unknown);
  } catch {
    return null;
  }
  const opened = receiptRecords[0];
  if (
    !opened ||
    !isRecord(opened) ||
    opened.schemaVersion !== "ecr001_wp15_batch_receipt/1" ||
    opened.event !== "batch_opened" ||
    opened.batchId !== input.batchId ||
    opened.sourceDigest !== input.approvalDigest ||
    receiptRecords.length !== 1 + attemptCount * 2
  ) {
    return null;
  }

  let reservedTotal = 0;
  for (let index = 0; index < attemptCount; index += 1) {
    const admission = admissions[index];
    const reserved = receiptRecords[index * 2 + 1];
    const result = receiptRecords[index * 2 + 2];
    if (
      !admission ||
      !reserved ||
      !result ||
      !isRecord(reserved) ||
      !isRecord(result) ||
      reserved.schemaVersion !== "ecr001_wp15_batch_receipt/1" ||
      reserved.event !== "generation_reserved" ||
      reserved.sequence !== index + 1 ||
      reserved.slotId !== admission.evidence.slotId ||
      reserved.requestDigest !== admission.evidence.requestDigest ||
      typeof reserved.reservedNanoUsd !== "number" ||
      !Number.isSafeInteger(reserved.reservedNanoUsd) ||
      reserved.reservedNanoUsd <= 0 ||
      result.schemaVersion !== "ecr001_wp15_batch_receipt/1" ||
      result.event !== "generation_result" ||
      result.sequence !== reserved.sequence ||
      result.slotId !== reserved.slotId ||
      result.requestDigest !== reserved.requestDigest ||
      result.outcome !== (index === attemptCount - 1 ? "unknown" : "completed")
    ) {
      return null;
    }
    reservedTotal += reserved.reservedNanoUsd;
    if (!Number.isSafeInteger(reservedTotal)) return null;
  }
  if (reservedTotal !== execution.budget.reservedNanoUsd) return null;

  return Object.freeze({
    operationId: lastStoredAttempt.receipt.operationId,
    graphId: lastStoredAttempt.receipt.graphId,
    nodeId: lastStoredAttempt.receipt.nodeId,
    attemptId: lastStoredAttempt.receipt.attemptId,
    clientRequestId: lastStoredAttempt.receipt.clientRequestId,
    admissionEventDigest: lastStoredAttempt.receipt.eventDigest,
    firstTerminalEventDigest: finalTerminalEventDigest,
    ordinal: finalOrdinal,
    purpose: finalPurpose,
    sendState: finalSendState,
    providerOutcome: "delivery_unknown",
    validationOutcome: "rejected",
    publicationOutcome: "withheld",
    reason: "provider_transport",
  });
}

export async function runEcr001Wp15LiveSharedLongBatch(
  input: Ecr001Wp15LiveSharedLongRunnerInput,
  dependencies: Ecr001Wp15LiveShortRunnerDependencies,
): Promise<Ecr001Wp15LiveSharedLongBatchResult> {
  let stage = "preflight";
  const initial = preflightEcr001Wp15LiveSharedLongBatch(
    input,
    dependencies.now(),
  );
  if (initial.status !== "ready") {
    return failedResult({
      status: "blocked",
      stage: initial.stage,
      reason: initial.reason,
    });
  }
  if (!/^\d+$/.test(input.expectedDatabaseSystemId)) {
    return failedResult({
      status: "blocked",
      stage: "database_identity",
      reason: "database_target_invalid",
    });
  }

  let databaseEnvironment: ReturnType<typeof parseTestDatabaseEnvironment>;
  try {
    databaseEnvironment = parseTestDatabaseEnvironment(input.environmentSource);
  } catch {
    return failedResult({
      status: "blocked",
      stage: "database_configuration",
      reason: "database_target_invalid",
    });
  }

  let attestation: Ecr001Wp15LiveDatabaseAttestation;
  stage = "database_attestation";
  try {
    attestation = await dependencies.attestDatabase(
      input.environmentSource,
      resolve(input.repositoryRoot),
    );
  } catch {
    return failedResult({
      status: "blocked",
      stage,
      reason: "database_attestation_failed",
    });
  }
  if (
    !isEcr001Wp15LiveDatabaseAttestationValid({
      attestation,
      databaseUrl: databaseEnvironment.DATABASE_URL,
      expectedSystemId: input.expectedDatabaseSystemId,
    })
  ) {
    return failedResult({
      status: "blocked",
      stage,
      reason: "database_target_mismatch",
    });
  }

  const finalPreflight = preflightEcr001Wp15LiveSharedLongBatch(
    input,
    dependencies.now(),
  );
  if (
    finalPreflight.status !== "ready" ||
    finalPreflight.candidate.sourceManifestDigest !==
      initial.candidate.sourceManifestDigest
  ) {
    return failedResult({
      status: "blocked",
      stage:
        finalPreflight.status === "ready"
          ? "candidate_recheck"
          : finalPreflight.stage,
      reason:
        finalPreflight.status === "ready"
          ? "source_manifest_changed"
          : finalPreflight.reason,
    });
  }

  stage = "receipt_open";
  const receiptNow = dependencies.now();
  if (!validDate(receiptNow)) {
    return failedResult({ stage, reason: "clock_invalid", status: "blocked" });
  }
  if (
    !isEcr001Wp15LiveAuthorizationWindowOpen(
      receiptNow,
      finalPreflight.authorizedScope.expiresAt,
    )
  ) {
    return failedResult({
      stage,
      reason: "authorization_expired",
      status: "blocked",
    });
  }

  let receiptHandoff: ReturnType<typeof openEcr001Wp15LiveSharedLongReceipt>;
  try {
    receiptHandoff = openEcr001Wp15LiveSharedLongReceipt({
      ...approvalInput(input, finalPreflight.expectedScope, receiptNow),
      repositoryRoot: resolve(input.repositoryRoot),
    });
  } catch {
    return failedResult({
      stage,
      reason: "receipt_open_failed",
      status: "blocked",
    });
  }
  if (receiptHandoff.status !== "opened") {
    return failedResult({
      stage,
      reason:
        "reason" in receiptHandoff
          ? receiptHandoff.reason
          : "receipt_open_not_completed",
      status: "blocked",
    });
  }

  const { scope, receipt, receiptPath } = receiptHandoff;
  const relativeReceiptPath = relative(resolve(input.repositoryRoot), receiptPath);
  const database = Object.freeze({
    major: 18 as const,
    journalCount: attestation.journalCount,
  });
  const fingerprint = scopeFingerprint(scope);
  const suffix = `wp${sha256(scope.batchId).slice(0, 12)}`;
  const fixtureNamespace = `wp15batchsharedlong${suffix}`;
  const runtimeEnvironment = environmentForBatch(
    databaseEnvironment.DATABASE_URL,
    fixtureNamespace,
  );
  let connection: DatabaseConnection | null = null;
  let execution: SharedLongExecution | null = null;
  const verifiedCountState: { value: VerifiedFirstCount | null } = {
    value: null,
  };
  const countCaptures: Ecr001Wp15SharedLongCountCapture[] = [];
  const generationCaptures: Ecr001Wp15SharedLongGenerationCapture[] = [];
  const transportState: {
    dispatchGuard: Ecr001Wp15LiveShortDispatchGuard | null;
    countLimitRefused: boolean;
    observation: ReturnType<
      typeof createEcr001Wp15ShortProviderObservation
    > | null;
  } = { dispatchGuard: null, countLimitRefused: false, observation: null };
  let observations: readonly Ecr001Wp15ShortProviderObservationRecord[] =
    Object.freeze([]);
  let verifiedUnknownTerminal: VerifiedUnknownTerminal | null = null;
  let verifiedCheckpointEvidence: Ecr001Wp15SharedLongCheckpointEvidence | null =
    null;
  let metadataPath: string | null = null;
  let blindArtifact: Ecr001Wp15SharedLongBlindArtifact | null = null;
  let failure: Readonly<{
    status?: "blocked" | "failed" | "stopped";
    stage: string;
    reason: string;
  }> | null = null;
  let verifiedStop: Readonly<{ stage: string; reason: string }> | null = null;

  try {
    stage = "credential_retrieval";
    if (!isEcr001Wp15LiveAuthorizationWindowOpen(dependencies.now(), scope.expiresAt)) {
      throw new Error("ecr001_wp15_live_authorization_expired");
    }
    const apiKey = await dependencies.retrieveCredential(
      input.targetIdentity.credentialProfileLocator,
    );
    if (typeof apiKey !== "string" || apiKey.length === 0) {
      throw new Error("ecr001_wp15_live_credential_unavailable");
    }
    const providerProfile = createEcr001Wp15LiveProviderProfile(
      apiKey,
      input.targetIdentity,
      ecr001Wp15SharedLongCandidatePolicy.requestTimeoutMs,
    );
    const configuration = createEcr001Wp15LiveSharedLongConfiguration({
      databaseUrl: databaseEnvironment.DATABASE_URL,
      suffix,
      providerProfile,
      ...(scope.caseId === ecr001Wp15SharedLongExactSourceCaseId
        ? { historySearchGuidance: "literal_lookup_v1" as const }
        : {}),
    });

    stage = "database_connection";
    connection = dependencies.connectDatabase(databaseEnvironment);
    if (
      connection.pool.options.connectionString !== databaseEnvironment.DATABASE_URL
    ) {
      throw new Error("ecr001_wp15_live_database_connection_mismatch");
    }

    stage = "shared_long_batch";
    execution = await executeEcr001Wp15SharedLongHistoryTurn({
      connection,
      environmentSource: runtimeEnvironment,
      suffix,
      clock: dependencies.now(),
      sharedLongNative: configuration,
      budget: createEcr001Wp15BudgetGate({
        summaryReservationPolicy: {
          slotId: "shared_long_history_1",
          outputTokenLimit:
            initial.candidate.policy.summaryOutputTokenLimit,
          maxSpendNanoUsd: scope.maxSpendNanoUsd,
        },
      }),
      receipt,
      material: initial.candidate.material as Ecr001Wp15SharedLongHistoryMaterial,
      onVerifiedCount: (count) => {
        const capture = captureEcr001Wp15SharedLongCount(count);
        if (!capture || capture.fixtureNamespace !== fixtureNamespace) {
          throw new Error("ecr001_wp15_shared_long_count_capture_unverified");
        }
        countCaptures.push(capture);
        if (verifiedCountState.value !== null) return;
        const verified = verifiedFirstCountMetadata({
          count,
          fixtureNamespace,
          model: ecr001Wp15SharedLongCandidatePolicy.model,
        });
        if (!verified) {
          throw new Error("ecr001_wp15_shared_long_first_count_unverified");
        }
        verifiedCountState.value = verified;
        if (
          verified.inputTokens <=
          ecr001Wp15SharedLongCandidatePolicy.compactionSoftTriggerTokens
        ) {
          throw new Ecr001Wp15NativeCountStop();
        }
      },
      createGuardedFetch: () => {
        const captureGenerationFetch: typeof globalThis.fetch = async (
          requestValue,
          init,
        ) => {
          const request =
            requestValue instanceof Request && init === undefined
              ? requestValue
              : new Request(requestValue, init);
          if (request.url === "https://api.openai.com/v1/responses") {
            const capture = captureEcr001Wp15SharedLongGeneration({
              url: request.url,
              method: request.method,
              clientRequestId: request.headers.get("x-client-request-id"),
              serializedRequest: await request.clone().text(),
            });
            if (!capture) {
              throw new Error("ecr001_wp15_shared_long_generation_capture_unverified");
            }
            generationCaptures.push(capture);
          }
          return dependencies.downstreamFetch(requestValue, init);
        };
        transportState.dispatchGuard = createEcr001Wp15LiveSharedLongDispatchGuard({
          downstreamFetch: captureGenerationFetch,
          providerProfile,
          now: dependencies.now,
          expiresAt: scope.expiresAt,
          summaryOutputTokenCap:
            ecr001Wp15SharedLongCandidatePolicy.summaryOutputTokenLimit,
          maxCountCalls: scope.maxCountCalls,
          onCountLimitReached: () => {
            transportState.countLimitRefused = true;
          },
        });
        transportState.observation = createEcr001Wp15ShortProviderObservation({
          downstreamFetch: transportState.dispatchGuard.fetch,
        });
        return createEcr001Wp15OutboundFetch({
          downstreamFetch: transportState.observation.fetch,
          profiles: fixedOutboundProfiles,
        });
      },
    });
  } catch (error) {
    failure = Object.freeze({
      stage,
      reason: safeEcr001Wp15LiveFailureCode(error),
    });
  }

  const verifiedFirstCount = verifiedCountState.value;
  if (
    verifiedFirstCount !== null &&
    verifiedFirstCount.inputTokens <=
      ecr001Wp15SharedLongCandidatePolicy.compactionSoftTriggerTokens
  ) {
    const transportSnapshot =
      transportState.dispatchGuard?.snapshot() ?? emptyTransport;
    const originalOperationId = execution?.turn.operationId ?? null;
    const stoppedBeforeAdmission =
      execution !== null &&
      execution.turn.status === "not_published" &&
      originalOperationId === verifiedFirstCount.operationId &&
      execution.mention.source?.sourceId ===
        verifiedFirstCount.sourceMessageId &&
      execution.verifiedAdmissions.length === 0 &&
      execution.budget.generatedSlots.length === 0 &&
      execution.budget.reservedNanoUsd === 0 &&
      transportSnapshot.countCalls === 1 &&
      transportSnapshot.generations === 0;
    if (stoppedBeforeAdmission) {
      verifiedStop = Object.freeze({
        stage: "shared_long_batch",
        reason: "compaction_not_triggered",
      });
    } else {
      failure ??= Object.freeze({
        status: "failed",
        stage: "shared_long_batch",
        reason: "ecr001_wp15_low_count_stop_unverified",
      });
    }
  }

  try {
    observations =
      (await transportState.observation?.waitForObservations()) ??
      Object.freeze([]);
  } catch {
    failure ??= Object.freeze({
      stage: "provider_observations",
      reason: "ecr001_wp15_live_observation_failed",
    });
  }

  if (
    failure === null &&
    verifiedStop === null &&
    execution !== null &&
    execution.budget.stopReason === "generation_unknown"
  ) {
    const dispatchGuard = transportState.dispatchGuard;
    const firstCount = verifiedFirstCount;
    const unknownTerminal =
      connection !== null &&
      dispatchGuard !== null &&
      firstCount !== null
        ? await verifyUnknownSharedLongGeneration({
            connection,
            execution,
            firstCount,
            countCaptures,
            generationCaptures,
            batchId: scope.batchId,
            approvalDigest: scope.approvalDigest,
            receiptPath,
            observations,
            dispatchGuard,
          }).catch(() => null)
        : null;
    if (unknownTerminal === null) {
      failure = Object.freeze({
        status: "failed",
        stage: "shared_long_batch",
        reason: "ecr001_wp15_unknown_generation_evidence_unverified",
      });
    } else {
      verifiedUnknownTerminal = unknownTerminal;
      verifiedStop = Object.freeze({
        stage: "shared_long_batch",
        reason: "unknown:delivery_unknown",
      });
    }
  }

  const capacityReadback = execution
    ? summarizeExecution(execution).readback.triggerStatus
    : null;
  const lastCountCapture = countCaptures.at(-1);
  const withheldCapacityBase =
    failure === null &&
    execution !== null &&
    execution.turn.status === "not_published" &&
    capacityReadback?.maya === "withheld" &&
    capacityReadback.daniel === "withheld";
  const transportSnapshot =
    transportState.dispatchGuard?.snapshot() ?? emptyTransport;
  const countLimitRefusalCandidate =
    withheldCapacityBase &&
    execution !== null &&
    transportState.countLimitRefused &&
    countCaptures.length === scope.maxCountCalls &&
    transportSnapshot.countCalls === scope.maxCountCalls &&
    transportSnapshot.requestCount ===
      scope.maxCountCalls + generationCaptures.length &&
    execution.budget.countCallsStarted === scope.maxCountCalls + 1 &&
    execution.budget.stopReason === "count_unavailable" &&
    generationCaptures.length > 0 &&
    transportSnapshot.generations === generationCaptures.length &&
    execution.verifiedAdmissions.length === generationCaptures.length &&
    execution.budget.generatedSlots.length === generationCaptures.length &&
    execution.budget.generatedSlots.every(
      (slotId, index) => slotId === `shared_long_history_${index + 1}`,
    ) &&
    execution.budget.countedInputs.length === countCaptures.length &&
    countCaptures.every((capture) => {
      const matches = execution.budget.countedInputs.filter(
        (count) => count.countId === capture.countId,
      );
      return (
        matches.length === 1 &&
        matches[0]?.slotId === capture.slotId &&
        matches[0]?.inputTokens === capture.inputTokens &&
        matches[0]?.projectionDigest === capture.projectionDigest
      );
    });
  const summaryCapacityCandidate =
    withheldCapacityBase &&
    execution !== null &&
    countCaptures.length === 3 &&
    generationCaptures.length === 1 &&
    execution.verifiedAdmissions.length === 1 &&
    execution.budget.stopReason === null &&
    execution.budget.generatedSlots.length === 1 &&
    execution.budget.generatedSlots[0] === "shared_long_history_1";
  const toolCapacityCandidate =
    withheldCapacityBase &&
    execution !== null &&
    generationCaptures.length >= 2 &&
    generationCaptures.length <= 3 &&
    countCaptures.length >= generationCaptures.length + 2 &&
    countCaptures.length <= scope.maxCountCalls &&
    lastCountCapture !== undefined &&
    lastCountCapture.inputTokens >
      ecr001Wp15SharedLongCandidatePolicy.compactionSoftTriggerTokens &&
    lastCountCapture.toolOutputs.length > 0 &&
    execution.verifiedAdmissions.length === generationCaptures.length &&
    execution.budget.generatedSlots.length === generationCaptures.length &&
    execution.budget.generatedSlots.every(
      (slotId, index) => slotId === `shared_long_history_${index + 1}`,
    ) &&
    (execution.budget.stopReason === null || countLimitRefusalCandidate);
  const capacityCandidate = summaryCapacityCandidate || toolCapacityCandidate;
  if (
    connection !== null &&
    execution !== null &&
    failure === null &&
    (execution.turn.status === "published" || capacityCandidate)
  ) {
    const proposal = execution.sources.find(({ purpose }) => purpose === "proposal");
    const trigger = execution.mention.source;
    const operationId =
      "operationId" in execution.turn ? execution.turn.operationId : undefined;
    const disposition =
      execution.turn.status === "published"
        ? "published"
        : toolCapacityCandidate
          ? "tool_capacity_stop"
          : "capacity_stop";
    if (!proposal || !trigger || !operationId) {
      if (disposition === "published") {
        failure = Object.freeze({
          stage: "checkpoint_evidence",
          reason: "ecr001_wp15_checkpoint_publication_evidence_unverified",
        });
      }
    } else {
      verifiedCheckpointEvidence =
        await verifyEcr001Wp15SharedLongCheckpointEvidence({
          database: connection.database,
          fixtureNamespace,
          roomId: execution.room.roomId,
          caseId: execution.room.caseId,
          operationId,
          maxCountCalls: scope.maxCountCalls,
          triggerSourceId: trigger.sourceId,
          triggerActorId: trigger.authorUserId,
          softTriggerTokens:
            ecr001Wp15SharedLongCandidatePolicy.compactionSoftTriggerTokens,
          proposal,
          participants: execution.participants,
          counts: countCaptures,
          generations: generationCaptures,
          admissions: execution.verifiedAdmissions,
          observations,
          generatedSlots: execution.budget.generatedSlots,
          publishedOutputMessageId:
            execution.turn.status === "published"
              ? execution.turn.outputMessageId
              : null,
          disposition,
        }).catch(() => null);
      if (
        verifiedCheckpointEvidence?.disposition === "capacity_stop" ||
        verifiedCheckpointEvidence?.disposition === "tool_capacity_stop"
      ) {
        verifiedStop = Object.freeze({
          stage: "shared_long_batch",
          reason: countLimitRefusalCandidate
            ? "evaluation_count_limit"
            : "compaction_capacity_stop",
        });
      } else if (
        disposition === "published" &&
        verifiedCheckpointEvidence === null
      ) {
        failure = Object.freeze({
          stage: "checkpoint_evidence",
          reason: "ecr001_wp15_checkpoint_publication_evidence_unverified",
        });
      }
    }
  }

  try {
    await connection?.close();
  } catch {
    failure ??= Object.freeze({
      stage: "database_close",
      reason: "ecr001_wp15_live_database_close_failed",
    });
  }
  try {
    receipt.close();
  } catch {
    failure ??= Object.freeze({
      stage: "receipt_close",
      reason: "ecr001_wp15_live_receipt_close_failed",
    });
  }

  const executionSummary =
    execution === null ? null : summarizeExecution(execution);
  if (
    executionSummary !== null &&
    executionSummary.status === "published" &&
    !executionSummary.readback.sameAnswer
  ) {
    failure ??= Object.freeze({
      stage: "publication_readback",
      reason: "ecr001_wp15_live_publication_readback_unverified",
    });
  }

  if (
    failure === null &&
    verifiedStop === null &&
    execution !== null &&
    executionSummary?.status === "published"
  ) {
    const publishedTurn =
      execution.turn.status === "published" ? execution.turn : null;
    const publishedCheckpoint =
      verifiedCheckpointEvidence?.disposition === "published"
        ? verifiedCheckpointEvidence
        : null;
    const publishedReply = publishedCheckpoint?.reply ?? null;
    const mentionSource = execution.mention.source;
    if (
      !publishedTurn ||
      !publishedCheckpoint ||
      !publishedReply ||
      !mentionSource ||
      executionSummary.operationId !== publishedTurn.operationId ||
      publishedTurn.operationId !== publishedCheckpoint.operationId ||
      executionSummary.outputMessageId !== publishedTurn.outputMessageId ||
      publishedTurn.outputMessageId !== publishedReply.outputMessageId ||
      executionSummary.triggerId !== publishedTurn.triggerId ||
      mentionSource.sourceId !== publishedTurn.triggerId ||
      !executionSummary.readback.triggerVisible.maya ||
      !executionSummary.readback.triggerVisible.daniel ||
      !executionSummary.readback.sameAnswer ||
      publishedCheckpoint.scope.fixtureNamespace !== execution.fixtureNamespace ||
      publishedCheckpoint.scope.roomId !== execution.room.roomId ||
      publishedCheckpoint.scope.caseId !== execution.room.caseId ||
      sha256(publishedTurn.replyText) !== publishedReply.outputContentHash ||
      executionSummary.answerDigest !== publishedReply.outputContentHash
    ) {
      failure = Object.freeze({
        stage: "blind_material_evidence",
        reason: "ecr001_wp15_shared_long_blind_material_evidence_unverified",
      });
    } else {
      stage = "blind_material_write";
      try {
        blindArtifact = writeEcr001Wp15LiveSharedLongBlindArtifact({
          repositoryRoot: input.repositoryRoot,
          batchId: scope.batchId,
          receiptPath,
          caseId: initial.candidate.caseId,
          transcript: execution.sources.map(({ role, text }) => ({
            role,
            text,
          })),
          question: {
            role: mentionSource.role,
            text: mentionSource.text,
          },
          publishedAnswer: publishedTurn.replyText,
        });
      } catch {
        failure = Object.freeze({
          stage: "blind_material_write",
          reason: "ecr001_wp15_shared_long_blind_material_write_failed",
        });
      }
    }
  }

  stage = "metadata_write";
  try {
    metadataPath = writeEcr001Wp15LiveShortBatchMetadata({
      repositoryRoot: input.repositoryRoot,
      batchId: scope.batchId,
      receiptPath,
      metadata: Object.freeze({
        schemaVersion: "ecr001_wp15_live_shared_long_batch_metadata/2",
        evidenceKind: dependencies.evidenceKind,
        batchId: scope.batchId,
        approvalRef: scope.approvalRef,
        approvalDigest: scope.approvalDigest,
        scopeFingerprint: fingerprint,
        caseId: scope.caseId,
        materialDigest: scope.materialDigest,
        policyDigest: scope.policyDigest,
        sourceManifestDigest: scope.sourceManifestDigest,
        projectKeyDigest: scope.projectKeyDigest,
        credentialProfileLocatorDigest: scope.credentialProfileLocatorDigest,
        priceVersion: scope.priceVersion,
        expiresAt: scope.expiresAt,
        database,
        fixtureNamespace,
        transport: transportState.dispatchGuard?.snapshot() ?? emptyTransport,
        observations,
        verifiedFirstCount,
        verifiedUnknownTerminal,
        verifiedCheckpointEvidence,
        verifiedStop,
        blindArtifact,
        execution: executionSummary,
        failure,
      }),
    });
  } catch (error) {
    failure ??= Object.freeze({
      stage,
      reason: safeEcr001Wp15LiveFailureCode(error),
    });
  }

  const transport = transportState.dispatchGuard?.snapshot() ?? emptyTransport;
  if (failure !== null) {
    return failedResult({
      ...(failure.status === undefined ? {} : { status: failure.status }),
      stage: failure.stage,
      reason: failure.reason,
      batchId: scope.batchId,
      receiptPath: relativeReceiptPath,
      metadataPath,
      blindArtifact,
      scopeFingerprint: fingerprint,
      fixtureNamespace,
      database,
      transport,
      observations,
      verifiedFirstCount,
      verifiedUnknownTerminal,
      verifiedCheckpointEvidence,
      execution: executionSummary,
    });
  }
  if (verifiedStop !== null && executionSummary !== null) {
    return failedResult({
      status: "stopped",
      stage: verifiedStop.stage,
      reason: verifiedStop.reason,
      batchId: scope.batchId,
      receiptPath: relativeReceiptPath,
      metadataPath,
      blindArtifact,
      scopeFingerprint: fingerprint,
      fixtureNamespace,
      database,
      transport,
      observations,
      verifiedFirstCount,
      verifiedUnknownTerminal,
      verifiedCheckpointEvidence,
      execution: executionSummary,
    });
  }
  if (executionSummary === null) {
    return failedResult({
      stage,
      reason: "ecr001_wp15_live_execution_missing",
      batchId: scope.batchId,
      receiptPath: relativeReceiptPath,
      metadataPath,
      blindArtifact,
      scopeFingerprint: fingerprint,
      fixtureNamespace,
      database,
      transport,
      observations,
      verifiedFirstCount,
      verifiedUnknownTerminal,
      verifiedCheckpointEvidence,
    });
  }
  return Object.freeze({
    status: executionSummary.status === "published" ? "completed" : "stopped",
    stage: "complete",
    reason: executionSummary.reason,
    batchId: scope.batchId,
    receiptPath: relativeReceiptPath,
    metadataPath,
    blindArtifact,
    scopeFingerprint: fingerprint,
    fixtureNamespace,
    database,
    transport,
    observations,
    verifiedFirstCount,
    verifiedUnknownTerminal,
    verifiedCheckpointEvidence,
    execution: executionSummary,
  });
}
