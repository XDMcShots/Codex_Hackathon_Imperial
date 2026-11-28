import { readFileSync, readdirSync } from "node:fs";
import { relative, resolve } from "node:path";

import { describe, expect, it, vi } from "vitest";

import {
  buildSharedExactLongHistoryAuthorityEnvelope,
  buildSharedExactLongHistoryCandidate,
  buildSharedExactLongHistorySelectorBackedCandidate,
  sharedDirectMentionProductionProfileDigest,
  sharedExactLongHistoryAuthorityEnvelopeSchema,
  sharedExactLongHistoryCandidateProfile,
  sharedExactLongHistoryCandidateProfileId,
  sharedExactLongHistoryCandidateSchema,
  sharedExactLongHistorySelectorBackedCandidateProfile,
  sharedExactLongHistorySelectorBackedCandidateProfileId,
  sharedExactLongHistorySelectorBackedCandidateSchema,
  type SharedExactLongHistoryCandidateOptions,
  type SharedExactLongHistorySourceInput,
} from "@/server/ai/contracts/model-input-vnext-shared-long-history-candidate";
import {
  projectSharedExactLongHistoryCandidateToModelTaskRequest,
  sharedExactLongHistoryRuntimeProjectionSchema,
  sharedExactLongHistoryRuntimeProjectionVersion,
} from "@/server/ai/contracts/model-input-vnext-shared-long-history-runtime-projection";
import {
  modelInputVNextContractVersion,
  modelInputVNextProfileIds,
  modelInputVNextTaskProfiles,
} from "@/server/ai/contracts/model-input-vnext-task-profiles";
import { modelInputVNextTaskStateSchema } from "@/server/ai/contracts/model-input-vnext-task-state";
import { canonicalDigest } from "@/server/ai/contracts/model-input-vnext-primitives";
import {
  sharedAiSourceTimeCompatibilityRevision,
  sharedAiSourceTimeSelectorRevision,
} from "@/server/config/shared-ai-source-time-environment";

const hashes = {
  caseScope: "1".repeat(64),
  participantSet: "2".repeat(64),
  participantSlots: "3".repeat(64),
  proposal: "4".repeat(64),
  decisions: "5".repeat(64),
  eligibleSet: "6".repeat(64),
} as const;

function authority(
  overrides: Partial<
    Parameters<typeof buildSharedExactLongHistoryAuthorityEnvelope>[0]
  > = {},
) {
  return buildSharedExactLongHistoryAuthorityEnvelope({
    caseScopeDigest: hashes.caseScope,
    roomAuthorityVersion: 10,
    participantSetVersion: 3,
    participantSetDigest: hashes.participantSet,
    participantSlotAssignmentDigest: hashes.participantSlots,
    sourceTimeCompatibilityRevision: sharedAiSourceTimeCompatibilityRevision,
    sourceTimeSelectorRevision: sharedAiSourceTimeSelectorRevision,
    charterId: "shared.long-history.charter.1",
    charterVersion: 2,
    proposalHash: hashes.proposal,
    bilateralDecisionDigest: hashes.decisions,
    purpose: "shared_conversation",
    taskId: "AI-SHR-CONVERSE-001",
    prospectiveStartSequence: 50,
    retrospectiveRange: { fromSequence: 1, throughSequence: 49 },
    eligibleSourceSetDigest: hashes.eligibleSet,
    eligibleSourceCount: 5,
    capabilityRevision: 4,
    effectiveAt: "2026-08-04T04:00:00.000Z",
    expiresAt: "2026-09-04T04:00:00.000Z",
    state: "effective",
    ...overrides,
  });
}

function sourceTime(
  overrides: Partial<SharedExactLongHistorySourceInput["sourceTime"]> = {},
): SharedExactLongHistorySourceInput["sourceTime"] {
  return {
    charterVersionAtCreation: 2,
    creationSharedAiUseClass: "ordinary_allowed",
    sourceAuthorFutureUseVersion: 1,
    sourceAuthorFutureUseState: "eligible",
    futureSharedAiUseStatus: "eligible",
    retrospectiveGrantId: null,
    retrospectiveGrantVersion: null,
    sourceTimeCompatibilityRevision: sharedAiSourceTimeCompatibilityRevision,
    ...overrides,
  };
}

function sources(): readonly SharedExactLongHistorySourceInput[] {
  return [
    {
      sourceId: "message.shared.10",
      sourceVersion: 1,
      participantSlot: "participant_slot_1",
      requirement: "required_exact",
      messageSequence: 10,
      text: "Earlier exact correction from participant slot one.",
      sourceTime: sourceTime({
        creationSharedAiUseClass: "ordinary_prohibited",
        retrospectiveGrantId: "shared.retrospective.grant.1",
        retrospectiveGrantVersion: 1,
      }),
      dependencySourceIds: [],
    },
    {
      sourceId: "message.shared.20",
      sourceVersion: 2,
      participantSlot: "participant_slot_2",
      requirement: "optional_exact",
      messageSequence: 20,
      text: "Older exact context from participant slot two.",
      sourceTime: sourceTime(),
      dependencySourceIds: ["message.shared.10"],
    },
    {
      sourceId: "message.shared.30",
      sourceVersion: 1,
      participantSlot: "participant_slot_1",
      requirement: "optional_exact",
      messageSequence: 30,
      text: "Older exact context from participant slot one.",
      sourceTime: sourceTime(),
      dependencySourceIds: [],
    },
    {
      sourceId: "message.shared.60",
      sourceVersion: 1,
      participantSlot: "participant_slot_2",
      requirement: "current_human",
      messageSequence: 60,
      text: "@Emorapy, help us revisit this exact earlier point.",
      sourceTime: sourceTime(),
      dependencySourceIds: ["message.shared.20"],
    },
  ];
}

function options(
  overrides: Partial<SharedExactLongHistoryCandidateOptions> = {},
): SharedExactLongHistoryCandidateOptions {
  return {
    operationId: "operation.shared.long-history.1",
    evaluatedAt: "2026-08-04T05:00:00.000Z",
    currentSourceId: "message.shared.60",
    authority: authority(),
    sources: sources(),
    selection: {
      eligibleSourceCount: 5,
      omittedSourceCount: 1,
      optionalItemQuotaPerSlot: 7,
      optionalUtf16CodeUnitQuotaPerSlot: 7_000,
      optionalEstimatedTokenQuotaPerSlot: 7_000,
    },
    ...overrides,
  };
}

describe("[EMO-CTX-MODEL-INPUT-022..026] CTX-FND-001C3A Shared exact long-history candidate", () => {
  it("preserves Model Input v5 and isolates one frozen Shared candidate profile", () => {
    expect(modelInputVNextContractVersion).toBe("model_input_vnext.v5");
    expect(modelInputVNextProfileIds).toHaveLength(16);
    expect(modelInputVNextProfileIds).not.toContain(
      sharedExactLongHistoryCandidateProfileId,
    );
    expect(
      modelInputVNextTaskStateSchema.safeParse({
        inputProfileId: sharedExactLongHistoryCandidateProfileId,
      }).success,
    ).toBe(false);
    expect(modelInputVNextTaskProfiles.shared_direct_mention_v2).toMatchObject({
      inputProfileId: "shared_direct_mention_v2",
      providerReplayPolicy: "prohibited",
      budget: { maxExactSources: 16, maxProviderReplayItems: 0 },
    });
    expect(sharedDirectMentionProductionProfileDigest).toBe(
      "b8e6d1cfa0224ff7d1494657d01e9e8c63e3aaae7ff0172e75f662085d661e5c",
    );
    expect(sharedExactLongHistoryCandidateProfile.profileDigest).toBe(
      "40609679b6a755af5b64bd4f9296c3b2ef6948de6ee57387a5dd0285f7c6556f",
    );
    expect(Object.isFrozen(sharedExactLongHistoryCandidateProfile)).toBe(true);
    expect(Object.isFrozen(sharedExactLongHistoryCandidateProfile.limits)).toBe(
      true,
    );
  });

  it("binds exact CTX-004A source-time and CTX-004B bilateral authority", () => {
    const candidate = buildSharedExactLongHistoryCandidate(options());

    expect(candidate.profileId).toBe("shared_exact_long_history_candidate_v1");
    expect(candidate.baseInputProfileId).toBe("shared_direct_mention_v2");
    expect(candidate.currentSourceId).toBe(candidate.sources.at(-1)?.sourceId);
    expect(candidate.sources.map((source) => source.messageSequence)).toEqual([
      10, 20, 30, 60,
    ]);
    expect(candidate.sources.map((source) => source.authority)).toEqual([
      "shared_human_message",
      "shared_human_message",
      "shared_human_message",
      "shared_human_message",
    ]);
    expect(candidate.sources[1]?.dependencyClosure.dependencies).toEqual([
      {
        sourceId: "message.shared.10",
        sourceVersion: 1,
        contentHash: candidate.sources[0]?.contentHash,
      },
    ]);
    expect(candidate.authority).toMatchObject({
      sourceTimeCompatibilityRevision: 1,
      sourceTimeSelectorRevision: "ctx004a.v1",
      proposalHash: hashes.proposal,
      bilateralDecisionDigest: hashes.decisions,
      participantSetVersion: 3,
      state: "effective",
    });
    expect(candidate.selectionReceipt).toMatchObject({
      selectedSourceCount: 4,
      omittedSourceCount: 1,
      requiredSourceCount: 2,
      selectionPolicy: "required_then_equal_optional",
      participantVisibleDetail: "shared_aggregate_only",
      fallbackState: "none",
    });
    expect(candidate.providerReplayItems).toEqual([]);
    expect(candidate.opaqueContinuity).toBeNull();
    expect(candidate.runtimeReachability).toEqual({
      registeredModelInputProfile: false,
      selectableModes: [],
      selectorImplemented: false,
      providerProjectionImplemented: false,
      productionDispatchAuthorized: false,
    });
    expect(Object.isFrozen(candidate)).toBe(true);
    expect(Object.isFrozen(candidate.sources)).toBe(true);
  });

  it("adds one selector-backed profile without registering or dispatching it", () => {
    const candidate =
      buildSharedExactLongHistorySelectorBackedCandidate(options());

    expect(candidate.profileId).toBe(
      sharedExactLongHistorySelectorBackedCandidateProfileId,
    );
    expect(candidate.state).toBe("product_selector_candidate_only");
    expect(candidate.runtimeReachability).toEqual({
      registeredModelInputProfile: false,
      selectableModes: [],
      selectorImplemented: true,
      providerProjectionImplemented: false,
      productionDispatchAuthorized: false,
    });
    expect(
      sharedExactLongHistorySelectorBackedCandidateSchema.parse(candidate),
    ).toEqual(candidate);
    expect(
      modelInputVNextProfileIds.includes(
        sharedExactLongHistorySelectorBackedCandidateProfileId as never,
      ),
    ).toBe(false);
    expect(
      modelInputVNextTaskStateSchema.safeParse({
        inputProfileId: sharedExactLongHistorySelectorBackedCandidateProfileId,
      }).success,
    ).toBe(false);
    expect(
      sharedExactLongHistorySelectorBackedCandidateProfile.runtimeReachability,
    ).toEqual(candidate.runtimeReachability);
    expect(Object.isFrozen(candidate)).toBe(true);
  });

  it("[EMO-CTX-SHR-HISTORY-030][036] projects the immutable B2 candidate only into the default-off fake runtime", () => {
    const candidate = buildSharedExactLongHistorySelectorBackedCandidate(
      options({ operationId: "00000000-0000-4000-8000-000000000004" }),
    );
    const projection = projectSharedExactLongHistoryCandidateToModelTaskRequest(
      candidate,
      {
        caseId: "case.shared.long-history.1",
        charterMode: "mention",
      },
    );

    expect(projection.projectionVersion).toBe(
      sharedExactLongHistoryRuntimeProjectionVersion,
    );
    expect(projection.runtimePolicy).toEqual({
      defaultEnabled: false,
      allowedModelProviders: ["fake"],
      openAIProviderAllowed: false,
      providerProjectionImplemented: false,
      productionDispatchAuthorized: false,
    });
    expect(projection.request.sourceManifest).toEqual(
      candidate.sources.map((source) => ({
        sourceId: source.sourceId,
        sourceVersion: source.sourceVersion,
        authority: source.authority,
      })),
    );
    expect(projection.request.content).toEqual(
      candidate.sources.map((source) => ({
        sourceId: source.sourceId,
        text: source.text,
      })),
    );
    expect(Object.isFrozen(projection)).toBe(true);
    expect(
      sharedExactLongHistoryRuntimeProjectionSchema.safeParse({
        ...projection,
        projectionDigest: "0".repeat(64),
      }).success,
    ).toBe(false);
  });

  it("keeps canonical slot allocation independent of the invoker and non-transferable", () => {
    const first = buildSharedExactLongHistoryCandidate(options());
    const alternateTrigger = sources().map((source) =>
      source.requirement === "current_human"
        ? { ...source, participantSlot: "participant_slot_1" as const }
        : source,
    );
    const second = buildSharedExactLongHistoryCandidate(
      options({ sources: alternateTrigger }),
    );

    expect(first.authority.authorityDigest).toBe(
      second.authority.authorityDigest,
    );
    expect(first.selectionReceipt.optionalSlotUsage).toEqual(
      second.selectionReceipt.optionalSlotUsage,
    );
    expect(JSON.stringify(first)).not.toContain('"self"');
    expect(JSON.stringify(first)).not.toContain('"other"');

    expect(() =>
      buildSharedExactLongHistoryCandidate(
        options({
          selection: {
            ...options().selection,
            optionalItemQuotaPerSlot: 0,
          },
        }),
      ),
    ).toThrow(/cannot transfer unused participant quota/);
  });

  it("fails closed on authority, chronology, dependency, lifecycle, range, and budget drift", () => {
    const exactAuthority = authority();
    expect(
      sharedExactLongHistoryAuthorityEnvelopeSchema.safeParse({
        ...exactAuthority,
        proposalHash: "7".repeat(64),
      }).success,
    ).toBe(false);
    expect(
      sharedExactLongHistoryAuthorityEnvelopeSchema.safeParse({
        ...exactAuthority,
        capabilityRevision: 5,
      }).success,
    ).toBe(false);
    expect(() =>
      authority({
        retrospectiveRange: { fromSequence: 10, throughSequence: 50 },
      }),
    ).toThrow(/Retrospective authority/);
    expect(() =>
      buildSharedExactLongHistoryCandidate(
        options({ evaluatedAt: "2026-09-04T04:00:00.000Z" }),
      ),
    ).toThrow(/not currently effective/);
    expect(() =>
      buildSharedExactLongHistoryCandidate(
        options({
          authority: authority({
            prospectiveStartSequence: 61,
            retrospectiveRange: { fromSequence: 1, throughSequence: 60 },
          }),
        }),
      ),
    ).toThrow(/current trigger must follow prospective authority/);
    expect(() =>
      buildSharedExactLongHistoryCandidate(
        options({ sources: [...sources()].reverse() }),
      ),
    ).toThrow(
      /strictly chronological|final current human trigger|dependency closure/,
    );
    expect(() =>
      buildSharedExactLongHistoryCandidate(
        options({
          sources: sources().map((source) =>
            source.sourceId === "message.shared.20"
              ? { ...source, dependencySourceIds: ["message.shared.missing"] }
              : source,
          ),
        }),
      ),
    ).toThrow(/dependencies must resolve/);
    expect(() =>
      buildSharedExactLongHistoryCandidate(
        options({
          sources: sources().map((source) =>
            source.sourceId === "message.shared.20"
              ? {
                  ...source,
                  sourceTime: {
                    ...source.sourceTime,
                    sourceAuthorFutureUseState: "withdrawn",
                  },
                }
              : source,
          ) as unknown as SharedExactLongHistorySourceInput[],
        }),
      ),
    ).toThrow();
    expect(() =>
      buildSharedExactLongHistoryCandidate(
        options({
          sources: sources().map((source) =>
            source.sourceId === "message.shared.20"
              ? { ...source, messageSequence: 49 }
              : source,
          ),
          authority: authority({ retrospectiveRange: null }),
        }),
      ),
    ).toThrow(/outside long-history authority/);
    expect(() =>
      buildSharedExactLongHistoryCandidate(
        options({
          sources: sources().map((source) => ({
            ...source,
            text: "x".repeat(4_500),
          })),
        }),
      ),
    ).toThrow(/text budget/);
    expect(() =>
      buildSharedExactLongHistoryCandidate(
        options({
          selection: { ...options().selection, eligibleSourceCount: 6 },
        }),
      ),
    ).toThrow(/eligible source set/);

    const candidate = buildSharedExactLongHistoryCandidate(options());
    const { candidateDigest: _candidateDigest, ...unsignedCandidate } =
      candidate;
    void _candidateDigest;
    const mutatedText = {
      ...unsignedCandidate,
      sources: candidate.sources.map((source, index) =>
        index === 0 ? { ...source, text: `${source.text} mutation` } : source,
      ),
    };
    expect(
      sharedExactLongHistoryCandidateSchema.safeParse({
        ...mutatedText,
        candidateDigest: canonicalDigest(mutatedText),
      }).success,
    ).toBe(false);

    const { selectionDigest: _selectionDigest, ...unsignedSelectionReceipt } =
      candidate.selectionReceipt;
    void _selectionDigest;
    const mutatedSelectionUnsigned = {
      ...unsignedSelectionReceipt,
      optionalSlotUsage: [
        {
          ...candidate.selectionReceipt.optionalSlotUsage[0],
          selectedItems: 0,
        },
        candidate.selectionReceipt.optionalSlotUsage[1],
      ],
    };
    const mutatedSelectionReceipt = {
      ...mutatedSelectionUnsigned,
      selectionDigest: canonicalDigest(mutatedSelectionUnsigned),
    };
    const mutatedAccounting = {
      ...unsignedCandidate,
      selectionReceipt: mutatedSelectionReceipt,
    };
    expect(
      sharedExactLongHistoryCandidateSchema.safeParse({
        ...mutatedAccounting,
        candidateDigest: canonicalDigest(mutatedAccounting),
      }).success,
    ).toBe(false);
  });

  it("rejects Private, historical-AI, opaque, replay, network, and production reachability", () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const candidate = buildSharedExactLongHistoryCandidate(options());
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();

    expect(
      sharedExactLongHistoryCandidateSchema.safeParse({
        ...candidate,
        providerReplayItems: [
          { itemClass: "assistant_message", itemHandle: "provider.item.1" },
        ],
      }).success,
    ).toBe(false);
    expect(
      sharedExactLongHistoryCandidateSchema.safeParse({
        ...candidate,
        opaqueContinuity: { kind: "compaction" },
      }).success,
    ).toBe(false);
    expect(() =>
      buildSharedExactLongHistoryCandidate(
        options({
          sources: sources().map((source, index) =>
            index === 0
              ? ({ ...source, authority: "owner_private" } as never)
              : source,
          ),
        }),
      ),
    ).toThrow();
    expect(() =>
      buildSharedExactLongHistoryCandidate(
        options({
          sources: sources().map((source, index) =>
            index === 0
              ? ({ ...source, authorType: "shared_facilitator" } as never)
              : source,
          ),
        }),
      ),
    ).toThrow();

    const sourceRoot = resolve("src");
    const consumers = readdirSync(sourceRoot, {
      recursive: true,
      withFileTypes: true,
    })
      .filter(
        (entry) =>
          entry.isFile() &&
          (entry.name.endsWith(".ts") || entry.name.endsWith(".tsx")),
      )
      .map((entry) => resolve(entry.parentPath, entry.name))
      .filter(
        (path) =>
          !path.endsWith(
            "model-input-vnext-shared-long-history-candidate.ts",
          ) &&
          readFileSync(path, "utf8").includes(
            "model-input-vnext-shared-long-history-candidate",
          ),
      )
      .map((path) => relative(process.cwd(), path))
      .sort();
    expect(consumers).toEqual([
      "src/server/ai/contracts/model-input-vnext-shared-long-history-runtime-projection.ts",
      "src/server/domain/room/shared-exact-long-history-runtime.ts",
      "src/server/domain/room/shared-long-history-exact-selection-policy.ts",
      "src/server/domain/room/shared-long-history-exact-selector.ts",
    ]);

    const authorityConsumers = readdirSync(sourceRoot, {
      recursive: true,
      withFileTypes: true,
    })
      .filter(
        (entry) =>
          entry.isFile() &&
          (entry.name.endsWith(".ts") || entry.name.endsWith(".tsx")),
      )
      .map((entry) => resolve(entry.parentPath, entry.name))
      .filter(
        (path) =>
          !path.endsWith(
            "model-input-vnext-shared-long-history-authority.ts",
          ) &&
          readFileSync(path, "utf8").includes(
            "model-input-vnext-shared-long-history-authority",
          ),
      )
      .map((path) => relative(process.cwd(), path))
      .sort();
    expect(authorityConsumers).toEqual([
      "src/server/ai/contracts/model-input-vnext-shared-long-history-candidate.ts",
    ]);
  });
});
