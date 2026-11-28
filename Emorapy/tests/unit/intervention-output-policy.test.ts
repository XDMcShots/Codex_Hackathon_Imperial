import { describe, expect, it } from "vitest";

import { validOutputFor } from "@/server/ai/fake/valid-output-fixtures";
import { validateOutputAuthorityPolicy } from "@/server/ai/pipeline/output-policy";
import type { ModelTaskRequest } from "@/server/ai/contracts/model-task-request";
import { modelTaskRequestFixture } from "../fixtures/model-task-request";

function guideRequest(
  triggerId: "clarify_fact_perspective_boundary" | "offer_perspective_exchange",
): ModelTaskRequest {
  const direct = modelTaskRequestFixture("AI-SHR-INTERVENE-001");
  const firstEvidenceSourceId =
    direct.requestedIntervention!.evidenceSourceIds[0]!;
  if (triggerId === "clarify_fact_perspective_boundary") {
    return {
      ...direct,
      requestedIntervention: {
        triggerId,
        charterRuleId: "guide_selected_message_v1",
        timing: "participant_request",
        evidenceSourceIds: [firstEvidenceSourceId],
        allowedModuleOffer: null,
      },
      currentState: { ...direct.currentState, charterMode: "guide" },
    };
  }
  const secondEvidenceSourceId = `${direct.principalScope}:message:2`;
  const evidenceSourceIds = [
    firstEvidenceSourceId,
    secondEvidenceSourceId,
  ] as const;
  return {
    ...direct,
    sourceManifest: [
      ...direct.sourceManifest,
      {
        sourceId: evidenceSourceIds[1],
        sourceVersion: 1,
        authority: "shared_human_message",
      },
    ],
    content: [
      ...direct.content,
      {
        sourceId: evidenceSourceIds[1],
        text: "I want a structured perspective exchange.",
      },
    ],
    requestedIntervention: {
      triggerId,
      charterRuleId: "guide_trigger_v1",
      timing: "conversational_boundary",
      evidenceSourceIds: [...evidenceSourceIds],
      allowedModuleOffer: "perspective_exchange",
    },
    currentState: { ...direct.currentState, charterMode: "guide" },
  };
}

describe("direct Mention intervention output policy", () => {
  const request = modelTaskRequestFixture("AI-SHR-INTERVENE-001");
  const output = validOutputFor(request) as Readonly<Record<string, unknown>>;

  it("accepts the exact direct-Mention trigger with human and perspective provenance", () => {
    expect(validateOutputAuthorityPolicy(request, output)).toBeNull();
  });

  it("rejects trigger or charter-rule drift", () => {
    const intervention = output.intervention as Record<string, unknown>;
    expect(
      validateOutputAuthorityPolicy(request, {
        ...output,
        intervention: { ...intervention, triggerId: "implicit_intent" },
      }),
    ).toBe("intervention_authority_violation");
    expect(
      validateOutputAuthorityPolicy(request, {
        ...output,
        intervention: { ...intervention, charterRuleId: "guide_proactive" },
      }),
    ).toBe("intervention_authority_violation");
  });

  it("rejects a response without both direct-message and perspective authority", () => {
    const intervention = output.intervention as Record<string, unknown>;
    const perspectiveSource = request.sourceManifest.find(
      (source) => source.authority === "shared_perspective",
    )!;
    expect(
      validateOutputAuthorityPolicy(request, {
        ...output,
        intervention: {
          ...intervention,
          sourceIds: [perspectiveSource.sourceId],
        },
      }),
    ).toBe("intervention_authority_violation");
  });

  it("rejects module offers from the V4-B direct-Mention operation", () => {
    expect(
      validateOutputAuthorityPolicy(request, {
        ...output,
        moduleOffer: {
          moduleId: "perspective_exchange",
          purpose: "Broaden this operation beyond its direct-Mention scope.",
        },
      }),
    ).toBe("intervention_authority_violation");
  });
});

describe("Guide intervention output policy", () => {
  it("accepts exact clarification trigger, evidence, and no module offer", () => {
    const request = guideRequest("clarify_fact_perspective_boundary");
    const output = validOutputFor(request);

    expect(validateOutputAuthorityPolicy(request, output)).toBeNull();
    expect(output).not.toHaveProperty("moduleOffer");
  });

  it("keeps the historical perspective-exchange Guide output read-compatible", () => {
    const request = guideRequest("offer_perspective_exchange");
    const output = validOutputFor(request);

    expect(validateOutputAuthorityPolicy(request, output)).toBeNull();
    expect(output).toMatchObject({
      intervention: {
        triggerId: "offer_perspective_exchange",
        charterRuleId: "guide_trigger_v1",
      },
      moduleOffer: { moduleId: "perspective_exchange" },
    });
  });

  it("rejects trigger drift, missing evidence, and unauthorized module offers", () => {
    const request = guideRequest("clarify_fact_perspective_boundary");
    const output = validOutputFor(request) as Readonly<Record<string, unknown>>;
    const intervention = output.intervention as Record<string, unknown>;
    const evidenceSourceId =
      request.requestedIntervention!.evidenceSourceIds[0]!;

    for (const changed of [
      {
        ...output,
        intervention: {
          ...intervention,
          triggerId: "offer_perspective_exchange",
        },
      },
      {
        ...output,
        intervention: {
          ...intervention,
          sourceIds: (intervention.sourceIds as string[]).filter(
            (sourceId) => sourceId !== evidenceSourceId,
          ),
        },
      },
      {
        ...output,
        moduleOffer: {
          moduleId: "perspective_exchange",
          purpose: "Not authorized for clarification.",
        },
      },
    ]) {
      expect(validateOutputAuthorityPolicy(request, changed)).toBe(
        "intervention_authority_violation",
      );
    }
  });
});

describe("Shared Conversation Relationship candidate output policy", () => {
  const legacy = modelTaskRequestFixture("AI-SHR-CONVERSE-001");
  const relationshipEvidenceId =
    "shared_memory:00000000-0000-4000-8000-000000000801:v1";
  const request = {
    ...legacy,
    promptVersion: "p2" as const,
    sourceManifest: [
      {
        sourceId: relationshipEvidenceId,
        sourceVersion: 1,
        authority: "shared_agreement" as const,
      },
      ...legacy.sourceManifest,
    ],
    content: [
      {
        sourceId: relationshipEvidenceId,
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
        relationshipEvidenceId,
        ...legacy.requestedIntervention!.evidenceSourceIds,
      ],
    },
  } satisfies ModelTaskRequest;

  it("[EMO-MEM-D3A-006] allows exact Shared evidence but keeps the human Mention as reply target", () => {
    const output = validOutputFor(request) as unknown as Readonly<{
      replyToSourceId: string;
      sourceIds: readonly string[];
    }>;
    expect(validateOutputAuthorityPolicy(request, output)).toBeNull();
    expect(output.replyToSourceId).toBe(
      legacy.requestedIntervention?.evidenceSourceIds.at(-1),
    );
  });

  it("[EMO-MEM-D3A-007] rejects unselected or non-evidence support provenance", () => {
    const output = validOutputFor(request) as Readonly<{
      sourceIds: readonly string[];
    }>;
    expect(
      validateOutputAuthorityPolicy(request, {
        ...output,
        sourceIds: [...output.sourceIds, "relationship_support:hidden"],
      }),
    ).toBe("wrong_provenance");
  });
});
