import { randomUUID } from "node:crypto";

import type { HardenedOpenAIProviderProfile } from "@/server/ai/openai/hardened-openai-responses-boundary";
import { parseTestDatabaseEnvironment } from "@/server/config/database-environment";
import { parseOpenAIEnvironment } from "@/server/config/openai-environment";
import type { OpenAIEnvironment } from "@/server/config/openai-environment";
import { parseSharedAiSourceTimeEnvironment } from "@/server/config/shared-ai-source-time-environment";
import { parseRuntimeBudgetEnvironment } from "@/server/config/runtime-budget-environment";
import type { RuntimeBudgetEnvironment } from "@/server/config/runtime-budget-environment";
import type { DatabaseConnection } from "@/server/data/database";
import { createActiveRoomHarness } from "../../tests/integration/support/active-room-harness";
import {
  createEcr001Wp15PersonalPair,
  createEcr001Wp15PersonalPairExecutors,
  createEcr001Wp15PersonalPairLane,
  createEcr001Wp15PersonalPairTransports,
} from "./ecr001-wp15-personal-pair";
import type { Ecr001Wp15LegacyCountBoundary } from "./ecr001-wp15-legacy-fetch";
import {
  ecr001Wp15BudgetLimits,
  type Ecr001Wp15BudgetGate,
  type Ecr001Wp15BudgetModel,
} from "./ecr001-wp15-budget";
import type { Ecr001Wp15BatchReceipt } from "./ecr001-wp15-batch-receipt";
import type { Ecr001Wp15OutboundFetchProfiles } from "./ecr001-wp15-outbound-fetch";
import {
  createEcr001Wp15SharedPairLegacyLane,
  createEcr001Wp15SharedPairNativeLane,
  type Ecr001Wp15SharedPairRoomFixture,
} from "./ecr001-wp15-shared-pair";
import { ecr001Wp15ShortBatchSharedPrompts } from "./ecr001-wp15-short-batch";
import type { Ecr001Wp15PersonalPairMaterial } from "./ecr001-wp15-personal-case-material";

const personalModel = "gpt-5.6-luna" as const;
const sharedModel = "gpt-5.6-sol" as const;
type EnvironmentSource = Readonly<Record<string, string | undefined>>;
type EnabledRuntimeBudgetEnvironment = Exclude<
  RuntimeBudgetEnvironment,
  { profileId: "disabled" }
>;

export type Ecr001Wp15SharedNativeConfiguration = Readonly<{
  runtimeEnvironment: EnvironmentSource;
  deploymentPolicy: unknown;
}>;

export type Ecr001Wp15ShortBatchConfiguration = Readonly<{
  personalLegacy: Readonly<{
    fixtureNamespace: string;
    environment: EnvironmentSource;
  }>;
  personalNative: Readonly<{
    fixtureNamespace: string;
    environment: EnvironmentSource;
  }>;
  sharedLegacy: Readonly<{
    fixtureNamespace: string;
    configuration: OpenAIEnvironment;
    budgetEnvironment: EnabledRuntimeBudgetEnvironment;
  }>;
  sharedNative: Readonly<{
    fixtureNamespace: string;
    runtimeEnvironment: EnvironmentSource;
    deploymentPolicy: unknown;
  }>;
  sharedLongNative: Readonly<{
    fixtureNamespace: string;
    runtimeEnvironment: EnvironmentSource;
    deploymentPolicy: unknown;
  }>;
}>;

export type Ecr001Wp15ShortBatchProviderConfiguration = Readonly<{
  configuration: Ecr001Wp15ShortBatchConfiguration;
  providerProfile: HardenedOpenAIProviderProfile;
  outboundFetchProfiles: Ecr001Wp15OutboundFetchProfiles;
}>;

type ApprovedOutboundFetchProfiles = Readonly<{
  personal: Readonly<{ model: typeof personalModel; reasoningEffort: "high" }>;
  shared: Readonly<{ model: typeof sharedModel; reasoningEffort: "medium" }>;
}>;

type ProviderBinding = Readonly<{
  providerProfile: HardenedOpenAIProviderProfile;
  outboundFetchProfiles: ApprovedOutboundFetchProfiles;
}>;

function providerCostExposure(
  model: Ecr001Wp15BudgetModel,
  revision: string,
) {
  return {
    revision,
    inputNanoUsdCeilingPerToken:
      ecr001Wp15BudgetLimits.inputNanoUsdPerToken[model],
    outputNanoUsdCeilingPerToken:
      ecr001Wp15BudgetLimits.outputNanoUsdPerToken[model],
  };
}

function personalPolicy(providerBinding?: ProviderBinding | null) {
  const capacity = {
    window: 32_768,
    maxInputTokens: 12_000,
    compactionTriggerTokens: 12_000,
    safetyMargin: 512,
  };
  return {
    schemaVersion: "ecr_personal_deployment/3",
    revision: "ecr001-wp15-short-batch-personal-v1",
    expectedPrivateModel: personalModel,
    allowedReturnedModels: [personalModel],
    reply: { maxOutputTokens: 800, capacity },
    summary: { maxOutputTokens: 128, capacity },
    retention: { reserveTokens: 128, keepRecentTokens: 96 },
    maxCompactionPasses: 1,
    maxProviderAttempts: 3,
    leaseDurationMs: providerBinding ? 90_000 : 60_000,
    sourceContentReadBatchSize: 8,
    maxMemorySourceRows: 20,
    tools: {
      limits: {
        scanPageSources: 10,
        maxSearchResults: 2,
        excerptCodePoints: 100,
        readPageCodePoints: 1_000,
        maxQueryCodePoints: 128,
        maxCursorBytes: 2_048,
      },
      maxToolCalls: 1,
    },
    costExposure: providerBinding
      ? providerCostExposure(
          providerBinding.outboundFetchProfiles.personal.model,
          "ecr001-wp15-short-batch-personal-cost-v1",
        )
      : {
          revision: "ecr001-wp15-short-batch-personal-cost-v1",
          inputNanoUsdCeilingPerToken: 1,
          outputNanoUsdCeilingPerToken: 2,
        },
  };
}

function personalEnvironment(
  databaseUrl: string,
  fixtureNamespace: string,
  runtimeBudgetEnvironment: string,
  mode: "legacy" | "ecr_v1",
  providerBinding?: ProviderBinding | null,
): EnvironmentSource {
  const providerProfile = providerBinding?.providerProfile;
  const outboundProfiles = providerBinding?.outboundFetchProfiles;
  return {
    APP_ENV: "test",
    DATABASE_URL: databaseUrl,
    DEMO_FIXTURE_NAMESPACE: fixtureNamespace,
    SESSION_SIGNING_SECRET:
      "synthetic-short-batch-session-secret-32-characters",
    APP_BASE_URL: "http://localhost:3000",
    LOG_LEVEL: "error",
    MODEL_PROVIDER: "openai",
    PRIVATE_CONVERSATION_RUNTIME_MODE: mode,
    PRIVATE_CONVERSATION_RUNTIME_POLICY_JSON: JSON.stringify(
      personalPolicy(providerBinding),
    ),
    CTX_PRIVATE_LIFECYCLE_V1_ENABLED: "false",
    OPENAI_API_KEY: providerProfile?.apiKey ?? "synthetic-short-batch-key",
    OPENAI_CREDENTIAL_PROFILE_KEY:
      providerProfile?.credentialProfileKey ?? "openai_primary_v1",
    OPENAI_ATTESTED_ORGANIZATION:
      providerProfile?.organization ?? "synthetic-org",
    OPENAI_ATTESTED_PROJECT:
      providerProfile?.project ?? "synthetic-project",
    OPENAI_SAFETY_IDENTIFIER_SECRET:
      "synthetic-short-batch-safety-secret-32-characters",
    OPENAI_MODEL_PRIVATE: outboundProfiles?.personal.model ?? personalModel,
    OPENAI_MODEL_SHARED: outboundProfiles?.shared.model ?? sharedModel,
    OPENAI_REASONING_EFFORT:
      outboundProfiles?.personal.reasoningEffort ?? "high",
    OPENAI_STORE: "false",
    MODEL_TIMEOUT_MS: String(providerProfile?.timeoutMs ?? 5_000),
    RUNTIME_BUDGET_PROFILE: "standalone_alpha_v1",
    RUNTIME_BUDGET_ENVIRONMENT: runtimeBudgetEnvironment,
    RUNTIME_BUDGET_HASH_SECRET:
      "synthetic-short-batch-budget-secret-32-characters",
  };
}

export function createEcr001Wp15SharedNativeConfiguration(
  input: Readonly<{
    databaseUrl: string;
    fixtureNamespace: string;
    suffix: string;
    longHistory: boolean;
    model: typeof sharedModel;
    reasoningEffort: "low" | "medium" | "high";
    providerProfile?: HardenedOpenAIProviderProfile | null;
  }>,
): Ecr001Wp15SharedNativeConfiguration {
  const providerProfile = input.providerProfile;
  return Object.freeze({
    runtimeEnvironment: Object.freeze({
      APP_ENV: "test",
      DATABASE_URL: input.databaseUrl,
      DEMO_FIXTURE_NAMESPACE: input.fixtureNamespace,
      SESSION_SIGNING_SECRET: `synthetic-short-batch-session-${randomUUID()}-secret`,
      LOG_LEVEL: "error",
      APP_BASE_URL: "http://localhost:3000",
      MODEL_PROVIDER: "openai",
      OPENAI_API_KEY:
        providerProfile?.apiKey ?? "synthetic-short-batch-shared-key",
      OPENAI_CREDENTIAL_PROFILE_KEY:
        providerProfile?.credentialProfileKey ?? "openai_primary_v1",
      OPENAI_ATTESTED_ORGANIZATION: providerProfile?.organization ?? "",
      OPENAI_ATTESTED_PROJECT: providerProfile?.project ?? "",
      OPENAI_SAFETY_IDENTIFIER_SECRET: `synthetic-short-batch-safety-${randomUUID()}-secret`,
      OPENAI_MODEL_PRIVATE: input.model,
      OPENAI_MODEL_SHARED: input.model,
      OPENAI_REASONING_EFFORT: input.reasoningEffort,
      OPENAI_STORE: "false",
      MODEL_TIMEOUT_MS: String(providerProfile?.timeoutMs ?? 5_000),
      CTX_SHARED_AI_SOURCE_TIME_MODE: "enforced",
      RUNTIME_BUDGET_PROFILE: "standalone_alpha_v1",
      RUNTIME_BUDGET_ENVIRONMENT: `short_batch_${input.suffix}`,
      RUNTIME_BUDGET_HASH_SECRET: `synthetic-short-batch-budget-${randomUUID()}-secret`,
    }),
    deploymentPolicy: Object.freeze({
      schemaVersion: "ecr_shared_deployment/1",
      revision: `ecr001-short-batch-${input.suffix}`,
      expectedSharedModel: input.model,
      sharedSpeakerProjection: "room_participant_v1",
      allowedReturnedModels: [input.model],
      reply: {
        maxOutputTokens: 800,
        capacity: {
          window: 32_768,
          maxInputTokens: 24_000,
          compactionTriggerTokens: 12_000,
          safetyMargin: 512,
        },
      },
      summary: {
        maxOutputTokens: 128,
        capacity: {
          window: 32_768,
          maxInputTokens: 24_000,
          compactionTriggerTokens: 20_000,
          safetyMargin: 512,
        },
      },
      retention: {
        reserveTokens: input.longHistory ? 160 : 128,
        keepRecentTokens: 96,
      },
      maxCompactionPasses: 1,
      maxProviderAttempts: input.longHistory ? 4 : 3,
      leaseDurationMs: providerProfile
        ? input.longHistory
          ? 270_000
          : 90_000
        : 60_000,
      sourceContentReadBatchSize: 8,
      tools: {
        limits: {
          scanPageSources: 10,
          maxSearchResults: 2,
          excerptCodePoints: 100,
          readPageCodePoints: 1_000,
          maxQueryCodePoints: 128,
          maxCursorBytes: 2_048,
        },
        maxToolCalls: input.longHistory ? 2 : 1,
      },
      costExposure: providerProfile
        ? providerCostExposure(
            input.model,
            `ecr001-short-batch-cost-${input.suffix}`,
          )
        : {
            revision: `ecr001-short-batch-cost-${input.suffix}`,
            inputNanoUsdCeilingPerToken: 1,
            outputNanoUsdCeilingPerToken: 2,
          },
    }),
  });
}

function createShortBatchConfiguration(
  input: Readonly<{
    databaseUrl: string;
    suffix: string;
  }>,
  providerBinding?: ProviderBinding | null,
): Ecr001Wp15ShortBatchConfiguration {
  const namespace = (lane: string) => `wp15batch${lane}${input.suffix}`;
  const providerProfile = providerBinding?.providerProfile;
  const outboundProfiles = providerBinding?.outboundFetchProfiles;
  const sharedConfigurationSource = {
    APP_ENV: "test",
    OPENAI_API_KEY: providerProfile?.apiKey ?? "synthetic-wp15-shared-key",
    OPENAI_CREDENTIAL_PROFILE_KEY:
      providerProfile?.credentialProfileKey ?? "openai_primary_v1",
    OPENAI_ATTESTED_ORGANIZATION:
      providerProfile?.organization ?? "synthetic-org",
    OPENAI_ATTESTED_PROJECT:
      providerProfile?.project ?? "synthetic-project",
    OPENAI_SAFETY_IDENTIFIER_SECRET:
      "synthetic-wp15-shared-safety-secret-32-characters",
    OPENAI_MODEL_PRIVATE: outboundProfiles?.personal.model ?? personalModel,
    OPENAI_MODEL_SHARED: outboundProfiles?.shared.model ?? sharedModel,
    OPENAI_REASONING_EFFORT:
      outboundProfiles?.shared.reasoningEffort ?? "medium",
    OPENAI_STORE: "false",
    MODEL_TIMEOUT_MS: String(providerProfile?.timeoutMs ?? 5_000),
    RUNTIME_BUDGET_PROFILE: "standalone_alpha_v1",
    RUNTIME_BUDGET_ENVIRONMENT: `wp15_short_batch_${input.suffix}`,
    RUNTIME_BUDGET_HASH_SECRET:
      "synthetic-wp15-shared-budget-secret-32-characters",
  };
  const sharedLegacyBudgetEnvironment = parseRuntimeBudgetEnvironment(
    sharedConfigurationSource,
  );
  if (sharedLegacyBudgetEnvironment.profileId === "disabled") {
    throw new Error("ecr001_wp15_short_batch_shared_budget_disabled");
  }
  const sharedShort = createEcr001Wp15SharedNativeConfiguration({
    databaseUrl: input.databaseUrl,
    fixtureNamespace: namespace("sharedecr"),
    suffix: input.suffix,
    longHistory: false,
    model: outboundProfiles?.shared.model ?? sharedModel,
    reasoningEffort: outboundProfiles?.shared.reasoningEffort ?? "medium",
    providerProfile: providerProfile ?? null,
  });
  const sharedLongBase = createEcr001Wp15SharedNativeConfiguration({
    databaseUrl: input.databaseUrl,
    fixtureNamespace: namespace("sharedlong"),
    suffix: `${input.suffix}l`,
    longHistory: true,
    model: outboundProfiles?.shared.model ?? sharedModel,
    reasoningEffort: outboundProfiles?.shared.reasoningEffort ?? "medium",
    providerProfile: providerProfile ?? null,
  });
  return Object.freeze({
    personalLegacy: Object.freeze({
      fixtureNamespace: namespace("personallegacy"),
      environment: personalEnvironment(
        input.databaseUrl,
        namespace("personallegacy"),
        `wp15_short_batch_${input.suffix}`,
        "legacy",
        providerBinding,
      ),
    }),
    personalNative: Object.freeze({
      fixtureNamespace: namespace("personalecr"),
      environment: personalEnvironment(
        input.databaseUrl,
        namespace("personalecr"),
        `wp15_short_batch_${input.suffix}`,
        "ecr_v1",
        providerBinding,
      ),
    }),
    sharedLegacy: Object.freeze({
      fixtureNamespace: namespace("sharedlegacy"),
      configuration: parseOpenAIEnvironment(sharedConfigurationSource),
      budgetEnvironment: sharedLegacyBudgetEnvironment,
    }),
    sharedNative: Object.freeze({
      fixtureNamespace: namespace("sharedecr"),
      runtimeEnvironment: sharedShort.runtimeEnvironment,
      deploymentPolicy: sharedShort.deploymentPolicy,
    }),
    sharedLongNative: Object.freeze({
      fixtureNamespace: namespace("sharedlong"),
      runtimeEnvironment: sharedLongBase.runtimeEnvironment,
      deploymentPolicy: sharedLongBase.deploymentPolicy,
    }),
  });
}

function assertApprovedOutboundFetchProfiles(
  profiles: Ecr001Wp15OutboundFetchProfiles,
): asserts profiles is ApprovedOutboundFetchProfiles {
  if (
    profiles.personal.model !== personalModel ||
    profiles.personal.reasoningEffort !== "high" ||
    profiles.shared.model !== sharedModel ||
    profiles.shared.reasoningEffort !== "medium"
  ) {
    throw new Error("ecr001_wp15_short_batch_provider_model_pair_rejected");
  }
}

function validatedProviderBinding(input: Readonly<{
  providerProfile: HardenedOpenAIProviderProfile;
  outboundFetchProfiles: Ecr001Wp15OutboundFetchProfiles;
}>): ProviderBinding {
  assertApprovedOutboundFetchProfiles(input.outboundFetchProfiles);
  const openAI = parseOpenAIEnvironment({
    OPENAI_API_KEY: input.providerProfile.apiKey,
    OPENAI_CREDENTIAL_PROFILE_KEY:
      input.providerProfile.credentialProfileKey,
    OPENAI_ATTESTED_ORGANIZATION:
      input.providerProfile.organization ?? "",
    OPENAI_ATTESTED_PROJECT: input.providerProfile.project ?? "",
    OPENAI_SAFETY_IDENTIFIER_SECRET:
      "synthetic-short-batch-profile-validation-secret",
    OPENAI_MODEL_PRIVATE: input.outboundFetchProfiles.personal.model,
    OPENAI_MODEL_SHARED: input.outboundFetchProfiles.shared.model,
    OPENAI_REASONING_EFFORT:
      input.outboundFetchProfiles.personal.reasoningEffort,
    OPENAI_STORE: "false",
    MODEL_TIMEOUT_MS: String(input.providerProfile.timeoutMs),
  });
  if (
    openAI.OPENAI_ATTESTED_ORGANIZATION === null ||
    openAI.OPENAI_ATTESTED_PROJECT === null
  ) {
    throw new Error("ecr001_wp15_short_batch_provider_scope_required");
  }
  return Object.freeze({
    providerProfile: Object.freeze({
      credentialProfileKey: openAI.OPENAI_CREDENTIAL_PROFILE_KEY,
      apiKey: openAI.OPENAI_API_KEY,
      organization: openAI.OPENAI_ATTESTED_ORGANIZATION,
      project: openAI.OPENAI_ATTESTED_PROJECT,
      timeoutMs: openAI.MODEL_TIMEOUT_MS,
    }),
    outboundFetchProfiles: Object.freeze({
      personal: Object.freeze({ ...input.outboundFetchProfiles.personal }),
      shared: Object.freeze({ ...input.outboundFetchProfiles.shared }),
    }),
  });
}

export function createEcr001Wp15ShortBatchSyntheticConfiguration(
  input: Readonly<{ databaseUrl: string; suffix: string }>,
): Ecr001Wp15ShortBatchConfiguration {
  return createShortBatchConfiguration(input);
}

export function createEcr001Wp15ShortBatchProviderConfiguration(input: Readonly<{
  databaseUrl: string;
  suffix: string;
  providerProfile: HardenedOpenAIProviderProfile;
  outboundFetchProfiles: Ecr001Wp15OutboundFetchProfiles;
}>): Ecr001Wp15ShortBatchProviderConfiguration {
  const providerBinding = validatedProviderBinding(input);
  return Object.freeze({
    configuration: createShortBatchConfiguration(
      { databaseUrl: input.databaseUrl, suffix: input.suffix },
      providerBinding,
    ),
    ...providerBinding,
  });
}

async function attestTestDatabase(
  connection: DatabaseConnection,
  environmentSource: EnvironmentSource,
) {
  const environment = parseTestDatabaseEnvironment(environmentSource);
  if (connection.pool.options.connectionString !== environment.DATABASE_URL) {
    throw new Error("ecr001_wp15_short_batch_setup_connection_target_mismatch");
  }
  const attestation = await connection.pool.query<{
    database_name: string;
    server_version_num: string;
  }>(
    "select current_database() as database_name, current_setting('server_version_num') as server_version_num",
  );
  if (
    attestation.rows.length !== 1 ||
    attestation.rows[0]?.database_name !== "emorapy_test" ||
    Math.trunc(Number(attestation.rows[0]?.server_version_num) / 10_000) !== 18
  ) {
    throw new Error("ecr001_wp15_short_batch_setup_database_not_attested");
  }
  return environment;
}

function assertConfigurationScope(
  configuration: Ecr001Wp15ShortBatchConfiguration,
  databaseUrl: string,
) {
  const fixtureNamespaces = [
    configuration.personalLegacy.fixtureNamespace,
    configuration.personalNative.fixtureNamespace,
    configuration.sharedLegacy.fixtureNamespace,
    configuration.sharedNative.fixtureNamespace,
    configuration.sharedLongNative.fixtureNamespace,
  ];
  const scopedEnvironments = [
    {
      fixtureNamespace: configuration.personalLegacy.fixtureNamespace,
      environment: configuration.personalLegacy.environment,
    },
    {
      fixtureNamespace: configuration.personalNative.fixtureNamespace,
      environment: configuration.personalNative.environment,
    },
    {
      fixtureNamespace: configuration.sharedNative.fixtureNamespace,
      environment: configuration.sharedNative.runtimeEnvironment,
    },
    {
      fixtureNamespace: configuration.sharedLongNative.fixtureNamespace,
      environment: configuration.sharedLongNative.runtimeEnvironment,
    },
  ];
  if (
    new Set(fixtureNamespaces).size !== fixtureNamespaces.length ||
    scopedEnvironments.some(
      ({ fixtureNamespace, environment }) =>
        environment.APP_ENV !== "test" ||
        environment.DATABASE_URL !== databaseUrl ||
        environment.DEMO_FIXTURE_NAMESPACE !== fixtureNamespace,
    ) ||
    configuration.personalLegacy.environment
      .PRIVATE_CONVERSATION_RUNTIME_MODE !== "legacy" ||
    configuration.personalNative.environment
      .PRIVATE_CONVERSATION_RUNTIME_MODE !== "ecr_v1"
  ) {
    throw new Error(
      "ecr001_wp15_short_batch_setup_configuration_scope_invalid",
    );
  }
}

function assertSuffix(suffix: string) {
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]{3,15}$/.test(suffix)) {
    throw new Error("ecr001_wp15_short_batch_setup_suffix_invalid");
  }
}

export async function createEcr001Wp15SharedLongHistorySetup(
  input: Readonly<{
    connection: DatabaseConnection;
    environmentSource: EnvironmentSource;
    suffix: string;
    clock: Date;
    sharedLongNative: Ecr001Wp15ShortBatchConfiguration["sharedLongNative"];
    guardedFetch: typeof globalThis.fetch;
  }>,
) {
  const databaseEnvironment = await attestTestDatabase(
    input.connection,
    input.environmentSource,
  );
  assertSuffix(input.suffix);
  const expectedNamespace = `wp15batchsharedlong${input.suffix}`;
  const runtimeEnvironment = input.sharedLongNative.runtimeEnvironment;
  if (
    input.sharedLongNative.fixtureNamespace !== expectedNamespace ||
    runtimeEnvironment.APP_ENV !== "test" ||
    runtimeEnvironment.DATABASE_URL !== databaseEnvironment.DATABASE_URL ||
    runtimeEnvironment.DEMO_FIXTURE_NAMESPACE !== expectedNamespace ||
    runtimeEnvironment.RUNTIME_BUDGET_ENVIRONMENT !==
      `short_batch_${input.suffix}l`
  ) {
    throw new Error(
      "ecr001_wp15_shared_long_history_configuration_scope_invalid",
    );
  }

  const fixture = await createActiveRoomHarness({
    connection: input.connection,
    fixtureNamespace: input.sharedLongNative.fixtureNamespace,
    now: input.clock,
    keyPrefix: `batch-sharedlong-${input.suffix}`,
    sourceTimeEnvironment: parseSharedAiSourceTimeEnvironment(runtimeEnvironment),
  });
  const lane = await createEcr001Wp15SharedPairNativeLane({
    connection: input.connection,
    fixture,
    databaseUrl: databaseEnvironment.DATABASE_URL,
    runtimeEnvironment,
    deploymentPolicy: input.sharedLongNative.deploymentPolicy,
    upstreamFetch: input.guardedFetch,
    now: () => input.clock,
  });
  return Object.freeze({ fixture, lane });
}

type Ecr001Wp15PersonalPairConfiguration = Pick<
  Ecr001Wp15ShortBatchConfiguration,
  "personalLegacy" | "personalNative"
>;

type Ecr001Wp15PersonalPairSetupInput = Readonly<{
  connection: DatabaseConnection;
  environmentSource: EnvironmentSource;
  suffix: string;
  configuration: Ecr001Wp15PersonalPairConfiguration;
  guardedFetch: typeof globalThis.fetch;
  budget: Ecr001Wp15BudgetGate;
  receipt: Ecr001Wp15BatchReceipt;
  countBoundary: Ecr001Wp15LegacyCountBoundary;
  providerCallCount: () => number;
  personalMaterial?: Ecr001Wp15PersonalPairMaterial;
}>;

function assertPersonalPairConfigurationScope(
  configuration: Ecr001Wp15PersonalPairConfiguration,
  databaseUrl: string,
) {
  const personalNamespaces = [
    configuration.personalLegacy.fixtureNamespace,
    configuration.personalNative.fixtureNamespace,
  ];
  const scopedEnvironments = [
    {
      fixtureNamespace: configuration.personalLegacy.fixtureNamespace,
      environment: configuration.personalLegacy.environment,
      mode: "legacy",
    },
    {
      fixtureNamespace: configuration.personalNative.fixtureNamespace,
      environment: configuration.personalNative.environment,
      mode: "ecr_v1",
    },
  ];
  if (
    new Set(personalNamespaces).size !== personalNamespaces.length ||
    scopedEnvironments.some(
      ({ fixtureNamespace, environment, mode }) =>
        environment.APP_ENV !== "test" ||
        environment.DATABASE_URL !== databaseUrl ||
        environment.DEMO_FIXTURE_NAMESPACE !== fixtureNamespace ||
        environment.PRIVATE_CONVERSATION_RUNTIME_MODE !== mode,
    )
  ) {
    throw new Error(
      "ecr001_wp15_personal_pair_setup_configuration_scope_invalid",
    );
  }
}

async function buildEcr001Wp15PersonalPairSetup(
  input: Omit<Ecr001Wp15PersonalPairSetupInput, "environmentSource">,
) {
  const personalTransports = createEcr001Wp15PersonalPairTransports({
    upstreamFetch: input.guardedFetch,
  });
  const legacyPersonal = await createEcr001Wp15PersonalPairLane({
    connection: input.connection,
    environment: input.configuration.personalLegacy.environment,
    fixtureNamespace: input.configuration.personalLegacy.fixtureNamespace,
    runtimeMode: "legacy",
    fetch: personalTransports.legacyFetch,
  });
  const nativePersonal = await createEcr001Wp15PersonalPairLane({
    connection: input.connection,
    environment: input.configuration.personalNative.environment,
    fixtureNamespace: input.configuration.personalNative.fixtureNamespace,
    runtimeMode: "ecr_v1",
    fetch: personalTransports.nativeFetch,
  });
  const personalPair = createEcr001Wp15PersonalPair<unknown>({
    budget: input.budget,
    receipt: input.receipt,
    ...(input.personalMaterial ? { material: input.personalMaterial } : {}),
  });
  const personalExecutors = createEcr001Wp15PersonalPairExecutors({
    connection: input.connection,
    legacyLane: legacyPersonal,
    nativeLane: nativePersonal,
    transports: personalTransports,
    legacyCountBoundary: input.countBoundary,
    budget: input.budget,
    receipt: input.receipt,
    operationKeyPrefix: `wp15batch${input.suffix}`,
    providerCallCount: input.providerCallCount,
  });

  return Object.freeze({
    personalPair,
    personalExecutors,
    personalLegacy: legacyPersonal,
    personalNative: nativePersonal,
  });
}

export async function createEcr001Wp15PersonalPairSetup(
  input: Ecr001Wp15PersonalPairSetupInput,
) {
  const databaseEnvironment = await attestTestDatabase(
    input.connection,
    input.environmentSource,
  );
  assertSuffix(input.suffix);
  assertPersonalPairConfigurationScope(
    input.configuration,
    databaseEnvironment.DATABASE_URL,
  );
  return buildEcr001Wp15PersonalPairSetup(input);
}

export async function createEcr001Wp15ShortBatchSetup(
  input: Readonly<{
    connection: DatabaseConnection;
    environmentSource: EnvironmentSource;
    suffix: string;
    clock: Date;
    configuration: Ecr001Wp15ShortBatchConfiguration;
    guardedFetch: typeof globalThis.fetch;
    budget: Ecr001Wp15BudgetGate;
    receipt: Ecr001Wp15BatchReceipt;
    countBoundary: Ecr001Wp15LegacyCountBoundary;
    providerCallCount: () => number;
    personalMaterial?: Ecr001Wp15PersonalPairMaterial;
  }>,
) {
  const databaseEnvironment = await attestTestDatabase(
    input.connection,
    input.environmentSource,
  );
  assertSuffix(input.suffix);
  assertConfigurationScope(
    input.configuration,
    databaseEnvironment.DATABASE_URL,
  );
  const personalSetup = await buildEcr001Wp15PersonalPairSetup(input);

  const sharedLegacyFixture = await createActiveRoomHarness({
    connection: input.connection,
    fixtureNamespace: input.configuration.sharedLegacy.fixtureNamespace,
    now: input.clock,
    keyPrefix: `batch-sharedlegacy-${input.suffix}`,
  });
  const sharedNativeFixture = await createActiveRoomHarness({
    connection: input.connection,
    fixtureNamespace: input.configuration.sharedNative.fixtureNamespace,
    now: input.clock,
    keyPrefix: `batch-sharedecr-${input.suffix}`,
  });
  const sharedLegacy = await createEcr001Wp15SharedPairLegacyLane({
    connection: input.connection,
    fixture: sharedLegacyFixture,
    configuration: input.configuration.sharedLegacy.configuration,
    budgetEnvironment: input.configuration.sharedLegacy.budgetEnvironment,
    upstreamFetch: input.guardedFetch,
  });
  const sharedNative = await createEcr001Wp15SharedPairNativeLane({
    connection: input.connection,
    fixture: sharedNativeFixture,
    databaseUrl: databaseEnvironment.DATABASE_URL,
    runtimeEnvironment: input.configuration.sharedNative.runtimeEnvironment,
    deploymentPolicy: input.configuration.sharedNative.deploymentPolicy,
    upstreamFetch: input.guardedFetch,
    now: () => input.clock,
  });

  await appendOrdinarySharedHistory(
    sharedLegacyFixture,
    sharedLegacyFixture.room,
    "sharedlegacy",
    input.suffix,
  );
  await appendOrdinarySharedHistory(
    sharedNativeFixture,
    sharedNative.roomService,
    "sharedecr",
    input.suffix,
  );

  return Object.freeze({
    ...personalSetup,
    sharedLegacy,
    sharedNative,
    async createLongHistoryLane() {
      return createEcr001Wp15SharedLongHistorySetup({
        connection: input.connection,
        environmentSource: input.environmentSource,
        suffix: input.suffix,
        clock: input.clock,
        sharedLongNative: input.configuration.sharedLongNative,
        guardedFetch: input.guardedFetch,
      });
    },
  });
}

async function appendOrdinarySharedHistory(
  fixture: Ecr001Wp15SharedPairRoomFixture,
  roomService: Ecr001Wp15SharedPairRoomFixture["room"],
  lane: string,
  suffix: string,
) {
  let current = await roomService.getRoom(fixture.maya.id, fixture.caseId);
  await roomService.sendMessage(fixture.maya.id, fixture.caseId, {
    text: ecr001Wp15ShortBatchSharedPrompts.ordinaryMaya,
    expectedRoomVersion: current.roomVersion,
    clientMessageId: randomUUID(),
    idempotencyKey: `batch-${lane}-maya-${suffix}`,
  });
  current = await roomService.getRoom(fixture.daniel.id, fixture.caseId);
  await roomService.sendMessage(fixture.daniel.id, fixture.caseId, {
    text: ecr001Wp15ShortBatchSharedPrompts.ordinaryDaniel,
    expectedRoomVersion: current.roomVersion,
    clientMessageId: randomUUID(),
    idempotencyKey: `batch-${lane}-daniel-${suffix}`,
  });
}
