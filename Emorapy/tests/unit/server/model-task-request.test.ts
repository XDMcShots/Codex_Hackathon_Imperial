import { describe, expect, it } from "vitest";

import { modelTaskRequestSchema } from "@/server/ai/contracts/model-task-request";
import { modelTaskRequestFixture } from "../../fixtures/model-task-request";

describe("modelTaskRequestSchema", () => {
  it("accepts a strict server-compiled task request", () => {
    expect(
      modelTaskRequestSchema.safeParse(
        modelTaskRequestFixture("AI-PRI-REFLECT-001"),
      ).success,
    ).toBe(true);
  });

  it.each(["AI-PRI-CONVERSE-001", "AI-SHR-CONVERSE-001"] as const)(
    "accepts the strict %s conversational task request",
    (taskId) => {
      expect(
        modelTaskRequestSchema.safeParse(modelTaskRequestFixture(taskId))
          .success,
      ).toBe(true);
    },
  );

  it("rejects caller authority, model selection, and arbitrary source content", () => {
    const request = modelTaskRequestFixture("AI-PRI-REFLECT-001");

    expect(
      modelTaskRequestSchema.safeParse({
        ...request,
        ownerUserId: "caller-selected-owner",
        model: "caller-selected-model",
      }).success,
    ).toBe(false);
    expect(
      modelTaskRequestSchema.safeParse({
        ...request,
        content: [{ sourceId: "source:not-in-manifest", text: "Hidden" }],
      }).success,
    ).toBe(false);
  });

  it("rejects duplicate manifest IDs", () => {
    const request = modelTaskRequestFixture("AI-SHR-FRAME-001");

    expect(
      modelTaskRequestSchema.safeParse({
        ...request,
        sourceManifest: [request.sourceManifest[0], request.sourceManifest[0]],
      }).success,
    ).toBe(false);
  });

  it("requires an exact effect only for Context Capsule tasks", () => {
    const capsule = modelTaskRequestFixture("AI-PRI-CAPSULE-001");
    const reflection = modelTaskRequestFixture("AI-PRI-REFLECT-001");

    expect(
      modelTaskRequestSchema.safeParse({
        ...capsule,
        requestedEffect: undefined,
      }).success,
    ).toBe(false);
    expect(
      modelTaskRequestSchema.safeParse({
        ...reflection,
        requestedEffect: capsule.requestedEffect,
      }).success,
    ).toBe(false);
  });

  it("requires exact server-owned learning effect only for private learning tasks", () => {
    const learning = modelTaskRequestFixture("AI-PRI-LEARNING-001");
    const reflection = modelTaskRequestFixture("AI-PRI-REFLECT-001");

    expect(
      modelTaskRequestSchema.safeParse({
        ...learning,
        requestedLearningEffect: undefined,
      }).success,
    ).toBe(false);
    expect(
      modelTaskRequestSchema.safeParse({
        ...reflection,
        requestedLearningEffect: learning.requestedLearningEffect,
      }).success,
    ).toBe(false);
  });

  it("requires the exact living-memory extraction policy only for the memory task", () => {
    const memory = modelTaskRequestFixture("AI-PRI-MEMORY-001");
    const reflection = modelTaskRequestFixture("AI-PRI-REFLECT-001");

    expect(
      modelTaskRequestSchema.safeParse({
        ...memory,
        requestedLivingMemoryEffect: undefined,
      }).success,
    ).toBe(false);
    expect(
      modelTaskRequestSchema.safeParse({
        ...reflection,
        requestedLivingMemoryEffect: memory.requestedLivingMemoryEffect,
      }).success,
    ).toBe(false);
  });

  it("requires a strict delivery policy only for Private Conversation", () => {
    const conversation = modelTaskRequestFixture("AI-PRI-CONVERSE-001");
    const reflection = modelTaskRequestFixture("AI-PRI-REFLECT-001");

    expect(
      modelTaskRequestSchema.safeParse({
        ...conversation,
        deliveryPolicy: undefined,
      }).success,
    ).toBe(false);
    expect(
      modelTaskRequestSchema.safeParse({
        ...reflection,
        deliveryPolicy: conversation.deliveryPolicy,
      }).success,
    ).toBe(false);
    expect(
      modelTaskRequestSchema.safeParse({
        ...conversation,
        deliveryPolicy: {
          ...conversation.deliveryPolicy!,
          itemCount: 1,
        },
      }).success,
    ).toBe(false);
  });

  it("[EMO-MEM-C3B2-001] separates the p2 Personal support plane from legacy memory evidence", () => {
    const legacy = modelTaskRequestFixture("AI-PRI-CONVERSE-001");
    const personalSupportContext = {
      policyVersion: "private_personal_support_context.v1" as const,
      role: "non_evidence_owner_private_support" as const,
      disclosurePolicy: "do_not_reveal_quote_or_cite" as const,
      entries: [
        {
          memoryClass: "support_preference" as const,
          statement: "I prefer acknowledgment before options.",
          supportImplication: "Reflect first, then offer one bounded option.",
          sensitivity: "moderate" as const,
          assertionAuthority: "owner_self_statement" as const,
        },
      ],
    };
    const candidate = {
      ...legacy,
      promptVersion: "p2" as const,
      personalSupportContext,
    };

    expect(modelTaskRequestSchema.safeParse(candidate).success).toBe(true);
    expect(
      modelTaskRequestSchema.safeParse({
        ...candidate,
        promptVersion: "p1",
      }).success,
    ).toBe(false);
    expect(
      modelTaskRequestSchema.safeParse({
        ...legacy,
        promptVersion: "p2",
      }).success,
    ).toBe(false);
    expect(
      modelTaskRequestSchema.safeParse({
        ...candidate,
        sourceManifest: [
          ...candidate.sourceManifest,
          {
            sourceId: "private_memory:00000000-0000-4000-8000-000000000999:v1",
            sourceVersion: 1,
            authority: "owner_private_memory",
          },
        ],
        content: [
          ...candidate.content,
          {
            sourceId: "private_memory:00000000-0000-4000-8000-000000000999:v1",
            text: "Legacy memory must not share the candidate request.",
          },
        ],
      }).success,
    ).toBe(false);
  });

  it.each([
    "guide_selected",
    "legacy_guide_clarification",
    "legacy_guide_exchange",
  ] as const)(
    "accepts exact server-compiled %s intervention authority",
    (interventionVariant) => {
      expect(
        modelTaskRequestSchema.safeParse(
          modelTaskRequestFixture("AI-SHR-INTERVENE-001", {
            interventionVariant,
          }),
        ).success,
      ).toBe(true);
    },
  );

  it("rejects a Guide module offer that does not match its exact trigger", () => {
    const request = modelTaskRequestFixture("AI-SHR-INTERVENE-001", {
      interventionVariant: "guide_selected",
    });

    expect(
      modelTaskRequestSchema.safeParse({
        ...request,
        requestedIntervention: {
          ...request.requestedIntervention!,
          allowedModuleOffer: "perspective_exchange",
        },
      }).success,
    ).toBe(false);
  });

  it("requires direct-mention authority for Shared Conversation", () => {
    const direct = modelTaskRequestFixture("AI-SHR-CONVERSE-001");

    expect(
      modelTaskRequestSchema.safeParse({
        ...direct,
        requestedIntervention: undefined,
      }).success,
    ).toBe(false);
    expect(
      modelTaskRequestSchema.safeParse(
        modelTaskRequestFixture("AI-SHR-CONVERSE-001", {
          interventionVariant: "guide_selected",
        }),
      ).success,
    ).toBe(false);
  });

  it("does not allow prior facilitator context to become mention evidence", () => {
    const request = modelTaskRequestFixture("AI-SHR-CONVERSE-001");
    const aiContextId = `${request.principalScope}:facilitator:1`;

    expect(
      modelTaskRequestSchema.safeParse({
        ...request,
        sourceManifest: [
          ...request.sourceManifest,
          {
            sourceId: aiContextId,
            sourceVersion: 1,
            authority: "shared_ai_message_context",
          },
        ],
        content: [
          ...request.content,
          { sourceId: aiContextId, text: "What feels unresolved?" },
        ],
        requestedIntervention: {
          ...request.requestedIntervention!,
          evidenceSourceIds: [aiContextId],
        },
      }).success,
    ).toBe(false);
  });

  it("[EMO-MEM-D3A-001] keeps Shared evidence and Relationship support in distinct p2 planes", () => {
    const legacy = modelTaskRequestFixture("AI-SHR-CONVERSE-001");
    const sharedEvidenceId =
      "shared_memory:00000000-0000-4000-8000-000000000801:v1";
    const candidate = {
      ...legacy,
      promptVersion: "p2" as const,
      sourceManifest: [
        {
          sourceId: sharedEvidenceId,
          sourceVersion: 1,
          authority: "shared_fact" as const,
        },
        ...legacy.sourceManifest,
      ],
      content: [
        {
          sourceId: sharedEvidenceId,
          text: "We agreed to signal plan changes.",
        },
        ...legacy.content,
      ],
      relationshipSupportContext: {
        policyVersion: "shared_relationship_support_context.v1" as const,
        role: "non_evidence_relationship_support" as const,
        disclosurePolicy: "do_not_quote_cite_or_treat_as_evidence" as const,
        entries: [
          {
            statement: "Short pauses help the conversation remain workable.",
            supportImplication: "Offer one neutral pause before options.",
            sensitivity: "low" as const,
            assertionAuthority: "bilateral_shared_agreement" as const,
          },
        ],
      },
      requestedIntervention: {
        ...legacy.requestedIntervention!,
        evidenceSourceIds: [
          sharedEvidenceId,
          ...legacy.requestedIntervention!.evidenceSourceIds,
        ],
      },
    };

    expect(modelTaskRequestSchema.safeParse(candidate).success).toBe(true);
    expect(
      modelTaskRequestSchema.safeParse({ ...candidate, promptVersion: "p1" })
        .success,
    ).toBe(false);
    expect(
      modelTaskRequestSchema.safeParse({
        ...legacy,
        promptVersion: "p2",
      }).success,
    ).toBe(false);
    expect(
      modelTaskRequestSchema.safeParse({
        ...candidate,
        relationshipSupportContext: {
          ...candidate.relationshipSupportContext,
          entries: Array.from({ length: 8 }, (_, index) => ({
            statement: `Pattern ${index}`,
            supportImplication: "Use one neutral question.",
            sensitivity: "low" as const,
            assertionAuthority: "bilateral_shared_agreement" as const,
          })),
        },
        sourceManifest: Array.from({ length: 25 }, (_, index) => ({
          sourceId: `shared:source:${index}`,
          sourceVersion: 1,
          authority: "shared_fact" as const,
        })),
        content: Array.from({ length: 25 }, (_, index) => ({
          sourceId: `shared:source:${index}`,
          text: `Source ${index}`,
        })),
        requestedIntervention: {
          ...candidate.requestedIntervention,
          evidenceSourceIds: Array.from(
            { length: 24 },
            (_, index) => `shared:source:${index}`,
          ),
        },
      }).success,
    ).toBe(false);
  });
});
