import { describe, expect, it, vi } from "vitest";

import { personalWireInput } from "../../fixtures/conversation-runtime/wire";
import { buildConversationResponseRequest } from "@/server/ai/conversation-runtime/openai-wire";
import {
  createInitialConversationRequestPreview,
  type ProviderRequestPreview,
} from "@/server/ai/conversation-runtime/openai-conversation-replay";
import {
  buildCaseBriefMaintenanceInputCountProjection,
  buildConversationInputCountProjection,
  buildSummaryInputCountProjection,
} from "@/server/ai/conversation-runtime/conversation-request-preflight";
import { sharedCaseBriefMaintenanceResponseFormatName } from "@/server/ai/conversation-runtime/contracts/context";
import { createSharedCaseBriefMaintenanceProposal } from "@/server/ai/conversation-runtime/shared-case-brief-maintenance-proposal";
import { buildSharedCaseBriefMaintenanceResponseRequest } from "@/server/ai/conversation-runtime/shared-case-brief-maintenance-wire";
import {
  assertConversationRuntimeRequestBinding,
  bindConversationRuntimeRequest,
  ConversationRuntimeProviderBindingError,
  freezeConversationRuntimeProviderProfile,
} from "@/server/ai/conversation-runtime/provider-request-binding";
import {
  createHardenedOpenAIResponsesRawBoundary,
  hardenedOpenAISDKVersion,
  type HardenedOpenAIResponsesRawBoundary,
} from "@/server/ai/openai/hardened-openai-responses-boundary";
import { buildOpenAISummaryResponseRequest } from "@/server/ai/conversation-runtime/openai-summary-wire";

const syntheticApiKey = "synthetic-provider-binding-canary-key";
const errorCanary = "provider-binding-error-canary";

function fixture() {
  const fetch = vi.fn<typeof globalThis.fetch>();
  const boundary = createHardenedOpenAIResponsesRawBoundary({
    environment: {},
    profile: {
      credentialProfileKey: "openai_primary_v1",
      apiKey: syntheticApiKey,
      organization: null,
      project: null,
      timeoutMs: 5_000,
    },
    fetch,
  });
  const input = personalWireInput();
  const request = buildConversationResponseRequest(input);
  const preview = createInitialConversationRequestPreview(request);
  const profileInput = {
    schemaVersion: "ecr_provider_profile/1",
    credentialProfileKey: boundary.credentialProfileKey,
    projectKeyDigest: boundary.projectKeyDigest,
    sdkVersion: hardenedOpenAISDKVersion,
    boundaryVersion: boundary.version,
    modelProfile: input.profile,
    allowedReturnedModels: [input.profile.requestedModel],
    costPolicyRef: {
      revision: "synthetic-cost-policy-v1",
      digest: "c".repeat(64),
    },
  };
  const profile = freezeConversationRuntimeProviderProfile(profileInput);

  return { boundary, fetch, input, preview, profile, profileInput };
}

function previewWithRequest(
  preview: ProviderRequestPreview,
  mutate: (request: Record<string, unknown>) => void,
): ProviderRequestPreview {
  const request = JSON.parse(preview.serializedRequest) as Record<
    string,
    unknown
  >;
  mutate(request);
  return { ...preview, serializedRequest: JSON.stringify(request) };
}

function expectBindingError(
  callback: () => unknown,
  code: ConversationRuntimeProviderBindingError["code"],
): Error {
  let caught: unknown;
  try {
    callback();
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(ConversationRuntimeProviderBindingError);
  expect((caught as ConversationRuntimeProviderBindingError).code).toBe(code);
  expect((caught as Error).message).toBe(code);
  return caught as Error;
}

function summaryPreview() {
  const input = personalWireInput();
  const request = buildOpenAISummaryResponseRequest(
    {
      systemPrompt: "Summarize this source without adding facts.",
      messages: [
        {
          role: "user",
          content: [{ type: "text", text: "sender={id:owner-1} 你好。" }],
          timestamp: 1_794_199_200_000,
        },
      ],
    },
    input.profile,
    13,
    "synthetic-summary-safety-id",
  );
  return {
    schemaVersion: "provider_request_preview/1" as const,
    serializedRequest: JSON.stringify(request),
    priorObservations: [],
  } satisfies ProviderRequestPreview;
}

function maintenanceFixture() {
  const base = fixture();
  const modelProfile = {
    ...base.input.profile,
    responseFormat: sharedCaseBriefMaintenanceResponseFormatName,
  };
  const profile = freezeConversationRuntimeProviderProfile({
    ...base.profileInput,
    modelProfile,
  });
  const planResult = createSharedCaseBriefMaintenanceProposal({
    mode: "ordinary",
    maintenanceInputs: {
      status: "available",
      threadId: "room-provider-binding-maintenance",
      epoch: "1",
      scopeDigest: "a".repeat(64),
      briefRevision: "0",
      minimumThroughSeq: "0",
      readThroughSeq: "10",
      participantUserIds: ["user-a", "user-b"],
      sources: [
        {
          ref: {
            threadId: "room-provider-binding-maintenance",
            sourceId: "source-provider-binding-maintenance",
            revision: "1",
            seq: "6",
            author: { kind: "human", actorId: "user-a" },
            eligibilityRevision: "1",
          },
          text: "The review is planned for the next scheduled check.",
        },
      ],
      caseBrief: null,
    },
    newIssueId: "19e56f08-7641-4a3a-9879-1d16011d8547",
  });
  if (planResult.status !== "ready") {
    throw new Error(`expected ready maintenance plan: ${planResult.status}`);
  }
  const request = buildSharedCaseBriefMaintenanceResponseRequest(
    planResult,
    profile.profile.modelProfile,
    "synthetic-case-maintenance-safety-id",
  );
  const preview: ProviderRequestPreview = {
    schemaVersion: "provider_request_preview/1",
    serializedRequest: JSON.stringify(request),
    priorObservations: [],
  };
  return { ...base, modelProfile, profile, plan: planResult, request, preview };
}

function boundaryWithIdentity(
  boundary: HardenedOpenAIResponsesRawBoundary,
  key: "version" | "sdkVersion" | "credentialProfileKey" | "projectKeyDigest",
  value: unknown,
): HardenedOpenAIResponsesRawBoundary {
  return new Proxy(boundary, {
    get(target, property, receiver) {
      if (property === key) return value;
      return Reflect.get(target, property, receiver) as unknown;
    },
  });
}

describe("conversation runtime provider request binding", () => {
  it("binds the real initial conversation request without calling the boundary", () => {
    const { boundary, fetch, preview, profile } = fixture();
    const projection = buildConversationInputCountProjection(preview);

    const binding = bindConversationRuntimeRequest({
      profile,
      requestKind: "conversation",
      preview,
      boundary,
    });

    expect(binding.profileDigest).toBe(profile.digest);
    expect(binding.requestDigest).toBe(projection.requestDigest);
    expect(binding.projectionDigest).toBe(projection.projectionDigest);
    expect(binding.maxOutputTokens).toBe(
      profile.profile.modelProfile.maxOutputTokens,
    );
    expect(fetch).not.toHaveBeenCalled();
  });

  it("binds the selected response format into profile identity and actual wire", () => {
    const { boundary, input, preview, profile, profileInput } = fixture();
    const typedModelProfile = {
      ...input.profile,
      responseFormat: "emorapy_private_result_v1" as const,
    };
    const typedProfile = freezeConversationRuntimeProviderProfile({
      ...profileInput,
      modelProfile: typedModelProfile,
    });
    const typedRequest = buildConversationResponseRequest({
      ...input,
      profile: typedModelProfile,
    });
    const typedPreview = createInitialConversationRequestPreview(typedRequest);

    expect(typedProfile.digest).not.toBe(profile.digest);
    expect(
      bindConversationRuntimeRequest({
        profile: typedProfile,
        requestKind: "conversation",
        preview: typedPreview,
        boundary,
      }).profileDigest,
    ).toBe(typedProfile.digest);
    expectBindingError(
      () =>
        bindConversationRuntimeRequest({
          profile: typedProfile,
          requestKind: "conversation",
          preview,
          boundary,
        }),
      "invalid_request",
    );
    let summaryError: unknown;
    try {
      buildOpenAISummaryResponseRequest(
        {
          systemPrompt: "Summarize this source without adding facts.",
          messages: [
            {
              role: "user",
              content: [{ type: "text", text: "synthetic source" }],
              timestamp: 1_794_199_200_000,
            },
          ],
        },
        typedModelProfile,
        13,
        "synthetic-summary-safety-id",
      );
    } catch (error) {
      summaryError = error;
    }
    expect(summaryError).toMatchObject({
      name: "OpenAISummaryWireError",
      code: "invalid_profile",
    });
  });

  it("binds a summary's actual lower output reserve under the same model ceiling", () => {
    const { boundary, fetch, profile } = fixture();
    const preview = summaryPreview();
    const projection = buildSummaryInputCountProjection(preview);

    const binding = bindConversationRuntimeRequest({
      profile,
      requestKind: "summary",
      preview,
      boundary,
    });

    expect(binding.maxOutputTokens).toBe(13);
    expect(binding.maxOutputTokens).toBeLessThan(
      profile.profile.modelProfile.maxOutputTokens,
    );
    expect(binding.requestDigest).toBe(projection.requestDigest);
    expect(binding.projectionDigest).toBe(projection.projectionDigest);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("binds the dedicated maintenance request to its exact profile and boundary", () => {
    const { boundary, fetch, profile, preview, request } = maintenanceFixture();
    const projection = buildCaseBriefMaintenanceInputCountProjection(preview);
    const binding = bindConversationRuntimeRequest({
      profile,
      requestKind: "case_maintenance",
      preview,
      boundary,
    });

    expect(binding).toMatchObject({
      schemaVersion: "ecr_provider_request_binding/1",
      profileDigest: profile.digest,
      requestKind: "case_maintenance",
      requestDigest: projection.requestDigest,
      projectionDigest: projection.projectionDigest,
      maxOutputTokens: profile.profile.modelProfile.maxOutputTokens,
    });
    expect(binding).not.toHaveProperty("request");
    expect(JSON.stringify(binding)).not.toContain(preview.serializedRequest);
    expect(JSON.stringify(binding)).not.toContain(
      "synthetic-case-maintenance-safety-id",
    );
    expect(fetch).not.toHaveBeenCalled();

    assertConversationRuntimeRequestBinding({
      profile,
      requestKind: "case_maintenance",
      preview,
      boundary,
      binding,
    });

    const changedPreview = previewWithRequest(preview, (changed) => {
      const input = changed.input as Array<{
        content: Array<{ text: string }>;
      }>;
      const modelInput = JSON.parse(input[0]!.content[0]!.text) as Record<
        string,
        unknown
      >;
      const sources = modelInput.sources as Array<Record<string, unknown>>;
      sources[0]!.text = "The review is planned for the following check.";
      input[0]!.content[0]!.text = JSON.stringify(modelInput);
    });
    expectBindingError(
      () =>
        assertConversationRuntimeRequestBinding({
          profile,
          requestKind: "case_maintenance",
          preview: changedPreview,
          boundary,
          binding,
        }),
      "invalid_binding",
    );

    const wrongProjectBoundary = boundaryWithIdentity(
      boundary,
      "projectKeyDigest",
      "d".repeat(64),
    );
    expectBindingError(
      () =>
        bindConversationRuntimeRequest({
          profile,
          requestKind: "case_maintenance",
          preview,
          boundary: wrongProjectBoundary,
        }),
      "invalid_boundary",
    );

    expect(request.text).toMatchObject({
      format: {
        type: "json_schema",
        name: sharedCaseBriefMaintenanceResponseFormatName,
        strict: true,
      },
    });
  });

  it("rejects maintenance request settings that differ from its profile", () => {
    const { boundary, profile, preview } = maintenanceFixture();
    const mutations = [
      (request: Record<string, unknown>) => {
        request.model = "gpt-other";
      },
      (request: Record<string, unknown>) => {
        (request.reasoning as Record<string, unknown>).effort = "high";
      },
      (request: Record<string, unknown>) => {
        request.service_tier = "priority";
      },
      (request: Record<string, unknown>) => {
        (request.text as Record<string, unknown>).verbosity = "high";
      },
      (request: Record<string, unknown>) => {
        request.max_output_tokens =
          profile.profile.modelProfile.maxOutputTokens - 1;
      },
    ];

    for (const mutate of mutations) {
      expectBindingError(
        () =>
          bindConversationRuntimeRequest({
            profile,
            requestKind: "case_maintenance",
            preview: previewWithRequest(preview, mutate),
            boundary,
          }),
        "invalid_request",
      );
    }
  });

  it("keeps maintenance format, request kind, and lane projection exclusive", () => {
    const maintenance = maintenanceFixture();
    const normal = fixture();
    const standardSummary = summaryPreview();

    for (const input of [
      {
        profile: normal.profile,
        requestKind: "case_maintenance" as const,
        preview: maintenance.preview,
        boundary: normal.boundary,
      },
      {
        profile: maintenance.profile,
        requestKind: "conversation" as const,
        preview: maintenance.preview,
        boundary: maintenance.boundary,
      },
      {
        profile: maintenance.profile,
        requestKind: "summary" as const,
        preview: maintenance.preview,
        boundary: maintenance.boundary,
      },
      {
        profile: maintenance.profile,
        requestKind: "case_maintenance" as const,
        preview: normal.preview,
        boundary: maintenance.boundary,
      },
      {
        profile: maintenance.profile,
        requestKind: "case_maintenance" as const,
        preview: standardSummary,
        boundary: maintenance.boundary,
      },
      {
        profile: maintenance.profile,
        requestKind: "summary" as const,
        preview: standardSummary,
        boundary: maintenance.boundary,
      },
    ]) {
      expectBindingError(
        () => bindConversationRuntimeRequest(input),
        "invalid_request",
      );
    }
  });

  it.each([
    [
      "model",
      (request: Record<string, unknown>) => {
        request.model = "gpt-other";
      },
    ],
    [
      "effort",
      (request: Record<string, unknown>) => {
        (request.reasoning as Record<string, unknown>).effort = "high";
      },
    ],
    [
      "service tier",
      (request: Record<string, unknown>) => {
        request.service_tier = "priority";
      },
    ],
    [
      "verbosity",
      (request: Record<string, unknown>) => {
        (request.text as Record<string, unknown>).verbosity = "high";
      },
    ],
  ])("rejects a conversation request with mismatched %s", (_name, mutate) => {
    const { boundary, preview, profile } = fixture();
    const changedPreview = previewWithRequest(preview, mutate);

    expectBindingError(
      () =>
        bindConversationRuntimeRequest({
          profile,
          requestKind: "conversation",
          preview: changedPreview,
          boundary,
        }),
      "invalid_request",
    );
  });

  it("requires conversation output to equal the profile ceiling and summary output to stay below it", () => {
    const { boundary, preview, profile } = fixture();
    const wrongConversationOutput = previewWithRequest(preview, (request) => {
      request.max_output_tokens =
        profile.profile.modelProfile.maxOutputTokens - 1;
    });
    expectBindingError(
      () =>
        bindConversationRuntimeRequest({
          profile,
          requestKind: "conversation",
          preview: wrongConversationOutput,
          boundary,
        }),
      "invalid_request",
    );

    const summary = summaryPreview();
    const excessiveSummaryOutput = previewWithRequest(summary, (request) => {
      request.max_output_tokens =
        profile.profile.modelProfile.maxOutputTokens + 1;
    });
    expectBindingError(
      () =>
        bindConversationRuntimeRequest({
          profile,
          requestKind: "summary",
          preview: excessiveSummaryOutput,
          boundary,
        }),
      "invalid_request",
    );
  });

  it.each([
    ["version", "hardened_openai_responses_raw_boundary.v0"],
    ["sdkVersion", "6.48.1"],
    ["credentialProfileKey", "other_profile"],
    ["projectKeyDigest", "d".repeat(64)],
  ] as const)("rejects a mismatched boundary %s", (key, value) => {
    const { boundary, preview, profile } = fixture();
    const changedBoundary = boundaryWithIdentity(boundary, key, value);

    expectBindingError(
      () =>
        bindConversationRuntimeRequest({
          profile,
          requestKind: "conversation",
          preview,
          boundary: changedBoundary,
        }),
      "invalid_boundary",
    );
  });

  it("rejects a binding when the body changes under the same request posture", () => {
    const { boundary, preview, profile } = fixture();
    const binding = bindConversationRuntimeRequest({
      profile,
      requestKind: "conversation",
      preview,
      boundary,
    });
    const changedPreview = previewWithRequest(preview, (request) => {
      request.instructions = `${String(request.instructions)} changed body`;
    });
    const changedBinding = bindConversationRuntimeRequest({
      profile,
      requestKind: "conversation",
      preview: changedPreview,
      boundary,
    });

    expect(changedBinding.requestDigest).not.toBe(binding.requestDigest);
    expect(changedBinding.projectionDigest).not.toBe(binding.projectionDigest);
    expectBindingError(
      () =>
        assertConversationRuntimeRequestBinding({
          profile,
          requestKind: "conversation",
          preview: changedPreview,
          boundary,
          binding,
        }),
      "invalid_binding",
    );
  });

  it("freezes captured profile and binding identities without retaining request content", () => {
    const { boundary, fetch, input, preview, profile, profileInput } =
      fixture();
    const frozenProfile = profile.profile;
    const binding = bindConversationRuntimeRequest({
      profile,
      requestKind: "conversation",
      preview,
      boundary,
    });
    profileInput.credentialProfileKey = "mutated_after_freeze";

    expect(Object.isFrozen(profile)).toBe(true);
    expect(Object.isFrozen(profile.profile)).toBe(true);
    expect(Object.isFrozen(profile.profile.modelProfile)).toBe(true);
    expect(Object.isFrozen(profile.profile.allowedReturnedModels)).toBe(true);
    expect(Object.isFrozen(binding)).toBe(true);
    expect(profile.profile).toEqual(frozenProfile);
    expect(JSON.stringify(binding)).not.toContain(input.policy.instructions);
    expect(JSON.stringify(binding)).not.toContain(preview.serializedRequest);
    expect(JSON.stringify(binding)).not.toContain(syntheticApiKey);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("uses canonical profile identity and serialized request bytes", () => {
    const { boundary, preview, profile, profileInput } = fixture();
    const reversedProfile = {
      costPolicyRef: { ...profileInput.costPolicyRef },
      allowedReturnedModels: [...profileInput.allowedReturnedModels],
      modelProfile: { ...profileInput.modelProfile },
      boundaryVersion: profileInput.boundaryVersion,
      sdkVersion: profileInput.sdkVersion,
      projectKeyDigest: profileInput.projectKeyDigest,
      credentialProfileKey: profileInput.credentialProfileKey,
      schemaVersion: profileInput.schemaVersion,
    };
    const sameProfile =
      freezeConversationRuntimeProviderProfile(reversedProfile);
    const serialized = JSON.stringify(
      JSON.parse(preview.serializedRequest) as unknown,
      null,
      1,
    );
    const reformattedPreview = { ...preview, serializedRequest: serialized };
    const originalBinding = bindConversationRuntimeRequest({
      profile,
      requestKind: "conversation",
      preview,
      boundary,
    });
    const reorderedBinding = bindConversationRuntimeRequest({
      profile: sameProfile,
      requestKind: "conversation",
      preview: reformattedPreview,
      boundary,
    });

    expect(sameProfile.digest).toBe(profile.digest);
    expect(reformattedPreview.serializedRequest).not.toBe(
      preview.serializedRequest,
    );
    expect(reorderedBinding.requestDigest).not.toBe(
      originalBinding.requestDigest,
    );
    expect(reorderedBinding.projectionDigest).toBe(
      originalBinding.projectionDigest,
    );
  });

  it("rejects malformed profiles and sanitizes malformed request errors", () => {
    const { boundary, preview, profileInput, profile } = fixture();
    expectBindingError(
      () =>
        freezeConversationRuntimeProviderProfile({
          ...profileInput,
          allowedReturnedModels: ["z-model", "a-model"],
        }),
      "invalid_profile",
    );
    expectBindingError(
      () =>
        freezeConversationRuntimeProviderProfile({
          ...profileInput,
          allowedReturnedModels: ["same-model", "same-model"],
        }),
      "invalid_profile",
    );
    expectBindingError(
      () =>
        freezeConversationRuntimeProviderProfile({
          ...profileInput,
          errorCanary,
        }),
      "invalid_profile",
    );
    expectBindingError(
      () =>
        bindConversationRuntimeRequest({
          profile: { ...profile, digest: "f".repeat(64) },
          requestKind: "conversation",
          preview,
          boundary,
        }),
      "invalid_profile",
    );

    const malformedPreview = previewWithRequest(preview, (request) => {
      request[errorCanary] = errorCanary;
    });
    const error = expectBindingError(
      () =>
        bindConversationRuntimeRequest({
          profile,
          requestKind: "conversation",
          preview: malformedPreview,
          boundary,
        }),
      "invalid_request",
    );
    expect(error.message).not.toContain(errorCanary);
  });

  it("sanitizes a throwing preview accessor while asserting a binding", () => {
    const { boundary, preview, profile } = fixture();
    const binding = bindConversationRuntimeRequest({
      profile,
      requestKind: "conversation",
      preview,
      boundary,
    });
    const hostileInput = Object.defineProperties(
      { profile, requestKind: "conversation", boundary, binding },
      {
        preview: {
          get() {
            throw new Error(errorCanary);
          },
        },
      },
    ) as Parameters<typeof assertConversationRuntimeRequestBinding>[0];
    const error = expectBindingError(
      () => assertConversationRuntimeRequestBinding(hostileInput),
      "invalid_request",
    );
    expect(error.message).not.toContain(errorCanary);
  });
});
