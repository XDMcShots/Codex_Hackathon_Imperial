import { describe, expect, it } from "vitest";

import { sha256Utf8 } from "@/server/ai/contracts/model-input-vnext-primitives";
import type { ModelTaskExecutionResult } from "@/server/ai/pipeline/execute-model-task";
import type { PrivateContextAuthorityReadModel } from "@/server/domain/private/private-context-authority";
import type { PrivateConversationModelInputAuthoritySnapshot } from "@/server/domain/private/private-conversation-model-input-authority-read-model";
import {
  finalizePrivateConversationShadowComparison,
  preparePrivateConversationShadowIntegration,
} from "@/server/domain/private/private-conversation-model-input-shadow-integration";
import { compilePrivateConversationDeliveryPolicy } from "@/server/domain/personal-context/personal-context-policy";

const operationId = "00000000-0000-4000-8000-000000000301";
const namespace = "ctx_fnd_001b2b_fictional";
const ownerUserId = "owner_1";
const threadId = "thread_1";
const messageId = "message_current";
const content = "Fictional current Private Conversation message.";
const contentHash = sha256Utf8(content);

function authority(
  overrides: Partial<PrivateContextAuthorityReadModel> = {},
): PrivateContextAuthorityReadModel {
  const currentSegment = {
    id: "segment_1",
    threadId,
    ownerUserId,
    segmentOrdinal: 1,
    provenance: "new_write" as const,
    fixtureNamespace: namespace,
    createdAt: "2026-08-01T00:00:00.000Z",
    contextSegmentDigest: sha256Utf8("fictional-segment"),
  };
  return {
    contractVersion: "private_context_authority.v2",
    thread: {
      id: threadId,
      ownerUserId,
      status: "active",
      version: 2,
      fixtureNamespace: namespace,
    },
    authority: {
      threadId,
      ownerUserId,
      currentContextSegmentId: currentSegment.id,
      continuityEpoch: 1,
      eligibilityEpoch: 1,
      lastTriggerOrdinal: 1,
      authorityVersion: 2,
      lifecycleVersion: 1,
      correctionVersion: 0,
      safetyVersion: 0,
      contextMode: "ordinary",
      contextModeVersion: 1,
      provenance: "new_write",
      fixtureNamespace: namespace,
      createdAt: "2026-08-01T00:00:00.000Z",
      updatedAt: "2026-08-01T00:00:01.000Z",
    },
    currentSegment,
    segments: [currentSegment],
    messages: [
      {
        id: messageId,
        threadId,
        ownerUserId,
        authorType: "human",
        status: "committed",
        version: 1,
        threadSequence: 1,
        modelRunId: null,
        contextSegmentId: currentSegment.id,
        continuityEpoch: 1,
        triggerOrdinal: 1,
        replyToTriggerOrdinal: null,
        futureModelUseState: "eligible",
        futureModelUseVersion: 1,
        contextAuthorityProvenance: "new_write",
        contextAuthorityRecordedAt: "2026-08-01T00:00:01.000Z",
        fixtureNamespace: namespace,
        effectiveFutureUse: { eligible: true, reason: "eligible" },
      },
    ],
    modelRunSourceBindings: [],
    ...overrides,
  };
}

function input(
  authorityModel = authority(),
  continuityDecision: PrivateConversationModelInputAuthoritySnapshot["continuityDecision"] = {
    state: "unresolved",
    reason: "decision_absent_compatible_writer",
  },
): Parameters<typeof preparePrivateConversationShadowIntegration>[0] {
  return {
    namespace,
    operationId,
    ownerUserId,
    threadId,
    currentMessageId: messageId,
    legacyAuthorityVersion: 2,
    selectedTranscript: [
      {
        messageId,
        messageVersion: 1,
        content,
        contentHash,
        order: 1,
        ordinal: 0,
        createdAt: new Date("2026-08-01T00:00:01.000Z"),
      },
    ],
    availableMessages: [
      { id: messageId, content, version: 1, threadSequence: 1 },
    ],
    confirmedMemory: [],
    personalContext: {
      deliveryPolicy: compilePrivateConversationDeliveryPolicy([]),
      dependencies: [],
    },
    authoritySnapshot: {
      operation: {
        id: operationId,
        ownerUserId,
        threadId,
        sourceMessageId: messageId,
        taskId: "AI-PRI-CONVERSE-001",
        taskVersion: "3.0.0",
        status: "withheld",
        failureKind: "pending_execution",
        fixtureNamespace: namespace,
      },
      contextAuthority: authorityModel,
      continuityDecision,
    },
  };
}

const validatedExecution: ModelTaskExecutionResult = {
  status: "validated",
  output: { schemaVersion: "1", reply: "Fictional reply." },
  returnedModel: "fake-model",
  latencyMs: 1,
  usage: null,
  routingSignal: null,
};

describe("[EMO-CTX-MODEL-INPUT-011] Private production shadow integration", () => {
  it("prepares the exact legacy request and one equivalent non-dispatchable shadow", () => {
    const plan = preparePrivateConversationShadowIntegration(input());

    expect(plan.kind).toBe("prepared");
    if (plan.kind !== "prepared") throw new Error("Expected preparation.");
    expect(plan.legacyRequest).toMatchObject({
      taskId: "AI-PRI-CONVERSE-001",
      operationId,
      principalScope: `owner:${ownerUserId}`,
      sourceManifest: [
        {
          sourceId: `private_message:${messageId}:v1`,
          sourceVersion: 1,
          authority: "owner_private",
        },
      ],
      content: [{ sourceId: `private_message:${messageId}:v1`, text: content }],
      deliveryPolicy: compilePrivateConversationDeliveryPolicy([]),
      currentState: {
        authorityVersion: 2,
        contextStatus: "active",
        charterMode: null,
      },
    });
    expect(plan.comparison).toMatchObject({
      comparisonClass: "equivalent",
      legacySelectedCount: 1,
      shadowSelectedCount: 1,
      shadowOmittedCount: 0,
    });
    expect(plan.modelInputResult.status).toBe("accepted_shadow_only");
  });

  it("[EMO-CTX-PRI-069] projects current-segment-only authority only into the non-dispatchable shadow", () => {
    const ordinary = preparePrivateConversationShadowIntegration(input());
    const baseAuthority = authority();
    const restricted = authority({
      authority: {
        ...baseAuthority.authority,
        contextMode: "current_segment_only",
        contextModeVersion: 2,
        authorityVersion: baseAuthority.authority.authorityVersion + 1,
        lifecycleVersion: baseAuthority.authority.lifecycleVersion + 1,
      },
    });
    const plan = preparePrivateConversationShadowIntegration(input(restricted));

    expect(ordinary.kind).toBe("prepared");
    expect(plan.kind).toBe("prepared");
    if (ordinary.kind !== "prepared" || plan.kind !== "prepared") {
      throw new Error("Expected preparations.");
    }
    expect(plan.preparation).toMatchObject({
      contextMode: "current_segment_only",
      contextModeVersion: 2,
    });
    expect(plan.legacyRequest).toEqual(ordinary.legacyRequest);
    expect(plan.modelInputResult.status).toBe("accepted_shadow_only");
    if (plan.modelInputResult.status !== "accepted_shadow_only") {
      throw new Error("Expected a shadow-only result.");
    }
    expect(plan.modelInputResult.candidate).toMatchObject({
      executionDisposition: "shadow_only",
      sourceDerivedContinuityCeiling: "current_segment_only",
      exactSources: {
        manifest: [
          expect.objectContaining({
            sourceId: `private_message:${messageId}:v1`,
            continuityPropagation: "current_segment_only",
          }),
        ],
      },
    });
  });

  it("keeps a verified exact-only Model Input v5 result inside the shadow plan", () => {
    const plan = preparePrivateConversationShadowIntegration(
      input(authority(), {
        state: "resolved_exact_only",
        policyVersion: "private_continuity_exact_only.v1",
      }),
    );

    expect(plan.kind).toBe("prepared");
    if (plan.kind !== "prepared") throw new Error("Expected preparation.");
    expect(plan.preparation.continuityEligibility).toEqual({
      status: "resolved",
      ceiling: "exact_only",
      policyVersion: "private_continuity_exact_only.v1",
    });
    expect(plan.modelInputResult.status).toBe("accepted");
    expect(plan.legacyRequest.content).toEqual([
      { sourceId: `private_message:${messageId}:v1`, text: content },
    ]);
    expect(plan.comparison).toMatchObject({
      comparisonClass: "equivalent",
      legacySelectedCount: 1,
      shadowSelectedCount: 1,
      shadowOmittedCount: 0,
    });
    expect(JSON.stringify(plan.comparison)).not.toContain(
      "private_continuity_exact_only.v1",
    );
  });

  it("collapses legacy and compatible-writer absence into the same content-safe v5 unavailability", () => {
    for (const reason of [
      "decision_absent_legacy_source",
      "decision_absent_compatible_writer",
    ] as const) {
      const plan = preparePrivateConversationShadowIntegration(
        input(authority(), { state: "unresolved", reason }),
      );
      expect(plan.kind).toBe("prepared");
      if (plan.kind !== "prepared") throw new Error("Expected preparation.");
      expect(plan.preparation.continuityEligibility).toEqual({
        status: "unresolved",
        ceiling: null,
        policyVersion: null,
        reason: "verified_continuity_eligibility_unavailable",
      });
      expect(plan.modelInputResult.status).toBe("accepted_shadow_only");
      expect(JSON.stringify(plan.preparation)).not.toContain(reason);
      expect(JSON.stringify(plan.modelInputResult.receipt)).not.toContain(
        reason,
      );
      expect(JSON.stringify(plan.comparison)).not.toContain(reason);
    }
  });

  it("classifies an explicit thread snapshot change as stale without exception matching", () => {
    const changed = authority({
      thread: { ...authority().thread, version: 3 },
    });

    expect(preparePrivateConversationShadowIntegration(input(changed))).toEqual(
      { kind: "stale_operation" },
    );
  });

  it("fails closed when the atomic snapshot belongs to another operation", () => {
    const mismatched = input();
    expect(
      preparePrivateConversationShadowIntegration({
        ...mismatched,
        authoritySnapshot: {
          ...mismatched.authoritySnapshot,
          operation: {
            ...mismatched.authoritySnapshot.operation,
            id: "00000000-0000-4000-8000-000000000399",
          },
        },
      }),
    ).toEqual({ kind: "stale_operation" });
  });

  it("isolates an invalid authority shape as a closed shadow internal error", () => {
    const invalid = authority({
      messages: [
        {
          ...authority().messages[0]!,
          futureModelUseVersion: 0,
        },
      ],
    });

    expect(preparePrivateConversationShadowIntegration(input(invalid))).toEqual(
      { kind: "shadow_internal_error" },
    );
  });

  it("finalizes runtime authority change as a content-safe stale event", () => {
    const plan = preparePrivateConversationShadowIntegration(input());
    const event = finalizePrivateConversationShadowComparison(plan, {
      namespace,
      operationId,
      legacySelectedCount: 1,
      execution: {
        status: "withheld",
        failureKind: "authority_changed",
        applicationErrorCode: "stale_version",
        retryable: false,
      },
    });

    expect(event).toMatchObject({
      comparisonClass: "not_compared_stale_operation",
      reasonClasses: ["stale_operation"],
      legacySelectedCount: 1,
      shadowSelectedCount: 0,
    });
    expect(JSON.stringify(event)).not.toContain(namespace);
    expect(JSON.stringify(event)).not.toContain(ownerUserId);
    expect(JSON.stringify(event)).not.toContain(threadId);
    expect(JSON.stringify(event)).not.toContain(messageId);
    expect(JSON.stringify(event)).not.toContain(content);
  });

  it("retains the prepared comparison for a non-stale legacy result", () => {
    const plan = preparePrivateConversationShadowIntegration(input());
    const event = finalizePrivateConversationShadowComparison(plan, {
      namespace,
      operationId,
      legacySelectedCount: 1,
      execution: validatedExecution,
    });

    expect(event).toMatchObject({
      comparisonClass: "equivalent",
      reasonClasses: [],
    });
  });
});
