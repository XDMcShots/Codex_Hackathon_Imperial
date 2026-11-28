import { createHash } from "node:crypto";
import { z } from "zod";

import { assessCanonicalSourceView } from "@/server/ai/conversation-runtime/canonical-source-reader";
import {
  canonicalSourceAuthorityViewSchema,
  type CanonicalSourceAuthorityView,
} from "@/server/ai/conversation-runtime/contracts/source-access";
import {
  sourceRefSchema,
  turnIdentitySchema,
  type SourceRef,
  type TurnIdentity,
} from "@/server/ai/conversation-runtime/contracts/turn";
import { contentFreeCanonicalDigest } from "@/server/ai/provider-control/provider-execution-profile";
import {
  sharedRuntimePublicationProducerDigest,
  sharedRuntimePublicationReceiptSchema,
  type SharedRuntimePublicationReceipt,
} from "@/server/domain/room/shared-runtime-publication-contract";
import {
  sharedAiSourceTimeCompatibilityRevision,
  sharedAiSourceTimeSelectorRevision,
} from "@/server/config/shared-ai-source-time-environment";
import type { SharedRuntimeAuthoritySnapshot } from "@/server/domain/room/shared-runtime-authority-read-model";
import type { SharedRuntimeSourceMetadataRow } from "@/server/domain/room/shared-runtime-source-read-model";
import { sharedRuntimeHistoryPolicyRevision } from "@/server/domain/room/shared-runtime-history-policy-store";

export type SharedRuntimeSourceMappingResult =
  | Readonly<{
      status: "mapped";
      view: CanonicalSourceAuthorityView;
    }>
  | Readonly<{
      status: "unavailable";
      reason:
        | "invalid_input"
        | "authority_changed"
        | "source_metadata_unavailable"
        | "grant_proof_not_connected"
        | "assistant_proof_not_connected";
    }>;

export type SharedRuntimeGrantCandidate = Readonly<{
  ref: SourceRef;
  row: SharedRuntimeSourceMetadataRow;
}>;

export type SharedRuntimeHumanSourceMetadataAssessment =
  | Readonly<{
      status: "eligible" | "excluded";
      ref: SourceRef;
    }>
  | Readonly<{
      status: "grant_required";
      candidate: SharedRuntimeGrantCandidate;
    }>
  | Readonly<{ status: "unavailable" }>;

export type SharedRuntimeSourceGrantProof = Readonly<{
  sourceRef: SourceRef;
  grantId: string;
  grantVersion: string;
  eligibility: "eligible" | "excluded";
  authorityDigest: string;
}>;

export type SharedRuntimeSourceClaimProof = Readonly<{
  sourceId: string;
  sourceVersion: string;
  sourceUserId: string;
  claimId: string;
  claimVersion: string;
  sourceCapsuleId: string;
  sourceCapsuleVersion: string;
  contentHash: string;
  eligibility: "eligible" | "excluded";
  authorityDigest: string;
}>;

export type SharedRuntimeSourceLegacyAssistantProof = Readonly<{
  sourceRef: SourceRef;
  interventionId: string;
  manifestId: string;
  initiatorType: string;
  taskId: "AI-SHR-CONVERSE-001" | "AI-SHR-INTERVENE-001";
  triggerType: "direct_mention" | "clarify_fact_perspective_boundary";
  triggerCandidateKey: string | null;
  invocationSourceId: string;
  selectedSourceId: string | null;
  boundaryRoomVersion: string | null;
  boundaryEligibleAt: string | null;
  claimProofs: readonly SharedRuntimeSourceClaimProof[];
  taskVersion: string;
  promptVersion: string;
  schemaVersion: string;
  sourceTimeCompatibilityRevision: string;
  sourceTimeSelectorRevision: string;
  sourceTimeSourceSetDigest: string;
  producingModelCompatibilityDigest: string;
  eligibility: "eligible" | "excluded";
  authorityDigest: string;
}>;

export type SharedRuntimeSourceNativeAssistantProof = Readonly<{
  executionKind: "conversation_runtime";
  sourceRef: SourceRef;
  interventionId: string;
  receipt: SharedRuntimePublicationReceipt;
  producingModelCompatibilityDigest: string;
  eligibility: "eligible" | "excluded";
  authorityDigest: string;
}>;

export type SharedRuntimeSourceAssistantProof =
  | SharedRuntimeSourceLegacyAssistantProof
  | SharedRuntimeSourceNativeAssistantProof;

export type SharedRuntimeSourceMappingAuthority = Pick<
  SharedRuntimeAuthoritySnapshot,
  "operation" | "authority"
>;

export type SharedRuntimeSourceMappingInput = Readonly<{
  turn: TurnIdentity;
  authority: SharedRuntimeSourceMappingAuthority;
  rows: readonly SharedRuntimeSourceMetadataRow[];
  grantProofs?: readonly SharedRuntimeSourceGrantProof[];
  assistantProofs?: readonly SharedRuntimeSourceAssistantProof[];
}>;

export type SharedRuntimeCheckpointPrefixResult =
  | Readonly<{
      status: "proven";
      throughSeq: string;
      sourceRefs: readonly SourceRef[];
      prefixDigest: string;
    }>
  | Readonly<{ status: "denied" }>
  | Readonly<{
      status: "unavailable";
      reason:
        | Extract<
            SharedRuntimeSourceMappingResult,
            { status: "unavailable" }
          >["reason"]
        | Extract<
            ReturnType<typeof assessCanonicalSourceView>,
            { status: "unavailable" }
          >["reason"]
        | "invalid_prefix";
    }>;

export type SharedRuntimeSourceClassificationEntry = Readonly<{
  ref: SourceRef;
  row: SharedRuntimeSourceMetadataRow;
  publication: "human_committed" | "assistant_published";
  eligibility:
    "eligible" | "excluded" | "grant_required" | "assistant_required";
}>;

export type SharedRuntimeSourceClassificationResult =
  | Readonly<{
      status: "classified";
      entries: readonly SharedRuntimeSourceClassificationEntry[];
    }>
  | Readonly<{
      status: "unavailable";
      reason: "authority_changed" | "source_metadata_unavailable";
    }>;

export function isSharedRuntimeAssistantTaskVersion(value: string): boolean {
  return /^\d+\.\d+\.\d+$/.test(value);
}

export function isSharedRuntimeAssistantPromptVersion(value: string): boolean {
  return /^p\d+$/.test(value);
}

export function isSharedRuntimeAssistantSchemaVersion(value: string): boolean {
  return /^\d+$/.test(value);
}

const postgresBigintMaximum = 9_223_372_036_854_775_807n;

function parsePositiveBigint(value: string | null): bigint | null {
  if (value === null || !/^[1-9][0-9]*$/.test(value)) return null;
  const parsed = BigInt(value);
  return parsed <= postgresBigintMaximum ? parsed : null;
}

function parseNonnegativeBigint(value: string | null): bigint | null {
  if (value === null || !/^(?:0|[1-9][0-9]*)$/.test(value)) return null;
  const parsed = BigInt(value);
  return parsed <= postgresBigintMaximum ? parsed : null;
}

function sameSourceRef(first: SourceRef, second: SourceRef): boolean {
  return JSON.stringify(first) === JSON.stringify(second);
}

function rowIdentity(
  row: SharedRuntimeSourceMetadataRow,
  roomId: string,
  participants: readonly string[],
): Readonly<{
  ref: SourceRef;
  publication: "human_committed" | "assistant_published";
}> | null {
  const version = parsePositiveBigint(row.version);
  const sequence = parsePositiveBigint(row.message_sequence);
  const eligibilityRevision = parseNonnegativeBigint(
    row.source_author_future_use_version,
  );
  if (
    version === null ||
    sequence === null ||
    eligibilityRevision === null ||
    row.room_id !== roomId
  ) {
    return null;
  }
  if (eligibilityRevision === 0n && !isExactLegacyUnknown(row)) return null;

  let author: SourceRef["author"];
  let publication: "human_committed" | "assistant_published";
  if (row.author_type === "human") {
    if (
      row.author_user_id === null ||
      !participants.includes(row.author_user_id) ||
      row.message_type !== "human"
    ) {
      return null;
    }
    author = { kind: "human", actorId: row.author_user_id };
    publication = "human_committed";
  } else if (row.author_type === "shared_facilitator") {
    if (
      row.author_user_id !== null ||
      row.message_type !== "facilitator_intervention" ||
      row.facilitator_requested
    ) {
      return null;
    }
    author = { kind: "assistant", actorId: null };
    publication = "assistant_published";
  } else {
    return null;
  }

  const parsed = sourceRefSchema.safeParse({
    threadId: roomId,
    sourceId: row.id,
    revision: version.toString(),
    seq: sequence.toString(),
    author,
    eligibilityRevision: eligibilityRevision.toString(),
  });
  if (!parsed.success) return null;
  return { ref: parsed.data, publication };
}

function isExactLegacyUnknown(row: SharedRuntimeSourceMetadataRow): boolean {
  return (
    row.status === "saved" &&
    row.creation_shared_ai_use_class === "legacy_unknown" &&
    row.source_author_future_use_version === "0" &&
    row.source_author_future_use_state === "legacy_unknown" &&
    row.retrospective_grant_id === null &&
    row.retrospective_grant_version === null &&
    row.future_shared_ai_use_status === "legacy_unknown" &&
    row.source_time_compatibility_revision === "0" &&
    row.producing_model_compatibility_digest === null &&
    (row.source_time_migration_provenance === "legacy_backfill" ||
      row.source_time_migration_provenance === "legacy_writer")
  );
}

function sourceEligibility(
  row: SharedRuntimeSourceMetadataRow,
):
  | "eligible"
  | "excluded"
  | "assistant_proof_not_connected"
  | "grant_proof_not_connected"
  | "source_metadata_unavailable" {
  if (isExactLegacyUnknown(row)) return "excluded";

  if (
    row.status !== "saved" ||
    row.creation_shared_ai_use_class === null ||
    !["ordinary_allowed", "ordinary_prohibited"].includes(
      row.creation_shared_ai_use_class,
    ) ||
    row.source_author_future_use_version === null ||
    parsePositiveBigint(row.source_author_future_use_version) === null ||
    !["eligible", "withdrawn", "deleted_or_ineligible"].includes(
      row.source_author_future_use_state ?? "",
    ) ||
    !["eligible", "prohibited"].includes(
      row.future_shared_ai_use_status ?? "",
    ) ||
    row.charter_version_at_creation === null ||
    parsePositiveBigint(row.charter_version_at_creation) === null ||
    row.source_time_compatibility_revision !==
      String(sharedAiSourceTimeCompatibilityRevision) ||
    row.source_time_migration_provenance !== "new_write"
  ) {
    return "source_metadata_unavailable";
  }

  if (
    (row.invalidated_at === null) !==
    (row.invalidated_by_operation_id === null)
  ) {
    return "source_metadata_unavailable";
  }
  if (
    row.invalidated_at !== null ||
    row.source_author_future_use_state === "withdrawn" ||
    row.source_author_future_use_state === "deleted_or_ineligible" ||
    row.future_shared_ai_use_status === "prohibited"
  ) {
    return "excluded";
  }
  if (
    row.creation_shared_ai_use_class === "ordinary_prohibited" &&
    row.retrospective_grant_id === null &&
    row.retrospective_grant_version === null
  ) {
    return "excluded";
  }
  if (
    row.creation_shared_ai_use_class === "ordinary_prohibited" ||
    row.retrospective_grant_id !== null ||
    row.retrospective_grant_version !== null
  ) {
    return "grant_proof_not_connected";
  }

  if (row.author_type === "human") {
    return row.producing_model_compatibility_digest === null
      ? "eligible"
      : "source_metadata_unavailable";
  }
  if (
    row.author_type === "shared_facilitator" &&
    row.producing_model_compatibility_digest !== null
  ) {
    return "assistant_proof_not_connected";
  }
  return "source_metadata_unavailable";
}

function isExactGrantCandidate(
  row: SharedRuntimeSourceMetadataRow,
  ref: SourceRef,
): boolean {
  return (
    row.author_type === "human" &&
    row.author_user_id !== null &&
    ref.author.kind === "human" &&
    ref.author.actorId === row.author_user_id &&
    row.message_type === "human" &&
    row.status === "saved" &&
    row.creation_shared_ai_use_class === "ordinary_prohibited" &&
    row.source_author_future_use_state === "eligible" &&
    row.source_author_future_use_version !== null &&
    parsePositiveBigint(row.source_author_future_use_version) !== null &&
    row.future_shared_ai_use_status === "eligible" &&
    row.invalidated_at === null &&
    row.invalidated_by_operation_id === null &&
    row.retrospective_grant_id !== null &&
    row.retrospective_grant_version !== null &&
    parsePositiveBigint(row.retrospective_grant_version) !== null &&
    row.source_time_compatibility_revision ===
      String(sharedAiSourceTimeCompatibilityRevision) &&
    row.source_time_migration_provenance === "new_write" &&
    row.producing_model_compatibility_digest === null
  );
}

/** Classifies one human source row using the same rules as the active mapper. */
export function assessSharedRuntimeHumanSourceMetadataRow(
  row: SharedRuntimeSourceMetadataRow,
  input: Readonly<{
    fixtureNamespace: string;
    caseId: string;
    roomId: string;
    participantUserIds: readonly string[];
  }>,
): SharedRuntimeHumanSourceMetadataAssessment {
  if (
    row.fixture_namespace !== input.fixtureNamespace ||
    row.case_id !== input.caseId
  ) {
    return { status: "unavailable" };
  }
  const identity = rowIdentity(row, input.roomId, input.participantUserIds);
  if (identity === null || identity.publication !== "human_committed") {
    return { status: "unavailable" };
  }
  const eligibility = sourceEligibility(row);
  if (
    eligibility === "source_metadata_unavailable" ||
    eligibility === "assistant_proof_not_connected"
  ) {
    return { status: "unavailable" };
  }
  if (eligibility === "grant_proof_not_connected") {
    if (!isExactGrantCandidate(row, identity.ref)) {
      return { status: "unavailable" };
    }
    return {
      status: "grant_required",
      candidate: { ref: identity.ref, row },
    };
  }
  return { status: eligibility, ref: identity.ref };
}

export function collectSharedRuntimeGrantCandidates(
  input: Pick<SharedRuntimeSourceMappingInput, "turn" | "authority" | "rows">,
): readonly SharedRuntimeGrantCandidate[] {
  const classification = classifySharedRuntimeSourceMetadata(input);
  if (classification.status !== "classified") return [];
  return classification.entries.flatMap((entry) =>
    entry.eligibility === "grant_required"
      ? [{ row: entry.row, ref: entry.ref }]
      : [],
  );
}

function isNativeAssistantProof(
  proof: SharedRuntimeSourceAssistantProof,
): proof is SharedRuntimeSourceNativeAssistantProof {
  return "executionKind" in proof;
}

function validNativeAssistantProof(
  proof: SharedRuntimeSourceNativeAssistantProof,
  sourceRef: SourceRef,
  row: SharedRuntimeSourceMetadataRow,
  operation: SharedRuntimeAuthoritySnapshot["operation"],
): boolean {
  const parsedReceipt = sharedRuntimePublicationReceiptSchema.safeParse(
    proof.receipt,
  );
  if (!parsedReceipt.success) return false;
  const receipt = parsedReceipt.data;
  const readThrough = operation.readThroughSeq;
  return (
    proof.executionKind === "conversation_runtime" &&
    sameSourceRef(proof.sourceRef, sourceRef) &&
    proof.interventionId === receipt.operationId &&
    proof.producingModelCompatibilityDigest ===
      sharedRuntimePublicationProducerDigest(receipt) &&
    row.producing_model_compatibility_digest ===
      proof.producingModelCompatibilityDigest &&
    /^[a-f0-9]{64}$/.test(proof.authorityDigest) &&
    (proof.eligibility === "eligible" || proof.eligibility === "excluded") &&
    receipt.fixtureNamespace === operation.fixtureNamespace &&
    receipt.caseId === operation.caseId &&
    receipt.roomId === operation.roomId &&
    receipt.relationshipId === operation.relationshipId &&
    JSON.stringify([...receipt.participantUserIds].sort()) ===
      JSON.stringify([...operation.participantUserIds].sort()) &&
    receipt.epoch === operation.epoch.toString() &&
    receipt.historyPolicyRevision === operation.historyPolicyRevision &&
    receipt.historyStartSequence ===
      operation.historyStartSequence.toString() &&
    readThrough !== null &&
    BigInt(receipt.readThroughSeq) <= readThrough &&
    receipt.outputMessageId === row.id &&
    receipt.outputRevision === row.version &&
    receipt.outputSequence === row.message_sequence &&
    receipt.outputEligibilityRevision ===
      row.source_author_future_use_version &&
    sameSourceRef(receipt.output, sourceRef)
  );
}

function sourceMetadataForDigest(row: SharedRuntimeSourceMetadataRow) {
  return {
    id: row.id,
    fixtureNamespace: row.fixture_namespace,
    caseId: row.case_id,
    roomId: row.room_id,
    authorType: row.author_type,
    authorUserId: row.author_user_id,
    messageType: row.message_type,
    facilitatorRequested: row.facilitator_requested,
    messageSequence: row.message_sequence,
    roomVersion: row.room_version,
    status: row.status,
    version: row.version,
    invalidatedAt: row.invalidated_at,
    invalidatedByOperationId: row.invalidated_by_operation_id,
    charterVersionAtCreation: row.charter_version_at_creation,
    creationSharedAiUseClass: row.creation_shared_ai_use_class,
    sourceAuthorFutureUseVersion: row.source_author_future_use_version,
    sourceAuthorFutureUseState: row.source_author_future_use_state,
    retrospectiveGrantId: row.retrospective_grant_id,
    retrospectiveGrantVersion: row.retrospective_grant_version,
    futureSharedAiUseStatus: row.future_shared_ai_use_status,
    sourceTimeCompatibilityRevision: row.source_time_compatibility_revision,
    producingModelCompatibilityDigest: row.producing_model_compatibility_digest,
    sourceTimeMigrationProvenance: row.source_time_migration_provenance,
  };
}

/** Performs the single complete metadata pass shared by proof readers and mapper. */
export function classifySharedRuntimeSourceMetadata(
  input: Pick<SharedRuntimeSourceMappingInput, "turn" | "authority" | "rows">,
): SharedRuntimeSourceClassificationResult {
  const { turn, authority, rows } = input;
  const operation = authority.operation;
  const historyStartSequence = operation.historyStartSequence;
  const readThroughSequence = parsePositiveBigint(turn.readThroughSeq);
  const triggerSequence = parsePositiveBigint(turn.trigger.source.seq);
  const executionAuthorityDigest = operation.executionAuthorityDigest;
  const participants = [...operation.participantUserIds].sort();
  const turnParticipants = [...turn.participants].sort();

  if (
    turn.mode !== "shared" ||
    turn.threadId !== operation.roomId ||
    turn.operationId !== operation.operationId ||
    turn.actorId !== operation.actorUserId ||
    turn.epoch !== operation.epoch.toString() ||
    turn.runtimeRevision !== operation.runtimeRevision ||
    turn.policyRevision !== operation.policyRevision ||
    turn.trigger.source.sourceId !== operation.sourceMessageId ||
    turn.authority.fence !== operation.fence?.toString() ||
    turn.authority.continuityEpoch !== operation.epoch.toString() ||
    turn.authority.membershipRevision !==
      operation.membershipRevision?.toString() ||
    turn.authority.eligibilityRevision !==
      operation.eligibilityRevision?.toString() ||
    turn.readThroughSeq !== operation.readThroughSeq?.toString() ||
    operation.historyPolicyRevision !== sharedRuntimeHistoryPolicyRevision ||
    (operation.state !== "preparing" && operation.state !== "effect_pending") ||
    operation.fence === null ||
    operation.readThroughSeq === null ||
    operation.membershipRevision === null ||
    operation.eligibilityRevision === null ||
    executionAuthorityDigest === null ||
    historyStartSequence <= 0n ||
    readThroughSequence === null ||
    triggerSequence === null ||
    historyStartSequence > readThroughSequence ||
    triggerSequence < historyStartSequence ||
    triggerSequence > readThroughSequence ||
    participants.length !== 2 ||
    new Set(participants).size !== 2 ||
    participants.some(
      (participant, index) => participant !== turnParticipants[index],
    )
  ) {
    return { status: "unavailable", reason: "authority_changed" };
  }

  const entries: SharedRuntimeSourceClassificationEntry[] = [];
  let previousSequence: bigint | null = null;
  const seenIds = new Set<string>();
  const seenSequences = new Set<string>();
  let triggerMetadataCount = 0;
  const orderedRows = [...rows].sort((first, second) => {
    const firstSequence = parsePositiveBigint(first.message_sequence);
    const secondSequence = parsePositiveBigint(second.message_sequence);
    if (firstSequence === null || secondSequence === null) return 0;
    return firstSequence < secondSequence
      ? -1
      : firstSequence > secondSequence
        ? 1
        : 0;
  });

  for (const row of orderedRows) {
    const identity = rowIdentity(row, turn.threadId, participants);
    if (
      identity === null ||
      row.fixture_namespace !== operation.fixtureNamespace ||
      row.case_id !== operation.caseId
    ) {
      return { status: "unavailable", reason: "source_metadata_unavailable" };
    }
    const sequence = BigInt(identity.ref.seq);
    if (
      sequence < historyStartSequence ||
      sequence > readThroughSequence ||
      seenIds.has(identity.ref.sourceId) ||
      seenSequences.has(identity.ref.seq) ||
      (previousSequence !== null && sequence <= previousSequence)
    ) {
      return { status: "unavailable", reason: "source_metadata_unavailable" };
    }
    previousSequence = sequence;
    seenIds.add(identity.ref.sourceId);
    seenSequences.add(identity.ref.seq);

    const sourceStatus = sourceEligibility(row);
    if (sourceStatus === "source_metadata_unavailable") {
      return { status: "unavailable", reason: "source_metadata_unavailable" };
    }
    if (
      sourceStatus === "grant_proof_not_connected" &&
      !isExactGrantCandidate(row, identity.ref)
    ) {
      return { status: "unavailable", reason: "source_metadata_unavailable" };
    }
    if (sameSourceRef(identity.ref, turn.trigger.source)) {
      triggerMetadataCount += 1;
      if (
        identity.publication !== "human_committed" ||
        sourceStatus !== "eligible"
      ) {
        return { status: "unavailable", reason: "authority_changed" };
      }
    }
    entries.push({
      row,
      ref: identity.ref,
      publication: identity.publication,
      eligibility:
        sourceStatus === "grant_proof_not_connected"
          ? "grant_required"
          : sourceStatus === "assistant_proof_not_connected"
            ? "assistant_required"
            : sourceStatus,
    });
  }

  if (triggerMetadataCount !== 1) {
    return { status: "unavailable", reason: "authority_changed" };
  }
  return { status: "classified", entries };
}

export function mapSharedRuntimeSourceView(
  input: SharedRuntimeSourceMappingInput,
): SharedRuntimeSourceMappingResult {
  const { turn, authority } = input;
  const operation = authority.operation;
  const historyStartSequence = operation.historyStartSequence;
  const executionAuthorityDigest = operation.executionAuthorityDigest;
  const participants = [...operation.participantUserIds].sort();
  const classification = classifySharedRuntimeSourceMetadata(input);
  if (classification.status !== "classified") return classification;

  const metadata: CanonicalSourceAuthorityView["sources"] = [];
  let triggerEligible = false;
  let unresolvedGrantProof = false;
  let unresolvedAssistantProof = false;
  let matchedGrantProofCount = 0;
  let matchedAssistantProofCount = 0;
  const usedGrantProofs: SharedRuntimeSourceGrantProof[] = [];
  const usedAssistantProofs: SharedRuntimeSourceAssistantProof[] = [];
  const classificationEntriesBySourceId = new Map(
    classification.entries.map((entry) => [entry.ref.sourceId, entry]),
  );
  const grantProofsBySourceId = new Map<
    string,
    SharedRuntimeSourceGrantProof
  >();
  const assistantProofsBySourceId = new Map<
    string,
    SharedRuntimeSourceAssistantProof
  >();
  for (const proof of input.grantProofs ?? []) {
    if (grantProofsBySourceId.has(proof.sourceRef.sourceId)) {
      unresolvedGrantProof = true;
      continue;
    }
    grantProofsBySourceId.set(proof.sourceRef.sourceId, proof);
  }
  for (const proof of input.assistantProofs ?? []) {
    if (isNativeAssistantProof(proof)) {
      const entry = classificationEntriesBySourceId.get(
        proof.sourceRef.sourceId,
      );
      if (
        !entry ||
        entry.eligibility !== "assistant_required" ||
        !validNativeAssistantProof(proof, entry.ref, entry.row, operation) ||
        assistantProofsBySourceId.has(proof.sourceRef.sourceId)
      ) {
        unresolvedAssistantProof = true;
        continue;
      }
      assistantProofsBySourceId.set(proof.sourceRef.sourceId, proof);
      continue;
    }
    const claimProofIds = new Set(
      proof.claimProofs.map(
        ({ sourceId, claimVersion }) => `${sourceId}:${claimVersion}`,
      ),
    );
    const claimOwners = new Set(
      proof.claimProofs.map(({ sourceUserId }) => sourceUserId),
    );
    const isConverseProof =
      proof.taskId === "AI-SHR-CONVERSE-001" &&
      proof.initiatorType === "participant" &&
      proof.triggerType === "direct_mention" &&
      proof.triggerCandidateKey === null &&
      proof.selectedSourceId === null &&
      proof.boundaryRoomVersion === null &&
      proof.boundaryEligibleAt === null &&
      proof.claimProofs.length === 0;
    const isGuideProof =
      proof.taskId === "AI-SHR-INTERVENE-001" &&
      proof.initiatorType === "participant" &&
      proof.triggerType === "clarify_fact_perspective_boundary" &&
      proof.triggerCandidateKey !== null &&
      /^[a-f0-9]{64}$/.test(proof.triggerCandidateKey) &&
      /^[0-9a-f-]{36}$/i.test(proof.invocationSourceId) &&
      proof.selectedSourceId !== null &&
      /^[0-9a-f-]{36}$/i.test(proof.selectedSourceId) &&
      parsePositiveBigint(proof.boundaryRoomVersion) !== null &&
      proof.boundaryEligibleAt === null &&
      proof.claimProofs.length >= 2 &&
      claimProofIds.size === proof.claimProofs.length &&
      participants.every((participant) => claimOwners.has(participant)) &&
      proof.claimProofs.every(
        (claim) =>
          /^[0-9a-f-]{36}$/i.test(claim.sourceUserId) &&
          /^[0-9a-f-]{36}$/i.test(claim.claimId) &&
          /^[0-9a-f-]{36}$/i.test(claim.sourceCapsuleId) &&
          parsePositiveBigint(claim.sourceVersion) !== null &&
          parsePositiveBigint(claim.claimVersion) !== null &&
          parsePositiveBigint(claim.sourceCapsuleVersion) !== null &&
          claim.sourceVersion === claim.claimVersion &&
          /^[a-f0-9]{64}$/.test(claim.contentHash) &&
          claim.sourceId === `claim:${claim.claimId}:v${claim.claimVersion}` &&
          ["eligible", "excluded"].includes(claim.eligibility) &&
          /^[a-f0-9]{64}$/.test(claim.authorityDigest),
      );
    if (!isConverseProof && !isGuideProof) {
      unresolvedAssistantProof = true;
      continue;
    }
    if (assistantProofsBySourceId.has(proof.sourceRef.sourceId)) {
      unresolvedAssistantProof = true;
      continue;
    }
    assistantProofsBySourceId.set(proof.sourceRef.sourceId, proof);
  }

  for (const entry of classification.entries) {
    const { row, ref } = entry;
    let eligibility: "eligible" | "excluded" = "excluded";
    if (entry.eligibility === "eligible" || entry.eligibility === "excluded") {
      eligibility = entry.eligibility;
    } else if (entry.eligibility === "grant_required") {
      const proof = grantProofsBySourceId.get(row.id);
      if (
        !proof ||
        !sameSourceRef(proof.sourceRef, ref) ||
        proof.grantId !== row.retrospective_grant_id ||
        proof.grantVersion !== row.retrospective_grant_version ||
        !["eligible", "excluded"].includes(proof.eligibility) ||
        !/^[a-f0-9]{64}$/.test(proof.authorityDigest)
      ) {
        unresolvedGrantProof = true;
      } else {
        matchedGrantProofCount += 1;
        eligibility = proof.eligibility;
        usedGrantProofs.push(proof);
      }
    } else {
      const proof = assistantProofsBySourceId.get(row.id);
      if (!proof || !sameSourceRef(proof.sourceRef, ref)) {
        unresolvedAssistantProof = true;
      } else if (isNativeAssistantProof(proof)) {
        if (!validNativeAssistantProof(proof, ref, row, operation)) {
          unresolvedAssistantProof = true;
        } else {
          matchedAssistantProofCount += 1;
          eligibility = proof.eligibility;
          usedAssistantProofs.push(proof);
        }
      } else {
        if (
          !["AI-SHR-CONVERSE-001", "AI-SHR-INTERVENE-001"].includes(
            proof.taskId,
          ) ||
          proof.producingModelCompatibilityDigest !==
            row.producing_model_compatibility_digest ||
          proof.sourceTimeCompatibilityRevision !==
            String(sharedAiSourceTimeCompatibilityRevision) ||
          proof.sourceTimeSelectorRevision !==
            sharedAiSourceTimeSelectorRevision ||
          !/^[a-f0-9]{64}$/.test(proof.sourceTimeSourceSetDigest) ||
          !/^[a-f0-9]{64}$/.test(proof.producingModelCompatibilityDigest) ||
          !/^[a-f0-9]{64}$/.test(proof.authorityDigest) ||
          !isSharedRuntimeAssistantTaskVersion(proof.taskVersion) ||
          !isSharedRuntimeAssistantPromptVersion(proof.promptVersion) ||
          !isSharedRuntimeAssistantSchemaVersion(proof.schemaVersion) ||
          !/^[0-9a-f-]{36}$/.test(proof.interventionId) ||
          !/^[0-9a-f-]{36}$/.test(proof.manifestId) ||
          !["eligible", "excluded"].includes(proof.eligibility)
        ) {
          unresolvedAssistantProof = true;
        } else {
          matchedAssistantProofCount += 1;
          eligibility = proof.eligibility;
          usedAssistantProofs.push(proof);
        }
      }
    }
    if (sameSourceRef(ref, turn.trigger.source)) {
      triggerEligible = eligibility === "eligible";
    }
    metadata.push({
      ref,
      epoch: operation.epoch.toString(),
      publication: entry.publication,
      provenance: isExactLegacyUnknown(row) ? "legacy_unknown" : "native",
      eligibility,
    });
  }

  if (
    unresolvedGrantProof ||
    matchedGrantProofCount !== (input.grantProofs ?? []).length
  ) {
    return { status: "unavailable", reason: "grant_proof_not_connected" };
  }
  if (
    unresolvedAssistantProof ||
    matchedAssistantProofCount !== (input.assistantProofs ?? []).length
  ) {
    return {
      status: "unavailable",
      reason: "assistant_proof_not_connected",
    };
  }
  if (!triggerEligible) {
    return { status: "unavailable", reason: "authority_changed" };
  }

  const legacyAssistantProofs = usedAssistantProofs.filter(
    (proof): proof is SharedRuntimeSourceLegacyAssistantProof =>
      !isNativeAssistantProof(proof),
  );
  const nativeAssistantProofs = usedAssistantProofs.filter(
    isNativeAssistantProof,
  );
  const legacyAssistantAuthorityProofs = legacyAssistantProofs.map((proof) => ({
    sourceRef: proof.sourceRef,
    interventionId: proof.interventionId,
    manifestId: proof.manifestId,
    taskId: proof.taskId,
    initiatorType: proof.initiatorType,
    triggerType: proof.triggerType,
    triggerCandidateKey: proof.triggerCandidateKey,
    invocationSourceId: proof.invocationSourceId,
    selectedSourceId: proof.selectedSourceId,
    boundaryRoomVersion: proof.boundaryRoomVersion,
    boundaryEligibleAt: proof.boundaryEligibleAt,
    claimProofs: proof.claimProofs,
    taskVersion: proof.taskVersion,
    promptVersion: proof.promptVersion,
    schemaVersion: proof.schemaVersion,
    sourceTimeCompatibilityRevision: proof.sourceTimeCompatibilityRevision,
    sourceTimeSelectorRevision: proof.sourceTimeSelectorRevision,
    sourceTimeSourceSetDigest: proof.sourceTimeSourceSetDigest,
    producingModelCompatibilityDigest: proof.producingModelCompatibilityDigest,
    eligibility: proof.eligibility,
    authorityDigest: proof.authorityDigest,
  }));
  const sharedDigestFields = {
    operationId: operation.operationId,
    roomId: operation.roomId,
    caseId: operation.caseId,
    relationshipId: operation.relationshipId,
    participantUserIds: participants,
    historyPolicyRevision: operation.historyPolicyRevision,
    historyStartSequence: historyStartSequence.toString(),
    epoch: operation.epoch.toString(),
    executionAuthorityDigest,
    sourceMetadata: classification.entries.map(({ row }) =>
      sourceMetadataForDigest(row),
    ),
    grantAuthorityProofs: usedGrantProofs.map((proof) => ({
      sourceRef: proof.sourceRef,
      grantId: proof.grantId,
      grantVersion: proof.grantVersion,
      eligibility: proof.eligibility,
      authorityDigest: proof.authorityDigest,
    })),
    assistantAuthorityProofs: legacyAssistantAuthorityProofs,
  };
  const digestInput =
    nativeAssistantProofs.length === 0
      ? {
          schemaVersion: "shared_source_authority/3",
          ...sharedDigestFields,
        }
      : {
          schemaVersion: "shared_source_authority/4",
          ...sharedDigestFields,
          nativeAssistantAuthorityProofs: nativeAssistantProofs.map(
            (proof) => ({
              sourceRef: proof.sourceRef,
              interventionId: proof.interventionId,
              receipt: proof.receipt,
              producingModelCompatibilityDigest:
                proof.producingModelCompatibilityDigest,
              eligibility: proof.eligibility,
              authorityDigest: proof.authorityDigest,
            }),
          ),
        };
  const domainAuthorityDigest = createHash("sha256")
    .update(JSON.stringify(digestInput))
    .digest("hex");
  const parsedView = canonicalSourceAuthorityViewSchema.safeParse({
    schemaVersion: "source_authority_view/1",
    threadId: operation.roomId,
    mode: "shared",
    epoch: operation.epoch.toString(),
    ownerId: null,
    relationshipId: operation.relationshipId,
    participants,
    authority: turn.authority,
    domainAuthorityDigest,
    availableThroughSeq: turn.readThroughSeq,
    completeness: "complete",
    sources: metadata,
  });
  if (!parsedView.success) {
    return { status: "unavailable", reason: "source_metadata_unavailable" };
  }
  return { status: "mapped", view: parsedView.data };
}

const sharedRuntimeCheckpointPrefixInputSchema = z
  .object({
    mappingInput: z.custom<SharedRuntimeSourceMappingInput>(
      isSharedRuntimeSourceMappingInput,
    ),
    principalId: z.string().min(1),
    throughSeq: z.string().regex(/^(?:0|[1-9][0-9]*)$/),
  })
  .strict();

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isRecordArray(
  value: unknown,
): value is readonly Record<string, unknown>[] {
  return Array.isArray(value) && value.every(isRecord);
}

function isSharedRuntimeSourceMappingInput(
  value: unknown,
): value is SharedRuntimeSourceMappingInput {
  if (
    !isRecord(value) ||
    !turnIdentitySchema.safeParse(value.turn).success ||
    !isRecord(value.authority) ||
    !isRecord(value.authority.operation) ||
    !isRecord(value.authority.authority) ||
    !isRecordArray(value.rows)
  ) {
    return false;
  }
  if (value.grantProofs !== undefined && !isRecordArray(value.grantProofs)) {
    return false;
  }
  if (
    value.assistantProofs !== undefined &&
    !isRecordArray(value.assistantProofs)
  ) {
    return false;
  }
  return true;
}

function captureSharedRuntimeSourceMappingInput(
  value: unknown,
): SharedRuntimeSourceMappingInput | null {
  if (!isSharedRuntimeSourceMappingInput(value)) return null;
  try {
    return freezeCapturedValue(
      structuredClone({
        turn: value.turn,
        authority: {
          operation: value.authority.operation,
          authority: value.authority.authority,
        },
        rows: value.rows,
        ...(value.grantProofs === undefined
          ? {}
          : { grantProofs: value.grantProofs }),
        ...(value.assistantProofs === undefined
          ? {}
          : { assistantProofs: value.assistantProofs }),
      }),
    );
  } catch {
    return null;
  }
}

function freezeCapturedValue<T>(value: T): T {
  const seen = new WeakSet<object>();
  const visit = (captured: unknown): void => {
    if (
      typeof captured !== "object" ||
      captured === null ||
      seen.has(captured)
    ) {
      return;
    }
    seen.add(captured);
    Object.freeze(captured);
    if (Array.isArray(captured)) {
      for (const child of captured) visit(child);
    } else {
      for (const child of Object.values(captured)) visit(child);
    }
  };
  visit(value);
  return value;
}

function compareSourceSequence(
  left: Readonly<{ sourceRef: SourceRef }>,
  right: Readonly<{ sourceRef: SourceRef }>,
): number {
  const leftSequence = BigInt(left.sourceRef.seq);
  const rightSequence = BigInt(right.sourceRef.seq);
  if (leftSequence < rightSequence) return -1;
  if (leftSequence > rightSequence) return 1;
  return left.sourceRef.sourceId.localeCompare(right.sourceRef.sourceId);
}

export function proveSharedRuntimeCheckpointPrefix(
  untrustedInput: unknown,
): SharedRuntimeCheckpointPrefixResult {
  let capturedInput: unknown;
  try {
    capturedInput = structuredClone(untrustedInput);
  } catch {
    return { status: "unavailable", reason: "invalid_input" };
  }

  let parsedInput: ReturnType<
    typeof sharedRuntimeCheckpointPrefixInputSchema.safeParse
  >;
  try {
    parsedInput =
      sharedRuntimeCheckpointPrefixInputSchema.safeParse(capturedInput);
  } catch {
    return { status: "unavailable", reason: "invalid_input" };
  }
  if (!parsedInput.success) {
    return { status: "unavailable", reason: "invalid_input" };
  }

  const capturedMappingInput = captureSharedRuntimeSourceMappingInput(
    parsedInput.data.mappingInput,
  );
  if (capturedMappingInput === null) {
    return { status: "unavailable", reason: "invalid_input" };
  }
  let captured: Readonly<{
    mappingInput: SharedRuntimeSourceMappingInput;
    principalId: string;
    throughSeq: string;
  }>;
  try {
    captured = freezeCapturedValue({
      mappingInput: capturedMappingInput,
      principalId: parsedInput.data.principalId,
      throughSeq: parsedInput.data.throughSeq,
    });
  } catch {
    return { status: "unavailable", reason: "invalid_input" };
  }
  const { mappingInput, principalId, throughSeq } = captured;
  if (mappingInput.turn.mode !== "shared") return { status: "denied" };
  if (principalId !== mappingInput.turn.actorId) return { status: "denied" };

  const parsedThroughSequence = parsePositiveBigint(throughSeq);
  if (parsedThroughSequence === null) {
    return { status: "unavailable", reason: "invalid_prefix" };
  }

  try {
    const mapped = mapSharedRuntimeSourceView(mappingInput);
    if (mapped.status !== "mapped") {
      return { status: "unavailable", reason: mapped.reason };
    }

    const assessment = assessCanonicalSourceView(
      { principalId, turn: mappingInput.turn },
      mapped.view,
    );
    if (assessment.status === "denied") return { status: "denied" };
    if (assessment.status === "unavailable") {
      return { status: "unavailable", reason: assessment.reason };
    }

    const operation = mappingInput.authority.operation;
    const readThroughSequence = parsePositiveBigint(
      mappingInput.turn.readThroughSeq,
    );
    const triggerSequence = parsePositiveBigint(
      mappingInput.turn.trigger.source.seq,
    );
    if (
      readThroughSequence === null ||
      triggerSequence === null ||
      parsedThroughSequence > readThroughSequence ||
      parsedThroughSequence >= triggerSequence
    ) {
      return { status: "unavailable", reason: "invalid_prefix" };
    }

    const matchingBoundaryRows = mappingInput.rows.filter(
      (row) => row.message_sequence === throughSeq,
    );
    if (matchingBoundaryRows.length !== 1) {
      return { status: "unavailable", reason: "invalid_prefix" };
    }

    const prefixRows = mappingInput.rows
      .filter((row) => {
        const sequence = parsePositiveBigint(row.message_sequence);
        return sequence !== null && sequence <= parsedThroughSequence;
      })
      .sort((left, right) => {
        const leftSequence = parsePositiveBigint(left.message_sequence);
        const rightSequence = parsePositiveBigint(right.message_sequence);
        if (leftSequence === null || rightSequence === null) return 0;
        if (leftSequence < rightSequence) return -1;
        if (leftSequence > rightSequence) return 1;
        return left.id.localeCompare(right.id);
      });
    const prefixCanonicalSources = mapped.view.sources.filter(
      ({ ref }) => BigInt(ref.seq) <= parsedThroughSequence,
    );
    const sourceRefs = assessment.eligibleRefs
      .filter((ref) => BigInt(ref.seq) <= parsedThroughSequence)
      .map((ref) => structuredClone(ref));
    if (sourceRefs.length === 0) {
      return { status: "unavailable", reason: "invalid_prefix" };
    }

    const prefixGrantProofs = (mappingInput.grantProofs ?? [])
      .filter(({ sourceRef }) => BigInt(sourceRef.seq) <= parsedThroughSequence)
      .sort(compareSourceSequence)
      .map((proof) => ({
        sourceRef: proof.sourceRef,
        grantId: proof.grantId,
        grantVersion: proof.grantVersion,
        eligibility: proof.eligibility,
        authorityDigest: proof.authorityDigest,
      }));
    const prefixAssistantProofs = (mappingInput.assistantProofs ?? [])
      .filter(({ sourceRef }) => BigInt(sourceRef.seq) <= parsedThroughSequence)
      .filter(
        (proof): proof is SharedRuntimeSourceLegacyAssistantProof =>
          !isNativeAssistantProof(proof),
      )
      .sort(compareSourceSequence)
      .map((proof) => ({
        sourceRef: proof.sourceRef,
        interventionId: proof.interventionId,
        manifestId: proof.manifestId,
        initiatorType: proof.initiatorType,
        taskId: proof.taskId,
        triggerType: proof.triggerType,
        triggerCandidateKey: proof.triggerCandidateKey,
        invocationSourceId: proof.invocationSourceId,
        selectedSourceId: proof.selectedSourceId,
        boundaryRoomVersion: proof.boundaryRoomVersion,
        boundaryEligibleAt: proof.boundaryEligibleAt,
        claimProofs: [...proof.claimProofs]
          .sort((left, right) => {
            const sourceOrder = left.sourceId.localeCompare(right.sourceId);
            if (sourceOrder !== 0) return sourceOrder;
            const leftVersion = BigInt(left.claimVersion);
            const rightVersion = BigInt(right.claimVersion);
            return leftVersion < rightVersion
              ? -1
              : leftVersion > rightVersion
                ? 1
                : 0;
          })
          .map((claim) => ({
            sourceId: claim.sourceId,
            sourceVersion: claim.sourceVersion,
            sourceUserId: claim.sourceUserId,
            claimId: claim.claimId,
            claimVersion: claim.claimVersion,
            sourceCapsuleId: claim.sourceCapsuleId,
            sourceCapsuleVersion: claim.sourceCapsuleVersion,
            contentHash: claim.contentHash,
            eligibility: claim.eligibility,
            authorityDigest: claim.authorityDigest,
          })),
        taskVersion: proof.taskVersion,
        promptVersion: proof.promptVersion,
        schemaVersion: proof.schemaVersion,
        sourceTimeCompatibilityRevision: proof.sourceTimeCompatibilityRevision,
        sourceTimeSelectorRevision: proof.sourceTimeSelectorRevision,
        sourceTimeSourceSetDigest: proof.sourceTimeSourceSetDigest,
        producingModelCompatibilityDigest:
          proof.producingModelCompatibilityDigest,
        eligibility: proof.eligibility,
        authorityDigest: proof.authorityDigest,
      }));
    const prefixNativeAssistantProofs = (mappingInput.assistantProofs ?? [])
      .filter(
        (proof): proof is SharedRuntimeSourceNativeAssistantProof =>
          isNativeAssistantProof(proof) &&
          BigInt(proof.sourceRef.seq) <= parsedThroughSequence,
      )
      .sort(compareSourceSequence)
      .map((proof) => ({
        sourceRef: proof.sourceRef,
        interventionId: proof.interventionId,
        receipt: proof.receipt,
        producingModelCompatibilityDigest:
          proof.producingModelCompatibilityDigest,
        eligibility: proof.eligibility,
        authorityDigest: proof.authorityDigest,
      }));

    const prefixDigestInput = {
      fixtureNamespace: operation.fixtureNamespace,
      roomId: operation.roomId,
      caseId: operation.caseId,
      relationshipId: operation.relationshipId,
      participantUserIds: [...operation.participantUserIds].sort(),
      epoch: operation.epoch.toString(),
      historyPolicyRevision: operation.historyPolicyRevision,
      historyStartSequence: operation.historyStartSequence.toString(),
      runtimeRevision: operation.runtimeRevision,
      policyRevision: operation.policyRevision,
      throughSeq,
      sourceMetadata: prefixRows.map(sourceMetadataForDigest),
      canonicalSources: prefixCanonicalSources,
      grantAuthorityProofs: prefixGrantProofs,
      assistantAuthorityProofs: prefixAssistantProofs,
    };
    const prefixDigest =
      prefixNativeAssistantProofs.length === 0
        ? contentFreeCanonicalDigest(
            "emorapy.ecr_shared_checkpoint_prefix.v1",
            prefixDigestInput,
          )
        : contentFreeCanonicalDigest(
            "emorapy.ecr_shared_checkpoint_prefix.v2",
            {
              ...prefixDigestInput,
              nativeAssistantAuthorityProofs: prefixNativeAssistantProofs,
            },
          );

    return freezeCapturedValue({
      status: "proven" as const,
      throughSeq,
      sourceRefs,
      prefixDigest,
    });
  } catch {
    return { status: "unavailable", reason: "invalid_input" };
  }
}
