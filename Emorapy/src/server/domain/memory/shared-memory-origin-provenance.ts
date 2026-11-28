import { createHash } from "node:crypto";

type Scope = Readonly<{ fixtureNamespace: string }>;
type Item = Scope &
  Readonly<{
    id: string;
    proposalId: string;
    proposalVersion: number;
    currentVersion: number;
    currentStatus: string;
    caseId: string;
    relationshipId: string;
    sourceUserId: string;
    sourceOutcomeId: string;
    sourceOutcomeVersion: number;
    target: string;
  }>;
type ItemVersion = Scope &
  Readonly<{
    itemId: string;
    version: number;
    status: string;
    proposalId: string;
    proposalVersion: number;
    target: string;
    operationId?: string;
  }>;
type Proposal = Scope &
  Readonly<{
    id: string;
    currentVersion: number;
    caseId: string;
    relationshipId: string;
    sourceUserId: string;
    sourceOutcomeId: string;
    sourceOutcomeVersion: number;
    target: string;
  }>;
type Decision = Scope &
  Readonly<{
    proposalId: string;
    proposalVersion: number;
    actorUserId: string;
    decision: string;
    operationId: string;
  }>;
type Receipt = Scope &
  Readonly<{
    id: string;
    actorUserId: string;
    commandType: string;
    targetId: string;
    resultingVersion: number;
    idempotencyKey: string;
    requestFingerprint: string;
  }>;
type Candidate = Scope & Readonly<{ caseId: string; relationshipId: string }>;

/** Checks the original source_approve receipt against its immutable Case request. */
export function classifySourceApprovalReceiptProvenance(
  input: Readonly<{
    namespace: string;
    caseId: string;
    relationshipId: string;
    proposalId: string;
    proposalVersion: number;
    sourceUserId: string;
    decisions: readonly Decision[];
    receipts: readonly Receipt[];
    candidates: readonly Candidate[];
  }>,
): "origin_matched" | "cross_case_matched" | "unknown" {
  const {
    namespace,
    caseId,
    relationshipId,
    proposalId,
    proposalVersion,
    sourceUserId,
    decisions,
    receipts,
    candidates,
  } = input;
  if (
    !namespace ||
    !caseId ||
    !relationshipId ||
    !proposalId ||
    !sourceUserId ||
    !Number.isSafeInteger(proposalVersion) ||
    proposalVersion < 1 ||
    decisions.length !== 1 ||
    receipts.length !== 1
  )
    return "unknown";
  const decision = decisions[0]!;
  const receipt = receipts[0]!;
  if (
    decision.fixtureNamespace !== namespace ||
    decision.proposalId !== proposalId ||
    decision.proposalVersion !== proposalVersion ||
    decision.actorUserId !== sourceUserId ||
    decision.decision !== "source_approve" ||
    !decision.operationId ||
    receipt.fixtureNamespace !== namespace ||
    receipt.id !== decision.operationId ||
    receipt.actorUserId !== sourceUserId ||
    receipt.commandType !== "shared_memory.decide_proposal" ||
    receipt.targetId !== proposalId ||
    receipt.resultingVersion !== proposalVersion ||
    !/^[A-Za-z0-9_-]{8,128}$/.test(receipt.idempotencyKey) ||
    !/^[a-f0-9]{64}$/.test(receipt.requestFingerprint)
  )
    return "unknown";

  const caseIds = [caseId, ...candidates.map((candidate) => candidate.caseId)];
  if (
    new Set(caseIds.map((candidateCaseId) => candidateCaseId.toLowerCase()))
      .size !== caseIds.length ||
    candidates.some(
      (candidate) =>
        !candidate.caseId ||
        candidate.fixtureNamespace !== namespace ||
        candidate.relationshipId !== relationshipId,
    )
  )
    return "unknown";
  const matches = caseIds.filter((candidateCaseId) => {
    const fingerprint = createHash("sha256")
      .update(
        JSON.stringify({
          caseId: candidateCaseId,
          proposalId,
          expectedProposalVersion: proposalVersion,
          decision: "source_approve",
          idempotencyKey: receipt.idempotencyKey,
        }),
      )
      .digest("hex");
    return fingerprint === receipt.requestFingerprint;
  });
  if (matches.length !== 1) return "unknown";
  return matches[0] === caseId ? "origin_matched" : "cross_case_matched";
}

/** Classifies request-Case evidence only; content/effect and overall consent require separate checks. */
export function classifySourceApprovalProvenance(
  input: Readonly<{
    namespace: string;
    item: Item | null;
    itemVersion: ItemVersion | null;
    proposal: Proposal | null;
    decisions: readonly Decision[];
    receipts: readonly Receipt[];
    candidates: readonly Candidate[];
  }>,
): "origin_matched" | "cross_case_matched" | "unknown" {
  const {
    namespace,
    item,
    itemVersion,
    proposal,
    decisions,
    receipts,
    candidates,
  } = input;
  if (!item || !itemVersion || !proposal) return "unknown";
  if (
    !namespace ||
    !item.id ||
    !item.proposalId ||
    !item.caseId ||
    !item.relationshipId ||
    !item.sourceUserId ||
    !item.sourceOutcomeId ||
    !Number.isSafeInteger(item.sourceOutcomeVersion) ||
    item.sourceOutcomeVersion < 1 ||
    !Number.isSafeInteger(item.proposalVersion) ||
    item.proposalVersion < 1 ||
    !Number.isSafeInteger(item.currentVersion) ||
    item.currentVersion < 1 ||
    item.target !== "case_limited_perspective" ||
    item.currentStatus !== "active" ||
    item.fixtureNamespace !== namespace ||
    itemVersion.fixtureNamespace !== namespace ||
    proposal.fixtureNamespace !== namespace ||
    itemVersion.itemId !== item.id ||
    itemVersion.version !== item.currentVersion ||
    itemVersion.status !== "active" ||
    itemVersion.proposalId !== item.proposalId ||
    itemVersion.proposalVersion !== item.proposalVersion ||
    itemVersion.target !== item.target ||
    proposal.id !== item.proposalId ||
    !Number.isSafeInteger(proposal.currentVersion) ||
    proposal.currentVersion < item.proposalVersion ||
    proposal.caseId !== item.caseId ||
    proposal.relationshipId !== item.relationshipId ||
    proposal.sourceUserId !== item.sourceUserId ||
    proposal.sourceOutcomeId !== item.sourceOutcomeId ||
    proposal.sourceOutcomeVersion !== item.sourceOutcomeVersion ||
    proposal.target !== item.target
  )
    return "unknown";
  return classifySourceApprovalReceiptProvenance({
    namespace,
    caseId: item.caseId,
    relationshipId: item.relationshipId,
    proposalId: item.proposalId,
    proposalVersion: item.proposalVersion,
    sourceUserId: item.sourceUserId,
    decisions,
    receipts,
    candidates,
  });
}
