import { createHash, randomInt } from "node:crypto";
import { relative, resolve } from "node:path";

import type { HardenedOpenAIProviderProfile } from "@/server/ai/openai/hardened-openai-responses-boundary";
import { parseTestDatabaseEnvironment } from "@/server/config/database-environment";
import { parseSharedAiSourceTimeEnvironment } from "@/server/config/shared-ai-source-time-environment";
import type { DatabaseConnection } from "@/server/data/database";
import {
  buildEcr001Wp15LiveShortCandidate,
  ecr001Wp15LiveShortPriceExpiresAt,
  matchEcr001Wp15LiveShortExpectedIdentity,
  type Ecr001Wp15LiveShortCandidate,
  type Ecr001Wp15LiveShortExpectedIdentity,
  type Ecr001Wp15LiveTargetIdentity,
} from "./ecr001-wp15-live-short-candidate";
import {
  openEcr001Wp15LiveShortReceipt,
  validateEcr001Wp15LiveShortApproval,
  type Ecr001Wp15LiveShortAuthorizedScope,
  type Ecr001Wp15LiveShortExpectedScope,
} from "./ecr001-wp15-live-short-preflight";
import {
  recordEcr001Wp15ShortBatchForOutput,
  writeEcr001Wp15LiveShortBatchMetadata,
  writeEcr001Wp15ShortBatchBlindArtifacts,
  type Ecr001Wp15BlindArtifactPaths,
} from "./ecr001-wp15-short-batch-output";
import {
  ecr001Wp15BudgetLimits,
  ecr001Wp15BudgetSlots,
  ecr001Wp15SharedLongSummaryOutputTokenLimit,
  type Ecr001Wp15BudgetModel,
} from "./ecr001-wp15-budget";
import {
  executeEcr001Wp15ShortBatch,
  executeEcr001Wp15PersonalShortBatch,
  type Ecr001Wp15PersonalShortExecutionResult,
  type Ecr001Wp15ShortExecutionResult,
} from "./ecr001-wp15-short-execution";
import {
  createEcr001Wp15PersonalBlindMaterial,
  createEcr001Wp15SharedBlindMaterial,
} from "./ecr001-wp15-personal-blind-material";
import {
  ecr001Wp15PersonalAssistantAnchorMaterial,
  ecr001Wp15PersonalAssistantRevisionMaterial,
} from "./ecr001-wp15-personal-case-material";
import {
  createEcr001Wp15ShortProviderObservation,
  type Ecr001Wp15ShortProviderObservationRecord,
} from "./ecr001-wp15-short-provider-observation";
import type { Ecr001Wp15OutboundFetchProfiles } from "./ecr001-wp15-outbound-fetch";
import { projectEcr001Wp15GenerationRequest } from "./ecr001-wp15-wire";

const responsesUrl = "https://api.openai.com/v1/responses";
const inputTokensUrl = `${responsesUrl}/input_tokens`;
const liveModels = Object.freeze({
  personal: ecr001Wp15BudgetSlots[0].model,
  shared: ecr001Wp15BudgetSlots[4].model,
});
const generationLimitPerModel = 4;
const countLimitPerModel = 4;
const providerTimeoutMs = 25_000;
const priceExpiryMs = Date.parse(ecr001Wp15LiveShortPriceExpiresAt);
const fixedProfiles = Object.freeze({
  personal: Object.freeze({
    model: liveModels.personal,
    reasoningEffort: "high",
  }),
  shared: Object.freeze({
    model: liveModels.shared,
    reasoningEffort: "medium",
  }),
}) satisfies Ecr001Wp15OutboundFetchProfiles;

type EnvironmentSource = Readonly<Record<string, string | undefined>>;

export type Ecr001Wp15LiveShortPreflightInput = Readonly<{
  repositoryRoot: string;
  targetIdentity: Ecr001Wp15LiveTargetIdentity;
  expectedIdentity: Ecr001Wp15LiveShortExpectedIdentity;
  approvalRecordBytes: Uint8Array;
  trustedApprovalDigest: string;
  caseSelection?: "personal_assistant_revision";
}>;

export type Ecr001Wp15LiveShortCliArguments = Readonly<{
  modeArguments: readonly string[];
  caseSelection?: "personal_assistant_revision";
}>;

export function parseEcr001Wp15LiveShortCliArguments(
  args: readonly string[],
): Ecr001Wp15LiveShortCliArguments {
  if (args.length === 1) {
    return Object.freeze({ modeArguments: args });
  }
  if (
    args.length === 3 &&
    args[1] === "--case" &&
    args[2] === "personal_assistant_revision" &&
    typeof args[0] === "string"
  ) {
    return Object.freeze({
      modeArguments: Object.freeze([args[0]]),
      caseSelection: "personal_assistant_revision",
    });
  }
  throw new Error("ecr001_wp15_live_cli_arguments_rejected");
}

export type Ecr001Wp15LiveShortPreflightOutcome =
  | Readonly<{
      status: "ready";
      candidate: Ecr001Wp15LiveShortCandidate;
      expectedScope: Ecr001Wp15LiveShortExpectedScope;
      authorizedScope: Ecr001Wp15LiveShortAuthorizedScope;
    }>
  | Readonly<{
      status: "blocked";
      stage: "candidate" | "identity" | "approval";
      reason: string;
    }>;

export type Ecr001Wp15LiveShortPreflightSummary = Readonly<{
  sourceManifestDigest: string;
  sourceFileCount: number;
  caseBindings: Ecr001Wp15LiveShortCandidate["caseBindings"];
  caseSelection?: "personal_assistant_revision";
  projectKeyDigest: string;
  credentialProfileLocatorDigest: string;
  priceVersion: Ecr001Wp15LiveShortCandidate["priceVersion"];
  priceExpiresAt: Ecr001Wp15LiveShortCandidate["priceExpiresAt"];
}>;

export type Ecr001Wp15LiveDatabaseAttestation = Readonly<{
  databaseUrl: string;
  databaseMajor: number;
  systemId: string;
  journalCount: string;
}>;

export type Ecr001Wp15LiveShortRunnerDependencies = Readonly<{
  now: () => Date;
  connectDatabase: (environment: ReturnType<typeof parseTestDatabaseEnvironment>) => DatabaseConnection;
  attestDatabase: (
    environmentSource: EnvironmentSource,
    repositoryRoot: string,
  ) => Promise<Ecr001Wp15LiveDatabaseAttestation>;
  retrieveCredential: (credentialProfileLocator: string) => Promise<string>;
  downstreamFetch: typeof globalThis.fetch;
  evidenceKind: "real" | "synthetic";
}>;

export type Ecr001Wp15LiveShortRunnerInput =
  Ecr001Wp15LiveShortPreflightInput &
    Readonly<{
      environmentSource: EnvironmentSource;
      expectedDatabaseSystemId: string;
    }>;

export type Ecr001Wp15LiveShortTransportSnapshot = Readonly<{
  requestCount: number;
  countCalls: number;
  generations: number;
  countByModel: Readonly<Record<Ecr001Wp15BudgetModel, number>>;
  generationsByModel: Readonly<Record<Ecr001Wp15BudgetModel, number>>;
}>;

export type Ecr001Wp15LiveShortDispatchGuard = Readonly<{
  fetch: typeof globalThis.fetch;
  snapshot: () => Ecr001Wp15LiveShortTransportSnapshot;
}>;

export type Ecr001Wp15LiveShortBatchResult = Readonly<{
  status: "completed" | "stopped" | "blocked" | "failed";
  stage: string;
  reason: string | null;
  batchId: string | null;
  receiptPath: string | null;
  metadataPath: string | null;
  database: Readonly<{ major: 18; journalCount: string }> | null;
  transport: Ecr001Wp15LiveShortTransportSnapshot;
  observations: readonly Ecr001Wp15ShortProviderObservationRecord[];
  execution: ReturnType<typeof recordEcr001Wp15ShortBatchForOutput> | null;
  blindArtifacts: Ecr001Wp15BlindArtifactPaths | null;
  sharedBlindArtifacts: Ecr001Wp15BlindArtifactPaths | null;
}>;

const emptyTransportSnapshot: Ecr001Wp15LiveShortTransportSnapshot =
  Object.freeze({
    requestCount: 0,
    countCalls: 0,
    generations: 0,
    countByModel: Object.freeze({
      [liveModels.personal]: 0,
      [liveModels.shared]: 0,
    }),
    generationsByModel: Object.freeze({
      [liveModels.personal]: 0,
      [liveModels.shared]: 0,
    }),
  });

function validDate(value: Date): boolean {
  return value instanceof Date && Number.isFinite(value.getTime());
}

function authorizationWindowOpen(now: Date, expiresAt: string): boolean {
  const expiresAtMs = Date.parse(expiresAt);
  return (
    validDate(now) &&
    Number.isFinite(expiresAtMs) &&
    now.getTime() < Math.min(expiresAtMs, priceExpiryMs)
  );
}

export function isEcr001Wp15LiveAuthorizationWindowOpen(
  now: Date,
  expiresAt: string,
): boolean {
  return authorizationWindowOpen(now, expiresAt);
}

function approvalInput(
  input: Ecr001Wp15LiveShortPreflightInput,
  expectedScope: Ecr001Wp15LiveShortExpectedScope,
  now: Date,
) {
  return Object.freeze({
    approvalRecordBytes: input.approvalRecordBytes,
    trustedApprovalDigest: input.trustedApprovalDigest,
    observedAt: now.toISOString(),
    expectedScope,
  });
}

export function describeEcr001Wp15LiveShortBatch(input: Readonly<{
  repositoryRoot: string;
  targetIdentity: Ecr001Wp15LiveTargetIdentity;
  now: Date;
  caseSelection?: "personal_assistant_revision";
}>):
  | Readonly<{
      status: "ready";
      summary: Ecr001Wp15LiveShortPreflightSummary;
    }>
  | Readonly<{ status: "blocked"; stage: "candidate"; reason: string }> {
  const built = buildEcr001Wp15LiveShortCandidate(input);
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
      caseBindings: candidate.caseBindings,
      ...( "caseSelection" in candidate
        ? { caseSelection: candidate.caseSelection }
        : {}),
      projectKeyDigest: candidate.identityBinding.projectKeyDigest,
      credentialProfileLocatorDigest:
        candidate.identityBinding.credentialProfileLocatorDigest,
      priceVersion: candidate.priceVersion,
      priceExpiresAt: candidate.priceExpiresAt,
    }),
  });
}

export function preflightEcr001Wp15LiveShortBatch(
  input: Ecr001Wp15LiveShortPreflightInput,
  now: Date,
): Ecr001Wp15LiveShortPreflightOutcome {
  if (!validDate(now)) {
    return Object.freeze({
      status: "blocked",
      stage: "candidate",
      reason: "clock_invalid",
    });
  }
  const built = buildEcr001Wp15LiveShortCandidate({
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
  const { candidate } = built;
  const identity = matchEcr001Wp15LiveShortExpectedIdentity({
    candidate,
    expected: input.expectedIdentity,
  });
  if (identity.status !== "matched") {
    return Object.freeze({
      status: "blocked",
      stage: "identity",
      reason: identity.reason,
    });
  }
  const approval = validateEcr001Wp15LiveShortApproval(
    approvalInput(input, identity.expectedScope, now),
  );
  if (approval.status !== "ready") {
    return Object.freeze({
      status: "blocked",
      stage: "approval",
      reason: approval.reason,
    });
  }
  const candidateSelection =
    "caseSelection" in candidate ? candidate.caseSelection : undefined;
  const authorizedSelection =
    approval.scope.caseBindings.length === 1 &&
    approval.scope.caseBindings[0]?.caseId === "personal_assistant_revision"
      ? "personal_assistant_revision"
      : undefined;
  if (candidateSelection !== authorizedSelection) {
    return Object.freeze({
      status: "blocked",
      stage: "approval",
      reason: "approval_scope_mismatch",
    });
  }
  return Object.freeze({
    status: "ready",
    candidate,
    expectedScope: identity.expectedScope,
    authorizedScope: approval.scope,
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function profileForModel(
  model: string,
): Readonly<{ model: Ecr001Wp15BudgetModel; effort: "high" | "medium" }> | null {
  if (model === liveModels.personal) {
    return Object.freeze({ model, effort: "high" });
  }
  if (model === liveModels.shared) {
    return Object.freeze({ model, effort: "medium" });
  }
  return null;
}

export function createEcr001Wp15LiveShortDispatchGuard(input: Readonly<{
  downstreamFetch: typeof globalThis.fetch;
  providerProfile: HardenedOpenAIProviderProfile;
  now: () => Date;
  expiresAt: string;
  caseSelection?: "personal_assistant_revision";
}>): Ecr001Wp15LiveShortDispatchGuard {
  return createLiveDispatchGuard(input, {
    profileForModel: input.caseSelection === "personal_assistant_revision"
      ? (model) => model === liveModels.personal
        ? Object.freeze({ model: liveModels.personal, effort: "high" })
        : null
      : profileForModel,
    countLimit: countLimitPerModel,
    generationLimit: generationLimitPerModel,
    validateGeneration: ({ body }) => {
      if (body.max_output_tokens !== 800 || body.store !== false) {
        throw new Error("ecr001_wp15_live_model_profile_rejected");
      }
    },
  });
}

export function createEcr001Wp15LiveSharedLongDispatchGuard(input: Readonly<{
  downstreamFetch: typeof globalThis.fetch;
  providerProfile: HardenedOpenAIProviderProfile;
  now: () => Date;
  expiresAt: string;
  summaryOutputTokenCap: number;
  maxCountCalls: number;
  onCountLimitReached?: () => void;
}>): Ecr001Wp15LiveShortDispatchGuard {
  if (
    !Number.isSafeInteger(input.summaryOutputTokenCap) ||
    (input.summaryOutputTokenCap !== ecr001Wp15BudgetLimits.maxOutputTokens &&
      input.summaryOutputTokenCap !==
        ecr001Wp15SharedLongSummaryOutputTokenLimit)
  ) {
    throw new Error("ecr001_wp15_live_summary_cap_invalid");
  }
  if (
    !Number.isSafeInteger(input.maxCountCalls) ||
    input.maxCountCalls <= 0 ||
    input.maxCountCalls > ecr001Wp15BudgetLimits.maxCountCalls
  ) {
    throw new Error("ecr001_wp15_live_count_limit_invalid");
  }

  return createLiveDispatchGuard(input, {
    profileForModel: (model) =>
      model === liveModels.shared
        ? Object.freeze({ model, effort: "medium" })
        : null,
    countLimit: input.maxCountCalls,
    generationLimit: 4,
    ...(input.onCountLimitReached === undefined
      ? {}
      : { onCountLimitReached: input.onCountLimitReached }),
    validateGeneration: ({ serializedRequest, ordinal }) => {
      const projection = projectEcr001Wp15GenerationRequest({
        lane: "shared_long_history",
        serializedRequest,
      });
      if (
        projection.status !== "projected" ||
        projection.lane !== "shared_long_history" ||
        projection.model !== liveModels.shared ||
        (ordinal === 1 &&
          (projection.kind !== "native_summary" ||
            projection.outputTokenLimit !== input.summaryOutputTokenCap)) ||
        (ordinal > 1 &&
          (projection.kind !== "native_reply" ||
            projection.outputTokenLimit !== 800))
      ) {
        throw new Error("ecr001_wp15_live_long_generation_rejected");
      }
    },
  });
}

type LiveDispatchProfile = Readonly<{
  model: Ecr001Wp15BudgetModel;
  effort: "high" | "medium";
}>;

type LiveDispatchPolicy = Readonly<{
  profileForModel: (model: string) => LiveDispatchProfile | null;
  countLimit: number;
  onCountLimitReached?: () => void;
  generationLimit: number;
  validateGeneration: (input: Readonly<{
    body: Record<string, unknown>;
    serializedRequest: string;
    ordinal: number;
  }>) => void;
}>;

function createLiveDispatchGuard(
  input: Readonly<{
    downstreamFetch: typeof globalThis.fetch;
    providerProfile: HardenedOpenAIProviderProfile;
    now: () => Date;
    expiresAt: string;
  }>,
  policy: LiveDispatchPolicy,
): Ecr001Wp15LiveShortDispatchGuard {
  const countByModel: Record<Ecr001Wp15BudgetModel, number> = {
    [liveModels.personal]: 0,
    [liveModels.shared]: 0,
  };
  const generationsByModel: Record<Ecr001Wp15BudgetModel, number> = {
    [liveModels.personal]: 0,
    [liveModels.shared]: 0,
  };
  let requestCount = 0;

  const fetch: typeof globalThis.fetch = async (inputValue, init) => {
    let request: Request;
    try {
      request =
        inputValue instanceof Request && init === undefined
          ? inputValue
          : new Request(inputValue, init);
    } catch {
      throw new Error("ecr001_wp15_live_request_invalid");
    }
    if (
      request.method !== "POST" ||
      (request.url !== responsesUrl && request.url !== inputTokensUrl) ||
      request.redirect !== "manual" ||
      request.signal.aborted ||
      request.headers.get("authorization") !==
        `Bearer ${input.providerProfile.apiKey}` ||
      request.headers.get("openai-organization") !==
        input.providerProfile.organization ||
      request.headers.get("openai-project") !== input.providerProfile.project
    ) {
      throw new Error("ecr001_wp15_live_request_scope_rejected");
    }

    let serializedRequest: string;
    let body: unknown;
    try {
      serializedRequest = await request.clone().text();
      body = JSON.parse(serializedRequest) as unknown;
    } catch {
      throw new Error("ecr001_wp15_live_request_body_rejected");
    }
    if (!isRecord(body) || typeof body.model !== "string") {
      throw new Error("ecr001_wp15_live_model_rejected");
    }
    const profile = policy.profileForModel(body.model);
    if (
      profile === null ||
      !isRecord(body.reasoning) ||
      body.reasoning.effort !== profile.effort
    ) {
      throw new Error("ecr001_wp15_live_model_profile_rejected");
    }

    if (request.url === responsesUrl) {
      const ordinal = generationsByModel[profile.model] + 1;
      policy.validateGeneration({
        body,
        serializedRequest,
        ordinal,
      });
    }

    const current = input.now();
    if (!authorizationWindowOpen(current, input.expiresAt)) {
      throw new Error("ecr001_wp15_live_authorization_expired");
    }

    if (request.url === inputTokensUrl) {
      if (countByModel[profile.model] >= policy.countLimit) {
        policy.onCountLimitReached?.();
        throw new Error("ecr001_wp15_live_count_limit_reached");
      }
      countByModel[profile.model] += 1;
    } else {
      if (
        generationsByModel[profile.model] >=
        policy.generationLimit
      ) {
        throw new Error("ecr001_wp15_live_generation_limit_reached");
      }
      generationsByModel[profile.model] += 1;
    }
    requestCount += 1;
    return input.downstreamFetch(request);
  };

  return Object.freeze({
    fetch,
    snapshot: () =>
      Object.freeze({
        requestCount,
        countCalls: countByModel[liveModels.personal] +
          countByModel[liveModels.shared],
        generations: generationsByModel[liveModels.personal] +
          generationsByModel[liveModels.shared],
        countByModel: Object.freeze({ ...countByModel }),
        generationsByModel: Object.freeze({ ...generationsByModel }),
      }),
  });
}

export function safeEcr001Wp15LiveFailureCode(error: unknown): string {
  if (
    error instanceof Error &&
    /^ecr001_wp15_live_[a-z0-9_]{1,80}$/.test(error.message)
  ) {
    return error.message;
  }
  return "ecr001_wp15_live_execution_failed";
}

function safeFailureCode(error: unknown): string {
  return safeEcr001Wp15LiveFailureCode(error);
}

export function isEcr001Wp15LiveDatabaseAttestationValid(input: Readonly<{
  attestation: Ecr001Wp15LiveDatabaseAttestation;
  databaseUrl: string;
  expectedSystemId: string;
}>): boolean {
  return (
    input.attestation.databaseUrl === input.databaseUrl &&
    input.attestation.databaseMajor === 18 &&
    input.attestation.systemId === input.expectedSystemId &&
    /^\d+$/.test(input.attestation.systemId) &&
    /^\d+$/.test(input.attestation.journalCount) &&
    Number(input.attestation.journalCount) > 0
  );
}

function validDatabaseAttestation(input: Readonly<{
  attestation: Ecr001Wp15LiveDatabaseAttestation;
  databaseUrl: string;
  expectedSystemId: string;
}>): boolean {
  return isEcr001Wp15LiveDatabaseAttestationValid(input);
}

function liveEnvironmentSource(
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

function safeRelative(root: string, path: string): string {
  return relative(resolve(root), path);
}

function failureResult(input: Readonly<{
  stage: string;
  reason: string;
  batchId?: string | null;
  receiptPath?: string | null;
  database?: Readonly<{ major: 18; journalCount: string }> | null;
  transport?: Ecr001Wp15LiveShortTransportSnapshot;
  observations?: readonly Ecr001Wp15ShortProviderObservationRecord[];
  execution?: ReturnType<typeof recordEcr001Wp15ShortBatchForOutput> | null;
  blindArtifacts?: Ecr001Wp15BlindArtifactPaths | null;
  sharedBlindArtifacts?: Ecr001Wp15BlindArtifactPaths | null;
  metadataPath?: string | null;
}>): Ecr001Wp15LiveShortBatchResult {
  return Object.freeze({
    status: "failed",
    stage: input.stage,
    reason: input.reason,
    batchId: input.batchId ?? null,
    receiptPath: input.receiptPath ?? null,
    metadataPath: input.metadataPath ?? null,
    database: input.database ?? null,
    transport: input.transport ?? emptyTransportSnapshot,
    observations: input.observations ?? Object.freeze([]),
    execution: input.execution ?? null,
    blindArtifacts: input.blindArtifacts ?? null,
    sharedBlindArtifacts: input.sharedBlindArtifacts ?? null,
  });
}

export function createEcr001Wp15LiveProviderProfile(
  apiKey: string,
  targetIdentity: Ecr001Wp15LiveTargetIdentity,
  timeoutMs = providerTimeoutMs,
): HardenedOpenAIProviderProfile {
  return Object.freeze({
    credentialProfileKey: "ecr001_wp15_live",
    apiKey,
    organization: targetIdentity.organizationId,
    project: targetIdentity.projectId,
    timeoutMs,
  });
}

function createProviderProfile(
  apiKey: string,
  targetIdentity: Ecr001Wp15LiveTargetIdentity,
): HardenedOpenAIProviderProfile {
  return createEcr001Wp15LiveProviderProfile(apiKey, targetIdentity);
}

export async function runEcr001Wp15LiveShortBatch(
  input: Ecr001Wp15LiveShortRunnerInput,
  dependencies: Ecr001Wp15LiveShortRunnerDependencies,
): Promise<Ecr001Wp15LiveShortBatchResult> {
  let stage = "preflight";
  const initialNow = dependencies.now();
  const initial = preflightEcr001Wp15LiveShortBatch(input, initialNow);
  if (initial.status !== "ready") {
    return Object.freeze({
      ...failureResult({
        stage: initial.stage,
        reason: initial.reason,
      }),
      status: "blocked",
    });
  }
  if (!/^\d+$/.test(input.expectedDatabaseSystemId)) {
    return Object.freeze({
      ...failureResult({ stage: "database_identity", reason: "database_target_invalid" }),
      status: "blocked",
    });
  }

  let databaseEnvironment: ReturnType<typeof parseTestDatabaseEnvironment>;
  try {
    databaseEnvironment = parseTestDatabaseEnvironment(input.environmentSource);
  } catch {
    return Object.freeze({
      ...failureResult({ stage: "database_configuration", reason: "database_target_invalid" }),
      status: "blocked",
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
    return Object.freeze({
      ...failureResult({ stage, reason: "database_attestation_failed" }),
      status: "blocked",
    });
  }
  if (
    !validDatabaseAttestation({
      attestation,
      databaseUrl: databaseEnvironment.DATABASE_URL,
      expectedSystemId: input.expectedDatabaseSystemId,
    })
  ) {
    return Object.freeze({
      ...failureResult({ stage, reason: "database_target_mismatch" }),
      status: "blocked",
    });
  }

  const finalNow = dependencies.now();
  const finalPreflight = preflightEcr001Wp15LiveShortBatch(input, finalNow);
  if (
    finalPreflight.status !== "ready" ||
    finalPreflight.candidate.sourceManifestDigest !==
      initial.candidate.sourceManifestDigest
  ) {
    return Object.freeze({
      ...failureResult({
        stage: finalPreflight.status === "ready" ? "candidate_recheck" : finalPreflight.stage,
        reason:
          finalPreflight.status === "ready"
            ? "source_manifest_changed"
            : finalPreflight.reason,
      }),
      status: "blocked",
    });
  }

  stage = "receipt_open";
  const receiptNow = dependencies.now();
  if (!validDate(receiptNow)) {
    return Object.freeze({
      ...failureResult({ stage, reason: "clock_invalid" }),
      status: "blocked",
    });
  }
  if (!authorizationWindowOpen(receiptNow, finalPreflight.authorizedScope.expiresAt)) {
    return Object.freeze({
      ...failureResult({ stage, reason: "authorization_expired" }),
      status: "blocked",
    });
  }
  let receiptHandoff: ReturnType<typeof openEcr001Wp15LiveShortReceipt>;
  try {
    receiptHandoff = openEcr001Wp15LiveShortReceipt({
      approvalRecordBytes: input.approvalRecordBytes,
      trustedApprovalDigest: input.trustedApprovalDigest,
      observedAt: receiptNow.toISOString(),
      expectedScope: finalPreflight.expectedScope,
      repositoryRoot: resolve(input.repositoryRoot),
    });
  } catch {
    return Object.freeze({
      ...failureResult({ stage, reason: "receipt_open_failed" }),
      status: "blocked",
    });
  }
  if (receiptHandoff.status !== "opened") {
    return Object.freeze({
      ...failureResult({
        stage,
        reason:
          receiptHandoff.status === "blocked"
            ? receiptHandoff.reason
            : "receipt_open_not_completed",
      }),
      status: "blocked",
    });
  }

  const { scope, receipt, receiptPath } = receiptHandoff;
  const relativeReceiptPath = safeRelative(input.repositoryRoot, receiptPath);
  const database = Object.freeze({
    major: 18 as const,
    journalCount: attestation.journalCount,
  });
  let connection: DatabaseConnection | null = null;
  let observations: readonly Ecr001Wp15ShortProviderObservationRecord[] =
    Object.freeze([]);
  let execution:
    | Ecr001Wp15ShortExecutionResult
    | Ecr001Wp15PersonalShortExecutionResult
    | null = null;
  let observation: ReturnType<typeof createEcr001Wp15ShortProviderObservation> | null = null;
  let guard: Ecr001Wp15LiveShortDispatchGuard | null = null;
  let blindArtifacts: Ecr001Wp15BlindArtifactPaths | null = null;
  let sharedBlindArtifacts: Ecr001Wp15BlindArtifactPaths | null = null;
  let metadataPath: string | null = null;
  let failure: Readonly<{ stage: string; reason: string }> | null = null;
  const suffix = `wp${createHashForSuffix(scope.batchId)}`;
  const namespace = `wp15-live-${createHashForSuffix(scope.batchId)}`;
  const environmentSource = liveEnvironmentSource(
    databaseEnvironment.DATABASE_URL,
    namespace,
  );
  const personalRevisionSelected =
    "caseSelection" in finalPreflight.candidate &&
    finalPreflight.candidate.caseSelection === "personal_assistant_revision";

  try {
    const sourceTimeEnvironment = parseSharedAiSourceTimeEnvironment({
      CTX_SHARED_AI_SOURCE_TIME_MODE: "enforced",
    });
    if (sourceTimeEnvironment.mode !== "enforced") {
      throw new Error("ecr001_wp15_live_source_time_unavailable");
    }
    process.env.CTX_SHARED_AI_SOURCE_TIME_MODE = sourceTimeEnvironment.mode;
    stage = "credential_retrieval";
    if (!authorizationWindowOpen(dependencies.now(), scope.expiresAt)) {
      throw new Error("ecr001_wp15_live_authorization_expired");
    }
    const apiKey = await dependencies.retrieveCredential(
      input.targetIdentity.credentialProfileLocator,
    );
    if (typeof apiKey !== "string" || apiKey.length === 0) {
      throw new Error("ecr001_wp15_live_credential_unavailable");
    }
    const providerProfile = createProviderProfile(apiKey, input.targetIdentity);
    guard = createEcr001Wp15LiveShortDispatchGuard({
      downstreamFetch: dependencies.downstreamFetch,
      providerProfile,
      now: dependencies.now,
      expiresAt: scope.expiresAt,
      ...(personalRevisionSelected
        ? { caseSelection: "personal_assistant_revision" as const }
        : {}),
    });
    observation = createEcr001Wp15ShortProviderObservation({
      downstreamFetch: guard.fetch,
    });

    stage = "database_connection";
    connection = dependencies.connectDatabase(databaseEnvironment);
    if (
      connection.pool.options.connectionString !==
      databaseEnvironment.DATABASE_URL
    ) {
      throw new Error("ecr001_wp15_live_database_connection_mismatch");
    }

    stage = "short_batch";
    const executionInput = {
      connection,
      environmentSource,
      databaseUrl: databaseEnvironment.DATABASE_URL,
      suffix,
      clock: dependencies.now(),
      receipt,
      providerProfile,
      outboundFetchProfiles: fixedProfiles,
      providerObservation: observation,
      providerCallCount: () => guard?.snapshot().generations ?? 0,
      onStage: () => {
        stage = "short_batch";
      },
    } as const;
    execution = personalRevisionSelected
      ? await executeEcr001Wp15PersonalShortBatch({
          ...executionInput,
          personalMaterial: ecr001Wp15PersonalAssistantRevisionMaterial,
        })
      : await executeEcr001Wp15ShortBatch({
          ...executionInput,
          personalMaterial: ecr001Wp15PersonalAssistantAnchorMaterial,
        });
  } catch (error) {
    failure = Object.freeze({ stage, reason: safeFailureCode(error) });
  }

  try {
    observations = (await observation?.waitForObservations()) ?? Object.freeze([]);
  } catch {
    failure ??= Object.freeze({
      stage: "provider_observations",
      reason: "ecr001_wp15_live_observation_failed",
    });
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

  if (execution !== null) {
    stage = "blind_artifacts";
    try {
      const personalCaseId = personalRevisionSelected
        ? "personal_assistant_revision"
        : "personal_assistant_anchor";
      const personalProjection = createEcr001Wp15PersonalBlindMaterial({
        batchId: scope.batchId,
        pair: {
          personalLegacy: execution.personalLegacy,
          personalEcr: execution.personalEcr,
        },
        order: randomInt(0, 2) === 0 ? ["legacy", "ecr"] : ["ecr", "legacy"],
        evidenceKind: dependencies.evidenceKind,
        caseId: personalCaseId,
      });
      const sharedProjection = "sharedLegacy" in execution
        ? createEcr001Wp15SharedBlindMaterial({
            batchId: scope.batchId,
            pair: execution,
            order:
              randomInt(0, 2) === 0 ? ["legacy", "ecr"] : ["ecr", "legacy"],
            evidenceKind: dependencies.evidenceKind,
          })
        : null;
      blindArtifacts = writeEcr001Wp15ShortBatchBlindArtifacts({
        repositoryRoot: input.repositoryRoot,
        batchId: scope.batchId,
        caseId: personalCaseId,
        layout: "live",
        receiptPath,
        projection: personalProjection,
      });
      if (sharedProjection !== null) {
        sharedBlindArtifacts = writeEcr001Wp15ShortBatchBlindArtifacts({
          repositoryRoot: input.repositoryRoot,
          batchId: scope.batchId,
          caseId: "shared_speaker_handoff",
          layout: "live",
          receiptPath,
          projection: sharedProjection,
        });
      }
    } catch (error) {
      failure ??= Object.freeze({ stage, reason: safeFailureCode(error) });
    }
  }

  const transport = guard?.snapshot() ?? emptyTransportSnapshot;
  const executionRecord =
    execution === null ? null : recordEcr001Wp15ShortBatchForOutput(execution);
  const metadata = Object.freeze({
    schemaVersion: "ecr001_wp15_live_short_batch_metadata/1",
    batchId: scope.batchId,
    approvalRef: scope.approvalRef,
    approvalDigest: scope.approvalDigest,
    sourceManifestDigest: scope.sourceManifestDigest,
    caseBindings: scope.caseBindings,
    projectKeyDigest: scope.projectKeyDigest,
    credentialProfileLocatorDigest: scope.credentialProfileLocatorDigest,
    priceVersion: scope.priceVersion,
    expiresAt: scope.expiresAt,
    database,
    transport,
    observations,
    execution: executionRecord,
    failure,
    blindArtifacts,
    sharedBlindArtifacts,
  });
  stage = "metadata_write";
  try {
    metadataPath = writeEcr001Wp15LiveShortBatchMetadata({
      repositoryRoot: input.repositoryRoot,
      batchId: scope.batchId,
      receiptPath,
      metadata,
    });
  } catch (error) {
    failure ??= Object.freeze({ stage, reason: safeFailureCode(error) });
  }

  if (failure !== null) {
    return failureResult({
      stage: failure.stage,
      reason: failure.reason,
      batchId: scope.batchId,
      receiptPath: relativeReceiptPath,
      metadataPath,
      database,
      transport,
      observations,
      execution: executionRecord,
      blindArtifacts,
      sharedBlindArtifacts,
    });
  }
  if (execution === null) {
    return failureResult({
      stage,
      reason: "ecr001_wp15_live_execution_missing",
      batchId: scope.batchId,
      receiptPath: relativeReceiptPath,
      metadataPath,
      database,
      transport,
      observations,
    });
  }
  return Object.freeze({
    status: execution.status,
    stage: "complete",
    reason: null,
    batchId: scope.batchId,
    receiptPath: relativeReceiptPath,
    metadataPath,
    database,
    transport,
    observations,
    execution: executionRecord,
    blindArtifacts,
    sharedBlindArtifacts,
  });
}

function createHashForSuffix(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex").slice(0, 12);
}
