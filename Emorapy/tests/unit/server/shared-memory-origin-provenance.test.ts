import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { z } from "zod";

import { classifySourceApprovalProvenance } from "@/server/domain/memory/shared-memory-origin-provenance";
import { decideSharedMemoryProposalRequestSchema } from "@/server/domain/memory/shared-memory-request-schemas";

const fingerprint = (caseId: string, version: number, key: string) =>
  createHash("sha256")
    .update(
      JSON.stringify({
        caseId,
        proposalId: "proposal-a",
        expectedProposalVersion: version,
        decision: "source_approve",
        idempotencyKey: key,
      }),
    )
    .digest("hex");

function fixture(caseId = "case-a", version = 2) {
  const key = "fictional-approval-key";
  return {
    namespace: "fictional",
    item: {
      id: "item-a",
      proposalId: "proposal-a",
      proposalVersion: version,
      currentVersion: 3,
      currentStatus: "active",
      caseId: "case-a",
      relationshipId: "relationship-a",
      sourceUserId: "source-a",
      sourceOutcomeId: "outcome-a",
      sourceOutcomeVersion: 1,
      target: "case_limited_perspective",
      fixtureNamespace: "fictional",
    },
    itemVersion: {
      itemId: "item-a",
      version: 3,
      status: "active",
      proposalId: "proposal-a",
      proposalVersion: version,
      target: "case_limited_perspective",
      fixtureNamespace: "fictional",
    },
    proposal: {
      id: "proposal-a",
      currentVersion: version,
      caseId: "case-a",
      relationshipId: "relationship-a",
      sourceUserId: "source-a",
      sourceOutcomeId: "outcome-a",
      sourceOutcomeVersion: 1,
      target: "case_limited_perspective",
      fixtureNamespace: "fictional",
    },
    decisions: [
      {
        proposalId: "proposal-a",
        proposalVersion: version,
        actorUserId: "source-a",
        decision: "source_approve",
        operationId: "approval-operation",
        fixtureNamespace: "fictional",
      },
    ],
    receipts: [
      {
        id: "approval-operation",
        actorUserId: "source-a",
        commandType: "shared_memory.decide_proposal",
        targetId: "proposal-a",
        resultingVersion: version,
        idempotencyKey: key,
        requestFingerprint: fingerprint(caseId, version, key),
        fixtureNamespace: "fictional",
      },
    ],
    candidates: [
      {
        caseId: "case-b",
        relationshipId: "relationship-a",
        fixtureNamespace: "fictional",
      },
    ],
  };
}

describe("fictional source approval provenance", () => {
  it("preserves the selected legacy and current source encoder shape", () => {
    const input = {
      decision: "source_approve",
      expectedProposalVersion: 2,
      idempotencyKey: "fictional-approval-key",
    };
    const legacy = z
      .object({
        expectedProposalVersion: z.number().int().positive(),
        decision: z.literal("source_approve"),
        idempotencyKey: z.string(),
      })
      .strict();
    const current = decideSharedMemoryProposalRequestSchema.safeExtend({
      idempotencyKey: z.string(),
    });
    const encode = (parsed: object) =>
      JSON.stringify({ caseId: "case-a", proposalId: "proposal-a", ...parsed });
    expect(encode(current.parse(input))).toBe(encode(legacy.parse(input)));
    expect(
      z.uuid().safeParse("A0A0A0A0-0000-4000-8000-000000000001").success,
    ).toBe(true);
  });
  it("recognizes the known numeric origin and positively matched cross-Case shapes", () => {
    expect(classifySourceApprovalProvenance(fixture())).toBe("origin_matched");
    expect(classifySourceApprovalProvenance(fixture("case-b"))).toBe(
      "cross_case_matched",
    );
    expect(
      classifySourceApprovalProvenance({
        ...fixture("case-b"),
        candidates: [],
      }),
    ).toBe("unknown");
  });

  it("does not infer a cross-Case match from incomplete or inconsistent evidence", () => {
    const base = fixture();
    const variants = [
      { ...base, item: null },
      { ...base, itemVersion: null },
      { ...base, proposal: null },
      { ...base, decisions: [] },
      { ...base, decisions: [...base.decisions, base.decisions[0]!] },
      { ...base, receipts: [] },
      { ...base, receipts: [...base.receipts, base.receipts[0]!] },
      { ...base, itemVersion: { ...base.itemVersion, proposalVersion: 3 } },
      { ...base, itemVersion: { ...base.itemVersion, version: 4 } },
      { ...base, itemVersion: { ...base.itemVersion, status: "withdrawn" } },
      { ...base, proposal: { ...base.proposal, sourceOutcomeVersion: 2 } },
      { ...base, proposal: { ...base.proposal, currentVersion: 1 } },
      {
        ...base,
        proposal: { ...base.proposal, relationshipId: "other-relationship" },
      },
      {
        ...base,
        decisions: [{ ...base.decisions[0]!, actorUserId: "partner-a" }],
      },
      {
        ...base,
        receipts: [{ ...base.receipts[0]!, actorUserId: "partner-a" }],
      },
      {
        ...base,
        receipts: [
          { ...base.receipts[0]!, commandType: "shared_memory.correct_item" },
        ],
      },
      {
        ...base,
        receipts: [{ ...base.receipts[0]!, targetId: "other-proposal" }],
      },
      { ...base, receipts: [{ ...base.receipts[0]!, resultingVersion: 4 }] },
      {
        ...base,
        receipts: [
          { ...base.receipts[0]!, requestFingerprint: "f".repeat(64) },
        ],
      },
      { ...base, receipts: [{ ...base.receipts[0]!, idempotencyKey: "" }] },
      { ...base, item: { ...base.item, fixtureNamespace: "another-fixture" } },
      { ...base, item: { ...base.item, target: "durable_shared_fact" } },
    ];
    for (const variant of variants)
      expect(classifySourceApprovalProvenance(variant)).toBe("unknown");
  });

  it("keeps partner acknowledgment and later correction separate from source approval", () => {
    const approval = fixture();
    expect(
      classifySourceApprovalProvenance({
        ...approval,
        itemVersion: { ...approval.itemVersion, operationId: "partner-ack" },
      }),
    ).toBe("origin_matched");
    const corrected = fixture("case-a", 4);
    expect(classifySourceApprovalProvenance(corrected)).toBe("origin_matched");
    expect(
      classifySourceApprovalProvenance({
        ...corrected,
        decisions: fixture().decisions,
      }),
    ).toBe("unknown");
  });

  it("ignores no unsupported or out-of-scope candidate as a proven cross-Case match", () => {
    const base = fixture("case-b");
    expect(
      classifySourceApprovalProvenance({
        ...base,
        candidates: [
          { ...base.candidates[0]!, relationshipId: "other-relationship" },
        ],
      }),
    ).toBe("unknown");
    expect(
      classifySourceApprovalProvenance({
        ...base,
        candidates: [{ ...base.candidates[0]!, fixtureNamespace: "other" }],
      }),
    ).toBe("unknown");
    expect(
      classifySourceApprovalProvenance({
        ...base,
        candidates: [base.candidates[0]!, base.candidates[0]!],
      }),
    ).toBe("unknown");
  });

  it("keeps lost original request casing unknown", () => {
    const originalCase = fixture("CASE-A");
    expect(classifySourceApprovalProvenance(originalCase)).toBe("unknown");
    expect(
      classifySourceApprovalProvenance({
        ...originalCase,
        candidates: [
          {
            caseId: "CASE-A",
            relationshipId: "relationship-a",
            fixtureNamespace: "fictional",
          },
        ],
      }),
    ).toBe("unknown");
    const originalProposal = fixture();
    const key = originalProposal.receipts[0]!.idempotencyKey;
    const requestFingerprint = createHash("sha256")
      .update(
        JSON.stringify({
          caseId: "case-a",
          proposalId: "PROPOSAL-A",
          expectedProposalVersion: 2,
          decision: "source_approve",
          idempotencyKey: key,
        }),
      )
      .digest("hex");
    expect(
      classifySourceApprovalProvenance({
        ...originalProposal,
        receipts: [{ ...originalProposal.receipts[0]!, requestFingerprint }],
      }),
    ).toBe("unknown");
  });
});
