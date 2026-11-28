import { describe, expect, it } from "vitest";

import { privateConversationOperationAuthorityContract } from "@/server/ai/contracts/private-conversation-operation-authority";
import { modelInputVNextTaskProfiles } from "@/server/ai/contracts/model-input-vnext-task-profiles";
import {
  createPrivateContinuityDecision,
  derivePrivateOperationAuthorityBinding,
  verifyPrivateContinuityDecision,
  type PrivateContinuityOperationAuthority,
  type PrivateContinuitySourceAuthority,
} from "@/server/domain/private/private-continuity-decision";

const source = {
  fixtureNamespace: "ctx003a2b1-contract",
  ownerUserId: "00000000-0000-4000-8000-000000000001",
  threadId: "00000000-0000-4000-8000-000000000002",
  sourceMessageId: "00000000-0000-4000-8000-000000000003",
  sourceMessageVersion: 1,
  sourceAuthorType: "human",
  sourceStatus: "committed",
  contextSegmentId: "00000000-0000-4000-8000-000000000004",
  continuityEpoch: 1,
  triggerOrdinal: 1,
  futureModelUseState: "eligible",
  futureModelUseVersion: 1,
  contextAuthorityProvenance: "new_write",
  eligibilityEpoch: 1,
  authorityVersion: 1,
  lifecycleVersion: 1,
  correctionVersion: 0,
  safetyVersion: 0,
  contextMode: null,
  contextModeVersion: null,
} as const satisfies PrivateContinuitySourceAuthority;

const operation = {
  initialOperationId: "00000000-0000-4000-8000-000000000005",
  taskId: privateConversationOperationAuthorityContract.taskId,
  taskVersion:
    privateConversationOperationAuthorityContract.taskConfiguration.taskVersion,
  operationKind: privateConversationOperationAuthorityContract.operationKind,
  constraintPolicyVersion:
    privateConversationOperationAuthorityContract.constraintPolicy.id,
  confirmationPosture:
    privateConversationOperationAuthorityContract.confirmationPosture,
} as const satisfies PrivateContinuityOperationAuthority;

const current = {
  threadStatus: "active",
  contextSegmentId: source.contextSegmentId,
  continuityEpoch: source.continuityEpoch,
  eligibilityEpoch: source.eligibilityEpoch,
  authorityVersion: source.authorityVersion,
  lifecycleVersion: source.lifecycleVersion,
  correctionVersion: source.correctionVersion,
  safetyVersion: source.safetyVersion,
  contextMode: "ordinary",
  contextModeVersion: 1,
} as const;

describe("[EMO-CTX-PRI-006..014] Private continuity decision contract", () => {
  it("uses one canonical task and constraint authority without changing the vNext profile", () => {
    expect(modelInputVNextTaskProfiles.private_conversation_v3).toMatchObject({
      taskId: privateConversationOperationAuthorityContract.taskId,
      taskConfiguration:
        privateConversationOperationAuthorityContract.taskConfiguration,
      constraintPolicy:
        privateConversationOperationAuthorityContract.constraintPolicy,
    });
  });

  it("creates and verifies the closed exact-only decision", () => {
    const decision = createPrivateContinuityDecision(source, operation);

    expect(decision).toMatchObject({
      decisionSchemaVersion: "private_continuity_eligibility_decision.v1",
      decisionDigestVersion: "private_continuity_decision_digest.v1",
      contextMode: null,
      contextModeVersion: null,
      resolutionState: "resolved",
      eligibilityCeiling: "exact_only",
      policyVersion: "private_continuity_exact_only.v1",
      decisionReason: "conservative_exact_only",
      provenance: "new_writer",
    });
    expect(decision.operationBindingDigest).toMatch(/^[a-f0-9]{64}$/);
    expect(decision.decisionDigest).toMatch(/^[a-f0-9]{64}$/);
    expect(
      verifyPrivateContinuityDecision(decision, source, operation, current),
    ).toEqual({
      state: "resolved_exact_only",
      policyVersion: "private_continuity_exact_only.v1",
    });
  });

  it("[EMO-CTX-PRI-067] creates immutable v2 decisions with exact mode authority and narrows stale mode", () => {
    const modeSource = {
      ...source,
      contextMode: "current_segment_only" as const,
      contextModeVersion: 2,
    };
    const decision = createPrivateContinuityDecision(modeSource, operation);
    const modeCurrent = {
      ...current,
      contextMode: "current_segment_only" as const,
      contextModeVersion: 2,
    };

    expect(decision).toMatchObject({
      decisionSchemaVersion: "private_continuity_eligibility_decision.v2",
      decisionDigestVersion: "private_continuity_decision_digest.v2",
      contextMode: "current_segment_only",
      contextModeVersion: 2,
      resolutionState: "resolved",
      eligibilityCeiling: "exact_only",
    });
    expect(
      verifyPrivateContinuityDecision(
        decision,
        modeSource,
        operation,
        modeCurrent,
      ),
    ).toEqual({
      state: "resolved_exact_only",
      policyVersion: "private_continuity_exact_only.v1",
    });
    expect(
      verifyPrivateContinuityDecision(decision, modeSource, operation, {
        ...modeCurrent,
        contextModeVersion: 3,
      }),
    ).toEqual({ state: "unresolved", reason: "current_authority_reduced" });

    expect(decision.decisionDigest).not.toBe(
      createPrivateContinuityDecision(source, operation).decisionDigest,
    );
  });

  it("persists explicit unresolved states without widening", () => {
    expect(
      createPrivateContinuityDecision(source, operation, {
        policyAvailable: false,
      }),
    ).toMatchObject({
      resolutionState: "unresolved",
      eligibilityCeiling: null,
      policyVersion: null,
      decisionReason: "policy_unavailable",
    });
    expect(
      createPrivateContinuityDecision(source, {
        ...operation,
        taskVersion: "unknown",
      }),
    ).toMatchObject({
      resolutionState: "unresolved",
      eligibilityCeiling: null,
      decisionReason: "operation_authority_unbound",
    });
    expect(
      createPrivateContinuityDecision(
        { ...source, futureModelUseState: "legacy_unknown" },
        operation,
      ),
    ).toMatchObject({
      resolutionState: "unresolved",
      eligibilityCeiling: null,
      decisionReason: "source_authority_incomplete",
    });
  });

  it("is length-safe and binds every authority field without content", () => {
    const first = derivePrivateOperationAuthorityBinding(
      { ...source, fixtureNamespace: "a|bc" },
      operation,
    );
    const second = derivePrivateOperationAuthorityBinding(
      { ...source, fixtureNamespace: "a", ownerUserId: "bc" },
      operation,
    );

    expect(first.digest).not.toBe(second.digest);
    const serialized = JSON.stringify(
      createPrivateContinuityDecision(source, operation),
    );
    expect(serialized).not.toContain("message text");
    expect(serialized).not.toContain("contentHash");
    expect(serialized).not.toContain("moderation");
    expect(serialized).not.toContain("provider");
  });

  it("fails closed on binding, integrity, policy, and current-authority drift", () => {
    const decision = createPrivateContinuityDecision(source, operation);

    expect(
      verifyPrivateContinuityDecision(
        { ...decision, operationBindingDigest: "0".repeat(64) },
        source,
        operation,
        current,
      ),
    ).toEqual({ state: "unresolved", reason: "operation_binding_mismatch" });
    expect(
      verifyPrivateContinuityDecision(
        { ...decision, decisionDigest: "0".repeat(64) },
        source,
        operation,
        current,
      ),
    ).toEqual({ state: "unresolved", reason: "decision_integrity_mismatch" });
    expect(
      verifyPrivateContinuityDecision(decision, source, operation, {
        ...current,
        eligibilityEpoch: 2,
      }),
    ).toEqual({ state: "unresolved", reason: "current_authority_reduced" });
    expect(
      verifyPrivateContinuityDecision(
        decision,
        { ...source, sourceMessageVersion: 2 },
        operation,
        current,
      ),
    ).toEqual({ state: "unresolved", reason: "current_authority_reduced" });
    expect(
      verifyPrivateContinuityDecision(
        {
          ...decision,
        },
        {
          ...source,
          futureModelUseState: "withdrawn",
          futureModelUseVersion: 2,
        },
        operation,
        current,
      ),
    ).toEqual({ state: "unresolved", reason: "current_authority_reduced" });
    expect(
      verifyPrivateContinuityDecision(
        { ...decision, decisionSchemaVersion: "future.v2" },
        source,
        operation,
        current,
      ),
    ).toEqual({ state: "unresolved", reason: "decision_schema_unknown" });
    expect(
      verifyPrivateContinuityDecision(
        { ...decision, policyVersion: "future.v2" },
        source,
        operation,
        current,
      ),
    ).toEqual({ state: "unresolved", reason: "policy_version_unknown" });
  });
});
