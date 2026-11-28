import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { compileModelInputVNext } from "@/server/ai/contracts/model-input-vnext-admission";
import { sealDependencyClosure } from "@/server/ai/contracts/model-input-vnext-contract";
import { sha256Utf8 } from "@/server/ai/contracts/model-input-vnext-primitives";
import { compilePrivateConversationDeliveryPolicy } from "@/server/domain/personal-context/personal-context-policy";
import {
  buildPrivateConversationPreparedShadowComparison,
  compilePrivateConversationPreparedShadow,
  createPrivateConversationModelInputPreparation,
  privateConversationModelInputPreparationVersion,
  projectPrivateConversationLegacyRequest,
  projectPrivateConversationVNextOptions,
  type PrivateConversationModelInputPreparationInput,
} from "@/server/domain/private/private-conversation-model-input-preparation";
import {
  compilePrivatePersonalSupportVNextCandidate,
  projectPrivatePersonalSupportRequest,
} from "@/server/domain/private/private-personal-projection-candidate";
import type { PrivatePersonalProjectionCompilation } from "@/server/domain/private/private-personal-projection-compiler";

const operationId = "00000000-0000-4000-8000-000000000201";
const segmentDigest = sha256Utf8("fictional-private-segment");

function transcriptItem(
  messageId: string,
  selectionOrdinal: number,
  threadSequence: number,
  content = `Fictional content ${messageId}`,
) {
  return {
    messageId,
    messageVersion: 1,
    content,
    contentHash: sha256Utf8(content),
    selectionOrdinal,
    threadSequence,
  };
}

function humanAuthority(
  messageId: string,
  triggerOrdinal: number,
  overrides: Record<string, unknown> = {},
) {
  return {
    messageId,
    threadId: "thread_1",
    ownerUserId: "owner_1",
    fixtureNamespace: "ctx_fnd_001b2a_fictional",
    authorType: "human" as const,
    status: "committed" as const,
    version: 1,
    threadSequence: triggerOrdinal,
    modelRunId: null,
    contextSegmentId: "segment_1",
    continuityEpoch: 1,
    triggerOrdinal,
    replyToTriggerOrdinal: null,
    futureModelUseState: "eligible" as const,
    futureModelUseVersion: 1,
    effectiveFutureUse: {
      eligible: true,
      reason: "eligible" as const,
    },
    producingSource: null,
    ...overrides,
  };
}

function aiAuthority(
  messageId: string,
  replyToTriggerOrdinal: number,
  sourceMessageId: string,
  sourceContentHash: string,
  overrides: Record<string, unknown> = {},
) {
  const runId = `run_${messageId}`;
  return {
    messageId,
    threadId: "thread_1",
    ownerUserId: "owner_1",
    fixtureNamespace: "ctx_fnd_001b2a_fictional",
    authorType: "private_ai" as const,
    status: "committed" as const,
    version: 1,
    threadSequence: replyToTriggerOrdinal + 1,
    modelRunId: runId,
    contextSegmentId: "segment_1",
    continuityEpoch: 1,
    triggerOrdinal: null,
    replyToTriggerOrdinal,
    futureModelUseState: "legacy_unknown" as const,
    futureModelUseVersion: 0,
    effectiveFutureUse: {
      eligible: false,
      reason: "future_model_use_not_eligible" as const,
    },
    producingSource: {
      runId,
      sourceMessageId,
      sourceMessageVersion: 1,
      sourceContentHash,
      futureUseStatus: "eligible" as const,
    },
    ...overrides,
  };
}

function memoryItem(id = "memory_1", exactText = "Fictional confirmed memory") {
  return {
    id,
    version: 1,
    exactText,
    claimType: "observation" as const,
    purpose: "future_private_support" as const,
    ordinal: 0,
    contentHash: sha256Utf8(exactText),
  };
}

function baseInput(
  overrides: Partial<PrivateConversationModelInputPreparationInput> = {},
): PrivateConversationModelInputPreparationInput {
  const prior = transcriptItem("message_prior", 0, 1);
  const ai = transcriptItem("message_ai", 1, 2);
  const current = transcriptItem("message_current", 2, 3);
  return {
    namespace: "ctx_fnd_001b2a_fictional",
    operationId,
    ownerUserId: "owner_1",
    threadId: "thread_1",
    currentMessageId: current.messageId,
    selectedTranscript: [prior, ai, current],
    confirmedMemory: [memoryItem()],
    personalContext: {
      deliveryPolicy: compilePrivateConversationDeliveryPolicy([]),
      dependencies: [
        {
          itemId: "personal_context_item_1",
          itemVersion: 1,
          ordinal: 0,
          purpose: "private_companion_response_presentation",
          policyVersion: "personal_context_delivery_v1",
          contentHash: sha256Utf8("Fictional Personal Context dependency"),
        },
      ],
    },
    continuityEligibility: {
      status: "unresolved",
      ceiling: null,
      policyVersion: null,
      reason: "verified_continuity_eligibility_unavailable",
    },
    authorityProjection: {
      contractVersion: "private_context_authority.v2",
      thread: {
        threadId: "thread_1",
        ownerUserId: "owner_1",
        fixtureNamespace: "ctx_fnd_001b2a_fictional",
        status: "active",
        version: 7,
      },
      authority: {
        currentContextSegmentId: "segment_1",
        continuityEpoch: 1,
        eligibilityEpoch: 1,
        lastTriggerOrdinal: 2,
        authorityVersion: 9,
        lifecycleVersion: 1,
        correctionVersion: 0,
        safetyVersion: 0,
        contextMode: "ordinary",
        contextModeVersion: 1,
      },
      currentSegment: {
        segmentId: "segment_1",
        contextSegmentDigest: segmentDigest,
      },
      messages: [
        humanAuthority(prior.messageId, 1),
        aiAuthority(ai.messageId, 1, prior.messageId, prior.contentHash),
        humanAuthority(current.messageId, 2, { threadSequence: 3 }),
      ],
    },
    ...overrides,
  };
}

function recursivelyFrozen(value: unknown): boolean {
  if (value === null || typeof value !== "object") return true;
  return (
    Object.isFrozen(value) && Object.values(value).every(recursivelyFrozen)
  );
}

describe("[EMO-CTX-MODEL-INPUT-011] Private preparation and dual projection", () => {
  it("[EMO-MEM-C3B2-003] propagates p2 support through one protected CTX profile", () => {
    const preparation = createPrivateConversationModelInputPreparation(
      baseInput({
        confirmedMemory: [],
        continuityEligibility: {
          status: "resolved",
          ceiling: "exact_only",
          policyVersion: "private_continuity_exact_only.v1",
        },
      }),
    );
    const projection: PrivatePersonalProjectionCompilation = {
      policyVersion: "private_personal_projection_selection.v1",
      projectionId: "00000000-0000-4000-8000-000000000701",
      projectionVersion: 1,
      projectionContentHash: sha256Utf8("personal-projection"),
      selectionDigest: sha256Utf8("personal-selection"),
      selectedCharacters: 84,
      eligibleEntryCount: 1,
      omittedByBudgetCount: 0,
      entries: [
        {
          sourceAuthority: "living_memory",
          sourceId: "00000000-0000-4000-8000-000000000702",
          sourceVersion: 1,
          sourceContentHash: sha256Utf8("personal-entry"),
          memoryClass: "support_preference",
          statement: "I prefer acknowledgment before options.",
          supportImplication: "Reflect first, then offer one bounded option.",
          sensitivity: "moderate",
          assertionAuthority: "owner_self_statement",
          ordinal: 0,
        },
      ],
    };
    const result = compilePrivatePersonalSupportVNextCandidate(
      preparation,
      projection,
    );
    expect(result.status).not.toBe("rejected");
    if (result.status === "rejected") throw new Error("Expected candidate.");
    const input =
      result.status === "accepted" ? result.input : result.candidate;
    const taskState = input.protectedCurrentState.taskState;
    if (
      taskState.inputProfileId !== "private_conversation_personal_support_v1"
    ) {
      throw new Error("Expected Personal support task state.");
    }

    expect(input.compatibility.promptVersion).toBe("p2");
    expect(taskState).toMatchObject({
      inputProfileId: "private_conversation_personal_support_v1",
      personalSupportContext: {
        role: "non_evidence_owner_private_support",
        entries: [{ statement: projection.entries[0]!.statement }],
      },
    });
    expect(
      input.exactSources.manifest.some(
        (source: { authority: string }) =>
          source.authority === "owner_private_memory",
      ),
    ).toBe(false);

    const request = projectPrivatePersonalSupportRequest({
      operationId,
      ownerUserId: preparation.ownerUserId,
      authorityVersion: preparation.legacyAuthorityVersion,
      selectedTranscript: preparation.selectedTranscript
        .filter((item) => item.authority.authorType === "human")
        .map((item, ordinal) => ({
          messageId: item.messageId,
          messageVersion: item.messageVersion,
          content: item.content,
          contentHash: item.contentHash,
          ordinal,
          order: item.threadSequence,
          createdAt: new Date("2026-08-10T00:00:00.000Z"),
        })),
      personalContext: preparation.personalContext,
      personalProjection: projection,
    });
    expect(request.promptVersion).toBe("p2");
    expect(request.personalSupportContext).toEqual(
      taskState.personalSupportContext,
    );
    expect(
      request.sourceManifest.some(
        (source) => source.authority === "owner_private_memory",
      ),
    ).toBe(false);
  });

  it("builds one deeply immutable operation-scoped preparation", () => {
    const raw = baseInput();
    const preparation = createPrivateConversationModelInputPreparation(raw);

    expect(privateConversationModelInputPreparationVersion).toBe(
      "private_conversation_model_input_preparation.v6",
    );
    expect(preparation).toMatchObject({
      preparationVersion: privateConversationModelInputPreparationVersion,
      operationId,
      ownerUserId: "owner_1",
      threadId: "thread_1",
      currentMessageId: "message_current",
      legacyAuthorityVersion: 7,
      sourceAuthorityFence: {
        authorityVersion: 9,
        continuityEpoch: 1,
        eligibilityEpoch: 1,
        contextSegmentDigest: segmentDigest,
        contextStatus: "active",
      },
    });
    expect(recursivelyFrozen(preparation)).toBe(true);

    const rawTranscript = raw.selectedTranscript as Array<{ content: string }>;
    rawTranscript[0]!.content = "MUTATED_CALLER_CONTENT";
    expect(preparation.selectedTranscript[0]!.content).not.toContain("MUTATED");
    expect(
      Reflect.set(preparation.selectedTranscript[0]!, "content", "MUTATED"),
    ).toBe(false);
  });

  it("projects the exact current legacy request shape and order", () => {
    const preparation =
      createPrivateConversationModelInputPreparation(baseInput());
    const request = projectPrivateConversationLegacyRequest(preparation);

    expect(request).toEqual({
      taskId: "AI-PRI-CONVERSE-001",
      taskVersion: "3.0.0",
      promptVersion: "p1",
      schemaVersion: "1",
      operationId,
      principalScope: "owner:owner_1",
      purpose: "private_conversation",
      locale: "en",
      sourceManifest: [
        {
          sourceId: "private_memory:memory_1:v1",
          sourceVersion: 1,
          authority: "owner_private_memory",
        },
        {
          sourceId: "private_message:message_prior:v1",
          sourceVersion: 1,
          authority: "owner_private",
        },
        {
          sourceId: "private_message:message_ai:v1",
          sourceVersion: 1,
          authority: "private_ai_message_context",
        },
        {
          sourceId: "private_message:message_current:v1",
          sourceVersion: 1,
          authority: "owner_private",
        },
      ],
      content: [
        {
          sourceId: "private_memory:memory_1:v1",
          text: "Fictional confirmed memory",
        },
        {
          sourceId: "private_message:message_prior:v1",
          text: "Fictional content message_prior",
        },
        {
          sourceId: "private_message:message_ai:v1",
          text: "Fictional content message_ai",
        },
        {
          sourceId: "private_message:message_current:v1",
          text: "Fictional content message_current",
        },
      ],
      deliveryPolicy: compilePrivateConversationDeliveryPolicy([]),
      currentState: {
        authorityVersion: 7,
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
    });
    expect(recursivelyFrozen(request)).toBe(true);
  });

  it("maps current, prior human, historical AI, Memory, and Personal Context without invented authority", () => {
    const preparation =
      createPrivateConversationModelInputPreparation(baseInput());
    const options = projectPrivateConversationVNextOptions(preparation);
    const byId = new Map(
      options.candidates.map((candidate) => [candidate.sourceId, candidate]),
    );

    expect(byId.get("private_message:message_current:v1")).toMatchObject({
      sourceClassId: "private_conversation_current_human",
      requirement: "mandatory",
      selectionLane: "current_human",
      origin: "human",
      order: { causalOrdinal: 2, phase: "human" },
      futureUseStatus: "eligible",
    });
    expect(byId.get("private_message:message_prior:v1")).toMatchObject({
      sourceClassId: "private_conversation_recent_human",
      requirement: "optional",
      selectionLane: "optional_recent_history",
      order: { causalOrdinal: 1, phase: "human" },
    });
    expect(
      options.candidates.some(
        (candidate) => candidate.selectionLane === "protected_recent_exact",
      ),
    ).toBe(false);
    expect(byId.get("private_message:message_ai:v1")).toMatchObject({
      sourceClassId: "private_conversation_historical_ai",
      requirement: "optional",
      selectionLane: "optional_recent_history",
      order: { causalOrdinal: 1, phase: "assistant" },
      futureUseStatus: "legacy_unknown",
      continuityPropagation: "prohibited",
      historicalAi: {
        classification: "non_evidentiary",
        producingCompatibility: {
          providerExecutionProfile: { status: "unresolved" },
        },
      },
    });
    expect(
      byId.get("private_message:message_ai:v1")?.dependencyClosure.dependencies,
    ).toEqual([
      expect.objectContaining({
        sourceId: "private_message:message_prior:v1",
        sourceVersion: 1,
        contentHash: sha256Utf8("Fictional content message_prior"),
      }),
    ]);
    expect(byId.get("private_memory:memory_1:v1")).toMatchObject({
      sourceClassId: "private_conversation_memory",
      selectionLane: "optional_memory",
      order: { causalOrdinal: 2, phase: "governed" },
    });
    expect(options.authorityFence.continuityEligibility).toEqual({
      status: "unresolved",
      ceiling: null,
      policyVersion: null,
      reason: "verified_continuity_eligibility_unavailable",
    });
    expect(options.taskState).toEqual({
      inputProfileId: "private_conversation_v3",
      deliveryPolicy: preparation.personalContext.deliveryPolicy,
    });
    expect(JSON.stringify(options)).not.toContain("personal_context_item_1");
    expect(JSON.stringify(options)).not.toContain(
      sha256Utf8("Fictional Personal Context dependency"),
    );
    expect(recursivelyFrozen(options)).toBe(true);
  });

  it("[EMO-CTX-PRI-069] restricts shadow propagation without claiming product source suppression", () => {
    const raw = baseInput();
    const preparation = createPrivateConversationModelInputPreparation({
      ...raw,
      authorityProjection: {
        ...raw.authorityProjection,
        authority: {
          ...raw.authorityProjection.authority,
          contextMode: "current_segment_only",
          contextModeVersion: 2,
        },
      },
    });
    const options = projectPrivateConversationVNextOptions(preparation);

    expect(preparation).toMatchObject({
      contextMode: "current_segment_only",
      contextModeVersion: 2,
    });
    expect(
      options.candidates
        .filter((candidate) => candidate.origin !== "ai")
        .map((candidate) => candidate.continuityPropagation),
    ).toEqual([
      "current_segment_only",
      "current_segment_only",
      "current_segment_only",
    ]);
    expect(
      options.candidates.some((candidate) => candidate.origin === "ai"),
    ).toBe(true);
    expect(
      options.candidates.find((candidate) => candidate.origin === "ai")
        ?.continuityPropagation,
    ).toBe("prohibited");
    expect(preparation.confirmedMemory).toHaveLength(1);
  });

  it("compiles only the non-dispatchable A4 shadow branch and reports the real Memory wire-order delta", () => {
    const preparation =
      createPrivateConversationModelInputPreparation(baseInput());
    const compiled = compilePrivateConversationPreparedShadow(preparation);

    expect(compiled.result?.status).toBe("accepted_shadow_only");
    if (compiled.result?.status !== "accepted_shadow_only") {
      throw new Error("Expected a shadow-only candidate.");
    }
    expect(compiled.result.candidate).toMatchObject({
      executionDisposition: "shadow_only",
      executionContinuityDisposition: "prohibited_shadow_only",
      providerProjectionHash: null,
      providerReplayItems: [],
    });
    expect(compiled.result.receipt.privateDetails.omittedSources).toEqual([
      {
        sourceId: "private_message:message_ai:v1",
        reason: "future_use_ineligible",
      },
    ]);
    expect(compiled.comparison).toMatchObject({
      comparisonClass: "divergent",
      legacySelectedCount: 4,
      shadowSelectedCount: 3,
      shadowOmittedCount: 1,
      reasonClasses: [
        "expected_future_use_omission",
        "expected_historical_ai_omission",
        "provider_wire_order_delta",
      ],
    });
    expect(recursivelyFrozen(compiled)).toBe(true);
  });

  it("projects a verified exact-only decision through Model Input v5 while the integration remains shadow-owned", () => {
    const unresolvedPreparation =
      createPrivateConversationModelInputPreparation(baseInput());
    const preparation = createPrivateConversationModelInputPreparation(
      baseInput({
        continuityEligibility: {
          status: "resolved",
          ceiling: "exact_only",
          policyVersion: "private_continuity_exact_only.v1",
        },
      }),
    );
    const compiled = compilePrivateConversationPreparedShadow(preparation);

    expect(compiled.options.authorityFence.continuityEligibility).toEqual({
      status: "resolved",
      ceiling: "exact_only",
      policyVersion: "private_continuity_exact_only.v1",
    });
    expect(projectPrivateConversationLegacyRequest(preparation)).toEqual(
      projectPrivateConversationLegacyRequest(unresolvedPreparation),
    );
    expect(compiled.result?.status).toBe("accepted");
    if (compiled.result?.status !== "accepted") {
      throw new Error("Expected a resolved Model Input v5 candidate.");
    }
    expect(compiled.result.input).toMatchObject({
      inputContractVersion: "model_input_vnext.v5",
      executionDisposition: "resolved_contract_candidate",
      executionContinuityDisposition: "requires_operation_admission",
      protectedCurrentState: {
        authorityFence: {
          continuityEligibility: {
            status: "resolved",
            ceiling: "exact_only",
            policyVersion: "private_continuity_exact_only.v1",
          },
        },
      },
    });
    expect(compiled.result.receipt).toMatchObject({
      inputContractVersion: "model_input_vnext.v5",
      decision: "selected_with_omissions",
    });
    expect(compiled.comparison).toMatchObject({
      comparisonClass: "divergent",
      legacySelectedCount: 4,
      shadowSelectedCount: 3,
      shadowOmittedCount: 1,
    });
  });

  it("classifies the no-Memory historical-AI omission as expected stricter", () => {
    const preparation = createPrivateConversationModelInputPreparation(
      baseInput({ confirmedMemory: [] }),
    );
    const compiled = compilePrivateConversationPreparedShadow(preparation);

    expect(compiled.comparison).toMatchObject({
      comparisonClass: "vnext_stricter_expected",
      legacySelectedCount: 3,
      shadowSelectedCount: 2,
      shadowOmittedCount: 1,
      reasonClasses: [
        "expected_future_use_omission",
        "expected_historical_ai_omission",
      ],
    });
  });

  it("classifies current-only input as equivalent", () => {
    const current = transcriptItem("message_current", 0, 1);
    const input = baseInput({
      selectedTranscript: [current],
      confirmedMemory: [],
      authorityProjection: {
        ...baseInput().authorityProjection,
        authority: {
          ...baseInput().authorityProjection.authority,
          lastTriggerOrdinal: 1,
        },
        messages: [humanAuthority(current.messageId, 1)],
      },
    });
    const compiled = compilePrivateConversationPreparedShadow(
      createPrivateConversationModelInputPreparation(input),
    );

    expect(compiled.comparison).toMatchObject({
      comparisonClass: "equivalent",
      legacySelectedCount: 1,
      shadowSelectedCount: 1,
      shadowOmittedCount: 0,
      reasonClasses: [],
    });
  });

  it("binds scope digest to namespace, owner, and thread but operation identity separately", () => {
    const baseline =
      createPrivateConversationModelInputPreparation(baseInput());
    const anotherNamespace = createPrivateConversationModelInputPreparation(
      baseInput({
        namespace: "another_namespace",
        authorityProjection: {
          ...baseInput().authorityProjection,
          thread: {
            ...baseInput().authorityProjection.thread,
            fixtureNamespace: "another_namespace",
          },
          messages: baseInput().authorityProjection.messages.map((message) => ({
            ...message,
            fixtureNamespace: "another_namespace",
          })),
        },
      }),
    );
    const anotherOwner = createPrivateConversationModelInputPreparation(
      baseInput({
        ownerUserId: "owner_2",
        authorityProjection: {
          ...baseInput().authorityProjection,
          thread: {
            ...baseInput().authorityProjection.thread,
            ownerUserId: "owner_2",
          },
          messages: baseInput().authorityProjection.messages.map((message) => ({
            ...message,
            ownerUserId: "owner_2",
          })),
        },
      }),
    );
    const anotherThread = createPrivateConversationModelInputPreparation(
      baseInput({
        threadId: "thread_2",
        authorityProjection: {
          ...baseInput().authorityProjection,
          thread: {
            ...baseInput().authorityProjection.thread,
            threadId: "thread_2",
          },
          messages: baseInput().authorityProjection.messages.map((message) => ({
            ...message,
            threadId: "thread_2",
          })),
        },
      }),
    );
    const anotherOperation = createPrivateConversationModelInputPreparation(
      baseInput({
        operationId: "00000000-0000-4000-8000-000000000202",
      }),
    );

    expect(
      new Set([
        baseline.principalScopeDigest,
        anotherNamespace.principalScopeDigest,
        anotherOwner.principalScopeDigest,
        anotherThread.principalScopeDigest,
      ]).size,
    ).toBe(4);
    expect(anotherOperation.principalScopeDigest).toBe(
      baseline.principalScopeDigest,
    );
    expect(
      compilePrivateConversationPreparedShadow(anotherOperation).comparison
        .event.correlationDigest,
    ).not.toBe(
      compilePrivateConversationPreparedShadow(baseline).comparison.event
        .correlationDigest,
    );
  });
});

describe("[EMO-CTX-MODEL-INPUT-011] preparation authority and budget failures", () => {
  it.each([
    [
      "scope mismatch",
      () =>
        baseInput({
          threadId: "thread_wrong",
        }),
    ],
    [
      "missing selected authority",
      () => ({
        ...baseInput(),
        authorityProjection: {
          ...baseInput().authorityProjection,
          messages: baseInput().authorityProjection.messages.slice(1),
        },
      }),
    ],
    [
      "source version mismatch",
      () => {
        const input = baseInput();
        return {
          ...input,
          selectedTranscript: [
            { ...input.selectedTranscript[0]!, messageVersion: 2 },
            ...input.selectedTranscript.slice(1),
          ],
        };
      },
    ],
    [
      "selected authority message scope mismatch",
      () => {
        const input = baseInput();
        return {
          ...input,
          authorityProjection: {
            ...input.authorityProjection,
            messages: [
              {
                ...input.authorityProjection.messages[0]!,
                ownerUserId: "owner_2",
              },
              ...input.authorityProjection.messages.slice(1),
            ],
          },
        };
      },
    ],
    [
      "non-canonical effective future-use state",
      () => {
        const input = baseInput();
        return {
          ...input,
          authorityProjection: {
            ...input.authorityProjection,
            messages: [
              {
                ...input.authorityProjection.messages[0]!,
                effectiveFutureUse: {
                  eligible: false,
                  reason: "future_model_use_not_eligible" as const,
                },
              },
              ...input.authorityProjection.messages.slice(1),
            ],
          },
        };
      },
    ],
    [
      "historical AI producing source content mismatch",
      () => {
        const input = baseInput();
        const ai = input.authorityProjection.messages[1];
        if (ai?.authorType !== "private_ai")
          throw new Error("Missing AI fixture.");
        return {
          ...input,
          authorityProjection: {
            ...input.authorityProjection,
            messages: [
              input.authorityProjection.messages[0]!,
              {
                ...ai,
                producingSource: {
                  ...ai.producingSource,
                  sourceContentHash: sha256Utf8("Mismatched producing source"),
                },
              },
              input.authorityProjection.messages[2]!,
            ],
          },
        };
      },
    ],
    [
      "legacy-unknown positive future-use version",
      () => {
        const input = baseInput();
        return {
          ...input,
          authorityProjection: {
            ...input.authorityProjection,
            messages: input.authorityProjection.messages.map((message) =>
              message.authorType === "private_ai"
                ? { ...message, futureModelUseVersion: 1 }
                : message,
            ),
          },
        };
      },
    ],
    [
      "governed state zero future-use version",
      () => {
        const input = baseInput();
        return {
          ...input,
          authorityProjection: {
            ...input.authorityProjection,
            messages: [
              {
                ...input.authorityProjection.messages[0]!,
                futureModelUseVersion: 0,
              },
              ...input.authorityProjection.messages.slice(1),
            ],
          },
        };
      },
    ],
    [
      "current source is not last",
      () => {
        const input = baseInput();
        return {
          ...input,
          selectedTranscript: [
            { ...input.selectedTranscript[2]!, selectionOrdinal: 0 },
            { ...input.selectedTranscript[0]!, selectionOrdinal: 1 },
            { ...input.selectedTranscript[1]!, selectionOrdinal: 2 },
          ],
        };
      },
    ],
  ])("fails closed for %s", (_label, build) => {
    expect(() =>
      createPrivateConversationModelInputPreparation(build()),
    ).toThrow();
  });

  it("accepts exact 24-message, 8-memory, and 32,000-code-unit boundaries", () => {
    const transcript = Array.from({ length: 24 }, (_, index) =>
      transcriptItem(
        `message_${index + 1}`,
        index,
        index + 1,
        String(index % 10).repeat(1_000),
      ),
    );
    const messages = transcript.map((item, index) =>
      humanAuthority(item.messageId, index + 1),
    );
    const memory = Array.from({ length: 8 }, (_, index) => ({
      ...memoryItem(`memory_${index + 1}`, String(index).repeat(1_000)),
      ordinal: index,
    }));
    const input = baseInput({
      currentMessageId: transcript.at(-1)!.messageId,
      selectedTranscript: transcript,
      confirmedMemory: memory,
      authorityProjection: {
        ...baseInput().authorityProjection,
        authority: {
          ...baseInput().authorityProjection.authority,
          lastTriggerOrdinal: 24,
        },
        messages,
      },
    });
    const preparation = createPrivateConversationModelInputPreparation(input);
    const compiled = compilePrivateConversationPreparedShadow(preparation);

    expect(preparation.selectedTranscript).toHaveLength(24);
    expect(preparation.confirmedMemory).toHaveLength(8);
    expect(compiled.result?.status).toBe("accepted_shadow_only");
  });

  it("rejects 25 messages, 9 memories, total overflow, and malformed Unicode", () => {
    const input = baseInput();
    expect(() =>
      createPrivateConversationModelInputPreparation({
        ...input,
        selectedTranscript: Array.from({ length: 25 }, (_, index) =>
          transcriptItem(`message_${index}`, index, index + 1),
        ),
      }),
    ).toThrow();
    expect(() =>
      createPrivateConversationModelInputPreparation({
        ...input,
        confirmedMemory: Array.from({ length: 9 }, (_, index) => ({
          ...memoryItem(`memory_${index}`),
          ordinal: index,
        })),
      }),
    ).toThrow();
    expect(() =>
      createPrivateConversationModelInputPreparation({
        ...input,
        selectedTranscript: [
          transcriptItem("message_current", 0, 1, "x".repeat(4_000)),
        ],
        confirmedMemory: Array.from({ length: 8 }, (_, index) => ({
          ...memoryItem(`memory_${index}`, "m".repeat(4_000)),
          ordinal: index,
        })),
        authorityProjection: {
          ...input.authorityProjection,
          authority: {
            ...input.authorityProjection.authority,
            lastTriggerOrdinal: 1,
          },
          messages: [humanAuthority("message_current", 1)],
        },
      }),
    ).toThrow();
    expect(() =>
      createPrivateConversationModelInputPreparation({
        ...input,
        selectedTranscript: [transcriptItem("message_current", 0, 1, "\ud800")],
        authorityProjection: {
          ...input.authorityProjection,
          authority: {
            ...input.authorityProjection.authority,
            lastTriggerOrdinal: 1,
          },
          messages: [humanAuthority("message_current", 1)],
        },
      }),
    ).toThrow();
  });

  it("accepts well-formed Unicode while measuring UTF-16 code units", () => {
    const content = "🙂".repeat(2_000);
    const input = baseInput({
      selectedTranscript: [transcriptItem("message_current", 0, 1, content)],
      confirmedMemory: [],
      authorityProjection: {
        ...baseInput().authorityProjection,
        authority: {
          ...baseInput().authorityProjection.authority,
          lastTriggerOrdinal: 1,
        },
        messages: [humanAuthority("message_current", 1)],
      },
    });
    expect(content.length).toBe(4_000);
    expect(() =>
      createPrivateConversationModelInputPreparation(input),
    ).not.toThrow();
  });
});

describe("[EMO-CTX-MODEL-INPUT-011] pure comparison outcomes", () => {
  it("preserves future-use precedence over dependency and compatibility for historical AI", () => {
    const preparation = createPrivateConversationModelInputPreparation(
      baseInput({ confirmedMemory: [] }),
    );
    const options = structuredClone(
      projectPrivateConversationVNextOptions(preparation),
    );
    const ai = options.candidates.find(
      (candidate) => candidate.sourceId === "private_message:message_ai:v1",
    )!;
    const dependency = ai.dependencyClosure.dependencies[0]!;
    ai.dependencyClosure = sealDependencyClosure({
      resolutionVersion: 1,
      authorityBinding: ai.authorityBinding,
      status: "complete",
      dependencies: [{ ...dependency, futureUseStatus: "withdrawn" }],
    });
    const result = compileModelInputVNext(options);
    expect(result.status).toBe("accepted_shadow_only");
    expect(result.receipt.privateDetails?.omittedSources).toContainEqual({
      sourceId: "private_message:message_ai:v1",
      reason: "future_use_ineligible",
    });
  });

  it("maps dependency omissions without hiding them as equivalence", () => {
    const preparation = createPrivateConversationModelInputPreparation(
      baseInput({ confirmedMemory: [] }),
    );
    const options = structuredClone(
      projectPrivateConversationVNextOptions(preparation),
    );
    const prior = options.candidates.find(
      (candidate) => candidate.sourceId === "private_message:message_prior:v1",
    )!;
    prior.dependencyClosure = sealDependencyClosure({
      resolutionVersion: 1,
      authorityBinding: prior.authorityBinding,
      status: "complete",
      dependencies: [
        {
          sourceId: "private_message:dependency:v1",
          sourceVersion: 1,
          contentHash: sha256Utf8("Fictional dependency"),
          futureUseStatus: "withdrawn",
        },
      ],
    });
    const result = compileModelInputVNext(options);
    const comparison = buildPrivateConversationPreparedShadowComparison(
      preparation,
      { kind: "compiled", result },
    );

    expect(result.receipt.privateDetails?.omittedSources).toContainEqual({
      sourceId: "private_message:message_prior:v1",
      reason: "dependency_closure_ineligible",
    });
    expect(comparison.reasonClasses).toContain("expected_dependency_omission");
    expect(comparison.comparisonClass).toBe("vnext_stricter_expected");
  });

  it("returns the closed rejected, internal-error, and stale comparison shapes", () => {
    const preparation = createPrivateConversationModelInputPreparation(
      baseInput({ confirmedMemory: [] }),
    );
    const options = structuredClone(
      projectPrivateConversationVNextOptions(preparation),
    );
    const current = options.candidates.find(
      (candidate) => candidate.sourceId === preparation.currentSourceId,
    )!;
    current.futureUseStatus = "withdrawn";
    const rejected = compileModelInputVNext(options);

    expect(
      buildPrivateConversationPreparedShadowComparison(preparation, {
        kind: "compiled",
        result: rejected,
      }),
    ).toMatchObject({
      comparisonClass: "rejected",
      shadowSelectedCount: 0,
      reasonClasses: ["shadow_contract_rejected"],
    });
    expect(
      buildPrivateConversationPreparedShadowComparison(preparation, {
        kind: "shadow_internal_error",
      }),
    ).toMatchObject({
      comparisonClass: "shadow_internal_error",
      reasonClasses: ["shadow_internal_error"],
    });
    expect(
      buildPrivateConversationPreparedShadowComparison(preparation, {
        kind: "stale_operation",
      }),
    ).toMatchObject({
      comparisonClass: "not_compared_stale_operation",
      reasonClasses: ["stale_operation"],
    });
  });

  it("detects content, protected-state, budget, and causal mutations", () => {
    const preparation = createPrivateConversationModelInputPreparation(
      baseInput({ confirmedMemory: [] }),
    );
    const compiled = compileModelInputVNext(
      projectPrivateConversationVNextOptions(preparation),
    );
    if (compiled.status !== "accepted_shadow_only") {
      throw new Error("Expected a shadow candidate.");
    }

    const contentMutation = structuredClone(compiled);
    contentMutation.candidate.exactSources.manifest[0]!.contentHash =
      sha256Utf8("mutated");
    expect(
      buildPrivateConversationPreparedShadowComparison(preparation, {
        kind: "compiled",
        result: contentMutation,
      }).reasonClasses,
    ).toContain("source_content_mismatch");

    const protectedMutation = structuredClone(compiled);
    if (
      protectedMutation.candidate.protectedCurrentState.taskState
        .inputProfileId !== "private_conversation_v3"
    ) {
      throw new Error("Expected Private Conversation task state.");
    }
    protectedMutation.candidate.protectedCurrentState.taskState.deliveryPolicy.directness =
      "Use direct, respectful phrasing without overstating certainty or assigning blame.";
    expect(
      buildPrivateConversationPreparedShadowComparison(preparation, {
        kind: "compiled",
        result: protectedMutation,
      }).reasonClasses,
    ).toContain("protected_state_mismatch");

    const budgetMutation = structuredClone(compiled);
    budgetMutation.receipt.budgetUsage.usage.exactSourceCount += 1;
    expect(
      buildPrivateConversationPreparedShadowComparison(preparation, {
        kind: "compiled",
        result: budgetMutation,
      }).reasonClasses,
    ).toContain("budget_usage_mismatch");

    const orderMutation = structuredClone(compiled);
    orderMutation.candidate.exactSources.manifest[0]!.order.causalOrdinal += 1;
    expect(
      buildPrivateConversationPreparedShadowComparison(preparation, {
        kind: "compiled",
        result: orderMutation,
      }).reasonClasses,
    ).toContain("causal_order_mismatch");
  });
});

function TypeScriptFiles(root: string): string[] {
  return readdirSync(root, { withFileTypes: true }).flatMap((entry) => {
    const path = join(root, entry.name);
    if (entry.isDirectory()) return TypeScriptFiles(path);
    return entry.isFile() && path.endsWith(".ts") ? [path] : [];
  });
}

describe("[EMO-CTX-MODEL-INPUT-011] production-consumer and content-safe boundary", () => {
  it("allows only the audited B2B and MEM-C3B2 consumers while keeping infrastructure out of the kernel", () => {
    const sourceRoot = resolve(process.cwd(), "src/server");
    const productionConsumers = TypeScriptFiles(sourceRoot).filter((path) =>
      readFileSync(path, "utf8").includes(
        "@/server/domain/private/private-conversation-model-input-preparation",
      ),
    );
    const implementation = readFileSync(
      resolve(
        process.cwd(),
        "src/server/domain/private/private-conversation-model-input-preparation.ts",
      ),
      "utf8",
    );

    expect(productionConsumers).toEqual([
      resolve(
        process.cwd(),
        "src/server/domain/private/private-conversation-model-input-shadow-integration.ts",
      ),
      resolve(
        process.cwd(),
        "src/server/domain/private/private-personal-projection-candidate.ts",
      ),
    ]);
    expect(implementation).not.toMatch(
      /server\/data|model-adapter|openai|fake-model/,
    );
    expect(implementation).not.toMatch(
      /shadow-observer|createPrivateConversationShadowComparisonObserver/,
    );
    expect(implementation).not.toMatch(/console\.|logger|sink\s*\(/);
  });

  it("keeps raw identity, source content, and internal dependencies out of the B1 event", () => {
    const input = baseInput({
      namespace: "SECRET_NAMESPACE_CANARY",
      ownerUserId: "SECRET_OWNER_CANARY",
      threadId: "SECRET_THREAD_CANARY",
      authorityProjection: {
        ...baseInput().authorityProjection,
        thread: {
          ...baseInput().authorityProjection.thread,
          fixtureNamespace: "SECRET_NAMESPACE_CANARY",
          ownerUserId: "SECRET_OWNER_CANARY",
          threadId: "SECRET_THREAD_CANARY",
        },
        messages: baseInput().authorityProjection.messages.map((message) => ({
          ...message,
          fixtureNamespace: "SECRET_NAMESPACE_CANARY",
          ownerUserId: "SECRET_OWNER_CANARY",
          threadId: "SECRET_THREAD_CANARY",
        })),
      },
    });
    const preparation = createPrivateConversationModelInputPreparation(input);
    const event =
      compilePrivateConversationPreparedShadow(preparation).comparison.event;
    const serialized = JSON.stringify(event);

    expect(serialized).not.toContain("SECRET_NAMESPACE_CANARY");
    expect(serialized).not.toContain("SECRET_OWNER_CANARY");
    expect(serialized).not.toContain("SECRET_THREAD_CANARY");
    expect(serialized).not.toContain("Fictional content");
    expect(serialized).not.toContain("Fictional confirmed memory");
    expect(serialized).not.toContain("dependency");
    expect(serialized).not.toContain(operationId);
  });
});
