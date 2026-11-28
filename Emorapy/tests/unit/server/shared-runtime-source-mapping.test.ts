import { describe, expect, it } from "vitest";

import type { TurnIdentity } from "@/server/ai/conversation-runtime/contracts/turn";
import type { SharedRuntimeAuthoritySnapshot } from "@/server/domain/room/shared-runtime-authority-read-model";
import {
  sharedAiSourceTimeCompatibilityRevision,
  sharedAiSourceTimeSelectorRevision,
} from "@/server/config/shared-ai-source-time-environment";
import {
  classifySharedRuntimeSourceMetadata,
  collectSharedRuntimeGrantCandidates,
  mapSharedRuntimeSourceView,
  type SharedRuntimeSourceAssistantProof,
  type SharedRuntimeSourceGrantProof,
} from "@/server/domain/room/shared-runtime-source-mapping";
import { sharedRuntimeHistoryPolicyRevision } from "@/server/domain/room/shared-runtime-history-policy-store";
import type { SharedRuntimeSourceMetadataRow } from "@/server/domain/room/shared-runtime-source-read-model";

describe("Shared runtime source mapping", () => {
  it("maps the complete captured Room interval with both human authors", () => {
    const roomId = "11111111-1111-4111-8111-111111111111";
    const caseId = "22222222-2222-4222-8222-222222222222";
    const relationshipId = "33333333-3333-4333-8333-333333333333";
    const operationId = "44444444-4444-4444-8444-444444444444";
    const mayaId = "55555555-5555-4555-8555-555555555555";
    const danielId = "66666666-6666-4666-8666-666666666666";
    const sourceIds = [
      "77777777-7777-4777-8777-777777777777",
      "88888888-8888-4888-8888-888888888888",
      "99999999-9999-4999-8999-999999999999",
    ];
    const turn: TurnIdentity = {
      schemaVersion: "turn/1",
      operationId,
      operationKey: `shared_direct_mention:${sourceIds[2]}`,
      requestDigest: "a".repeat(64),
      threadId: roomId,
      mode: "shared",
      epoch: "1",
      trigger: {
        source: {
          threadId: roomId,
          sourceId: sourceIds[2]!,
          revision: "1",
          seq: "3",
          author: { kind: "human", actorId: mayaId },
          eligibilityRevision: "1",
        },
        kind: "shared_direct_mention",
      },
      actorId: mayaId,
      participants: [mayaId, danielId].sort(),
      readThroughSeq: "3",
      runtimeRevision: "shared-runtime-synthetic/1",
      policyRevision: "shared-policy-synthetic/1",
      authority: {
        membershipRevision: "2",
        eligibilityRevision: "1",
        continuityEpoch: "1",
        fence: "1",
      },
    };
    const authority: SharedRuntimeAuthoritySnapshot = {
      operation: {
        operationId,
        fixtureNamespace: "shared-source-mapping-test",
        roomId,
        caseId,
        relationshipId,
        actorUserId: mayaId,
        participantUserIds: [mayaId, danielId].sort(),
        sourceMessageId: sourceIds[2]!,
        triggerSeq: 3n,
        triggerRevision: 1n,
        triggerEligibilityRevision: 1n,
        epoch: 1n,
        historyPolicyRevision: sharedRuntimeHistoryPolicyRevision,
        historyStartSequence: 1n,
        runtimeRevision: turn.runtimeRevision,
        policyRevision: turn.policyRevision,
        operationKey: turn.operationKey,
        requestDigest: turn.requestDigest,
        state: "preparing",
        fence: 1n,
        workerId: "shared-source-mapping-worker",
        leaseExpiresAt: new Date("2026-11-11T04:00:30.000Z"),
        claimedRunStartedAt: new Date("2026-11-11T04:00:00.000Z"),
        readThroughSeq: 3n,
        membershipRevision: 2n,
        eligibilityRevision: 1n,
        executionAuthorityDigest: "b".repeat(64),
      },
      intervention: {
        status: "pending",
        failureKind: null,
        startedAt: new Date("2026-11-11T04:00:00.000Z"),
        completedAt: null,
        charterVersionId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        charterVersion: 1n,
      },
      authority: {
        membershipRevision: 2n,
        eligibilityRevision: 1n,
        continuityEpoch: 1n,
        headFence: 1n,
        historyStartSequence: 1n,
        currentReadThroughSeq: 3n,
        executionAuthorityDigest: "b".repeat(64),
      },
      turnForFence(fence) {
        return {
          ...turn,
          authority: { ...turn.authority, fence: fence.toString() },
        };
      },
    };
    const common = {
      fixture_namespace: "shared-source-mapping-test",
      case_id: caseId,
      room_id: roomId,
      message_type: "human",
      facilitator_requested: false,
      room_version: "1",
      status: "saved",
      version: "1",
      invalidated_at: null,
      invalidated_by_operation_id: null,
      charter_version_at_creation: "1",
      creation_shared_ai_use_class: "ordinary_allowed",
      source_author_future_use_version: "1",
      source_author_future_use_state: "eligible",
      retrospective_grant_id: null,
      retrospective_grant_version: null,
      future_shared_ai_use_status: "eligible",
      source_time_compatibility_revision: String(
        sharedAiSourceTimeCompatibilityRevision,
      ),
      producing_model_compatibility_digest: null,
      source_time_migration_provenance: "new_write",
    } as const;
    const rows: SharedRuntimeSourceMetadataRow[] = [
      {
        ...common,
        id: sourceIds[0]!,
        author_type: "human",
        author_user_id: mayaId,
        message_sequence: "1",
      },
      {
        ...common,
        id: sourceIds[1]!,
        author_type: "human",
        author_user_id: danielId,
        message_sequence: "2",
      },
      {
        ...common,
        id: sourceIds[2]!,
        author_type: "human",
        author_user_id: mayaId,
        message_sequence: "3",
      },
    ];

    const result = mapSharedRuntimeSourceView({ turn, authority, rows });

    expect(result.status).toBe("mapped");
    if (result.status !== "mapped") {
      throw new Error("Expected complete Shared source metadata to map.");
    }
    expect(result.view.sources.map(({ ref }) => ref.author.actorId)).toEqual([
      mayaId,
      danielId,
      mayaId,
    ]);
    expect(result.view.sources.map(({ ref }) => ref.seq)).toEqual([
      "1",
      "2",
      "3",
    ]);
    expect(result.view.domainAuthorityDigest).toMatch(/^[a-f0-9]{64}$/);

    const largeSequence = "9007199254740993";
    const largeRevision = "9007199254740995";
    const largeTurn: TurnIdentity = {
      ...turn,
      readThroughSeq: largeSequence,
      trigger: {
        ...turn.trigger,
        source: {
          ...turn.trigger.source,
          revision: largeRevision,
          seq: largeSequence,
        },
      },
    };
    const largeAuthority: SharedRuntimeAuthoritySnapshot = {
      ...authority,
      operation: {
        ...authority.operation,
        triggerSeq: BigInt(largeSequence),
        triggerRevision: BigInt(largeRevision),
        historyStartSequence: BigInt(largeSequence),
        readThroughSeq: BigInt(largeSequence),
      },
      authority: {
        ...authority.authority,
        historyStartSequence: BigInt(largeSequence),
        currentReadThroughSeq: BigInt(largeSequence),
      },
      turnForFence(fence) {
        return {
          ...largeTurn,
          authority: { ...largeTurn.authority, fence: fence.toString() },
        };
      },
    };
    const largeResult = mapSharedRuntimeSourceView({
      turn: largeTurn,
      authority: largeAuthority,
      rows: [
        {
          ...rows[2]!,
          version: largeRevision,
          message_sequence: largeSequence,
        },
      ],
    });
    expect(largeResult.status, "exact PostgreSQL bigint mapping").toBe(
      "mapped",
    );
    if (largeResult.status !== "mapped") {
      throw new Error("Expected precise bigint source identity to map.");
    }
    expect(largeResult.view.sources[0]?.ref).toMatchObject({
      revision: largeRevision,
      seq: largeSequence,
    });

    const legacyUnknown = mapSharedRuntimeSourceView({
      turn,
      authority,
      rows: [
        {
          ...rows[0]!,
          creation_shared_ai_use_class: "legacy_unknown",
          source_author_future_use_version: "0",
          source_author_future_use_state: "legacy_unknown",
          future_shared_ai_use_status: "legacy_unknown",
          source_time_compatibility_revision: "0",
          source_time_migration_provenance: "legacy_backfill",
        },
        rows[1]!,
        rows[2]!,
      ],
    });
    expect(legacyUnknown.status, "native legacy zero remains excluded").toBe(
      "mapped",
    );
    if (legacyUnknown.status !== "mapped") {
      throw new Error(
        "Expected exact legacy-unknown metadata to remain readable.",
      );
    }
    expect(legacyUnknown.view.sources[0]).toMatchObject({
      provenance: "legacy_unknown",
      eligibility: "excluded",
      ref: { eligibilityRevision: "0" },
    });

    const nativeZero = mapSharedRuntimeSourceView({
      turn,
      authority,
      rows: [
        { ...rows[0]!, source_author_future_use_version: "0" },
        rows[1]!,
        rows[2]!,
      ],
    });
    expect(nativeZero).toEqual({
      status: "unavailable",
      reason: "source_metadata_unavailable",
    });

    const unknownWithdrawn = mapSharedRuntimeSourceView({
      turn,
      authority,
      rows: [
        {
          ...rows[0]!,
          source_author_future_use_version: "2",
          source_author_future_use_state: "withdrawn",
          future_shared_ai_use_status: "prohibited",
          source_time_compatibility_revision: "9",
          invalidated_at: "2026-11-11T04:00:00.000Z",
          invalidated_by_operation_id: operationId,
        },
        rows[1]!,
        rows[2]!,
      ],
    });
    expect(unknownWithdrawn).toEqual({
      status: "unavailable",
      reason: "source_metadata_unavailable",
    });

    const unknownProvenanceWithdrawn = mapSharedRuntimeSourceView({
      turn,
      authority,
      rows: [
        {
          ...rows[0]!,
          source_author_future_use_version: "2",
          source_author_future_use_state: "withdrawn",
          future_shared_ai_use_status: "prohibited",
          source_time_compatibility_revision: String(
            sharedAiSourceTimeCompatibilityRevision,
          ),
          source_time_migration_provenance: "future_writer_variant",
          invalidated_at: "2026-11-11T04:00:00.000Z",
          invalidated_by_operation_id: operationId,
        },
        rows[1]!,
        rows[2]!,
      ],
    });
    expect(unknownProvenanceWithdrawn).toEqual({
      status: "unavailable",
      reason: "source_metadata_unavailable",
    });

    const legalSequenceGap = mapSharedRuntimeSourceView({
      turn,
      authority,
      rows: [rows[0]!, rows[2]!],
    });
    expect(legalSequenceGap.status, "legal source sequence gap").toBe("mapped");
    if (legalSequenceGap.status !== "mapped") {
      throw new Error("Expected a legal gap in Room sequence numbers.");
    }
    expect(legalSequenceGap.view.sources.map(({ ref }) => ref.seq)).toEqual([
      "1",
      "3",
    ]);

    const humanOnly = mapSharedRuntimeSourceView({
      turn,
      authority,
      rows: [
        {
          ...rows[0]!,
          creation_shared_ai_use_class: "ordinary_prohibited",
          future_shared_ai_use_status: "prohibited",
        },
        rows[1]!,
        rows[2]!,
      ],
    });
    expect(humanOnly.status, "known Human Only source exclusion").toBe(
      "mapped",
    );
    if (humanOnly.status !== "mapped") {
      throw new Error("Expected a known Human Only source to be excluded.");
    }
    expect(humanOnly.view.sources[0]).toMatchObject({
      eligibility: "excluded",
    });

    const grantNotConnected = mapSharedRuntimeSourceView({
      turn,
      authority,
      rows: [
        {
          ...rows[0]!,
          creation_shared_ai_use_class: "ordinary_prohibited",
          retrospective_grant_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
          retrospective_grant_version: "1",
        },
        rows[1]!,
        rows[2]!,
      ],
    });
    expect(grantNotConnected).toEqual({
      status: "unavailable",
      reason: "grant_proof_not_connected",
    });

    const assistantNotConnected = mapSharedRuntimeSourceView({
      turn,
      authority,
      rows: [
        {
          ...rows[0]!,
          author_type: "shared_facilitator",
          author_user_id: null,
          message_type: "facilitator_intervention",
          facilitator_requested: false,
          producing_model_compatibility_digest: "c".repeat(64),
        },
        rows[1]!,
        rows[2]!,
      ],
    });
    expect(assistantNotConnected).toEqual({
      status: "unavailable",
      reason: "assistant_proof_not_connected",
    });

    const grantId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    const grantVersion = "4";
    const grantCandidateRow: SharedRuntimeSourceMetadataRow = {
      ...rows[0]!,
      creation_shared_ai_use_class: "ordinary_prohibited",
      future_shared_ai_use_status: "eligible",
      retrospective_grant_id: grantId,
      retrospective_grant_version: grantVersion,
    };
    const grantRows = [grantCandidateRow, rows[1]!, rows[2]!];
    const candidates = collectSharedRuntimeGrantCandidates({
      turn,
      authority,
      rows: grantRows,
    });
    expect(candidates).toHaveLength(1);
    const candidate = candidates[0];
    if (!candidate) throw new Error("Expected one exact grant candidate.");
    const proof: SharedRuntimeSourceGrantProof = {
      sourceRef: candidate.ref,
      grantId,
      grantVersion,
      eligibility: "eligible" as const,
      authorityDigest: "c".repeat(64),
    };
    const mapGrant = (
      grantProofs: readonly SharedRuntimeSourceGrantProof[],
      rowsToMap: readonly SharedRuntimeSourceMetadataRow[] = grantRows,
    ) =>
      mapSharedRuntimeSourceView({
        turn,
        authority,
        rows: rowsToMap,
        grantProofs,
      });
    const mappedGrant = mapGrant([proof]);
    expect(mappedGrant.status).toBe("mapped");
    if (mappedGrant.status !== "mapped") {
      throw new Error("Expected a matching eligible grant proof to map.");
    }
    expect(mappedGrant.view.sources[0]).toMatchObject({
      ref: candidate.ref,
      eligibility: "eligible",
    });
    expect(mapGrant([proof])).toMatchObject({
      status: "mapped",
      view: { domainAuthorityDigest: mappedGrant.view.domainAuthorityDigest },
    });

    const excludedProof = {
      ...proof,
      eligibility: "excluded" as const,
      authorityDigest: "d".repeat(64),
    };
    const mappedExcluded = mapGrant([excludedProof]);
    expect(mappedExcluded.status).toBe("mapped");
    if (mappedExcluded.status !== "mapped") {
      throw new Error("Expected an exact excluded grant proof to map.");
    }
    expect(mappedExcluded.view.sources[0]).toMatchObject({
      ref: candidate.ref,
      eligibility: "excluded",
    });
    expect(mappedExcluded.view.domainAuthorityDigest).not.toBe(
      mappedGrant.view.domainAuthorityDigest,
    );
    const changedEligibleProof = {
      ...proof,
      authorityDigest: "e".repeat(64),
    };
    const changedEligible = mapGrant([changedEligibleProof]);
    expect(changedEligible.status).toBe("mapped");
    if (changedEligible.status !== "mapped") {
      throw new Error("Expected the changed proof identity to map.");
    }
    expect(changedEligible.view.domainAuthorityDigest).not.toBe(
      mappedGrant.view.domainAuthorityDigest,
    );

    const expectUnconnectedProof = (
      candidateProofs: readonly SharedRuntimeSourceGrantProof[],
    ) =>
      expect(mapGrant(candidateProofs)).toEqual({
        status: "unavailable",
        reason: "grant_proof_not_connected",
      });
    expectUnconnectedProof([]);
    expectUnconnectedProof([
      { ...proof, sourceRef: { ...proof.sourceRef, threadId: "foreign-room" } },
    ]);
    expectUnconnectedProof([
      { ...proof, sourceRef: { ...proof.sourceRef, revision: "2" } },
    ]);
    expectUnconnectedProof([
      {
        ...proof,
        sourceRef: {
          ...proof.sourceRef,
          author: { kind: "human", actorId: danielId },
        },
      },
    ]);
    expectUnconnectedProof([
      { ...proof, grantId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc" },
    ]);
    expectUnconnectedProof([{ ...proof, grantVersion: "5" }]);
    expectUnconnectedProof([proof, proof]);
    expectUnconnectedProof([
      proof,
      {
        ...proof,
        sourceRef: {
          ...proof.sourceRef,
          sourceId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        },
      },
    ]);
    const malformedGrantRows = [
      {
        ...grantCandidateRow,
        creation_shared_ai_use_class: "ordinary_allowed",
      },
      {
        ...grantCandidateRow,
        retrospective_grant_id: null,
      },
      {
        ...grantCandidateRow,
        author_type: "shared_facilitator",
        author_user_id: null,
        message_type: "facilitator_intervention",
      },
    ] satisfies readonly SharedRuntimeSourceMetadataRow[];
    for (const malformedGrantRow of malformedGrantRows) {
      expect(
        mapGrant([proof], [malformedGrantRow, rows[1]!, rows[2]!]),
      ).toEqual({
        status: "unavailable",
        reason: "source_metadata_unavailable",
      });
    }

    const assistantId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const assistantTriggerId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
    const assistantManifestId = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
    const assistantInterventionId = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
    const producingDigest = "f".repeat(64);
    const assistantRow: SharedRuntimeSourceMetadataRow = {
      ...common,
      id: assistantId,
      author_type: "shared_facilitator",
      author_user_id: null,
      message_type: "facilitator_intervention",
      facilitator_requested: false,
      message_sequence: "4",
      producing_model_compatibility_digest: producingDigest,
    };
    const assistantTriggerRow: SharedRuntimeSourceMetadataRow = {
      ...rows[2]!,
      id: assistantTriggerId,
      message_sequence: "5",
    };
    const assistantTurn: TurnIdentity = {
      ...turn,
      operationKey: `shared_direct_mention:${assistantTriggerId}`,
      requestDigest: "d".repeat(64),
      readThroughSeq: "5",
      trigger: {
        ...turn.trigger,
        source: {
          ...turn.trigger.source,
          sourceId: assistantTriggerId,
          seq: "5",
        },
      },
    };
    const assistantAuthority: SharedRuntimeAuthoritySnapshot = {
      ...authority,
      operation: {
        ...authority.operation,
        sourceMessageId: assistantTriggerId,
        triggerSeq: 5n,
        readThroughSeq: 5n,
        operationKey: assistantTurn.operationKey,
        requestDigest: assistantTurn.requestDigest,
      },
      authority: {
        ...authority.authority,
        currentReadThroughSeq: 5n,
      },
      turnForFence(fence) {
        return {
          ...assistantTurn,
          authority: {
            ...assistantTurn.authority,
            fence: fence.toString(),
          },
        };
      },
    };
    const assistantRows = [
      ...rows,
      assistantRow,
      assistantTriggerRow,
    ] satisfies readonly SharedRuntimeSourceMetadataRow[];
    const assistantClassification = classifySharedRuntimeSourceMetadata({
      turn: assistantTurn,
      authority: assistantAuthority,
      rows: assistantRows,
    });
    expect(assistantClassification.status).toBe("classified");
    if (assistantClassification.status !== "classified") {
      throw new Error("Expected exact assistant metadata to classify.");
    }
    const assistantEntry = assistantClassification.entries.find(
      ({ ref }) => ref.sourceId === assistantId,
    );
    if (!assistantEntry) {
      throw new Error("Expected the assistant source in classified metadata.");
    }
    const assistantProof: SharedRuntimeSourceAssistantProof = {
      sourceRef: assistantEntry.ref,
      interventionId: assistantInterventionId,
      manifestId: assistantManifestId,
      initiatorType: "participant",
      taskId: "AI-SHR-CONVERSE-001",
      triggerType: "direct_mention",
      triggerCandidateKey: null,
      invocationSourceId: assistantTriggerId,
      selectedSourceId: null,
      boundaryRoomVersion: null,
      boundaryEligibleAt: null,
      claimProofs: [],
      taskVersion: "1.0.0",
      promptVersion: "p1",
      schemaVersion: "1",
      sourceTimeCompatibilityRevision: String(
        sharedAiSourceTimeCompatibilityRevision,
      ),
      sourceTimeSelectorRevision: sharedAiSourceTimeSelectorRevision,
      sourceTimeSourceSetDigest: "1".repeat(64),
      producingModelCompatibilityDigest: producingDigest,
      eligibility: "eligible",
      authorityDigest: "2".repeat(64),
    };
    const mapAssistant = (
      assistantProofs: readonly SharedRuntimeSourceAssistantProof[],
      rowsToMap: readonly SharedRuntimeSourceMetadataRow[] = assistantRows,
    ) =>
      mapSharedRuntimeSourceView({
        turn: assistantTurn,
        authority: assistantAuthority,
        rows: rowsToMap,
        assistantProofs,
      });
    const mappedAssistant = mapAssistant([assistantProof]);
    expect(mappedAssistant.status).toBe("mapped");
    if (mappedAssistant.status !== "mapped") {
      throw new Error("Expected an exact eligible assistant proof to map.");
    }
    expect(mappedAssistant.view.sources).toContainEqual(
      expect.objectContaining({
        ref: assistantEntry.ref,
        publication: "assistant_published",
        eligibility: "eligible",
      }),
    );
    const stableAssistant = mapAssistant([assistantProof]);
    expect(stableAssistant).toMatchObject({
      status: "mapped",
      view: {
        domainAuthorityDigest: mappedAssistant.view.domainAuthorityDigest,
      },
    });

    const excludedAssistant = mapAssistant([
      {
        ...assistantProof,
        eligibility: "excluded",
        authorityDigest: "3".repeat(64),
      },
    ]);
    expect(excludedAssistant.status).toBe("mapped");
    if (excludedAssistant.status !== "mapped") {
      throw new Error("Expected an exact excluded assistant proof to map.");
    }
    expect(excludedAssistant.view.sources).toContainEqual(
      expect.objectContaining({
        ref: assistantEntry.ref,
        publication: "assistant_published",
        eligibility: "excluded",
      }),
    );
    expect(excludedAssistant.view.domainAuthorityDigest).not.toBe(
      mappedAssistant.view.domainAuthorityDigest,
    );
    const changedAssistantAuthority = mapAssistant([
      { ...assistantProof, authorityDigest: "4".repeat(64) },
    ]);
    expect(changedAssistantAuthority.status).toBe("mapped");
    if (changedAssistantAuthority.status !== "mapped") {
      throw new Error("Expected a changed assistant authority proof to map.");
    }
    expect(changedAssistantAuthority.view.domainAuthorityDigest).not.toBe(
      mappedAssistant.view.domainAuthorityDigest,
    );
    const changedAssistantManifest = mapAssistant([
      {
        ...assistantProof,
        manifestId: "99999999-9999-4999-8999-999999999999",
      },
    ]);
    expect(changedAssistantManifest.status).toBe("mapped");
    if (changedAssistantManifest.status !== "mapped") {
      throw new Error(
        "Expected changed assistant identity to map as a new digest.",
      );
    }
    expect(changedAssistantManifest.view.domainAuthorityDigest).not.toBe(
      mappedAssistant.view.domainAuthorityDigest,
    );

    const expectUnconnectedAssistant = (
      assistantProofs: readonly SharedRuntimeSourceAssistantProof[],
    ) =>
      expect(mapAssistant(assistantProofs)).toEqual({
        status: "unavailable",
        reason: "assistant_proof_not_connected",
      });
    expectUnconnectedAssistant([]);
    expectUnconnectedAssistant([
      {
        ...assistantProof,
        sourceRef: { ...assistantProof.sourceRef, threadId: "foreign-room" },
      },
    ]);
    expectUnconnectedAssistant([
      {
        ...assistantProof,
        sourceRef: { ...assistantProof.sourceRef, revision: "2" },
      },
    ]);
    expectUnconnectedAssistant([
      {
        ...assistantProof,
        sourceRef: {
          ...assistantProof.sourceRef,
          author: { kind: "human", actorId: danielId },
        },
      },
    ]);
    expectUnconnectedAssistant([
      { ...assistantProof, producingModelCompatibilityDigest: "0".repeat(64) },
    ]);
    expectUnconnectedAssistant([
      { ...assistantProof, interventionId: "not-a-uuid" },
    ]);
    expectUnconnectedAssistant([
      { ...assistantProof, taskVersion: "future-version" },
    ]);
    expectUnconnectedAssistant([
      { ...assistantProof, promptVersion: "prompt-latest" },
    ]);
    expectUnconnectedAssistant([{ ...assistantProof, schemaVersion: "v1" }]);
    expectUnconnectedAssistant([assistantProof, assistantProof]);
    expectUnconnectedAssistant([
      assistantProof,
      {
        ...assistantProof,
        sourceRef: {
          ...assistantProof.sourceRef,
          sourceId: sourceIds[0]!,
        },
      },
    ]);

    const withdrawnTriggerRows = assistantRows.map((row) =>
      row.id === assistantTriggerId
        ? {
            ...row,
            source_author_future_use_version: "2",
            source_author_future_use_state: "withdrawn",
            future_shared_ai_use_status: "prohibited",
            invalidated_at: "2026-11-11T04:00:00.000Z",
            invalidated_by_operation_id: operationId,
          }
        : row,
    );
    expect(
      classifySharedRuntimeSourceMetadata({
        turn: assistantTurn,
        authority: assistantAuthority,
        rows: withdrawnTriggerRows,
      }),
    ).toEqual({ status: "unavailable", reason: "authority_changed" });
  });
});
