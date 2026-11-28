import { describe, expect, it } from "vitest";

import {
  classifySharedRuntimeClaimMetadata,
  type SharedRuntimeClaimCandidate,
  type SharedRuntimeClaimMetadataSnapshot,
} from "@/server/domain/room/shared-runtime-claim-proof";

const namespace = "claim-proof-test";
const caseId = "11111111-1111-4111-8111-111111111111";
const ownerId = "22222222-2222-4222-8222-222222222222";
const otherOwnerId = "33333333-3333-4333-8333-333333333333";
const claimId = "44444444-4444-4444-8444-444444444444";
const capsuleId = "55555555-5555-4555-8555-555555555555";
const interventionId = "66666666-6666-4666-8666-666666666666";
const approvalId = "77777777-7777-4777-8777-777777777777";
const withdrawalId = "88888888-8888-4888-8888-888888888888";
const operationId = "99999999-9999-4999-8999-999999999999";
const contentHash = "a".repeat(64);

function candidate(
  overrides: Partial<SharedRuntimeClaimCandidate> = {},
): SharedRuntimeClaimCandidate {
  return {
    interventionId,
    ordinal: 0,
    sourceId: `claim:${claimId}:v1`,
    sourceVersion: "1",
    sourceUserId: ownerId,
    claimId,
    claimVersion: "1",
    authority: "shared_perspective",
    contentHash,
    ...overrides,
  };
}

function snapshot(
  overrides: Partial<SharedRuntimeClaimMetadataSnapshot> = {},
): SharedRuntimeClaimMetadataSnapshot {
  const policy = {
    claimType: "observation",
    audience: "case_participants",
    purpose: "repair_conversation",
    visibilityScope: "current_case",
    duration: "until_case_closure",
    expectedEffect: "Keep this exact detail in the shared conversation.",
  };
  const approval = {
    id: approvalId,
    capsuleId,
    capsuleVersion: "1",
    fixtureNamespace: namespace,
    sourceUserId: ownerId,
    decision: "source_approve",
    audience: policy.audience,
    purpose: policy.purpose,
    visibilityScope: policy.visibilityScope,
    duration: policy.duration,
    expectedEffect: policy.expectedEffect,
    operationId,
  };
  return {
    fixtureNamespace: namespace,
    caseId,
    claim: {
      id: claimId,
      caseId,
      sourceUserId: ownerId,
      sourceCapsuleId: capsuleId,
      currentVersion: "1",
      fixtureNamespace: namespace,
    },
    captured: {
      claimId,
      version: "1",
      sourceCapsuleId: capsuleId,
      sourceCapsuleVersion: "1",
      sourceUserId: ownerId,
      ...policy,
      contentHash,
      status: "current",
      fixtureNamespace: namespace,
    },
    currentVersionExists: true,
    currentVersionStatus: "current",
    capsule: {
      id: capsuleId,
      caseId,
      sourceUserId: ownerId,
      currentVersion: "1",
      fixtureNamespace: namespace,
    },
    capsuleVersion: {
      capsuleId,
      version: "1",
      ...policy,
      initialStatus: "proposed_for_share",
      authorType: "owner",
      supersedesVersion: null,
      createdByUserId: ownerId,
    },
    currentCapsuleVersionExists: true,
    withdrawalVersionExists: false,
    approval,
    withdrawal: null,
    ...overrides,
  };
}

function classify(
  source: SharedRuntimeClaimMetadataSnapshot = snapshot(),
  item: SharedRuntimeClaimCandidate = candidate(),
) {
  return classifySharedRuntimeClaimMetadata({
    fixtureNamespace: namespace,
    caseId,
    participantUserIds: [ownerId, otherOwnerId],
    candidate: item,
    snapshot: source,
  });
}

describe("shared runtime Guide claim proof", () => {
  it("classifies exact approved metadata and binds its digest to captured authority", () => {
    const result = classify();
    expect(result.status).toBe("classified");
    if (result.status !== "classified") {
      throw new Error("Expected the exact approved claim to classify.");
    }
    expect(result.proof).toMatchObject({
      claimId,
      claimVersion: "1",
      sourceCapsuleId: capsuleId,
      sourceCapsuleVersion: "1",
      eligibility: "eligible",
    });
    expect(result.proof.authorityDigest).toMatch(/^[a-f0-9]{64}$/);
    expect(classify()).toEqual(result);

    const changedConsent = snapshot({
      approval: {
        ...snapshot().approval!,
        expectedEffect: "A changed approved effect.",
      },
    });
    expect(classify(changedConsent).status).toBe("unavailable");

    const uniformlyUnsupportedPolicy = snapshot({
      captured: { ...snapshot().captured, audience: "room_only" },
      capsuleVersion: { ...snapshot().capsuleVersion, audience: "room_only" },
      approval: {
        ...snapshot().approval!,
        audience: "room_only",
      },
    });
    expect(classify(uniformlyUnsupportedPolicy).status).toBe("unavailable");
  });

  it("distinguishes confirmed withdrawal or supersession from unknown metadata", () => {
    const withdrawn = snapshot({
      captured: { ...snapshot().captured, status: "superseded" },
      withdrawal: {
        ...snapshot().approval!,
        id: withdrawalId,
        capsuleVersion: "2",
        decision: "withdraw",
        expectedEffect: "A later approved withdrawal purpose snapshot.",
      },
      claim: { ...snapshot().claim, currentVersion: "2" },
      capsule: { ...snapshot().capsule, currentVersion: "2" },
      capsuleVersion: { ...snapshot().capsuleVersion, version: "1" },
      currentVersionStatus: "withdrawn",
      withdrawalVersionExists: true,
    });
    const withdrawnResult = classify(withdrawn);
    expect(withdrawnResult.status).toBe("classified");
    if (withdrawnResult.status !== "classified") {
      throw new Error("Expected a confirmed withdrawal to classify.");
    }
    expect(withdrawnResult.proof.eligibility).toBe("excluded");

    const superseded = snapshot({
      claim: { ...snapshot().claim, currentVersion: "2" },
      captured: { ...snapshot().captured, status: "superseded" },
      currentVersionExists: true,
      currentVersionStatus: "current",
    });
    const supersededResult = classify(superseded);
    expect(supersededResult.status).toBe("classified");
    if (supersededResult.status !== "classified") {
      throw new Error("Expected a confirmed supersession to classify.");
    }
    expect(supersededResult.proof.eligibility).toBe("excluded");

    const supersededCaptureWithWithdrawnCurrentVersion = snapshot({
      claim: { ...snapshot().claim, currentVersion: "2" },
      captured: { ...snapshot().captured, status: "superseded" },
      currentVersionStatus: "withdrawn",
    });
    const currentWithdrawalResult = classify(
      supersededCaptureWithWithdrawnCurrentVersion,
    );
    expect(currentWithdrawalResult.status).toBe("classified");
    if (currentWithdrawalResult.status !== "classified") {
      throw new Error("Expected a withdrawn current claim to classify.");
    }
    expect(supersededCaptureWithWithdrawnCurrentVersion.captured.status).toBe(
      "superseded",
    );
    expect(
      supersededCaptureWithWithdrawnCurrentVersion.claim.currentVersion,
    ).toBe("2");
    expect(
      supersededCaptureWithWithdrawnCurrentVersion.currentVersionStatus,
    ).toBe("withdrawn");
    expect(currentWithdrawalResult.proof.eligibility).toBe("excluded");

    const currentClaimWithNewerCapsulePointer = snapshot({
      capsule: { ...snapshot().capsule, currentVersion: "2" },
    });
    const newerCapsuleResult = classify(currentClaimWithNewerCapsulePointer);
    expect(newerCapsuleResult.status).toBe("classified");
    if (newerCapsuleResult.status !== "classified") {
      throw new Error(
        "Expected a newer capsule pointer to classify as changed.",
      );
    }
    expect(currentClaimWithNewerCapsulePointer.claim.currentVersion).toBe("1");
    expect(currentClaimWithNewerCapsulePointer.captured.status).toBe("current");
    expect(currentClaimWithNewerCapsulePointer.capsule.currentVersion).toBe(
      "2",
    );
    expect(newerCapsuleResult.proof.eligibility).toBe("excluded");

    expect(
      classify(
        snapshot({
          captured: { ...snapshot().captured, status: "future_status" },
        }),
      ).status,
    ).toBe("unavailable");
    expect(classify(snapshot({ currentVersionExists: false })).status).toBe(
      "unavailable",
    );
    expect(
      classify(snapshot({ currentVersionStatus: "future_status" })).status,
    ).toBe("unavailable");
    expect(
      classify(
        snapshot({ capsule: { ...snapshot().capsule, currentVersion: "0" } }),
      ).status,
    ).toBe("unavailable");
    expect(
      classify(
        snapshot({ claim: { ...snapshot().claim, currentVersion: "0" } }),
      ).status,
    ).toBe("unavailable");
    expect(classify(snapshot({ approval: null })).status).toBe("unavailable");
    const wrongTargetWithdrawal = snapshot({
      withdrawal: {
        ...snapshot().approval!,
        id: withdrawalId,
        decision: "withdraw",
        capsuleId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      },
      withdrawalVersionExists: true,
    });
    expect(classify(wrongTargetWithdrawal).status).toBe("unavailable");
  });

  it("fails closed for scope, owner, policy, version, and manifest identity changes", () => {
    const base = snapshot();
    const unavailable = [
      snapshot({
        claim: {
          ...base.claim,
          caseId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        },
      }),
      snapshot({ claim: { ...base.claim, sourceUserId: otherOwnerId } }),
      snapshot({
        capsuleVersion: { ...base.capsuleVersion, audience: "room_only" },
      }),
      snapshot({ captured: { ...base.captured, version: "2" } }),
      snapshot({
        capsuleVersion: { ...base.capsuleVersion, expectedEffect: "different" },
      }),
    ];
    for (const value of unavailable) {
      expect(classify(value).status).toBe("unavailable");
    }
    expect(
      classify(base, candidate({ contentHash: "b".repeat(64) })).status,
    ).toBe("unavailable");
    expect(
      classify(base, candidate({ sourceId: `claim:${claimId}:v2` })).status,
    ).toBe("unavailable");
  });
});
