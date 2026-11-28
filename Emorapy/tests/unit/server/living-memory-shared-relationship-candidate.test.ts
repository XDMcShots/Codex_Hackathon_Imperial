import { describe, expect, it } from "vitest";

import { modelTaskRequestFixture } from "../../fixtures/model-task-request";
import {
  projectSharedRelationshipDirectMentionCandidate,
  sharedRelationshipEvidenceCharacterLimit,
} from "@/server/domain/living-memory/living-memory-shared-relationship-candidate";
import type { SharedRelationshipContextShadowCompilation } from "@/server/domain/living-memory/living-memory-shared-context-shadow-compiler";

function compilation(
  overrides: Partial<SharedRelationshipContextShadowCompilation> = {},
): SharedRelationshipContextShadowCompilation {
  const sharedEvidence = [
    {
      itemId: "00000000-0000-4000-8000-000000000801",
      itemVersion: 2,
      sourceUserId: "00000000-0000-4000-8000-000000000101",
      exactText: "We agreed to signal plan changes.",
      claimType: "agreement" as const,
      target: "durable_shared_agreement" as const,
      authority: "shared_agreement" as const,
    },
  ];
  const relationshipSupport = [
    {
      ordinal: 0,
      itemId: "00000000-0000-4000-8000-000000000901",
      itemVersion: 3,
      itemContentHash: "a".repeat(64),
      statement: "Short pauses help the conversation remain workable.",
      supportImplication: "Offer one neutral pause before options.",
      sensitivity: "low" as const,
      assertionAuthority: "bilateral_shared_agreement" as const,
    },
  ];
  return {
    policyVersion: "shared_relationship_context_shadow.v1",
    relationshipId: "00000000-0000-4000-8000-000000000201",
    caseId: "00000000-0000-4000-8000-000000000301",
    roomId: "00000000-0000-4000-8000-000000000401",
    projectionId: "00000000-0000-4000-8000-000000000501",
    projectionVersion: 1,
    projectionContentHash: "b".repeat(64),
    selectionDigest: "c".repeat(64),
    evidenceIndexedCount: 1,
    evidenceOmittedCount: 0,
    supportEligibleCount: 1,
    supportOmittedCount: 0,
    supportCharacters: 93,
    sharedEvidence,
    relationshipSupport,
    selectedDependencies: [],
    ...overrides,
  };
}

describe("Shared Relationship direct-Mention candidate", () => {
  it("[EMO-MEM-D3A-003] projects exact evidence and non-evidence support without identifiers in the support plane", () => {
    const legacy = modelTaskRequestFixture("AI-SHR-CONVERSE-001");
    const candidate = projectSharedRelationshipDirectMentionCandidate(
      legacy,
      compilation(),
    );

    expect(candidate.promptVersion).toBe("p2");
    expect(candidate.sourceManifest[0]).toMatchObject({
      authority: "shared_agreement",
      sourceVersion: 2,
    });
    expect(candidate.relationshipSupportContext?.entries).toEqual([
      {
        statement: "Short pauses help the conversation remain workable.",
        supportImplication: "Offer one neutral pause before options.",
        sensitivity: "low",
        assertionAuthority: "bilateral_shared_agreement",
      },
    ]);
    expect(JSON.stringify(candidate.relationshipSupportContext)).not.toMatch(
      /itemId|itemVersion|projection|sourceId/i,
    );
    expect(candidate.requestedIntervention?.evidenceSourceIds.at(-1)).toBe(
      legacy.requestedIntervention?.evidenceSourceIds.at(-1),
    );
    expect(legacy.promptVersion).toBe("p1");
  });

  it("[EMO-MEM-D3A-004] rejects empty and over-budget Relationship context without truncation", () => {
    const legacy = modelTaskRequestFixture("AI-SHR-CONVERSE-001");
    expect(() =>
      projectSharedRelationshipDirectMentionCandidate(
        legacy,
        compilation({ sharedEvidence: [], relationshipSupport: [] }),
      ),
    ).toThrow("requires selected Relationship context");
    expect(() =>
      projectSharedRelationshipDirectMentionCandidate(
        legacy,
        compilation({
          sharedEvidence: [
            {
              ...compilation().sharedEvidence[0]!,
              exactText: "x".repeat(
                sharedRelationshipEvidenceCharacterLimit + 1,
              ),
            },
          ],
        }),
      ),
    ).toThrow("character budget");
  });
});
