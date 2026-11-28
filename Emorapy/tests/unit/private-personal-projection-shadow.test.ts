import { createHash, randomUUID } from "node:crypto";

import { describe, expect, it } from "vitest";

import {
  buildPrivatePersonalProjectionShadowEvent,
  createPrivatePersonalProjectionShadowObserver,
} from "@/server/domain/private/private-personal-projection-shadow";

function hash(value: string) {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function legacyMemory() {
  return {
    id: randomUUID(),
    version: 1,
    exactText: "A fictional owner-relative memory.",
    purpose: "future_private_support" as const,
    claimType: "need" as const,
    ordinal: 0,
    contentHash: hash("A fictional owner-relative memory."),
  };
}

describe("MEM-001C3B1 Private Personal projection shadow event", () => {
  it("reports living expansion without exposing content or source identity", () => {
    const legacy = legacyMemory();
    const projectionId = randomUUID();
    const livingId = randomUUID();
    const statement = "I need a short pause before suggestions.";
    const event = buildPrivatePersonalProjectionShadowEvent({
      namespace: "mem001c3b1_fictional",
      operationId: randomUUID(),
      legacyMemory: [legacy],
      stillCurrent: true,
      plan: {
        kind: "evaluated",
        result: {
          kind: "compiled",
          compilation: {
            policyVersion: "private_personal_projection_selection.v1",
            projectionId,
            projectionVersion: 1,
            projectionContentHash: hash("projection"),
            selectionDigest: hash("selection"),
            selectedCharacters: 100,
            eligibleEntryCount: 2,
            omittedByBudgetCount: 0,
            entries: [
              {
                sourceAuthority: "legacy_private_memory",
                sourceId: legacy.id,
                sourceVersion: legacy.version,
                sourceContentHash: hash("legacy-source"),
                memoryClass: "need",
                statement: legacy.exactText,
                supportImplication: "Preserve owner-relative uncertainty.",
                sensitivity: "moderate",
                assertionAuthority: "owner_attributed_perspective",
                ordinal: 0,
              },
              {
                sourceAuthority: "living_memory",
                sourceId: livingId,
                sourceVersion: 1,
                sourceContentHash: hash(statement),
                memoryClass: "support_preference",
                statement,
                supportImplication: "Reflect first, then offer one option.",
                sensitivity: "moderate",
                assertionAuthority: "owner_self_statement",
                ordinal: 1,
              },
            ],
          },
        },
      },
    });

    expect(event).toMatchObject({
      comparisonClass: "expanded",
      legacySelectedCount: 1,
      shadowSelectedCount: 2,
      shadowLivingCount: 1,
      shadowLegacyMemoryCount: 1,
      shadowOmittedCount: 0,
      reasonClasses: ["living_context_added"],
    });
    const serialized = JSON.stringify(event);
    expect(serialized).not.toContain(statement);
    expect(serialized).not.toContain(livingId);
    expect(serialized).not.toContain(legacy.id);
    expect(serialized).not.toContain(projectionId);
  });

  it("collapses exact duplicate observations and refuses changed payloads", () => {
    const delivered: unknown[] = [];
    const observer = createPrivatePersonalProjectionShadowObserver({
      maxRetainedIdentities: 2,
      sink: (event) => {
        delivered.push(event);
      },
    });
    const operationId = randomUUID();
    const base = buildPrivatePersonalProjectionShadowEvent({
      namespace: "mem001c3b1_fictional",
      operationId,
      legacyMemory: [],
      stillCurrent: true,
      plan: { kind: "not_compared_current_segment" },
    });
    const changed = buildPrivatePersonalProjectionShadowEvent({
      namespace: "mem001c3b1_fictional",
      operationId,
      legacyMemory: [],
      stillCurrent: false,
      plan: { kind: "not_compared_current_segment" },
    });

    expect(observer.observe(base).status).toBe("attempted");
    expect(observer.observe(base).status).toBe("duplicate_collapsed");
    expect(observer.observe(changed).status).toBe("integrity_conflict");
    expect(delivered).toHaveLength(1);
  });
});
