import type { HardenedOpenAIProviderProfile } from "@/server/ai/openai/hardened-openai-responses-boundary";
import type { DatabaseConnection } from "@/server/data/database";
import type { Ecr001Wp15BatchReceipt } from "./ecr001-wp15-batch-receipt";
import type { Ecr001Wp15PersonalPairMaterial } from "./ecr001-wp15-personal-case-material";
import type { Ecr001Wp15OutboundFetchProfiles } from "./ecr001-wp15-outbound-fetch";
import { createEcr001Wp15OutboundFetch } from "./ecr001-wp15-outbound-fetch";
import type { Ecr001Wp15ShortProviderObservation } from "./ecr001-wp15-short-provider-observation";
import { createEcr001Wp15HardenedLegacyCountBoundary } from "./ecr001-wp15-legacy-fetch";
import { createEcr001Wp15BudgetGate } from "./ecr001-wp15-budget";
import {
  createEcr001Wp15PersonalPairSetup,
  createEcr001Wp15ShortBatchSetup,
  createEcr001Wp15ShortBatchProviderConfiguration,
} from "./ecr001-wp15-short-batch-setup";
import {
  runEcr001Wp15PersonalShortBatch,
  runEcr001Wp15ShortBatch,
} from "./ecr001-wp15-short-batch";

type EnvironmentSource = Readonly<Record<string, string | undefined>>;

export type Ecr001Wp15ShortExecutionResult = Awaited<
  ReturnType<typeof runEcr001Wp15ShortBatch>
>;
export type Ecr001Wp15PersonalShortExecutionResult = Awaited<
  ReturnType<typeof runEcr001Wp15PersonalShortBatch>
>;

type Ecr001Wp15ShortExecutionInput = Readonly<{
  connection: DatabaseConnection;
  environmentSource: EnvironmentSource;
  databaseUrl: string;
  suffix: string;
  clock: Date;
  receipt: Ecr001Wp15BatchReceipt;
  providerProfile: HardenedOpenAIProviderProfile;
  outboundFetchProfiles: Ecr001Wp15OutboundFetchProfiles;
  providerObservation: Ecr001Wp15ShortProviderObservation;
  providerCallCount: () => number;
  onStage?: (stage: "short_batch") => void;
  personalMaterial?: Ecr001Wp15PersonalPairMaterial;
}>;

function createShortExecutionResources(input: Ecr001Wp15ShortExecutionInput) {
  const providerConfiguration =
    createEcr001Wp15ShortBatchProviderConfiguration({
      databaseUrl: input.databaseUrl,
      suffix: input.suffix,
      providerProfile: input.providerProfile,
      outboundFetchProfiles: input.outboundFetchProfiles,
    });
  const downstreamFetch = requireProviderIdentityFetch({
    downstreamFetch: input.providerObservation.fetch,
    providerProfile: providerConfiguration.providerProfile,
  });
  const outboundFetch = createEcr001Wp15OutboundFetch({
    downstreamFetch,
    profiles: providerConfiguration.outboundFetchProfiles,
  });
  const budget = createEcr001Wp15BudgetGate();
  const countBoundary = createEcr001Wp15HardenedLegacyCountBoundary({
    environment: Object.freeze({}),
    profile: providerConfiguration.providerProfile,
    fetch: outboundFetch,
  });
  return Object.freeze({
    providerConfiguration,
    outboundFetch,
    budget,
    countBoundary,
  });
}

function requireProviderIdentityFetch(input: Readonly<{
  downstreamFetch: typeof globalThis.fetch;
  providerProfile: HardenedOpenAIProviderProfile;
}>): typeof globalThis.fetch {
  const { providerProfile } = input;
  if (
    providerProfile.organization === null ||
    providerProfile.project === null
  ) {
    throw new Error("ecr001_wp15_short_execution_provider_scope_missing");
  }
  const expectedAuthorization = `Bearer ${providerProfile.apiKey}`;

  return async (requestInput, init) => {
    let request: Request;
    try {
      request =
        requestInput instanceof Request && init === undefined
          ? requestInput
          : new Request(requestInput, init);
    } catch {
      throw new Error("ecr001_wp15_short_execution_request_invalid");
    }
    if (
      request.headers.get("authorization") !== expectedAuthorization ||
      request.headers.get("openai-organization") !==
        providerProfile.organization ||
      request.headers.get("openai-project") !== providerProfile.project
    ) {
      throw new Error("ecr001_wp15_short_execution_provider_identity_mismatch");
    }
    return input.downstreamFetch(request);
  };
}

export async function executeEcr001Wp15ShortBatch(
  input: Ecr001Wp15ShortExecutionInput,
): Promise<Ecr001Wp15ShortExecutionResult> {
  const { providerConfiguration, outboundFetch, budget, countBoundary } =
    createShortExecutionResources(input);
  const setup = await createEcr001Wp15ShortBatchSetup({
    connection: input.connection,
    environmentSource: input.environmentSource,
    suffix: input.suffix,
    clock: input.clock,
    configuration: providerConfiguration.configuration,
    guardedFetch: outboundFetch,
    budget,
    receipt: input.receipt,
    countBoundary,
    providerCallCount: input.providerCallCount,
    ...(input.personalMaterial ? { personalMaterial: input.personalMaterial } : {}),
  });
  input.onStage?.("short_batch");

  return runEcr001Wp15ShortBatch({
    budget,
    receipt: input.receipt,
    personalPair: setup.personalPair,
    personalExecutors: setup.personalExecutors,
    sharedLegacy: setup.sharedLegacy,
    sharedNative: setup.sharedNative,
    sharedLegacyCountBoundary: countBoundary,
    sharedLegacyUpstreamGuard: async (_request, transport) => transport(),
    providerCallCount: input.providerCallCount,
  });
}

export async function executeEcr001Wp15PersonalShortBatch(
  input: Ecr001Wp15ShortExecutionInput,
): Promise<Ecr001Wp15PersonalShortExecutionResult> {
  const { providerConfiguration, outboundFetch, budget, countBoundary } =
    createShortExecutionResources(input);
  const setup = await createEcr001Wp15PersonalPairSetup({
    connection: input.connection,
    environmentSource: input.environmentSource,
    suffix: input.suffix,
    configuration: providerConfiguration.configuration,
    guardedFetch: outboundFetch,
    budget,
    receipt: input.receipt,
    countBoundary,
    providerCallCount: input.providerCallCount,
    ...(input.personalMaterial ? { personalMaterial: input.personalMaterial } : {}),
  });
  input.onStage?.("short_batch");

  return runEcr001Wp15PersonalShortBatch({
    budget,
    receipt: input.receipt,
    personalPair: setup.personalPair,
    personalExecutors: setup.personalExecutors,
  });
}
