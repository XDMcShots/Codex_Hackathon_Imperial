import { createHash } from "node:crypto";

import { sql } from "drizzle-orm";

import type { RelationshipAuthorityTransaction } from "@/server/domain/relationship/relationship-authority-lock";

const postgresBigintMaximum = 9_223_372_036_854_775_807n;
const queryBatchSize = 250;

export type SharedRuntimeClaimCandidate = Readonly<{
  interventionId: string;
  ordinal: number;
  sourceId: string;
  sourceVersion: string;
  sourceUserId: string;
  claimId: string;
  claimVersion: string;
  authority: string;
  contentHash: string;
}>;

export type SharedRuntimeClaimConsentSnapshot = Readonly<{
  id: string;
  capsuleId: string;
  capsuleVersion: string;
  fixtureNamespace: string;
  sourceUserId: string;
  decision: string;
  audience: string;
  purpose: string;
  visibilityScope: string;
  duration: string;
  expectedEffect: string;
  operationId: string;
}>;

export type SharedRuntimeClaimMetadataSnapshot = Readonly<{
  fixtureNamespace: string;
  caseId: string;
  claim: Readonly<{
    id: string;
    caseId: string;
    sourceUserId: string;
    sourceCapsuleId: string;
    currentVersion: string;
    fixtureNamespace: string;
  }>;
  captured: Readonly<{
    claimId: string;
    version: string;
    sourceCapsuleId: string;
    sourceCapsuleVersion: string;
    sourceUserId: string;
    claimType: string;
    audience: string;
    purpose: string;
    visibilityScope: string;
    duration: string;
    expectedEffect: string;
    contentHash: string;
    status: string;
    fixtureNamespace: string;
  }>;
  currentVersionExists: boolean;
  currentVersionStatus: string | null;
  capsule: Readonly<{
    id: string;
    caseId: string;
    sourceUserId: string;
    currentVersion: string;
    fixtureNamespace: string;
  }>;
  capsuleVersion: Readonly<{
    capsuleId: string;
    version: string;
    claimType: string;
    audience: string;
    purpose: string;
    visibilityScope: string;
    duration: string;
    expectedEffect: string;
    initialStatus: string;
    authorType: string;
    supersedesVersion: string | null;
    createdByUserId: string;
  }>;
  currentCapsuleVersionExists: boolean;
  withdrawalVersionExists: boolean;
  approval: SharedRuntimeClaimConsentSnapshot | null;
  withdrawal: SharedRuntimeClaimConsentSnapshot | null;
}>;

export type SharedRuntimeClaimProof = Readonly<{
  interventionId: string;
  ordinal: number;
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

export type SharedRuntimeClaimMetadataReadResult =
  | Readonly<{
      status: "available";
      proofs: readonly SharedRuntimeClaimProof[];
    }>
  | Readonly<{ status: "unavailable" }>;

type ClaimMetadataRow = Readonly<{
  claim_id: string;
  claim_case_id: string;
  claim_source_user_id: string;
  claim_source_capsule_id: string;
  claim_current_version: string;
  claim_fixture_namespace: string;
  captured_claim_id: string | null;
  captured_version: string | null;
  captured_source_capsule_id: string | null;
  captured_source_capsule_version: string | null;
  captured_source_user_id: string | null;
  captured_claim_type: string | null;
  captured_audience: string | null;
  captured_purpose: string | null;
  captured_visibility_scope: string | null;
  captured_duration: string | null;
  captured_expected_effect: string | null;
  captured_content_hash: string | null;
  captured_status: string | null;
  captured_fixture_namespace: string | null;
  current_claim_id: string | null;
  current_claim_status: string | null;
  capsule_id: string | null;
  capsule_case_id: string | null;
  capsule_source_user_id: string | null;
  capsule_current_version: string | null;
  capsule_fixture_namespace: string | null;
  capsule_version_id: string | null;
  capsule_version: string | null;
  capsule_claim_type: string | null;
  capsule_audience: string | null;
  capsule_purpose: string | null;
  capsule_visibility_scope: string | null;
  capsule_duration: string | null;
  capsule_expected_effect: string | null;
  capsule_initial_status: string | null;
  capsule_author_type: string | null;
  capsule_supersedes_version: string | null;
  capsule_created_by_user_id: string | null;
  current_capsule_version_id: string | null;
  withdrawal_capsule_version_exists: boolean;
  approval_id: string | null;
  approval_capsule_id: string | null;
  approval_capsule_version: string | null;
  approval_fixture_namespace: string | null;
  approval_source_user_id: string | null;
  approval_decision: string | null;
  approval_audience: string | null;
  approval_purpose: string | null;
  approval_visibility_scope: string | null;
  approval_duration: string | null;
  approval_expected_effect: string | null;
  approval_operation_id: string | null;
  withdrawal_id: string | null;
  withdrawal_capsule_id: string | null;
  withdrawal_capsule_version: string | null;
  withdrawal_fixture_namespace: string | null;
  withdrawal_source_user_id: string | null;
  withdrawal_decision: string | null;
  withdrawal_audience: string | null;
  withdrawal_purpose: string | null;
  withdrawal_visibility_scope: string | null;
  withdrawal_duration: string | null;
  withdrawal_expected_effect: string | null;
  withdrawal_operation_id: string | null;
}>;

type DependencyRow = Readonly<{
  intervention_id: string;
  ordinal: number;
  claim_id: string;
  claim_version: string;
  invalidated_at: string | null;
  invalidated_by_operation_id: string | null;
}>;

type CapsuleHashRow = Readonly<{
  capsule_id: string;
  version: string;
  content_hash: string;
}>;

export type SharedRuntimeClaimClassification =
  | Readonly<{ status: "classified"; proof: SharedRuntimeClaimProof }>
  | Readonly<{ status: "unavailable" }>;

function parsePositiveBigint(value: string): bigint | null {
  if (!/^[1-9][0-9]*$/.test(value)) return null;
  const parsed = BigInt(value);
  return parsed <= postgresBigintMaximum ? parsed : null;
}

function batches<T>(values: readonly T[]): readonly (readonly T[])[] {
  const result: T[][] = [];
  for (let offset = 0; offset < values.length; offset += queryBatchSize) {
    result.push(values.slice(offset, offset + queryBatchSize));
  }
  return result;
}

function inUuidList(values: readonly string[]) {
  return sql.join(
    values.map((value) => sql`${value}::uuid`),
    sql`, `,
  );
}

function claimVersionPairs(
  values: readonly Readonly<{ claimId: string; claimVersion: string }>[],
) {
  return sql.join(
    values.map(
      ({ claimId, claimVersion }) =>
        sql`(${claimId}::uuid, ${claimVersion}::bigint)`,
    ),
    sql`, `,
  );
}

function capsuleVersionPairs(
  values: readonly Readonly<{ capsuleId: string; version: string }>[],
) {
  return sql.join(
    values.map(
      ({ capsuleId, version }) => sql`(${capsuleId}::uuid, ${version}::bigint)`,
    ),
    sql`, `,
  );
}

function isUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
    value,
  );
}

function isDigest(value: string): boolean {
  return /^[a-f0-9]{64}$/.test(value);
}

function samePolicy(
  first: Pick<
    SharedRuntimeClaimMetadataSnapshot["captured"],
    | "claimType"
    | "audience"
    | "purpose"
    | "visibilityScope"
    | "duration"
    | "expectedEffect"
  >,
  second: Pick<
    SharedRuntimeClaimMetadataSnapshot["capsuleVersion"],
    | "claimType"
    | "audience"
    | "purpose"
    | "visibilityScope"
    | "duration"
    | "expectedEffect"
  >,
): boolean {
  const supportedClaimTypes = new Set([
    "observation",
    "perspective",
    "feeling",
    "need",
    "boundary",
    "request",
    "constraint",
    "unknown",
  ]);
  return (
    supportedClaimTypes.has(first.claimType) &&
    first.audience === "case_participants" &&
    first.purpose === "repair_conversation" &&
    first.visibilityScope === "current_case" &&
    first.duration === "until_case_closure" &&
    first.claimType === second.claimType &&
    first.audience === second.audience &&
    first.purpose === second.purpose &&
    first.visibilityScope === second.visibilityScope &&
    first.duration === second.duration &&
    first.expectedEffect === second.expectedEffect
  );
}

function consentMatches(
  consent: SharedRuntimeClaimConsentSnapshot | null,
  candidate: SharedRuntimeClaimCandidate,
  snapshot: SharedRuntimeClaimMetadataSnapshot,
  decision: "source_approve" | "withdraw",
): boolean {
  const common =
    consent !== null &&
    isUuid(consent.id) &&
    isUuid(consent.operationId) &&
    isUuid(consent.capsuleId) &&
    parsePositiveBigint(consent.capsuleVersion) !== null &&
    consent.fixtureNamespace === snapshot.fixtureNamespace &&
    consent.sourceUserId === candidate.sourceUserId &&
    consent.decision === decision &&
    consent.audience === "case_participants" &&
    consent.purpose === "repair_conversation" &&
    consent.visibilityScope === "current_case" &&
    consent.duration === "until_case_closure";
  if (!common || consent === null) return false;
  if (decision === "source_approve") {
    return (
      consent.capsuleId === snapshot.captured.sourceCapsuleId &&
      consent.capsuleVersion === snapshot.captured.sourceCapsuleVersion &&
      consent.audience === snapshot.captured.audience &&
      consent.purpose === snapshot.captured.purpose &&
      consent.visibilityScope === snapshot.captured.visibilityScope &&
      consent.duration === snapshot.captured.duration &&
      consent.expectedEffect === snapshot.captured.expectedEffect
    );
  }
  const withdrawalVersion = parsePositiveBigint(consent.capsuleVersion);
  const capsuleCurrentVersion = parsePositiveBigint(
    snapshot.capsule.currentVersion,
  );
  return (
    consent.capsuleId === snapshot.captured.sourceCapsuleId &&
    withdrawalVersion !== null &&
    capsuleCurrentVersion !== null &&
    withdrawalVersion <= capsuleCurrentVersion &&
    snapshot.withdrawalVersionExists
  );
}

/** The product classification used before any capsule body hash is read. */
export function classifySharedRuntimeClaimMetadata(
  input: Readonly<{
    fixtureNamespace: string;
    caseId: string;
    participantUserIds: readonly string[];
    candidate: SharedRuntimeClaimCandidate;
    snapshot: SharedRuntimeClaimMetadataSnapshot;
  }>,
): SharedRuntimeClaimClassification {
  const { candidate, snapshot } = input;
  const claimVersion = parsePositiveBigint(candidate.claimVersion);
  const sourceVersion = parsePositiveBigint(candidate.sourceVersion);
  const capturedClaimVersion = parsePositiveBigint(snapshot.captured.version);
  const capsuleVersion = parsePositiveBigint(
    snapshot.captured.sourceCapsuleVersion,
  );
  const claimCurrentVersion = parsePositiveBigint(
    snapshot.claim.currentVersion,
  );
  const capsuleCurrentVersion = parsePositiveBigint(
    snapshot.capsule.currentVersion,
  );
  const participants = new Set(input.participantUserIds);
  if (
    input.fixtureNamespace.trim().length === 0 ||
    input.caseId.trim().length === 0 ||
    participants.size !== 2 ||
    candidate.ordinal < 0 ||
    !Number.isSafeInteger(candidate.ordinal) ||
    !isUuid(candidate.interventionId) ||
    !isUuid(candidate.sourceUserId) ||
    !isUuid(candidate.claimId) ||
    !isDigest(candidate.contentHash) ||
    claimVersion === null ||
    capturedClaimVersion === null ||
    capturedClaimVersion !== claimVersion ||
    sourceVersion !== claimVersion ||
    capsuleVersion === null ||
    claimCurrentVersion === null ||
    capsuleCurrentVersion === null ||
    claimCurrentVersion < claimVersion ||
    capsuleCurrentVersion < capsuleVersion ||
    candidate.sourceId !==
      `claim:${candidate.claimId}:v${candidate.claimVersion}` ||
    candidate.authority !== "shared_perspective" ||
    !participants.has(candidate.sourceUserId) ||
    snapshot.fixtureNamespace !== input.fixtureNamespace ||
    snapshot.caseId !== input.caseId ||
    snapshot.claim.fixtureNamespace !== input.fixtureNamespace ||
    snapshot.claim.caseId !== input.caseId ||
    snapshot.claim.id !== candidate.claimId ||
    snapshot.claim.sourceUserId !== candidate.sourceUserId ||
    snapshot.captured.fixtureNamespace !== input.fixtureNamespace ||
    snapshot.captured.claimId !== candidate.claimId ||
    snapshot.captured.version !== candidate.claimVersion ||
    snapshot.captured.sourceUserId !== candidate.sourceUserId ||
    snapshot.claim.sourceCapsuleId !== snapshot.captured.sourceCapsuleId ||
    snapshot.capsule.fixtureNamespace !== input.fixtureNamespace ||
    snapshot.capsule.caseId !== input.caseId ||
    snapshot.capsule.id !== snapshot.captured.sourceCapsuleId ||
    snapshot.capsule.sourceUserId !== candidate.sourceUserId ||
    snapshot.capsuleVersion.capsuleId !== snapshot.capsule.id ||
    snapshot.capsuleVersion.version !==
      snapshot.captured.sourceCapsuleVersion ||
    snapshot.capsuleVersion.createdByUserId !== candidate.sourceUserId ||
    snapshot.capsuleVersion.initialStatus !== "proposed_for_share" ||
    !["owner", "private_ai"].includes(snapshot.capsuleVersion.authorType) ||
    (capsuleVersion === 1n
      ? snapshot.capsuleVersion.supersedesVersion !== null
      : snapshot.capsuleVersion.supersedesVersion !==
        (capsuleVersion - 1n).toString()) ||
    !samePolicy(snapshot.captured, snapshot.capsuleVersion) ||
    snapshot.captured.contentHash !== candidate.contentHash ||
    !isDigest(snapshot.captured.contentHash) ||
    !snapshot.currentVersionExists ||
    !snapshot.currentCapsuleVersionExists ||
    (snapshot.currentVersionStatus !== "current" &&
      snapshot.currentVersionStatus !== "withdrawn") ||
    !consentMatches(snapshot.approval, candidate, snapshot, "source_approve") ||
    (snapshot.withdrawal !== null &&
      !consentMatches(snapshot.withdrawal, candidate, snapshot, "withdraw"))
  ) {
    return { status: "unavailable" };
  }

  const claimIsCurrent =
    claimCurrentVersion === claimVersion &&
    snapshot.captured.status === "current";
  const capsuleIsCurrent = capsuleCurrentVersion === capsuleVersion;
  const knownWithdrawn =
    snapshot.captured.status === "withdrawn" ||
    snapshot.currentVersionStatus === "withdrawn" ||
    snapshot.withdrawal !== null;
  const knownSuperseded =
    snapshot.captured.status === "superseded" &&
    claimCurrentVersion > claimVersion;
  const knownCapsuleVersionChanged = capsuleCurrentVersion > capsuleVersion;
  if (
    claimCurrentVersion === claimVersion &&
    snapshot.captured.status !== snapshot.currentVersionStatus
  ) {
    return { status: "unavailable" };
  }
  if (
    snapshot.captured.status !== "current" &&
    snapshot.captured.status !== "withdrawn" &&
    snapshot.captured.status !== "superseded"
  ) {
    return { status: "unavailable" };
  }
  if (
    !claimIsCurrent &&
    !knownWithdrawn &&
    !knownSuperseded &&
    !knownCapsuleVersionChanged
  ) {
    return { status: "unavailable" };
  }
  if (snapshot.captured.status === "current" && !claimIsCurrent) {
    return { status: "unavailable" };
  }
  const eligibility =
    knownWithdrawn || knownSuperseded || knownCapsuleVersionChanged
      ? "excluded"
      : "eligible";
  if (eligibility === "eligible" && (!claimIsCurrent || !capsuleIsCurrent)) {
    return { status: "unavailable" };
  }

  const authorityDigest = createHash("sha256")
    .update(
      JSON.stringify({
        contract: "shared_runtime_claim_proof/1",
        fixtureNamespace: input.fixtureNamespace,
        caseId: input.caseId,
        candidate,
        claim: snapshot.claim,
        captured: snapshot.captured,
        claimCurrentVersion: snapshot.claim.currentVersion,
        currentVersionExists: snapshot.currentVersionExists,
        currentVersionStatus: snapshot.currentVersionStatus,
        capsule: snapshot.capsule,
        capsuleVersion: snapshot.capsuleVersion,
        capsuleCurrentVersion: snapshot.capsule.currentVersion,
        currentCapsuleVersionExists: snapshot.currentCapsuleVersionExists,
        withdrawalVersionExists: snapshot.withdrawalVersionExists,
        approval: snapshot.approval,
        withdrawal: snapshot.withdrawal,
        eligibility,
      }),
    )
    .digest("hex");
  return {
    status: "classified",
    proof: {
      ...candidate,
      sourceCapsuleId: snapshot.captured.sourceCapsuleId,
      sourceCapsuleVersion: snapshot.captured.sourceCapsuleVersion,
      contentHash: candidate.contentHash,
      eligibility,
      authorityDigest,
    },
  };
}

export async function readSharedRuntimeClaimMetadataUsing(
  transaction: RelationshipAuthorityTransaction,
  input: Readonly<{
    fixtureNamespace: string;
    caseId: string;
    participantUserIds: readonly string[];
    candidates: readonly SharedRuntimeClaimCandidate[];
  }>,
): Promise<SharedRuntimeClaimMetadataReadResult> {
  const fixtureNamespace = input.fixtureNamespace;
  const caseId = input.caseId;
  const participantUserIds = [...input.participantUserIds].sort();
  const candidates = [...input.candidates].sort(
    (first, second) =>
      first.interventionId.localeCompare(second.interventionId) ||
      first.ordinal - second.ordinal,
  );
  if (
    fixtureNamespace.trim().length === 0 ||
    caseId.trim().length === 0 ||
    participantUserIds.length !== 2 ||
    participantUserIds[0] === participantUserIds[1] ||
    candidates.length === 0 ||
    candidates.some(
      ({ interventionId, ordinal, claimId, claimVersion }) =>
        !isUuid(interventionId) ||
        !Number.isSafeInteger(ordinal) ||
        ordinal < 0 ||
        !isUuid(claimId) ||
        parsePositiveBigint(claimVersion) === null,
    )
  ) {
    return { status: "unavailable" };
  }
  const uniqueCandidateKeys = new Set(
    candidates.map(
      ({ interventionId, ordinal, claimId, claimVersion }) =>
        `${interventionId}:${ordinal}:${claimId}:${claimVersion}`,
    ),
  );
  if (uniqueCandidateKeys.size !== candidates.length) {
    return { status: "unavailable" };
  }

  try {
    const interventionIds = [
      ...new Set(candidates.map(({ interventionId }) => interventionId)),
    ].sort();
    const dependencyRows: DependencyRow[] = [];
    for (const batch of batches(interventionIds)) {
      const result = await transaction.execute<DependencyRow>(sql`
        select dependency.intervention_id::text as intervention_id,
          dependency.ordinal,
          dependency.claim_id::text as claim_id,
          dependency.claim_version::text as claim_version,
          dependency.invalidated_at::text as invalidated_at,
          dependency.invalidated_by_operation_id::text as invalidated_by_operation_id
        from ai_intervention_dependencies as dependency
        inner join ai_interventions as intervention
          on intervention.id = dependency.intervention_id
        where intervention.fixture_namespace = ${fixtureNamespace}
          and intervention.case_id = ${caseId}::uuid
          and dependency.intervention_id in (${inUuidList(batch)})
        order by dependency.intervention_id, dependency.ordinal
        for share of dependency, intervention
      `);
      dependencyRows.push(...result.rows);
    }
    const candidateGroups = new Map<string, SharedRuntimeClaimCandidate[]>();
    for (const candidate of candidates) {
      const group = candidateGroups.get(candidate.interventionId) ?? [];
      group.push(candidate);
      candidateGroups.set(candidate.interventionId, group);
    }
    const dependencyGroups = new Map<string, DependencyRow[]>();
    for (const row of dependencyRows) {
      const group = dependencyGroups.get(row.intervention_id) ?? [];
      group.push(row);
      dependencyGroups.set(row.intervention_id, group);
    }
    for (const [interventionId, group] of candidateGroups) {
      const dependencies = dependencyGroups.get(interventionId) ?? [];
      if (
        dependencies.length !== group.length ||
        group.some((candidate, index) => {
          const dependency = dependencies[index];
          return (
            !dependency ||
            candidate.ordinal !== index ||
            dependency.ordinal !== index ||
            dependency.claim_id !== candidate.claimId ||
            dependency.claim_version !== candidate.claimVersion ||
            dependency.invalidated_at !== null ||
            dependency.invalidated_by_operation_id !== null
          );
        })
      ) {
        return { status: "unavailable" };
      }
    }

    const uniqueClaims = new Map<
      string,
      Readonly<{ claimId: string; claimVersion: string }>
    >();
    for (const candidate of candidates) {
      uniqueClaims.set(`${candidate.claimId}:${candidate.claimVersion}`, {
        claimId: candidate.claimId,
        claimVersion: candidate.claimVersion,
      });
    }
    const claimPairs = [...uniqueClaims.values()].sort(
      (first, second) =>
        first.claimId.localeCompare(second.claimId) ||
        first.claimVersion.localeCompare(second.claimVersion),
    );
    const metadataRows: ClaimMetadataRow[] = [];
    for (const batch of batches(claimPairs)) {
      const result = await transaction.execute<ClaimMetadataRow>(sql`
        select claim.id::text as claim_id,
          claim.case_id::text as claim_case_id,
          claim.source_user_id::text as claim_source_user_id,
          claim.source_capsule_id::text as claim_source_capsule_id,
          claim.current_version::text as claim_current_version,
          claim.fixture_namespace as claim_fixture_namespace,
          captured.claim_id::text as captured_claim_id,
          captured.version::text as captured_version,
          captured.source_capsule_id::text as captured_source_capsule_id,
          captured.source_capsule_version::text as captured_source_capsule_version,
          captured.source_user_id::text as captured_source_user_id,
          captured.claim_type::text as captured_claim_type,
          captured.audience::text as captured_audience,
          captured.purpose::text as captured_purpose,
          captured.visibility_scope::text as captured_visibility_scope,
          captured.duration::text as captured_duration,
          captured.expected_effect as captured_expected_effect,
          captured.content_hash as captured_content_hash,
          captured.status::text as captured_status,
          captured.fixture_namespace as captured_fixture_namespace,
          current_claim.claim_id::text as current_claim_id,
          current_claim.status::text as current_claim_status,
          capsule.id::text as capsule_id,
          capsule.case_id::text as capsule_case_id,
          capsule.source_user_id::text as capsule_source_user_id,
          capsule.current_version::text as capsule_current_version,
          capsule.fixture_namespace as capsule_fixture_namespace,
          capsule_version.capsule_id::text as capsule_version_id,
          capsule_version.version::text as capsule_version,
          capsule_version.claim_type::text as capsule_claim_type,
          capsule_version.audience::text as capsule_audience,
          capsule_version.purpose::text as capsule_purpose,
          capsule_version.visibility_scope::text as capsule_visibility_scope,
          capsule_version.duration::text as capsule_duration,
          capsule_version.expected_effect as capsule_expected_effect,
          capsule_version.initial_status::text as capsule_initial_status,
          capsule_version.author_type::text as capsule_author_type,
          capsule_version.supersedes_version::text as capsule_supersedes_version,
          capsule_version.created_by_user_id::text as capsule_created_by_user_id,
          current_capsule_version.capsule_id::text as current_capsule_version_id,
          approval.id::text as approval_id,
          approval.capsule_id::text as approval_capsule_id,
          approval.capsule_version::text as approval_capsule_version,
          approval.fixture_namespace as approval_fixture_namespace,
          approval.source_user_id::text as approval_source_user_id,
          approval.decision::text as approval_decision,
          approval.audience::text as approval_audience,
          approval.purpose::text as approval_purpose,
          approval.visibility_scope::text as approval_visibility_scope,
          approval.duration::text as approval_duration,
          approval.expected_effect as approval_expected_effect,
          approval.operation_id::text as approval_operation_id,
          withdrawal.id::text as withdrawal_id,
          withdrawal.capsule_id::text as withdrawal_capsule_id,
          withdrawal.capsule_version::text as withdrawal_capsule_version,
          withdrawal.fixture_namespace as withdrawal_fixture_namespace,
          withdrawal.source_user_id::text as withdrawal_source_user_id,
          withdrawal.decision::text as withdrawal_decision,
          withdrawal.audience::text as withdrawal_audience,
          withdrawal.purpose::text as withdrawal_purpose,
          withdrawal.visibility_scope::text as withdrawal_visibility_scope,
          withdrawal.duration::text as withdrawal_duration,
          withdrawal.expected_effect as withdrawal_expected_effect,
          withdrawal.operation_id::text as withdrawal_operation_id,
          case when withdrawal.id is null then false else exists (
            select 1 from context_capsule_versions as withdrawal_version
            where withdrawal_version.capsule_id = withdrawal.capsule_id
              and withdrawal_version.version = withdrawal.capsule_version
          ) end as withdrawal_capsule_version_exists
        from shared_claims as claim
        left join shared_claim_versions as captured
          on captured.claim_id = claim.id
          and (claim.id, captured.version) in (${claimVersionPairs(batch)})
          and captured.fixture_namespace = ${fixtureNamespace}
        left join shared_claim_versions as current_claim
          on current_claim.claim_id = claim.id
          and current_claim.version = claim.current_version
          and current_claim.fixture_namespace = ${fixtureNamespace}
        left join context_capsules as capsule
          on capsule.id = claim.source_capsule_id
          and capsule.case_id = ${caseId}::uuid
          and capsule.fixture_namespace = ${fixtureNamespace}
        left join context_capsule_versions as capsule_version
          on capsule_version.capsule_id = captured.source_capsule_id
          and capsule_version.version = captured.source_capsule_version
        left join context_capsule_versions as current_capsule_version
          on current_capsule_version.capsule_id = capsule.id
          and current_capsule_version.version = capsule.current_version
        left join capsule_consent_records as approval
          on approval.capsule_id = captured.source_capsule_id
          and approval.capsule_version = captured.source_capsule_version
          and approval.source_user_id = captured.source_user_id
          and approval.decision = 'source_approve'
          and approval.fixture_namespace = ${fixtureNamespace}
        left join lateral (
          select consent.*
          from capsule_consent_records as consent
          where consent.capsule_id = captured.source_capsule_id
            and consent.source_user_id = captured.source_user_id
            and consent.decision = 'withdraw'
            and consent.fixture_namespace = ${fixtureNamespace}
          order by consent.capsule_version desc
          limit 1
        ) as withdrawal on true
        where claim.fixture_namespace = ${fixtureNamespace}
          and claim.case_id = ${caseId}::uuid
          and claim.id in (${inUuidList(batch.map(({ claimId }) => claimId))})
        order by claim.id
        for share of claim
      `);
      metadataRows.push(...result.rows);
    }
    const metadataByClaimId = new Map<string, ClaimMetadataRow>();
    for (const row of metadataRows) {
      if (row.captured_version === null) {
        return { status: "unavailable" };
      }
      const key = `${row.claim_id}:${row.captured_version}`;
      if (metadataByClaimId.has(key)) return { status: "unavailable" };
      metadataByClaimId.set(key, row);
    }
    if (metadataByClaimId.size !== uniqueClaims.size) {
      return { status: "unavailable" };
    }

    const classificationByKey = new Map<string, SharedRuntimeClaimProof>();
    for (const candidate of candidates) {
      const key = `${candidate.interventionId}:${candidate.ordinal}`;
      const row = metadataByClaimId.get(
        `${candidate.claimId}:${candidate.claimVersion}`,
      );
      if (
        !row ||
        row.captured_claim_id === null ||
        row.captured_version === null ||
        row.captured_source_capsule_id === null ||
        row.captured_source_capsule_version === null ||
        row.captured_source_user_id === null ||
        row.captured_claim_type === null ||
        row.captured_audience === null ||
        row.captured_purpose === null ||
        row.captured_visibility_scope === null ||
        row.captured_duration === null ||
        row.captured_expected_effect === null ||
        row.captured_content_hash === null ||
        row.captured_status === null ||
        row.captured_fixture_namespace === null ||
        row.capsule_id === null ||
        row.capsule_case_id === null ||
        row.capsule_source_user_id === null ||
        row.capsule_current_version === null ||
        row.capsule_fixture_namespace === null ||
        row.capsule_version_id === null ||
        row.capsule_version === null ||
        row.capsule_claim_type === null ||
        row.capsule_audience === null ||
        row.capsule_purpose === null ||
        row.capsule_visibility_scope === null ||
        row.capsule_duration === null ||
        row.capsule_expected_effect === null ||
        row.capsule_initial_status === null ||
        row.capsule_author_type === null ||
        row.capsule_created_by_user_id === null ||
        row.current_capsule_version_id === null
      ) {
        return { status: "unavailable" };
      }
      const snapshot: SharedRuntimeClaimMetadataSnapshot = {
        fixtureNamespace,
        caseId,
        claim: {
          id: row.claim_id,
          caseId: row.claim_case_id,
          sourceUserId: row.claim_source_user_id,
          sourceCapsuleId: row.claim_source_capsule_id,
          currentVersion: row.claim_current_version,
          fixtureNamespace: row.claim_fixture_namespace,
        },
        captured: {
          claimId: row.captured_claim_id,
          version: row.captured_version,
          sourceCapsuleId: row.captured_source_capsule_id,
          sourceCapsuleVersion: row.captured_source_capsule_version,
          sourceUserId: row.captured_source_user_id,
          claimType: row.captured_claim_type,
          audience: row.captured_audience,
          purpose: row.captured_purpose,
          visibilityScope: row.captured_visibility_scope,
          duration: row.captured_duration,
          expectedEffect: row.captured_expected_effect,
          contentHash: row.captured_content_hash,
          status: row.captured_status,
          fixtureNamespace: row.captured_fixture_namespace,
        },
        currentVersionExists: row.current_claim_id !== null,
        currentVersionStatus: row.current_claim_status,
        capsule: {
          id: row.capsule_id,
          caseId: row.capsule_case_id,
          sourceUserId: row.capsule_source_user_id,
          currentVersion: row.capsule_current_version,
          fixtureNamespace: row.capsule_fixture_namespace,
        },
        capsuleVersion: {
          capsuleId: row.capsule_version_id,
          version: row.capsule_version,
          claimType: row.capsule_claim_type,
          audience: row.capsule_audience,
          purpose: row.capsule_purpose,
          visibilityScope: row.capsule_visibility_scope,
          duration: row.capsule_duration,
          expectedEffect: row.capsule_expected_effect,
          initialStatus: row.capsule_initial_status,
          authorType: row.capsule_author_type,
          supersedesVersion: row.capsule_supersedes_version,
          createdByUserId: row.capsule_created_by_user_id,
        },
        currentCapsuleVersionExists: row.current_capsule_version_id !== null,
        withdrawalVersionExists: row.withdrawal_capsule_version_exists,
        approval:
          row.approval_id === null ||
          row.approval_capsule_id === null ||
          row.approval_capsule_version === null ||
          row.approval_fixture_namespace === null ||
          row.approval_source_user_id === null ||
          row.approval_decision === null ||
          row.approval_audience === null ||
          row.approval_purpose === null ||
          row.approval_visibility_scope === null ||
          row.approval_duration === null ||
          row.approval_expected_effect === null ||
          row.approval_operation_id === null
            ? null
            : {
                id: row.approval_id,
                capsuleId: row.approval_capsule_id,
                capsuleVersion: row.approval_capsule_version,
                fixtureNamespace: row.approval_fixture_namespace,
                sourceUserId: row.approval_source_user_id,
                decision: row.approval_decision,
                audience: row.approval_audience,
                purpose: row.approval_purpose,
                visibilityScope: row.approval_visibility_scope,
                duration: row.approval_duration,
                expectedEffect: row.approval_expected_effect,
                operationId: row.approval_operation_id,
              },
        withdrawal:
          row.withdrawal_id === null ||
          row.withdrawal_capsule_id === null ||
          row.withdrawal_capsule_version === null ||
          row.withdrawal_fixture_namespace === null ||
          row.withdrawal_source_user_id === null ||
          row.withdrawal_decision === null ||
          row.withdrawal_audience === null ||
          row.withdrawal_purpose === null ||
          row.withdrawal_visibility_scope === null ||
          row.withdrawal_duration === null ||
          row.withdrawal_expected_effect === null ||
          row.withdrawal_operation_id === null
            ? null
            : {
                id: row.withdrawal_id,
                capsuleId: row.withdrawal_capsule_id,
                capsuleVersion: row.withdrawal_capsule_version,
                fixtureNamespace: row.withdrawal_fixture_namespace,
                sourceUserId: row.withdrawal_source_user_id,
                decision: row.withdrawal_decision,
                audience: row.withdrawal_audience,
                purpose: row.withdrawal_purpose,
                visibilityScope: row.withdrawal_visibility_scope,
                duration: row.withdrawal_duration,
                expectedEffect: row.withdrawal_expected_effect,
                operationId: row.withdrawal_operation_id,
              },
      };
      const classified = classifySharedRuntimeClaimMetadata({
        fixtureNamespace,
        caseId,
        participantUserIds,
        candidate,
        snapshot,
      });
      if (classified.status !== "classified") {
        return { status: "unavailable" };
      }
      classificationByKey.set(key, classified.proof);
    }
    const proofs = candidates.map((candidate) =>
      classificationByKey.get(
        `${candidate.interventionId}:${candidate.ordinal}`,
      ),
    );
    if (proofs.some((proof) => proof === undefined)) {
      return { status: "unavailable" };
    }
    return { status: "available", proofs: proofs as SharedRuntimeClaimProof[] };
  } catch {
    return { status: "unavailable" };
  }
}

/** Hashes only the approved Capsule versions of producers already proven eligible by the full DAG. */
export async function verifySharedRuntimeClaimProofContentUsing(
  transaction: RelationshipAuthorityTransaction,
  input: Readonly<{
    fixtureNamespace: string;
    caseId: string;
    proofs: readonly SharedRuntimeClaimProof[];
  }>,
): Promise<boolean> {
  const fixtureNamespace = input.fixtureNamespace;
  const caseId = input.caseId;
  const proofs = input.proofs.filter(
    ({ eligibility }) => eligibility === "eligible",
  );
  if (
    fixtureNamespace.trim().length === 0 ||
    caseId.trim().length === 0 ||
    proofs.some(
      (proof) =>
        !isUuid(proof.sourceCapsuleId) ||
        parsePositiveBigint(proof.sourceCapsuleVersion) === null ||
        !isDigest(proof.contentHash),
    )
  ) {
    return false;
  }
  if (proofs.length === 0) return true;
  const pairs = new Map<
    string,
    Readonly<{ capsuleId: string; version: string }>
  >();
  for (const proof of proofs) {
    pairs.set(`${proof.sourceCapsuleId}:${proof.sourceCapsuleVersion}`, {
      capsuleId: proof.sourceCapsuleId,
      version: proof.sourceCapsuleVersion,
    });
  }
  const expected = [...pairs.values()].sort(
    (first, second) =>
      first.capsuleId.localeCompare(second.capsuleId) ||
      first.version.localeCompare(second.version),
  );
  try {
    const hashesByKey = new Map<string, string>();
    for (const batch of batches(expected)) {
      const result = await transaction.execute<CapsuleHashRow>(sql`
        select capsule_version.capsule_id::text as capsule_id,
          capsule_version.version::text as version,
          encode(sha256(convert_to(capsule_version.exact_text, 'UTF8')), 'hex') as content_hash
        from context_capsule_versions as capsule_version
        inner join context_capsules as capsule
          on capsule.id = capsule_version.capsule_id
        where capsule.fixture_namespace = ${fixtureNamespace}
          and capsule.case_id = ${caseId}::uuid
          and (capsule_version.capsule_id, capsule_version.version) in (${capsuleVersionPairs(batch)})
        order by capsule_version.capsule_id, capsule_version.version
        for share of capsule_version, capsule
      `);
      for (const row of result.rows) {
        const key = `${row.capsule_id}:${row.version}`;
        if (hashesByKey.has(key) || !isDigest(row.content_hash)) return false;
        hashesByKey.set(key, row.content_hash);
      }
    }
    if (hashesByKey.size !== expected.length) return false;
    return proofs.every(
      (proof) =>
        hashesByKey.get(
          `${proof.sourceCapsuleId}:${proof.sourceCapsuleVersion}`,
        ) === proof.contentHash,
    );
  } catch {
    return false;
  }
}
