import { randomUUID } from "node:crypto";

import { describe, expect, it } from "vitest";

import { parseLivingMemoryEnvironment } from "@/server/config/living-memory-environment";
import { parsePrivateLivingMemoryConsumerEnvironment } from "@/server/config/private-living-memory-consumer-environment";
import {
  assertLivingMemoryPolicy,
  assertRelationshipSupportPatternActivationPolicy,
  hashLivingMemoryContent,
  nextLivingMemoryState,
} from "@/server/domain/living-memory/living-memory-policy";
import {
  livingMemoryOwnerReviewBatchRequestSchema,
  savePrivateMessageToLivingMemoryRequestSchema,
} from "@/server/domain/living-memory/living-memory-request-schemas";
import type {
  LivingMemoryAtom,
  LivingMemoryDependency,
  LivingMemoryTarget,
} from "@/shared/contracts/living-memory";

const ownerUserId = randomUUID();
const target: LivingMemoryTarget = {
  scope: "owner_private",
  ownerUserId,
  subjectUserId: ownerUserId,
  relationshipId: null,
};
const ownerDirectOrigin = {
  kind: "owner_direct",
  privateModelRunId: null,
} as const;
const modelExtractedOrigin = {
  kind: "private_model_extracted",
  privateModelRunId: randomUUID(),
} as const;
const source: LivingMemoryDependency = {
  sourceKind: "private_message",
  sourceId: randomUUID(),
  sourceVersion: 1,
  sourceContentHash: hashLivingMemoryContent("source"),
  sourceOwnerUserId: ownerUserId,
  relationshipId: null,
  role: "primary_source",
};
const atom: LivingMemoryAtom = {
  statement: "I prefer a short pause before suggestions.",
  supportImplication: "Acknowledge first, then offer one bounded next step.",
  memoryClass: "support_preference",
  sensitivity: "low",
  assertionAuthority: "owner_self_statement",
  timeHorizon: "semantic",
  confidencePermille: 1000,
  sourceDiversity: 1,
  purposes: ["private_support", "personal_model_maintenance"],
  consumers: ["private_support_compiler", "personal_model_compiler"],
  providerExposure: "eligible",
  reviewAt: null,
  expiresAt: null,
};

describe("living-memory zero-provider policy", () => {
  it("[EMO-MEM-C3B1-004] is default-off and rejects ambiguous environment values", () => {
    expect(parseLivingMemoryEnvironment({}).enabled).toBe(false);
    expect(
      parseLivingMemoryEnvironment({
        EMORAPY_LIVING_MEMORY_V1_ENABLED: "true",
      }).enabled,
    ).toBe(true);
    expect(() =>
      parseLivingMemoryEnvironment({
        EMORAPY_LIVING_MEMORY_V1_ENABLED: "1",
      }),
    ).toThrow();
    expect(parsePrivateLivingMemoryConsumerEnvironment({}, false).mode).toBe(
      "legacy_only",
    );
    expect(
      parsePrivateLivingMemoryConsumerEnvironment(
        { EMORAPY_PRIVATE_LIVING_MEMORY_CONSUMER_MODE: "shadow" },
        true,
      ).mode,
    ).toBe("shadow");
    expect(
      parsePrivateLivingMemoryConsumerEnvironment(
        {
          EMORAPY_PRIVATE_LIVING_MEMORY_CONSUMER_MODE: "projection_candidate",
        },
        true,
      ).mode,
    ).toBe("projection_candidate");
    expect(() =>
      parsePrivateLivingMemoryConsumerEnvironment(
        { EMORAPY_PRIVATE_LIVING_MEMORY_CONSUMER_MODE: "shadow" },
        false,
      ),
    ).toThrow();
    expect(() =>
      parsePrivateLivingMemoryConsumerEnvironment(
        {
          EMORAPY_PRIVATE_LIVING_MEMORY_CONSUMER_MODE: "projection_candidate",
        },
        false,
      ),
    ).toThrow();
  });

  it("[EMO-MEM-C1-001] keeps direct-save classification owner-supplied and time-bounded", () => {
    const request = {
      expectedThreadId: randomUUID(),
      expectedMessageVersion: 1,
      expectedFutureModelUseVersion: 1,
      expectedEligibilityEpoch: 1,
      memoryClass: "support_preference",
      sensitivity: "moderate",
      timeHorizon: "semantic",
      reviewAt: null,
      expiresAt: null,
    } as const;
    expect(
      savePrivateMessageToLivingMemoryRequestSchema.safeParse(request).success,
    ).toBe(true);
    expect(
      savePrivateMessageToLivingMemoryRequestSchema.safeParse({
        ...request,
        memoryClass: "relationship_support_pattern",
      }).success,
    ).toBe(false);
    expect(
      savePrivateMessageToLivingMemoryRequestSchema.safeParse({
        ...request,
        timeHorizon: "episodic",
      }).success,
    ).toBe(false);
  });

  it("accepts one exact owner source and rejects duplicates or foreign owners", () => {
    expect(() =>
      assertLivingMemoryPolicy({
        target,
        state: "active",
        versionOrigin: ownerDirectOrigin,
        atom,
        dependencies: [source],
      }),
    ).not.toThrow();
    expect(() =>
      assertLivingMemoryPolicy({
        target,
        state: "active",
        versionOrigin: ownerDirectOrigin,
        atom,
        dependencies: [source, source],
      }),
    ).toThrow();
    expect(() =>
      assertLivingMemoryPolicy({
        target,
        state: "active",
        versionOrigin: ownerDirectOrigin,
        atom,
        dependencies: [{ ...source, sourceOwnerUserId: randomUUID() }],
      }),
    ).toThrow();
    expect(() =>
      assertLivingMemoryPolicy({
        target,
        state: "active",
        versionOrigin: ownerDirectOrigin,
        atom,
        dependencies: [
          {
            ...source,
            sourceKind: "legacy_shared_memory",
            sourceOwnerUserId: null,
            relationshipId: randomUUID(),
          },
        ],
      }),
    ).toThrow();
  });

  it("keeps inference provisional until diverse evidence and owner confirmation", () => {
    const second = {
      ...source,
      sourceId: randomUUID(),
      role: "corroborating_source" as const,
    };
    const inferred = {
      ...atom,
      assertionAuthority: "provisional_inference" as const,
      confidencePermille: 700,
      sourceDiversity: 2,
    };
    expect(() =>
      assertLivingMemoryPolicy({
        target,
        state: "provisional",
        versionOrigin: ownerDirectOrigin,
        atom: inferred,
        dependencies: [source, second],
      }),
    ).toThrow();
    expect(() =>
      assertLivingMemoryPolicy({
        target,
        state: "provisional",
        versionOrigin: modelExtractedOrigin,
        atom: inferred,
        dependencies: [source, second],
      }),
    ).not.toThrow();
    expect(() =>
      assertLivingMemoryPolicy({
        target,
        state: "active",
        versionOrigin: modelExtractedOrigin,
        atom: inferred,
        dependencies: [source, second],
      }),
    ).toThrow();
    expect(() =>
      assertLivingMemoryPolicy({
        target,
        state: "active",
        versionOrigin: modelExtractedOrigin,
        atom: inferred,
        dependencies: [
          source,
          second,
          {
            ...source,
            sourceKind: "owner_entry",
            sourceId: randomUUID(),
            role: "owner_confirmation",
          },
        ],
      }),
    ).not.toThrow();
  });

  it("enforces sensitive Shared-use and explicit lifecycle transitions", () => {
    expect(() =>
      assertLivingMemoryPolicy({
        target,
        state: "provisional",
        versionOrigin: ownerDirectOrigin,
        atom: {
          ...atom,
          sensitivity: "high",
          purposes: ["shared_support_adaptation"],
          consumers: ["participant_support_advisor"],
        },
        dependencies: [source],
      }),
    ).toThrow();
    expect(nextLivingMemoryState("provisional", "promote")).toBe("active");
    expect(nextLivingMemoryState("provisional", "reject")).toBe("rejected");
    expect(nextLivingMemoryState("active", "withdraw")).toBe("withdrawn");
    expect(() => nextLivingMemoryState("active", "reject")).toThrow();
    expect(() => nextLivingMemoryState("withdrawn", "promote")).toThrow();
  });

  it("bounds unique owner-review decisions and correction lifetime", () => {
    const itemId = randomUUID();
    const correction = {
      contractVersion: "living_memory_owner_review.v1",
      decisions: [
        {
          itemId,
          expectedVersion: 1,
          decision: "correct",
          statement: "I need a short pause before suggestions.",
          supportImplication: "Reflect first, then ask before suggesting.",
          memoryClass: "support_preference",
          timeHorizon: "semantic",
          reviewAt: null,
          expiresAt: null,
        },
      ],
    } as const;
    expect(
      livingMemoryOwnerReviewBatchRequestSchema.safeParse(correction).success,
    ).toBe(true);
    expect(
      livingMemoryOwnerReviewBatchRequestSchema.safeParse({
        ...correction,
        decisions: [correction.decisions[0], correction.decisions[0]],
      }).success,
    ).toBe(false);
    expect(
      livingMemoryOwnerReviewBatchRequestSchema.safeParse({
        ...correction,
        decisions: [
          {
            ...correction.decisions[0],
            timeHorizon: "episodic",
          },
        ],
      }).success,
    ).toBe(false);
  });

  it("preserves visible Relationship source authorship and rejects private source promotion", () => {
    const relationshipId = randomUUID();
    const relationshipTarget: LivingMemoryTarget = {
      scope: "relationship",
      ownerUserId: null,
      subjectUserId: null,
      relationshipId,
    };
    const relationshipAtom: LivingMemoryAtom = {
      ...atom,
      memoryClass: "relationship_support_pattern",
      assertionAuthority: "shared_visible_observation",
      purposes: ["relationship_model_maintenance"],
      consumers: ["relationship_model_compiler"],
    };
    const visibleSource: LivingMemoryDependency = {
      ...source,
      sourceKind: "room_message",
      sourceOwnerUserId: ownerUserId,
      relationshipId,
    };
    expect(() =>
      assertLivingMemoryPolicy({
        target: relationshipTarget,
        state: "provisional",
        versionOrigin: ownerDirectOrigin,
        atom: relationshipAtom,
        dependencies: [visibleSource],
      }),
    ).not.toThrow();
    expect(() =>
      assertLivingMemoryPolicy({
        target: relationshipTarget,
        state: "provisional",
        versionOrigin: ownerDirectOrigin,
        atom: relationshipAtom,
        dependencies: [
          {
            ...visibleSource,
            sourceKind: "private_message",
            relationshipId: null,
          },
        ],
      }),
    ).toThrow();
  });

  it("[EMO-MEM-ENVELOPE-SOURCE-012] requires a distinct Relationship advisor consumer before activation", () => {
    const relationshipId = randomUUID();
    const secondParticipantId = randomUUID();
    const relationshipTarget = {
      scope: "relationship" as const,
      ownerUserId: null,
      subjectUserId: null,
      relationshipId,
    };
    const visibleSource = {
      ...source,
      sourceKind: "room_message" as const,
      sourceOwnerUserId: ownerUserId,
      relationshipId,
    };
    const relationshipAtom = {
      ...atom,
      memoryClass: "relationship_support_pattern" as const,
      assertionAuthority: "shared_visible_observation" as const,
      purposes: [
        "relationship_model_maintenance",
        "shared_support_adaptation",
      ] as const,
      consumers: [
        "relationship_model_compiler",
        "shared_relationship_support_compiler",
      ] as const,
      reviewAt: "2026-11-10T12:00:00.000Z",
    };
    const activation = {
      target: relationshipTarget,
      atom: relationshipAtom,
      dependencies: [visibleSource],
      participantUserIds: [ownerUserId, secondParticipantId],
      acceptingUserIds: [ownerUserId, secondParticipantId],
      versionOrigin: ownerDirectOrigin,
    };

    expect(() =>
      assertRelationshipSupportPatternActivationPolicy(activation),
    ).toThrow();
    expect(() =>
      assertRelationshipSupportPatternActivationPolicy({
        ...activation,
        atom: {
          ...relationshipAtom,
          consumers: [
            ...relationshipAtom.consumers,
            "relationship_support_advisor",
          ],
        },
      }),
    ).not.toThrow();
  });
});
