import { describe, expect, it } from "vitest";

import {
  parseSharedConversationRuntimeCaseMaintenanceConfiguration,
  parseSharedConversationRuntimeEnvironment,
} from "@/server/config/shared-conversation-runtime-environment";

const firstScope = {
  roomId: "10000000-0000-4000-8000-000000000001",
  caseId: "20000000-0000-4000-8000-000000000001",
};
const secondScope = {
  roomId: "10000000-0000-4000-8000-000000000002",
  caseId: "20000000-0000-4000-8000-000000000002",
};
const thirdScope = {
  roomId: "10000000-0000-4000-8000-000000000003",
  caseId: "20000000-0000-4000-8000-000000000003",
};
const fourthScope = {
  roomId: "10000000-0000-4000-8000-000000000004",
  caseId: "20000000-0000-4000-8000-000000000004",
};
const fifthScope = {
  roomId: "10000000-0000-4000-8000-000000000005",
  caseId: "20000000-0000-4000-8000-000000000005",
};

function sharedPolicy(overrides: Readonly<Record<string, unknown>> = {}) {
  return {
    schemaVersion: "ecr_shared_deployment/1",
    revision: "shared-policy-test",
    expectedSharedModel: "gpt-5.6-sol",
    allowedReturnedModels: ["gpt-5.6-sol"],
    reply: {
      maxOutputTokens: 64,
      capacity: {
        window: 2_048,
        maxInputTokens: 1_024,
        compactionTriggerTokens: 512,
        safetyMargin: 128,
      },
    },
    summary: {
      maxOutputTokens: 64,
      capacity: {
        window: 2_048,
        maxInputTokens: 1_024,
        compactionTriggerTokens: 512,
        safetyMargin: 128,
      },
    },
    retention: { reserveTokens: 128, keepRecentTokens: 256 },
    maxCompactionPasses: 1,
    maxProviderAttempts: 3,
    leaseDurationMs: 10_000,
    sourceContentReadBatchSize: 4,
    tools: {
      limits: {
        scanPageSources: 4,
        maxSearchResults: 2,
        excerptCodePoints: 200,
        readPageCodePoints: 400,
        maxQueryCodePoints: 80,
        maxCursorBytes: 512,
      },
      maxToolCalls: 1,
    },
    costExposure: {
      revision: "shared-cost-test",
      inputNanoUsdCeilingPerToken: 1,
      outputNanoUsdCeilingPerToken: 2,
    },
    historySearchGuidance: "literal_lookup_v1",
    ...overrides,
  };
}

function environment(
  nativeScopes: readonly unknown[] | { mode: "namespace" },
  policy: unknown,
  projectionScopes?: readonly unknown[],
  relationshipSupportScopes?: readonly unknown[],
  relationshipSupportProjection?: string,
) {
  return {
    SHARED_CONVERSATION_RUNTIME_MODE: "ecr_v1",
    SHARED_CONVERSATION_RUNTIME_ROOMS_JSON: JSON.stringify(nativeScopes),
    SHARED_CONVERSATION_RUNTIME_POLICY_JSON: JSON.stringify(policy),
    ...(projectionScopes === undefined
      ? {}
      : {
          SHARED_CONVERSATION_RUNTIME_CASE_BRIEF_ROOMS_JSON:
            JSON.stringify(projectionScopes),
        }),
    ...(relationshipSupportScopes === undefined
      ? {}
      : {
          SHARED_CONVERSATION_RUNTIME_RELATIONSHIP_SUPPORT_ROOMS_JSON:
            JSON.stringify(relationshipSupportScopes),
        }),
    ...(relationshipSupportProjection === undefined
      ? {}
      : {
          SHARED_CONVERSATION_RUNTIME_RELATIONSHIP_SUPPORT_PROJECTION:
            relationshipSupportProjection,
        }),
  };
}

describe("Shared conversation runtime CaseBrief Room allocation", () => {
  it("keeps published-intake preparation version explicit and validates it", () => {
    const parseMaintenance = (publishedIntake: readonly unknown[]) =>
      parseSharedConversationRuntimeCaseMaintenanceConfiguration({
        SHARED_CONVERSATION_RUNTIME_CASE_MAINTENANCE_JSON: JSON.stringify({
          roomScopes: [firstScope],
          operationDurationMs: 120_000,
          maxInputTokens: 8_000,
          publishedIntake,
        }),
      });

    expect(
      parseMaintenance([
        {
          ...firstScope,
          epoch: "1",
          afterOutputSeq: "0",
        },
      ])?.publishedIntake,
    ).toEqual([
      {
        roomId: firstScope.roomId,
        caseId: firstScope.caseId,
        epoch: "1",
        afterOutputSeq: "0",
      },
    ]);
    expect(
      parseMaintenance([
        {
          ...firstScope,
          epoch: "1",
          afterOutputSeq: "0",
          preparationVersion: "ecr_case_maintenance_issue_index_v2",
        },
      ])?.publishedIntake,
    ).toEqual([
      {
        roomId: firstScope.roomId,
        caseId: firstScope.caseId,
        epoch: "1",
        afterOutputSeq: "0",
        preparationVersion: "ecr_case_maintenance_issue_index_v2",
      },
    ]);
    expect(
      parseMaintenance([
        {
          ...firstScope,
          epoch: "1",
          afterOutputSeq: "0",
          preparationVersion: "ecr_case_maintenance_unknown_v3",
        },
      ]),
    ).toBeNull();
    expect(
      parseMaintenance([
        {
          roomId: firstScope.roomId,
          caseId: secondScope.caseId,
          epoch: "1",
          afterOutputSeq: "0",
        },
      ]),
    ).toBeNull();
  });

  it("allocates one exact Room/Case to a derived policy and preserves the base policy", () => {
    const policy = sharedPolicy();
    const configuration = parseSharedConversationRuntimeEnvironment(
      environment([firstScope, secondScope], policy, [firstScope]),
    );

    expect(configuration.mode).toBe("ecr_v1");
    if (configuration.mode !== "ecr_v1") return;

    expect(configuration.deploymentPolicy).toEqual(policy);
    expect(configuration.roomScopes).toEqual([firstScope, secondScope]);
    expect(configuration.roomPolicyAllocations).toEqual({
      original: {
        roomScopes: [secondScope],
        deploymentPolicy: policy,
      },
      caseBrief: {
        roomScopes: [firstScope],
        deploymentPolicy: {
          ...policy,
          sharedSpeakerProjection: "room_participant_v1",
          sharedCaseBriefProjection: "case_brief_room_participants_v1",
        },
      },
    });
  });

  it("allocates one exact Room/Case to the approved-style policy while preserving the no-selector control", () => {
    const policy = sharedPolicy();
    const configuration = parseSharedConversationRuntimeEnvironment(
      environment([firstScope, secondScope], policy, undefined, [firstScope]),
    );
    const control = parseSharedConversationRuntimeEnvironment(
      environment([firstScope, secondScope], policy),
    );

    expect(configuration.mode).toBe("ecr_v1");
    if (configuration.mode !== "ecr_v1") return;
    expect(configuration.deploymentPolicy).toEqual(policy);
    expect(configuration.roomPolicyAllocations).toEqual({
      original: {
        roomScopes: [secondScope],
        deploymentPolicy: policy,
      },
      relationshipSupport: {
        roomScopes: [firstScope],
        deploymentPolicy: {
          ...policy,
          sharedSpeakerProjection: "room_participant_v1",
          sharedRelationshipSupportProjection: "approved_style_v1",
        },
      },
    });
    expect(control).toEqual({
      mode: "ecr_v1",
      admissionMode: "enabled",
      deploymentPolicy: expect.any(Object),
      roomScopes: [firstScope, secondScope],
    });
  });

  it("allocates the explicit fixed-preferences projection and preserves global mode parsing", () => {
    const policy = sharedPolicy();
    const configuration = parseSharedConversationRuntimeEnvironment(
      environment(
        [firstScope, secondScope],
        policy,
        undefined,
        [firstScope],
        "fixed_preferences_v1",
      ),
    );
    const globalConfiguration = parseSharedConversationRuntimeEnvironment(
      environment(
        [firstScope, secondScope],
        sharedPolicy({
          sharedSpeakerProjection: "room_participant_v1",
          sharedRelationshipSupportProjection: "fixed_preferences_v1",
        }),
      ),
    );

    expect(configuration.mode).toBe("ecr_v1");
    if (configuration.mode !== "ecr_v1") return;
    expect(configuration.roomPolicyAllocations).toEqual({
      original: {
        roomScopes: [secondScope],
        deploymentPolicy: policy,
      },
      relationshipSupport: {
        roomScopes: [firstScope],
        deploymentPolicy: {
          ...policy,
          sharedSpeakerProjection: "room_participant_v1",
          sharedRelationshipSupportProjection: "fixed_preferences_v1",
        },
      },
    });
    expect(globalConfiguration).toMatchObject({
      mode: "ecr_v1",
      deploymentPolicy: {
        sharedRelationshipSupportProjection: "fixed_preferences_v1",
      },
    });
  });

  it.each([
    ["unknown projection", "fixed_preferences_v2", [firstScope]],
    ["projection without a selector scope", "fixed_preferences_v1", undefined],
  ])("fails closed for %s", (_label, projection, scopes) => {
    const configuration = parseSharedConversationRuntimeEnvironment(
      environment(
        [firstScope, secondScope],
        sharedPolicy(),
        undefined,
        scopes,
        projection,
      ),
    );
    expect(configuration.mode).toBe("ecr_v1_recovery");
  });

  it("allocates overlapping CaseBrief and approved-style selectors into four disjoint Room groups", () => {
    const policy = sharedPolicy();
    const configuration = parseSharedConversationRuntimeEnvironment(
      environment(
        [firstScope, secondScope, thirdScope, fourthScope, fifthScope],
        policy,
        [thirdScope, secondScope],
        [fifthScope, firstScope, secondScope],
      ),
    );

    expect(configuration.mode).toBe("ecr_v1");
    if (configuration.mode !== "ecr_v1") return;
    expect(configuration.roomPolicyAllocations).toEqual({
      original: {
        roomScopes: [fourthScope],
        deploymentPolicy: policy,
      },
      relationshipSupport: {
        roomScopes: [fifthScope, firstScope],
        deploymentPolicy: {
          ...policy,
          sharedSpeakerProjection: "room_participant_v1",
          sharedRelationshipSupportProjection: "approved_style_v1",
        },
      },
      caseBrief: {
        roomScopes: [thirdScope],
        deploymentPolicy: {
          ...policy,
          sharedSpeakerProjection: "room_participant_v1",
          sharedCaseBriefProjection: "case_brief_room_participants_v1",
        },
      },
      caseBriefAndRelationshipSupport: {
        roomScopes: [secondScope],
        deploymentPolicy: {
          ...policy,
          sharedSpeakerProjection: "room_participant_v1",
          sharedCaseBriefProjection: "case_brief_room_participants_v1",
          sharedRelationshipSupportProjection: "approved_style_v1",
        },
      },
    });
  });

  it("keeps global approved-style plus scoped CaseBrief allocations valid", () => {
    const policy = sharedPolicy({
      sharedSpeakerProjection: "room_participant_v1",
      sharedRelationshipSupportProjection: "approved_style_v1",
    });
    const configuration = parseSharedConversationRuntimeEnvironment(
      environment([firstScope, secondScope], policy, [firstScope]),
    );

    expect(configuration.mode).toBe("ecr_v1");
    if (configuration.mode !== "ecr_v1") return;
    expect(configuration.roomPolicyAllocations).toEqual({
      original: {
        roomScopes: [secondScope],
        deploymentPolicy: policy,
      },
      caseBrief: {
        roomScopes: [firstScope],
        deploymentPolicy: {
          ...policy,
          sharedCaseBriefProjection: "case_brief_room_participants_v1",
        },
      },
    });
  });

  it("keeps the original startup shape when no CaseBrief list is configured", () => {
    const configuration = parseSharedConversationRuntimeEnvironment(
      environment([firstScope, secondScope], sharedPolicy()),
    );

    expect(configuration).toEqual({
      mode: "ecr_v1",
      admissionMode: "enabled",
      deploymentPolicy: expect.any(Object),
      roomScopes: [firstScope, secondScope],
    });
  });

  it.each([
    ["malformed JSON", "{"],
    ["empty list", "[]"],
    [
      "wrong Case for a selected Room",
      JSON.stringify([
        { roomId: firstScope.roomId, caseId: secondScope.caseId },
      ]),
    ],
    ["duplicate Room", JSON.stringify([firstScope, firstScope])],
    [
      "Room outside the native selection",
      JSON.stringify([
        {
          roomId: "10000000-0000-4000-8000-000000000003",
          caseId: "20000000-0000-4000-8000-000000000003",
        },
      ]),
    ],
  ])("rejects %s in the opt-in CaseBrief Room list", (_label, serialized) => {
    const configuration = parseSharedConversationRuntimeEnvironment({
      ...environment([firstScope, secondScope], sharedPolicy()),
      SHARED_CONVERSATION_RUNTIME_CASE_BRIEF_ROOMS_JSON: serialized,
    });

    expect(configuration.mode).toBe("ecr_v1_recovery");
  });

  it("rejects a CaseBrief list when the native Room selection is namespace-wide", () => {
    const configuration = parseSharedConversationRuntimeEnvironment(
      environment({ mode: "namespace" }, sharedPolicy(), [firstScope]),
    );

    expect(configuration.mode).toBe("ecr_v1_recovery");
  });

  it("rejects a Room list that conflicts with an all-Room CaseBrief policy", () => {
    const configuration = parseSharedConversationRuntimeEnvironment(
      environment(
        [firstScope, secondScope],
        sharedPolicy({
          sharedSpeakerProjection: "room_participant_v1",
          sharedCaseBriefProjection: "case_brief_room_participants_v1",
        }),
        [firstScope],
      ),
    );

    expect(configuration.mode).toBe("ecr_v1_recovery");
  });

  it("rejects a scoped approved-style list that conflicts with an all-Room policy", () => {
    const configuration = parseSharedConversationRuntimeEnvironment(
      environment(
        [firstScope, secondScope],
        sharedPolicy({
          sharedSpeakerProjection: "room_participant_v1",
          sharedRelationshipSupportProjection: "approved_style_v1",
        }),
        undefined,
        [firstScope],
      ),
    );

    expect(configuration.mode).toBe("ecr_v1_recovery");
  });

  it("does not let the scoped approved-style projection repair an invalid base policy", () => {
    const configuration = parseSharedConversationRuntimeEnvironment(
      environment(
        [firstScope, secondScope],
        sharedPolicy({
          sharedCaseMemoryProjection: "case_approved_perspectives_v1",
        }),
        undefined,
        [firstScope],
      ),
    );

    expect(configuration.mode).toBe("ecr_v1_recovery");
  });

  it.each([
    ["malformed JSON", "{"],
    ["empty list", "[]"],
    [
      "wrong Case for a selected Room",
      JSON.stringify([
        { roomId: firstScope.roomId, caseId: secondScope.caseId },
      ]),
    ],
    ["duplicate Room", JSON.stringify([firstScope, firstScope])],
    ["Room outside the native selection", JSON.stringify([thirdScope])],
  ])(
    "rejects %s in the opt-in approved-style Room list",
    (_label, serialized) => {
      const configuration = parseSharedConversationRuntimeEnvironment({
        ...environment([firstScope, secondScope], sharedPolicy()),
        SHARED_CONVERSATION_RUNTIME_RELATIONSHIP_SUPPORT_ROOMS_JSON: serialized,
      });

      expect(configuration.mode).toBe("ecr_v1_recovery");
    },
  );

  it("rejects a scoped approved-style list when the native Room selection is namespace-wide", () => {
    const configuration = parseSharedConversationRuntimeEnvironment(
      environment({ mode: "namespace" }, sharedPolicy(), undefined, [
        firstScope,
      ]),
    );

    expect(configuration.mode).toBe("ecr_v1_recovery");
  });

  it("does not let the derived speaker projection repair an invalid base policy", () => {
    const configuration = parseSharedConversationRuntimeEnvironment(
      environment(
        [firstScope, secondScope],
        sharedPolicy({
          sharedCaseMemoryProjection: "case_approved_perspectives_v1",
        }),
        [firstScope],
      ),
    );

    expect(configuration.mode).toBe("ecr_v1_recovery");
  });
});
