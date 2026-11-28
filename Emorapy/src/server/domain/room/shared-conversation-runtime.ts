import {
  conversationProductOutputTextFormat,
  sharedProductOutputFormatName,
} from "@/server/ai/conversation-runtime/conversation-product-output";
import {
  createConversationInputTokenCounter,
  createProfileQualifiedConversationInputTokenCounter,
} from "@/server/ai/conversation-runtime/conversation-input-token-counter";
import { sharedCaseBriefMaintenanceFirstIssueInstructions } from "@/server/ai/conversation-runtime/shared-case-brief-maintenance-wire";
import {
  createHardenedOpenAIInputTokenCountBoundary,
  createHardenedOpenAIResponsesRawBoundary,
} from "@/server/ai/openai/hardened-openai-responses-boundary";
import { sharedCaseBriefMaintenanceResponseFormatName } from "@/server/ai/conversation-runtime/contracts/context";
import {
  freezeConversationRuntimeProviderProfile,
  type FrozenConversationRuntimeProviderProfile,
} from "@/server/ai/conversation-runtime/provider-request-binding";
import { EnvironmentConfigurationError } from "@/server/config/environment";
import { parseApplicationRuntimeEnvironment } from "@/server/config/application-runtime-environment";
import { parseOpenAIEnvironment } from "@/server/config/openai-environment";
import { parseRuntimeBudgetEnvironment } from "@/server/config/runtime-budget-environment";
import { parseSharedAiSourceTimeEnvironment } from "@/server/config/shared-ai-source-time-environment";
import {
  parseSharedConversationRuntimeCaseMaintenanceConfiguration,
  type SharedConversationRuntimeCaseMaintenanceConfiguration,
} from "@/server/config/shared-conversation-runtime-environment";
import { parseSharedConversationRuntimeDeploymentPolicy } from "@/server/config/shared-conversation-runtime-policy";
import type { EmorapyDatabase } from "@/server/data/database";
import { createLivingMemorySharedPersonalizationAuthorityService } from "@/server/domain/living-memory/living-memory-shared-personalization-authority-service";
import { createLivingMemorySupportEnvelopePublicationService } from "@/server/domain/living-memory/living-memory-support-envelope-publication-service";
import { createSharedRuntimeProductExecutor } from "@/server/domain/room/shared-runtime-product-executor";
import { createSharedRuntimeProductPolicy } from "@/server/domain/room/shared-runtime-product-policy";
import { observeSharedFixedPreferencesPolicyUsing } from "@/server/domain/room/shared-fixed-preferences-policy";
import { createSharedCaseBriefMaintenanceClaimedRunner } from "@/server/domain/room/shared-runtime-case-brief-maintenance-claimed-runner";
import type { SharedRuntimeCaseBriefMaintenanceWork } from "@/server/domain/room/shared-runtime-case-brief-maintenance-work-store";
import { createSharedRuntimeTurnHost } from "@/server/domain/room/shared-runtime-turn-host";
import { isSharedAiSourceTimeSelectionEnabledUsing } from "@/server/domain/room/shared-ai-source-time-authority";
import { contentFreeCanonicalDigest } from "@/server/ai/provider-control/provider-execution-profile";
import { createConversationRuntimeProductProviderPlanner } from "@/server/runtime/conversation-runtime-product-provider-planner";
import { isConversationRuntimeProviderProfileReadyUsing } from "@/server/runtime/conversation-runtime-product-provider-planner";
import type { ConversationRuntimeReplyUsageDispatchPort } from "@/server/runtime/conversation-runtime-reply-usage-reservation";

type EnvironmentSource = Readonly<Record<string, string | undefined>>;

export type CreateSharedConversationRuntimeOptions = Readonly<{
  database: EmorapyDatabase;
  environment: EnvironmentSource;
  deploymentPolicy: unknown;
  reserveReplyUsageWithin?: ConversationRuntimeReplyUsageDispatchPort;
  caseMaintenance?: SharedConversationRuntimeCaseMaintenanceConfiguration | null;
  fetch?: typeof globalThis.fetch;
}>;

type SharedCaseBriefMaintenanceRunPolicy = Readonly<{
  runPolicyRevision: string;
  operationDurationMs: number;
  maxInputTokens: number;
  inputNanoUsdCeilingPerToken: number;
  outputNanoUsdCeilingPerToken: number;
  providerTimeoutMs: number;
}>;

type SharedCaseBriefMaintenanceRuntime = Readonly<{
  roomScopes: SharedConversationRuntimeCaseMaintenanceConfiguration["roomScopes"];
  profile: FrozenConversationRuntimeProviderProfile;
  policy: SharedCaseBriefMaintenanceRunPolicy;
  issueGroupProfile?: FrozenConversationRuntimeProviderProfile;
  issueGroupPolicy?: SharedCaseBriefMaintenanceRunPolicy;
  createClaimedRunner: (
    input: Readonly<{
      roomId: string;
      preparationVersion?:
        SharedRuntimeCaseBriefMaintenanceWork["preparationVersion"] | null;
    }>,
  ) => ReturnType<typeof createSharedCaseBriefMaintenanceClaimedRunner>;
}>;

const issueGroupPreparationVersion =
  "ecr_case_maintenance_issue_group_v3" as const;

type SharedConversationRuntimeAdmission = Readonly<{
  runtimeRevision: string;
  policyRevision: string;
}>;

export type SharedConversationRuntime = Readonly<{
  descriptor: ReturnType<typeof createSharedRuntimeProductPolicy>["descriptor"];
  admission: SharedConversationRuntimeAdmission;
  executor: ReturnType<typeof createSharedRuntimeProductExecutor>;
  caseMaintenance?: SharedCaseBriefMaintenanceRuntime;
}>;

function captureEnvironment(source: EnvironmentSource): EnvironmentSource {
  const captured = Object.fromEntries(
    Object.entries(source).map(([name, value]) => [
      name,
      typeof value === "string" ? value : undefined,
    ]),
  );
  return Object.freeze(captured);
}

export function createSharedConversationRuntime(
  options: CreateSharedConversationRuntimeOptions,
): SharedConversationRuntime {
  const database = options.database;
  const reserveReplyUsageWithin = options.reserveReplyUsageWithin;
  if (
    reserveReplyUsageWithin !== undefined &&
    typeof reserveReplyUsageWithin !== "function"
  ) {
    throw new Error("shared_runtime_reply_usage_dispatch_port_invalid");
  }
  const environment = captureEnvironment(options.environment);
  const applicationEnvironment =
    parseApplicationRuntimeEnvironment(environment);
  if (environment.MODEL_PROVIDER !== "openai") {
    throw new EnvironmentConfigurationError(["MODEL_PROVIDER"]);
  }
  const openAI = parseOpenAIEnvironment(environment);
  const sourceTimeEnvironment = Object.freeze(
    parseSharedAiSourceTimeEnvironment(environment),
  );
  const runtimeBudget = parseRuntimeBudgetEnvironment(environment);
  if (runtimeBudget.profileId === "disabled") {
    throw new EnvironmentConfigurationError(["RUNTIME_BUDGET_PROFILE"]);
  }
  const deployment = parseSharedConversationRuntimeDeploymentPolicy(
    options.deploymentPolicy,
  );
  const caseMaintenanceConfiguration =
    options.caseMaintenance === undefined
      ? parseSharedConversationRuntimeCaseMaintenanceConfiguration(environment)
      : options.caseMaintenance;
  if (openAI.OPENAI_MODEL_SHARED !== deployment.expectedSharedModel) {
    throw new EnvironmentConfigurationError([
      "OPENAI_MODEL_SHARED",
      "SHARED_CONVERSATION_RUNTIME_POLICY",
    ]);
  }

  const fetch = options.fetch ?? globalThis.fetch;
  const boundaryProfile = {
    credentialProfileKey: openAI.OPENAI_CREDENTIAL_PROFILE_KEY,
    apiKey: openAI.OPENAI_API_KEY,
    organization: openAI.OPENAI_ATTESTED_ORGANIZATION,
    project: openAI.OPENAI_ATTESTED_PROJECT,
    timeoutMs: openAI.MODEL_TIMEOUT_MS,
  };
  const boundary = createHardenedOpenAIResponsesRawBoundary({
    environment,
    profile: boundaryProfile,
    fetch,
  });
  const countBoundary = createHardenedOpenAIInputTokenCountBoundary({
    environment,
    profile: boundaryProfile,
    fetch,
  });
  const countProvider = createConversationInputTokenCounter({
    boundary: countBoundary,
    modelIds: [openAI.OPENAI_MODEL_SHARED],
  });
  const product = createSharedRuntimeProductPolicy({
    deployment,
    openAI,
    boundary,
  });
  let caseMaintenance: SharedCaseBriefMaintenanceRuntime | undefined;
  if (
    caseMaintenanceConfiguration !== null &&
    sourceTimeEnvironment.mode === "enforced" &&
    deployment.leaseDurationMs >= openAI.MODEL_TIMEOUT_MS * 2 + 500 &&
    caseMaintenanceConfiguration.maxInputTokens <=
      deployment.reply.capacity.maxInputTokens
  ) {
    try {
      const replyProfile = product.providerProfiles.reply;
      const createMaintenanceProfile = (revision: string) =>
        freezeConversationRuntimeProviderProfile({
          ...replyProfile.profile,
          modelProfile: {
            ...replyProfile.profile.modelProfile,
            revision,
            maxOutputTokens: deployment.reply.maxOutputTokens,
            responseFormat: sharedCaseBriefMaintenanceResponseFormatName,
          },
        });
      const createMaintenancePolicy = (
        profile: FrozenConversationRuntimeProviderProfile,
      ): SharedCaseBriefMaintenanceRunPolicy => {
        const policyBasis = {
          profileDigest: profile.digest,
          maxInputTokens: caseMaintenanceConfiguration.maxInputTokens,
          inputNanoUsdCeilingPerToken:
            deployment.costExposure.inputNanoUsdCeilingPerToken,
          outputNanoUsdCeilingPerToken:
            deployment.costExposure.outputNanoUsdCeilingPerToken,
          providerTimeoutMs: openAI.MODEL_TIMEOUT_MS,
          leaseDurationMs: deployment.leaseDurationMs,
        };
        return Object.freeze({
          runPolicyRevision: `ecr_shared_case_maintenance_run_${contentFreeCanonicalDigest(
            "emorapy.ecr_shared_case_maintenance_run_policy.v1",
            policyBasis,
          )}`,
          operationDurationMs: caseMaintenanceConfiguration.operationDurationMs,
          maxInputTokens: policyBasis.maxInputTokens,
          inputNanoUsdCeilingPerToken: policyBasis.inputNanoUsdCeilingPerToken,
          outputNanoUsdCeilingPerToken:
            policyBasis.outputNanoUsdCeilingPerToken,
          providerTimeoutMs: policyBasis.providerTimeoutMs,
        });
      };
      const ordinaryMaintenanceInstructionDigest = contentFreeCanonicalDigest(
        "emorapy.ecr_shared_case_maintenance_first_issue_instructions.v1",
        sharedCaseBriefMaintenanceFirstIssueInstructions,
      );
      const profile = createMaintenanceProfile(
        `ecr_shared_case_maintenance_${contentFreeCanonicalDigest(
          "emorapy.ecr_shared_case_maintenance_profile.v1",
          {
            productConfigDigest: product.configDigest,
            ordinaryMaintenanceInstructionDigest,
          },
        )}`,
      );
      const policy = createMaintenancePolicy(profile);
      const issueGroupEnabled =
        caseMaintenanceConfiguration.publishedIntake?.some(
          ({ preparationVersion }) =>
            preparationVersion === issueGroupPreparationVersion,
        ) === true;
      const issueGroupProfile = issueGroupEnabled
        ? createMaintenanceProfile(
            `ecr_shared_case_maintenance_issue_group_${product.configDigest}`,
          )
        : undefined;
      const issueGroupPolicy =
        issueGroupProfile === undefined
          ? undefined
          : createMaintenancePolicy(issueGroupProfile);
      caseMaintenance = Object.freeze({
        roomScopes: caseMaintenanceConfiguration.roomScopes,
        profile,
        policy,
        ...(issueGroupProfile === undefined || issueGroupPolicy === undefined
          ? {}
          : { issueGroupProfile, issueGroupPolicy }),
        createClaimedRunner: ({ roomId, preparationVersion }) => {
          const useIssueGroup =
            preparationVersion === issueGroupPreparationVersion;
          const selectedProfile = useIssueGroup ? issueGroupProfile : profile;
          const selectedPolicy = useIssueGroup ? issueGroupPolicy : policy;
          if (!selectedProfile || !selectedPolicy) {
            throw new TypeError(
              "shared_case_brief_issue_group_runtime_not_enabled",
            );
          }
          return createSharedCaseBriefMaintenanceClaimedRunner({
            database,
            fixtureNamespace: applicationEnvironment.DEMO_FIXTURE_NAMESPACE,
            roomId,
            leaseDurationMs: deployment.leaseDurationMs,
            ...(preparationVersion === undefined ? {} : { preparationVersion }),
            profile: selectedProfile,
            boundary,
            countBoundary,
            runtimeBudgetEnvironment: runtimeBudget,
            sourceTimeEnvironment,
            safetyIdentifierSecret: openAI.OPENAI_SAFETY_IDENTIFIER_SECRET,
            policy: selectedPolicy,
          });
        },
      });
    } catch {
      caseMaintenance = undefined;
    }
  }
  const planner = createConversationRuntimeProductProviderPlanner({
    database,
    fixtureNamespace: applicationEnvironment.DEMO_FIXTURE_NAMESPACE,
    product: {
      mode: "shared",
      authorizationDigestDomain: "emorapy.ecr_shared_planner_authorization.v1",
      runtimeRevision: product.runtimeRevision,
      policyRevision: product.policyRevision,
      configDigest: product.configDigest,
      deployment: product.deployment,
      providerProfiles: product.providerProfiles,
    },
  });

  const countInput = createProfileQualifiedConversationInputTokenCounter({
    countInput: countProvider,
    providerProfiles: product.providerProfiles,
    replyOutputFormat: conversationProductOutputTextFormat(
      sharedProductOutputFormatName,
    ),
    isProfileReady: async (profile, signal) => {
      if (
        !(await isConversationRuntimeProviderProfileReadyUsing({
          database,
          fixtureNamespace: applicationEnvironment.DEMO_FIXTURE_NAMESPACE,
          profile,
        }))
      ) {
        return false;
      }
      if (signal?.aborted) return false;
      return isSharedAiSourceTimeSelectionEnabledUsing(database, {
        fixtureNamespace: applicationEnvironment.DEMO_FIXTURE_NAMESPACE,
        runtime: sourceTimeEnvironment,
      });
    },
  });

  const relationshipSupportOptions = {
    database,
    fixtureNamespace: applicationEnvironment.DEMO_FIXTURE_NAMESPACE,
    enabled: true,
  };
  const relationshipSupport =
    createLivingMemorySupportEnvelopePublicationService({
      ...relationshipSupportOptions,
      authority: createLivingMemorySharedPersonalizationAuthorityService(
        relationshipSupportOptions,
      ),
    });
  const relationshipSupportProjection =
    product.deployment.sharedRelationshipSupportProjection;
  const host = createSharedRuntimeTurnHost({
    database,
    fixtureNamespace: applicationEnvironment.DEMO_FIXTURE_NAMESPACE,
    operationalBudget: runtimeBudget,
    leaseDurationMs: deployment.leaseDurationMs,
    sourceContentReadBatchSize: deployment.sourceContentReadBatchSize,
    runtimeRevision: product.runtimeRevision,
    supportedPublicationRuntimeRevisions:
      product.supportedPublicationRuntimeRevisions,
    sourceTimeEnvironment,
    async readRelationshipSupportDigestUsing(transaction, relationshipId) {
      if (relationshipSupportProjection === "fixed_preferences_v1") {
        const support = await observeSharedFixedPreferencesPolicyUsing(
          transaction,
          {
            fixtureNamespace: applicationEnvironment.DEMO_FIXTURE_NAMESPACE,
            relationshipId,
          },
        );
        return support.kind === "available" ? support.decisionIdentity : null;
      }
      const support = await relationshipSupport.resolveUsing(
        transaction,
        relationshipId,
      );
      return support.kind === "available" ? support.decisionIdentity : null;
    },
    policy: product.policy,
    providerProfile: product.providerProfiles.reply,
    boundary,
    budgetProfile: product.budgetProfile,
    compaction: product.compaction,
    countInput,
    prepareProviderPlan: planner.prepareProviderPlan,
    prepareContinuationPlan: planner.prepareContinuationPlan,
    tools: product.tools,
    ...(reserveReplyUsageWithin === undefined
      ? {}
      : { reserveReplyUsageWithin }),
  });
  const executor = createSharedRuntimeProductExecutor({
    database,
    fixtureNamespace: applicationEnvironment.DEMO_FIXTURE_NAMESPACE,
    run: host.run,
    runtimeRevision: product.runtimeRevision,
    policyRevision: product.policyRevision,
    safetyIdentifierSecret: openAI.OPENAI_SAFETY_IDENTIFIER_SECRET,
  });
  const admission = Object.freeze({
    runtimeRevision: product.runtimeRevision,
    policyRevision: product.policyRevision,
  });

  return Object.freeze({
    descriptor: product.descriptor,
    admission,
    executor,
    ...(caseMaintenance === undefined ? {} : { caseMaintenance }),
  });
}
