import { createHash } from "node:crypto";

import { sql } from "drizzle-orm";

import { sharedAiSourceTimeCompatibilityRevision } from "@/server/config/shared-ai-source-time-environment";
import type { RelationshipAuthorityTransaction } from "@/server/domain/relationship/relationship-authority-lock";
import {
  type SharedRuntimeGrantCandidate,
  type SharedRuntimeSourceGrantProof,
} from "@/server/domain/room/shared-runtime-source-mapping";

const postgresBigintMaximum = 9_223_372_036_854_775_807n;
const queryBatchSize = 250;

type GrantRow = Readonly<{
  id: string;
  fixture_namespace: string;
  case_id: string;
  room_id: string;
  version: string;
  purpose: string;
  from_sequence: string;
  through_sequence: string;
  source_set_digest: string;
  source_count: string;
  participant_set_version: string;
  participant_set_digest: string;
  proposal_hash: string;
  status: string;
  expires_at: string;
  resolved_at: string | null;
  unexpired: boolean;
}>;

type CurrentParticipantRow = Readonly<{
  relationship_status: string;
  relationship_version: string;
  user_id: string;
  participant_version: string;
  access_ended_at: string | null;
}>;

type GrantParticipantRow = Readonly<{
  grant_id: string;
  grant_version: string;
  participant_user_id: string;
  participant_version: string;
}>;

type GrantSourceRow = Readonly<{
  grant_id: string;
  grant_version: string;
  message_id: string;
  message_version: string;
  message_sequence: string;
  source_user_id: string;
  source_author_future_use_version: string;
  content_hash: string;
}>;

type HashedSourceRow = Readonly<{
  message_id: string;
  grant_id: string;
  grant_version: string;
  message_version: string;
  message_sequence: string;
  source_user_id: string;
  source_author_future_use_version: string;
  content_hash: string;
}>;

type ParsedGrant = Readonly<{
  row: GrantRow;
  version: bigint;
  fromSequence: bigint;
  throughSequence: bigint;
  sourceCount: number;
  participantSetVersion: bigint;
  expiresAt: string;
}>;

type CapturedParticipant = Readonly<{
  userId: string;
  version: number;
}>;

type ParsedGrantSource = Readonly<{
  grantId: string;
  grantVersion: string;
  messageId: string;
  messageVersion: bigint;
  messageSequence: bigint;
  sourceUserId: string;
  sourceAuthorFutureUseVersion: bigint;
  contentHash: string;
}>;

function parsePositiveBigint(value: string | null): bigint | null {
  if (value === null || !/^[1-9][0-9]*$/.test(value)) return null;
  const parsed = BigInt(value);
  return parsed <= postgresBigintMaximum ? parsed : null;
}

function safeNumber(value: bigint): number | null {
  const converted = Number(value);
  return Number.isSafeInteger(converted) && BigInt(converted) === value
    ? converted
    : null;
}

function parseSafePositiveNumber(value: string | null): number | null {
  const parsed = parsePositiveBigint(value);
  return parsed === null ? null : safeNumber(parsed);
}

function isDigest(value: string): boolean {
  return /^[a-f0-9]{64}$/.test(value);
}

function compareText(first: string, second: string): number {
  return first < second ? -1 : first > second ? 1 : 0;
}

function hashJson(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function groupBy<T>(rows: readonly T[], key: (row: T) => string) {
  const grouped = new Map<string, T[]>();
  for (const row of rows) {
    const rowKey = key(row);
    const values = grouped.get(rowKey) ?? [];
    values.push(row);
    grouped.set(rowKey, values);
  }
  return grouped;
}

function chunks(values: readonly string[]) {
  const result: string[][] = [];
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

function participantDigest(participants: readonly CapturedParticipant[]) {
  return hashJson(
    [...participants]
      .sort((first, second) => compareText(first.userId, second.userId))
      .map(({ userId, version }) => ({ userId, version })),
  );
}

function parseGrant(
  row: GrantRow,
  input: Readonly<{
    fixtureNamespace: string;
    caseId: string;
    roomId: string;
  }>,
): ParsedGrant | null {
  const version = parsePositiveBigint(row.version);
  const fromSequence = parsePositiveBigint(row.from_sequence);
  const throughSequence = parsePositiveBigint(row.through_sequence);
  const sourceCount = parseSafePositiveNumber(row.source_count);
  const participantSetVersion = parsePositiveBigint(
    row.participant_set_version,
  );
  const expiresAtMilliseconds = Date.parse(row.expires_at);
  if (
    row.fixture_namespace !== input.fixtureNamespace ||
    row.case_id !== input.caseId ||
    row.room_id !== input.roomId ||
    version === null ||
    safeNumber(version) === null ||
    fromSequence === null ||
    safeNumber(fromSequence) === null ||
    throughSequence === null ||
    safeNumber(throughSequence) === null ||
    throughSequence < fromSequence ||
    sourceCount === null ||
    participantSetVersion === null ||
    safeNumber(participantSetVersion) === null ||
    !isDigest(row.source_set_digest) ||
    !isDigest(row.participant_set_digest) ||
    !isDigest(row.proposal_hash) ||
    !Number.isFinite(expiresAtMilliseconds) ||
    typeof row.unexpired !== "boolean" ||
    !["shared_conversation", "facilitator_intervention"].includes(
      row.purpose,
    ) ||
    !["pending", "effective", "rejected", "expired", "superseded"].includes(
      row.status,
    ) ||
    (row.status === "pending") !== (row.resolved_at === null) ||
    (row.resolved_at !== null && !Number.isFinite(Date.parse(row.resolved_at)))
  ) {
    return null;
  }
  return {
    row,
    version,
    fromSequence,
    throughSequence,
    sourceCount,
    participantSetVersion,
    expiresAt: row.expires_at,
  };
}

function parseGrantSource(row: GrantSourceRow): ParsedGrantSource | null {
  const messageVersion = parsePositiveBigint(row.message_version);
  const messageSequence = parsePositiveBigint(row.message_sequence);
  const sourceAuthorFutureUseVersion = parsePositiveBigint(
    row.source_author_future_use_version,
  );
  if (
    messageVersion === null ||
    safeNumber(messageVersion) === null ||
    messageSequence === null ||
    safeNumber(messageSequence) === null ||
    sourceAuthorFutureUseVersion === null ||
    safeNumber(sourceAuthorFutureUseVersion) === null ||
    !isDigest(row.content_hash)
  ) {
    return null;
  }
  return {
    grantId: row.grant_id,
    grantVersion: row.grant_version,
    messageId: row.message_id,
    messageVersion,
    messageSequence,
    sourceUserId: row.source_user_id,
    sourceAuthorFutureUseVersion,
    contentHash: row.content_hash,
  };
}

function sourceSetDigest(sources: readonly ParsedGrantSource[]) {
  return hashJson(
    [...sources]
      .sort((first, second) =>
        first.messageSequence < second.messageSequence
          ? -1
          : first.messageSequence > second.messageSequence
            ? 1
            : compareText(first.messageId, second.messageId),
      )
      .map((source) => ({
        messageId: source.messageId,
        messageVersion: Number(source.messageVersion),
        messageSequence: Number(source.messageSequence),
        sourceUserId: source.sourceUserId,
        sourceAuthorFutureUseVersion: Number(
          source.sourceAuthorFutureUseVersion,
        ),
        contentHash: source.contentHash,
      })),
  );
}

function candidateMatchesCapturedSource(
  candidate: SharedRuntimeGrantCandidate,
  source: ParsedGrantSource,
): boolean {
  return (
    candidate.ref.sourceId === source.messageId &&
    candidate.ref.revision === source.messageVersion.toString() &&
    candidate.ref.seq === source.messageSequence.toString() &&
    candidate.ref.author.kind === "human" &&
    candidate.ref.author.actorId === source.sourceUserId &&
    candidate.ref.eligibilityRevision ===
      source.sourceAuthorFutureUseVersion.toString() &&
    candidate.row.retrospective_grant_id === source.grantId &&
    candidate.row.retrospective_grant_version === source.grantVersion
  );
}

function proofForCandidate(
  candidate: SharedRuntimeGrantCandidate,
  eligibility: "eligible" | "excluded",
  authorityDigest: string,
): SharedRuntimeSourceGrantProof | null {
  const grantId = candidate.row.retrospective_grant_id;
  const grantVersion = candidate.row.retrospective_grant_version;
  if (grantId === null || grantVersion === null) return null;
  return {
    sourceRef: candidate.ref,
    grantId,
    grantVersion,
    eligibility,
    authorityDigest,
  };
}

function excludedGrantAuthorityDigest(
  input: Readonly<{
    fixtureNamespace: string;
    caseId: string;
    roomId: string;
    relationshipId: string;
    candidate: SharedRuntimeGrantCandidate;
    grant: ParsedGrant;
    reason: string;
    currentParticipants?: readonly CapturedParticipant[];
    capturedParticipants?: readonly CapturedParticipant[];
  }>,
): string {
  return hashJson({
    contract: "shared_runtime_retrospective_grant_proof/1",
    fixtureNamespace: input.fixtureNamespace,
    caseId: input.caseId,
    roomId: input.roomId,
    relationshipId: input.relationshipId,
    sourceRef: input.candidate.ref,
    eligibility: "excluded",
    exclusionReason: input.reason,
    grant: {
      id: input.grant.row.id,
      version: input.grant.version.toString(),
      purpose: input.grant.row.purpose,
      status: input.grant.row.status,
      fromSequence: input.grant.fromSequence.toString(),
      throughSequence: input.grant.throughSequence.toString(),
      sourceCount: input.grant.sourceCount,
      sourceSetDigest: input.grant.row.source_set_digest,
      participantSetVersion: input.grant.participantSetVersion.toString(),
      participantSetDigest: input.grant.row.participant_set_digest,
      proposalHash: input.grant.row.proposal_hash,
      resolvedAt: input.grant.row.resolved_at,
      expiresAt: input.grant.expiresAt,
      unexpired: input.grant.row.unexpired,
    },
    sourceMetadata: {
      authorType: input.candidate.row.author_type,
      authorUserId: input.candidate.row.author_user_id,
      messageType: input.candidate.row.message_type,
      status: input.candidate.row.status,
      sourceAuthorFutureUseVersion:
        input.candidate.row.source_author_future_use_version,
      sourceAuthorFutureUseState:
        input.candidate.row.source_author_future_use_state,
      futureSharedAiUseStatus: input.candidate.row.future_shared_ai_use_status,
      invalidatedAt: input.candidate.row.invalidated_at,
      invalidatedByOperationId: input.candidate.row.invalidated_by_operation_id,
      charterVersionAtCreation: input.candidate.row.charter_version_at_creation,
      creationSharedAiUseClass:
        input.candidate.row.creation_shared_ai_use_class,
      sourceTimeCompatibilityRevision:
        input.candidate.row.source_time_compatibility_revision,
      sourceTimeMigrationProvenance:
        input.candidate.row.source_time_migration_provenance,
      producingModelCompatibilityDigest:
        input.candidate.row.producing_model_compatibility_digest,
      retrospectiveGrantId: input.candidate.row.retrospective_grant_id,
      retrospectiveGrantVersion:
        input.candidate.row.retrospective_grant_version,
    },
    currentParticipants: input.currentParticipants ?? null,
    capturedParticipants: input.capturedParticipants ?? null,
  });
}

/**
 * Validates existing two-participant Shared Conversation grants under the
 * caller's Room authority transaction. Message bodies are read only as hashes,
 * and only after every candidate's grant metadata has been validated.
 */
export async function readSharedRuntimeGrantProofUsing(
  transaction: RelationshipAuthorityTransaction,
  input: Readonly<{
    fixtureNamespace: string;
    caseId: string;
    roomId: string;
    relationshipId: string;
    participantUserIds: readonly string[];
    candidates: readonly SharedRuntimeGrantCandidate[];
  }>,
): Promise<
  | Readonly<{
      status: "available";
      proofs: readonly SharedRuntimeSourceGrantProof[];
    }>
  | Readonly<{ status: "unavailable" }>
> {
  const fixtureNamespace = input.fixtureNamespace;
  const caseId = input.caseId;
  const roomId = input.roomId;
  const relationshipId = input.relationshipId;
  const participantUserIds = [...input.participantUserIds].sort();
  const candidates = [...input.candidates];
  if (
    fixtureNamespace.trim().length === 0 ||
    caseId.trim().length === 0 ||
    roomId.trim().length === 0 ||
    relationshipId.trim().length === 0 ||
    participantUserIds.length !== 2 ||
    participantUserIds[0] === participantUserIds[1] ||
    candidates.length === 0 ||
    new Set(candidates.map(({ ref }) => ref.sourceId)).size !==
      candidates.length
  ) {
    return { status: "unavailable" };
  }

  const grantIds = [
    ...new Set(
      candidates
        .map(({ row }) => row.retrospective_grant_id)
        .filter((grantId): grantId is string => grantId !== null),
    ),
  ].sort();
  if (grantIds.length === 0) return { status: "unavailable" };

  const grantRows: GrantRow[] = [];
  for (const grantIdBatch of chunks(grantIds)) {
    const rows = await transaction.execute<GrantRow>(sql`
      select grant_record.id::text as id,
        grant_record.fixture_namespace,
        grant_record.case_id::text as case_id,
        grant_record.room_id::text as room_id,
        grant_record.version::text as version,
        grant_record.purpose::text as purpose,
        grant_record.from_sequence::text as from_sequence,
        grant_record.through_sequence::text as through_sequence,
        grant_record.source_set_digest,
        grant_record.source_count::text as source_count,
        grant_record.participant_set_version::text as participant_set_version,
        grant_record.participant_set_digest,
        grant_record.proposal_hash,
        grant_record.status::text as status,
        grant_record.expires_at::text as expires_at,
        grant_record.resolved_at::text as resolved_at,
        (grant_record.expires_at > clock_timestamp()) as unexpired
      from room_message_retrospective_grants as grant_record
      where grant_record.fixture_namespace = ${fixtureNamespace}
        and grant_record.case_id = ${caseId}::uuid
        and grant_record.room_id = ${roomId}::uuid
        and grant_record.id in (${inUuidList(grantIdBatch)})
      order by grant_record.id
      for share of grant_record
    `);
    grantRows.push(...rows.rows);
  }
  if (
    grantRows.length !== grantIds.length ||
    new Set(grantRows.map(({ id }) => id)).size !== grantRows.length
  ) {
    return { status: "unavailable" };
  }

  const parsedGrants = new Map<string, ParsedGrant>();
  for (const row of grantRows) {
    const parsed = parseGrant(row, { fixtureNamespace, caseId, roomId });
    if (parsed === null) return { status: "unavailable" };
    parsedGrants.set(row.id, parsed);
  }

  const proofBySourceId = new Map<string, SharedRuntimeSourceGrantProof>();
  const activeGrantIds: string[] = [];
  for (const grantId of grantIds) {
    const grant = parsedGrants.get(grantId);
    if (!grant) return { status: "unavailable" };
    const boundCandidates = candidates.filter(
      ({ row }) => row.retrospective_grant_id === grantId,
    );
    if (
      boundCandidates.some(
        ({ row }) => row.retrospective_grant_version !== grant.row.version,
      )
    ) {
      return { status: "unavailable" };
    }
    if (
      grant.row.status !== "effective" ||
      grant.row.purpose !== "shared_conversation" ||
      !grant.row.unexpired
    ) {
      for (const candidate of boundCandidates) {
        const proof = proofForCandidate(
          candidate,
          "excluded",
          excludedGrantAuthorityDigest({
            fixtureNamespace,
            caseId,
            roomId,
            relationshipId,
            candidate,
            grant,
            reason:
              grant.row.status !== "effective"
                ? `grant_status:${grant.row.status}`
                : grant.row.purpose !== "shared_conversation"
                  ? `grant_purpose:${grant.row.purpose}`
                  : "grant_expired",
          }),
        );
        if (!proof) return { status: "unavailable" };
        proofBySourceId.set(candidate.ref.sourceId, proof);
      }
      continue;
    }
    activeGrantIds.push(grantId);
  }

  let currentParticipants: CapturedParticipant[] = [];
  let currentRelationshipVersion: bigint | null = null;
  const capturedParticipantsByGrant = new Map<
    string,
    readonly CapturedParticipant[]
  >();
  if (activeGrantIds.length > 0) {
    const currentResult = await transaction.execute<CurrentParticipantRow>(sql`
      select relationship.status::text as relationship_status,
        relationship.version::text as relationship_version,
        participant.user_id::text as user_id,
        participant.version::text as participant_version,
        participant.access_ended_at::text as access_ended_at
      from relationships as relationship
      join relationship_participants as participant
        on participant.fixture_namespace = relationship.fixture_namespace
        and participant.relationship_id = relationship.id
      where relationship.fixture_namespace = ${fixtureNamespace}
        and relationship.id = ${relationshipId}::uuid
      order by participant.user_id
    `);
    const currentVersionText = currentResult.rows[0]?.relationship_version;
    currentRelationshipVersion = parsePositiveBigint(
      currentVersionText ?? null,
    );
    if (
      currentResult.rows.length !== 2 ||
      currentRelationshipVersion === null ||
      safeNumber(currentRelationshipVersion) === null ||
      currentResult.rows.some(
        (row) =>
          row.relationship_status !== "linked" ||
          row.relationship_version !== currentVersionText ||
          row.access_ended_at !== null,
      )
    ) {
      return { status: "unavailable" };
    }
    currentParticipants = currentResult.rows
      .map((row) => {
        const version = parseSafePositiveNumber(row.participant_version);
        if (version === null) return null;
        return { userId: row.user_id, version };
      })
      .filter(
        (participant): participant is CapturedParticipant =>
          participant !== null,
      );
    if (
      currentParticipants.length !== 2 ||
      currentParticipants.some(
        (participant, index) =>
          participant.userId !== participantUserIds[index],
      )
    ) {
      return { status: "unavailable" };
    }
  }

  const participantRows: GrantParticipantRow[] = [];
  for (const activeGrantIdBatch of chunks(activeGrantIds)) {
    const rows = await transaction.execute<GrantParticipantRow>(sql`
      select participant.grant_id::text as grant_id,
        participant.grant_version::text as grant_version,
        participant.participant_user_id::text as participant_user_id,
        participant.participant_version::text as participant_version
      from room_message_retrospective_grant_participants as participant
      where participant.grant_id in (${inUuidList(activeGrantIdBatch)})
      order by participant.grant_id, participant.participant_user_id
    `);
    participantRows.push(...rows.rows);
  }
  const participantRowsByGrant = groupBy(
    participantRows,
    ({ grant_id }) => grant_id,
  );

  const currentParticipantSetDigest = participantDigest(currentParticipants);
  const stillAuthorizedGrantIds: string[] = [];
  for (const grantId of activeGrantIds) {
    const grant = parsedGrants.get(grantId);
    const rows = participantRowsByGrant.get(grantId) ?? [];
    if (!grant || rows.length !== 2) return { status: "unavailable" };
    const captured: CapturedParticipant[] = [];
    for (const row of rows) {
      const version = parseSafePositiveNumber(row.participant_version);
      if (row.grant_version !== grant.row.version || version === null) {
        return { status: "unavailable" };
      }
      captured.push({ userId: row.participant_user_id, version });
    }
    captured.sort((first, second) => compareText(first.userId, second.userId));
    if (
      captured[0]?.userId !== participantUserIds[0] ||
      captured[1]?.userId !== participantUserIds[1] ||
      participantDigest(captured) !== grant.row.participant_set_digest
    ) {
      return { status: "unavailable" };
    }
    capturedParticipantsByGrant.set(grantId, captured);
    if (
      grant.participantSetVersion !== currentRelationshipVersion ||
      grant.row.participant_set_digest !== currentParticipantSetDigest ||
      captured.some(
        (participant, index) =>
          participant.userId !== currentParticipants[index]?.userId ||
          participant.version !== currentParticipants[index]?.version,
      )
    ) {
      for (const candidate of candidates.filter(
        ({ row }) => row.retrospective_grant_id === grantId,
      )) {
        const proof = proofForCandidate(
          candidate,
          "excluded",
          excludedGrantAuthorityDigest({
            fixtureNamespace,
            caseId,
            roomId,
            relationshipId,
            candidate,
            grant,
            reason: "participant_set_changed",
            currentParticipants,
            capturedParticipants: captured,
          }),
        );
        if (!proof) return { status: "unavailable" };
        proofBySourceId.set(candidate.ref.sourceId, proof);
      }
      continue;
    }
    stillAuthorizedGrantIds.push(grantId);
  }

  const sourceRows: GrantSourceRow[] = [];
  for (const activeGrantIdBatch of chunks(stillAuthorizedGrantIds)) {
    const rows = await transaction.execute<GrantSourceRow>(sql`
      select source.grant_id::text as grant_id,
        source.grant_version::text as grant_version,
        source.message_id::text as message_id,
        source.message_version::text as message_version,
        source.message_sequence::text as message_sequence,
        source.source_user_id::text as source_user_id,
        source.source_author_future_use_version::text as source_author_future_use_version,
        source.content_hash
      from room_message_retrospective_grant_sources as source
      where source.grant_id in (${inUuidList(activeGrantIdBatch)})
      order by source.grant_id, source.message_sequence, source.message_id
    `);
    sourceRows.push(...rows.rows);
  }
  const sourceRowsByGrant = groupBy(sourceRows, ({ grant_id }) => grant_id);

  const parsedSourcesByGrant = new Map<string, readonly ParsedGrantSource[]>();
  const candidatesByGrant = groupBy(
    candidates.filter(({ row }) =>
      stillAuthorizedGrantIds.includes(row.retrospective_grant_id!),
    ),
    ({ row }) => row.retrospective_grant_id!,
  );
  for (const grantId of stillAuthorizedGrantIds) {
    const grant = parsedGrants.get(grantId);
    const rawSources = sourceRowsByGrant.get(grantId) ?? [];
    if (!grant || rawSources.length !== grant.sourceCount) {
      return { status: "unavailable" };
    }
    const parsedSources = rawSources
      .map(parseGrantSource)
      .filter((source): source is ParsedGrantSource => source !== null);
    if (parsedSources.length !== rawSources.length) {
      return { status: "unavailable" };
    }
    const sources = parsedSources;
    if (
      sources.some(
        (source) =>
          source.grantId !== grantId ||
          source.grantVersion !== grant.row.version ||
          source.messageSequence < grant.fromSequence ||
          source.messageSequence > grant.throughSequence,
      ) ||
      new Set(sources.map(({ messageId }) => messageId)).size !==
        sources.length ||
      new Set(sources.map(({ messageSequence }) => messageSequence.toString()))
        .size !== sources.length ||
      sourceSetDigest(sources) !== grant.row.source_set_digest
    ) {
      return { status: "unavailable" };
    }
    const candidateSources = candidatesByGrant.get(grantId) ?? [];
    for (const candidate of candidateSources) {
      const captured = sources.find(
        ({ messageId }) => messageId === candidate.ref.sourceId,
      );
      if (!captured || !candidateMatchesCapturedSource(candidate, captured)) {
        return { status: "unavailable" };
      }
    }
    parsedSourcesByGrant.set(grantId, sources);
  }

  const hashCandidates = candidates.filter((candidate) =>
    stillAuthorizedGrantIds.includes(candidate.row.retrospective_grant_id!),
  );
  const hashedRows: HashedSourceRow[] = [];
  for (
    let offset = 0;
    offset < hashCandidates.length;
    offset += queryBatchSize
  ) {
    const batch = hashCandidates.slice(offset, offset + queryBatchSize);
    const requestedSources: {
      candidate: SharedRuntimeGrantCandidate;
      captured: ParsedGrantSource;
    }[] = [];
    for (const candidate of batch) {
      const grantId = candidate.row.retrospective_grant_id;
      const grantVersion = candidate.row.retrospective_grant_version;
      if (grantId === null || grantVersion === null) {
        return { status: "unavailable" };
      }
      const captured = parsedSourcesByGrant
        .get(grantId)
        ?.find(({ messageId }) => messageId === candidate.ref.sourceId);
      if (!captured || captured.grantVersion !== grantVersion) {
        return { status: "unavailable" };
      }
      requestedSources.push({ candidate, captured });
    }
    const requestedValues = sql.join(
      requestedSources.map(({ candidate, captured }) => {
        return sql`(
          ${candidate.ref.sourceId}::uuid,
          ${candidate.row.retrospective_grant_id}::uuid,
          ${candidate.row.retrospective_grant_version}::bigint,
          ${captured.messageVersion.toString()}::bigint,
          ${captured.messageSequence.toString()}::bigint,
          ${captured.sourceUserId}::uuid,
          ${captured.sourceAuthorFutureUseVersion.toString()}::bigint
        )`;
      }),
      sql`, `,
    );
    const result = await transaction.execute<HashedSourceRow>(sql`
      with requested(message_id, grant_id, grant_version, message_version,
        message_sequence, source_user_id, source_author_future_use_version) as (
        values ${requestedValues}
      )
      select message.id::text as message_id,
        requested.grant_id::text as grant_id,
        requested.grant_version::text as grant_version,
        message.version::text as message_version,
        message.message_sequence::text as message_sequence,
        message.author_user_id::text as source_user_id,
        message.source_author_future_use_version::text as source_author_future_use_version,
        encode(sha256(convert_to(message.display_content, 'UTF8')), 'hex') as content_hash
      from requested
      join room_messages as message
        on message.id = requested.message_id
        and message.version = requested.message_version
        and message.message_sequence = requested.message_sequence
        and message.author_user_id = requested.source_user_id
        and message.source_author_future_use_version = requested.source_author_future_use_version
        and message.retrospective_grant_id = requested.grant_id
        and message.retrospective_grant_version = requested.grant_version
      join room_message_retrospective_grants as grant_record
        on grant_record.id = requested.grant_id
        and grant_record.version = requested.grant_version
      where message.fixture_namespace = ${fixtureNamespace}
        and message.case_id = ${caseId}::uuid
        and message.room_id = ${roomId}::uuid
        and message.author_type = 'human'
        and message.message_type = 'human'
        and message.status = 'saved'
        and message.creation_shared_ai_use_class = 'ordinary_prohibited'
        and message.source_author_future_use_state = 'eligible'
        and message.future_shared_ai_use_status = 'eligible'
        and message.invalidated_at is null
        and message.invalidated_by_operation_id is null
        and message.source_time_compatibility_revision = ${String(sharedAiSourceTimeCompatibilityRevision)}
        and message.source_time_migration_provenance = 'new_write'
        and message.producing_model_compatibility_digest is null
        and grant_record.status = 'effective'
        and grant_record.purpose = 'shared_conversation'
        and grant_record.expires_at > clock_timestamp()
        and grant_record.fixture_namespace = ${fixtureNamespace}
        and grant_record.case_id = ${caseId}::uuid
        and grant_record.room_id = ${roomId}::uuid
    `);
    hashedRows.push(...result.rows);
  }
  if (
    hashedRows.length !== hashCandidates.length ||
    new Set(hashedRows.map(({ message_id }) => message_id)).size !==
      hashedRows.length
  ) {
    return { status: "unavailable" };
  }
  const hashedBySourceId = new Map(
    hashedRows.map((row) => [row.message_id, row]),
  );

  for (const candidate of candidates) {
    if (proofBySourceId.has(candidate.ref.sourceId)) continue;
    const grantId = candidate.row.retrospective_grant_id;
    const grantVersion = candidate.row.retrospective_grant_version;
    if (grantId === null || grantVersion === null) {
      return { status: "unavailable" };
    }
    const grant = parsedGrants.get(grantId);
    const captured = parsedSourcesByGrant
      .get(grantId)
      ?.find(({ messageId }) => messageId === candidate.ref.sourceId);
    const hashed = hashedBySourceId.get(candidate.ref.sourceId);
    if (!grant || !captured || !hashed || !isDigest(hashed.content_hash)) {
      return { status: "unavailable" };
    }
    if (
      hashed.grant_id !== grantId ||
      hashed.grant_version !== grantVersion ||
      hashed.message_version !== captured.messageVersion.toString() ||
      hashed.message_sequence !== captured.messageSequence.toString() ||
      hashed.source_user_id !== captured.sourceUserId ||
      hashed.source_author_future_use_version !==
        captured.sourceAuthorFutureUseVersion.toString() ||
      hashed.content_hash !== captured.contentHash
    ) {
      return { status: "unavailable" };
    }
    const authorityDigest = hashJson({
      contract: "shared_runtime_retrospective_grant_proof/1",
      fixtureNamespace,
      caseId,
      roomId,
      relationshipId,
      sourceRef: candidate.ref,
      grant: {
        id: grant.row.id,
        version: grant.version.toString(),
        purpose: grant.row.purpose,
        status: grant.row.status,
        fromSequence: grant.fromSequence.toString(),
        throughSequence: grant.throughSequence.toString(),
        sourceCount: grant.sourceCount,
        sourceSetDigest: grant.row.source_set_digest,
        participantSetVersion: grant.participantSetVersion.toString(),
        participantSetDigest: grant.row.participant_set_digest,
        proposalHash: grant.row.proposal_hash,
        resolvedAt: grant.row.resolved_at,
        expiresAt: grant.expiresAt,
      },
      participantSet: currentParticipants,
      capturedParticipantSet: capturedParticipantsByGrant.get(grantId),
      capturedSource: {
        messageId: captured.messageId,
        messageVersion: captured.messageVersion.toString(),
        messageSequence: captured.messageSequence.toString(),
        sourceUserId: captured.sourceUserId,
        sourceAuthorFutureUseVersion:
          captured.sourceAuthorFutureUseVersion.toString(),
        contentHash: hashed.content_hash,
      },
    });
    const proof = proofForCandidate(candidate, "eligible", authorityDigest);
    if (!proof) return { status: "unavailable" };
    proofBySourceId.set(candidate.ref.sourceId, proof);
  }

  const proofs: SharedRuntimeSourceGrantProof[] = [];
  for (const { ref } of candidates) {
    const proof = proofBySourceId.get(ref.sourceId);
    if (!proof) return { status: "unavailable" };
    proofs.push(proof);
  }
  return {
    status: "available",
    proofs,
  };
}
