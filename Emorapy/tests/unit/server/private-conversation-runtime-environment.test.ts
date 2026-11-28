import { describe, expect, it } from "vitest";

import { buildConversationResponseRequest } from "@/server/ai/conversation-runtime/openai-wire";
import {
  personalTodoOutputFormatName,
  privateProductOutputTextFormat,
} from "@/server/ai/conversation-runtime/private-product-output";
import { createHardenedOpenAIResponsesRawBoundary } from "@/server/ai/openai/hardened-openai-responses-boundary";
import { EnvironmentConfigurationError } from "@/server/config/environment";
import type { OpenAIEnvironment } from "@/server/config/openai-environment";
import { parsePrivateConversationRuntimeEnvironment } from "@/server/config/private-conversation-runtime-environment";
import type { CurrentPrincipal } from "@/server/auth/current-principal-contract";
import {
  localInterviewAccess,
  localInterviewAccessForPrincipal,
} from "@/server/domain/private/interview/personal-interview-policy";
import { createPrivateRuntimeProductPolicy } from "@/server/domain/private/private-runtime-product-policy";
import { personalWireInput } from "../../fixtures/conversation-runtime/wire";

function validPolicy() {
  return {
    schemaVersion: "ecr_personal_deployment/3",
    revision: "synthetic-personal-policy-v1",
    expectedPrivateModel: "gpt-5.6-luna",
    allowedReturnedModels: ["gpt-5.6-sol"],
    reply: {
      maxOutputTokens: 128,
      capacity: {
        window: 4_096,
        maxInputTokens: 2_048,
        compactionTriggerTokens: 1_700,
        safetyMargin: 128,
      },
    },
    summary: {
      maxOutputTokens: 256,
      capacity: {
        window: 4_096,
        maxInputTokens: 2_048,
        compactionTriggerTokens: 1_700,
        safetyMargin: 128,
      },
    },
    retention: { reserveTokens: 128, keepRecentTokens: 64 },
    maxCompactionPasses: 2,
    maxProviderAttempts: 3,
    leaseDurationMs: 60_000,
    sourceContentReadBatchSize: 10,
    maxMemorySourceRows: 20,
    tools: {
      limits: {
        scanPageSources: 10,
        maxSearchResults: 4,
        excerptCodePoints: 500,
        readPageCodePoints: 1_000,
        maxQueryCodePoints: 128,
        maxCursorBytes: 2_048,
      },
      maxToolCalls: 2,
    },
    costExposure: {
      revision: "synthetic-cost-v1",
      inputNanoUsdCeilingPerToken: 1,
      outputNanoUsdCeilingPerToken: 2,
    },
  };
}

function configuredEnvironment(policy: unknown) {
  return {
    PRIVATE_CONVERSATION_RUNTIME_MODE: "ecr_v1",
    PRIVATE_CONVERSATION_RUNTIME_POLICY_JSON: JSON.stringify(policy),
  };
}

describe("private conversation runtime environment", () => {
  it("defaults to legacy without parsing ECR-only configuration", () => {
    expect(
      parsePrivateConversationRuntimeEnvironment({
        PRIVATE_CONVERSATION_RUNTIME_POLICY_JSON: "not-json",
      }),
    ).toEqual({ mode: "legacy" });
  });

  it("parses and freezes a valid policy with an approved returned snapshot alias", () => {
    const parsed = parsePrivateConversationRuntimeEnvironment(
      configuredEnvironment(validPolicy()),
    );

    expect(parsed).toMatchObject({
      mode: "ecr_v1",
      policy: {
        schemaVersion: "ecr_personal_deployment/3",
        expectedPrivateModel: "gpt-5.6-luna",
        allowedReturnedModels: ["gpt-5.6-sol"],
        maxMemorySourceRows: 20,
      },
    });
    if (parsed.mode !== "ecr_v1") {
      throw new Error("Expected ECR runtime configuration.");
    }
    expect(Object.isFrozen(parsed)).toBe(true);
    expect(Object.isFrozen(parsed.policy)).toBe(true);
    expect(Object.isFrozen(parsed.policy.reply.capacity)).toBe(true);
    expect(Reflect.set(parsed.policy, "revision", "mutated-policy")).toBe(
      false,
    );
    expect(parsed.policy.revision).toBe("synthetic-personal-policy-v1");
  });

  it("opts into uncapped model request counts only for Feeling Good Production Personal ECR", () => {
    const production = {
      ...configuredEnvironment(validPolicy()),
      APP_ENV: "production",
      AUTH_PROVIDER: "clerk",
    };
    expect(
      parsePrivateConversationRuntimeEnvironment(production),
    ).not.toHaveProperty("modelRequestCountPolicy");
    const enabled = {
      ...production,
      FEELING_GOOD_PERSONAL_MODEL_REQUEST_COUNT_POLICY: "uncapped",
    };
    expect(parsePrivateConversationRuntimeEnvironment(enabled)).toMatchObject({
      mode: "ecr_v1",
      modelRequestCountPolicy: "uncapped",
    });

    for (const change of [
      { APP_ENV: "hosted_demo" },
      { APP_ENV: "test" },
      { AUTH_PROVIDER: "demo" },
      { AUTH_PROVIDER: "disabled" },
      { PRIVATE_CONVERSATION_RUNTIME_MODE: "legacy" },
      { FEELING_GOOD_PERSONAL_MODEL_REQUEST_COUNT_POLICY: "unlimited" },
    ]) {
      expect(() =>
        parsePrivateConversationRuntimeEnvironment({ ...enabled, ...change }),
      ).toThrowError(
        expect.objectContaining({
          invalidVariables: [
            "FEELING_GOOD_PERSONAL_MODEL_REQUEST_COUNT_POLICY",
          ],
        }),
      );
    }
  });

  it("sends the individual support role and typed reply format for ECR Chat", () => {
    const runtime = parsePrivateConversationRuntimeEnvironment(
      configuredEnvironment(validPolicy()),
    );
    if (runtime.mode !== "ecr_v1") {
      throw new Error("Expected ECR runtime configuration.");
    }
    const openAI: OpenAIEnvironment = {
      OPENAI_API_KEY: "synthetic-test-key",
      OPENAI_CREDENTIAL_PROFILE_KEY: "openai_primary_v1",
      OPENAI_ATTESTED_ORGANIZATION: "org_synthetic",
      OPENAI_ATTESTED_PROJECT: "proj_synthetic",
      OPENAI_SAFETY_IDENTIFIER_SECRET: "synthetic-safety-identifier-secret",
      OPENAI_MODEL_PRIVATE: "gpt-5.6-luna",
      OPENAI_MODEL_SHARED: "gpt-5.6-sol",
      OPENAI_REASONING_EFFORT: "medium",
      OPENAI_STORE: false,
      MODEL_TIMEOUT_MS: 30_000,
    };
    const boundary = createHardenedOpenAIResponsesRawBoundary({
      environment: {},
      profile: {
        apiKey: openAI.OPENAI_API_KEY,
        credentialProfileKey: openAI.OPENAI_CREDENTIAL_PROFILE_KEY,
        organization: openAI.OPENAI_ATTESTED_ORGANIZATION,
        project: openAI.OPENAI_ATTESTED_PROJECT,
        timeoutMs: openAI.MODEL_TIMEOUT_MS,
      },
      fetch: async () => {
        throw new Error("Unexpected network request.");
      },
    });
    const product = createPrivateRuntimeProductPolicy({
      deployment: runtime.policy,
      openAI,
      boundary,
    });
    const input = personalWireInput();
    const { revision, mode, instructionsRef } = product.policy;
    const request = buildConversationResponseRequest({
      ...input,
      policy: product.policy,
      profile: product.providerProfiles.reply.profile.modelProfile,
      turn: {
        ...input.turn,
        runtimeRevision: product.runtimeRevision,
        policyRevision: revision,
      },
      snapshot: {
        ...input.snapshot,
        policy: { revision, mode, instructionsRef },
        budget: {
          ...input.snapshot.budget,
          modelProfileRevision: product.budgetProfile.modelProfileRevision,
          outputReserve: product.budgetProfile.outputReserve,
        },
      },
    });

    expect(request.instructions).toContain(
      "You are the Mental Support assistant for one person's private chat.",
    );
    expect(request.instructions).toContain("choose one small next step");
    expect(request.instructions).not.toMatch(/EMORAPY|relationship-support/);
    expect(request.text?.format).toEqual(
      privateProductOutputTextFormat(personalTodoOutputFormatName),
    );
  });

  it("reports missing or malformed policy without exposing its contents", () => {
    const invalidPolicy = {
      ...validPolicy(),
      maxProviderAttempts: undefined,
      internalCanary: "must-not-be-reported",
    };

    expect(() =>
      parsePrivateConversationRuntimeEnvironment(
        configuredEnvironment(invalidPolicy),
      ),
    ).toThrowError(
      expect.objectContaining({
        name: "EnvironmentConfigurationError",
        invalidVariables: ["PRIVATE_CONVERSATION_RUNTIME_POLICY_JSON"],
      }),
    );
    try {
      parsePrivateConversationRuntimeEnvironment(
        configuredEnvironment(invalidPolicy),
      );
    } catch (error) {
      expect(error).toBeInstanceOf(EnvironmentConfigurationError);
      expect((error as Error).message).not.toContain("must-not-be-reported");
    }
  });

  it("rejects numeric values outside the safe integer range", () => {
    const invalidPolicy = validPolicy();
    invalidPolicy.reply.maxOutputTokens = Number.MAX_SAFE_INTEGER + 1;

    expect(() =>
      parsePrivateConversationRuntimeEnvironment(
        configuredEnvironment(invalidPolicy),
      ),
    ).toThrowError(
      expect.objectContaining({
        name: "EnvironmentConfigurationError",
        invalidVariables: ["PRIVATE_CONVERSATION_RUNTIME_POLICY_JSON"],
      }),
    );
  });

  it("requires deployment version 3, a source body batch size, and a safe Memory source cap", () => {
    const missingCap = validPolicy();
    delete (missingCap as { maxMemorySourceRows?: number }).maxMemorySourceRows;
    const missingBatchSize = validPolicy();
    delete (missingBatchSize as { sourceContentReadBatchSize?: number })
      .sourceContentReadBatchSize;

    const invalidPolicies: unknown[] = [
      { ...validPolicy(), schemaVersion: "ecr_personal_deployment/1" },
      { ...validPolicy(), schemaVersion: "ecr_personal_deployment/2" },
      missingCap,
      missingBatchSize,
      { ...validPolicy(), maxSources: 10 },
      ...[0, 1.5, Number.MAX_SAFE_INTEGER + 1].map(
        (sourceContentReadBatchSize) => ({
          ...validPolicy(),
          sourceContentReadBatchSize,
        }),
      ),
      ...[0, 1.5, Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER + 1].map(
        (maxMemorySourceRows) => ({
          ...validPolicy(),
          maxMemorySourceRows,
        }),
      ),
    ];

    for (const policy of invalidPolicies) {
      expect(() =>
        parsePrivateConversationRuntimeEnvironment(
          configuredEnvironment(policy),
        ),
      ).toThrowError(
        expect.objectContaining({
          name: "EnvironmentConfigurationError",
          invalidVariables: ["PRIVATE_CONVERSATION_RUNTIME_POLICY_JSON"],
        }),
      );
    }
  });
});

describe("local real OpenAI Interview availability", () => {
  const owner: CurrentPrincipal = {
    id: "fixture-owner",
    displayName: "Fictional owner",
    avatarKey: "maya",
    fictional: true,
    authProvider: "demo",
    connectionCode: null,
    sessionExpiresAt: null,
    availableActions: ["sign_out"],
  };
  const environment = {
    ...configuredEnvironment(validPolicy()),
    NODE_ENV: "development",
    APP_ENV: "test",
    AUTH_PROVIDER: "demo",
    APP_BASE_URL: "http://localhost:57017",
    MODEL_PROVIDER: "openai",
    EMORAPY_PRIVATE_PROTOTYPE_MODE: "1",
    EMORAPY_PRIVATE_OPENAI_LIVE: "1",
    EMORAPY_ADAPTIVE_INTERVIEW_OPENAI_LIVE: "1",
    PERSONAL_CHAT_AVATAR_LIVE_PRINCIPAL_ID: owner.id,
    OPENAI_API_KEY: "sk-offline-test-only",
    OPENAI_ATTESTED_ORGANIZATION: "test-org",
    OPENAI_ATTESTED_PROJECT: "test-project",
  };

  it("requires both live flags, the approved binding, and development loopback", () => {
    expect(localInterviewAccess(environment)).toEqual({
      mode: "openai",
      ownerId: owner.id,
    });
    for (const override of [
      { EMORAPY_ADAPTIVE_INTERVIEW_OPENAI_LIVE: undefined },
      { EMORAPY_PRIVATE_OPENAI_LIVE: undefined },
      { OPENAI_ATTESTED_PROJECT: undefined },
      { NODE_ENV: "production" },
      { APP_ENV: "production" },
      { APP_BASE_URL: "https://app.example.com" },
      { EMORAPY_PRIVATE_BROWSER_PROVIDER_PRELOAD: "1" },
    ])
      expect(localInterviewAccess({ ...environment, ...override })).toBeNull();
  });

  it("uses the existing loopback request and fictional owner authority", () => {
    const headers = new Headers({ host: "localhost:57017" });
    expect(
      localInterviewAccessForPrincipal(headers, owner, environment)?.mode,
    ).toBe("openai");
    expect(
      localInterviewAccessForPrincipal(
        headers,
        { ...owner, id: "other" },
        environment,
      ),
    ).toBeNull();
    expect(
      localInterviewAccessForPrincipal(
        headers,
        { ...owner, fictional: false },
        environment,
      ),
    ).toBeNull();
    headers.set("x-forwarded-for", "198.51.100.2");
    expect(
      localInterviewAccessForPrincipal(headers, owner, environment),
    ).toBeNull();
  });

  it("keeps the existing synthetic fixture distinct", () => {
    expect(
      localInterviewAccess({
        ...environment,
        NODE_ENV: undefined,
        EMORAPY_PRIVATE_OPENAI_LIVE: undefined,
        EMORAPY_ADAPTIVE_INTERVIEW_OPENAI_LIVE: undefined,
        EMORAPY_PRIVATE_BROWSER_PROVIDER_PRELOAD: "1",
        EMORAPY_ADAPTIVE_INTERVIEW_CHECK: "1",
        OPENAI_API_KEY: "synthetic-personal-browser-0123456789abcdef",
      }),
    ).toEqual({ mode: "synthetic" });
  });
});
