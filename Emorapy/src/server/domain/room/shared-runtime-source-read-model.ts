import { sql, type SQL } from "drizzle-orm";
import { z } from "zod";

import type { EmorapyDatabase } from "@/server/data/database";
import type { RelationshipAuthorityTransaction } from "@/server/domain/relationship/relationship-authority-lock";

export type SharedRuntimeSourceMetadataRow = Readonly<{
  id: string;
  fixture_namespace: string;
  case_id: string;
  room_id: string | null;
  author_type: string;
  author_user_id: string | null;
  message_type: string;
  facilitator_requested: boolean;
  message_sequence: string | null;
  room_version: string;
  status: string;
  version: string;
  invalidated_at: string | null;
  invalidated_by_operation_id: string | null;
  charter_version_at_creation: string | null;
  creation_shared_ai_use_class: string | null;
  source_author_future_use_version: string | null;
  source_author_future_use_state: string | null;
  retrospective_grant_id: string | null;
  retrospective_grant_version: string | null;
  future_shared_ai_use_status: string | null;
  source_time_compatibility_revision: string | null;
  producing_model_compatibility_digest: string | null;
  source_time_migration_provenance: string | null;
}>;

export type SharedRuntimeSourceMetadataReadResult =
  | Readonly<{
      status: "available";
      rows: readonly SharedRuntimeSourceMetadataRow[];
    }>
  | Readonly<{ status: "unavailable" }>;

type SourceMetadataDatabase =
  EmorapyDatabase | RelationshipAuthorityTransaction;

const postgresBigintMaximum = 9_223_372_036_854_775_807n;
const sourceIdSchema = z.uuid();

type SourceMetadataScope = Readonly<{
  fixtureNamespace: string;
  caseId: string;
  roomId: string;
}>;

function parsePositiveSequence(value: bigint): boolean {
  return value > 0n && value <= postgresBigintMaximum;
}

async function selectSourceMetadataRowsUsing(
  database: SourceMetadataDatabase,
  input: SourceMetadataScope,
  selector: SQL,
): Promise<readonly SharedRuntimeSourceMetadataRow[]> {
  const result = await database.execute<SharedRuntimeSourceMetadataRow>(sql`
    select id::text as id,
      fixture_namespace,
      case_id::text as case_id,
      room_id::text as room_id,
      author_type::text as author_type,
      author_user_id::text as author_user_id,
      message_type,
      facilitator_requested,
      message_sequence::text as message_sequence,
      room_version::text as room_version,
      status::text as status,
      version::text as version,
      invalidated_at::text as invalidated_at,
      invalidated_by_operation_id::text as invalidated_by_operation_id,
      charter_version_at_creation::text as charter_version_at_creation,
      creation_shared_ai_use_class::text as creation_shared_ai_use_class,
      source_author_future_use_version::text as source_author_future_use_version,
      source_author_future_use_state::text as source_author_future_use_state,
      retrospective_grant_id::text as retrospective_grant_id,
      retrospective_grant_version::text as retrospective_grant_version,
      future_shared_ai_use_status::text as future_shared_ai_use_status,
      source_time_compatibility_revision::text as source_time_compatibility_revision,
      producing_model_compatibility_digest,
      source_time_migration_provenance
    from room_messages
    where fixture_namespace = ${input.fixtureNamespace}
      and case_id = ${input.caseId}::uuid
      and room_id = ${input.roomId}::uuid
      and ${selector}
    order by room_messages.message_sequence asc
  `);
  return result.rows;
}

function rowsMatchScopeAndOrder(
  rows: readonly SharedRuntimeSourceMetadataRow[],
  input: SourceMetadataScope,
): boolean {
  let previousSequence: bigint | null = null;
  const seenIds = new Set<string>();
  for (const row of rows) {
    if (
      row.fixture_namespace !== input.fixtureNamespace ||
      row.case_id !== input.caseId ||
      row.room_id !== input.roomId ||
      row.message_sequence === null ||
      seenIds.has(row.id)
    ) {
      return false;
    }
    const sequence = parseDecimalBigint(row.message_sequence);
    if (
      sequence === null ||
      sequence <= 0n ||
      (previousSequence !== null && sequence <= previousSequence)
    ) {
      return false;
    }
    previousSequence = sequence;
    seenIds.add(row.id);
  }
  return true;
}

/** Reads only source metadata; callers must hold the Room authority locks. */
export async function readSharedRuntimeSourceMetadataUsing(
  database: SourceMetadataDatabase,
  input: Readonly<{
    fixtureNamespace: string;
    caseId: string;
    roomId: string;
    historyStartSequence: bigint;
    readThroughSequence: bigint;
  }>,
): Promise<SharedRuntimeSourceMetadataReadResult> {
  if (
    input.fixtureNamespace.trim().length === 0 ||
    input.caseId.trim().length === 0 ||
    input.roomId.trim().length === 0 ||
    !parsePositiveSequence(input.historyStartSequence) ||
    !parsePositiveSequence(input.readThroughSequence) ||
    input.historyStartSequence > input.readThroughSequence
  ) {
    return { status: "unavailable" };
  }

  try {
    const scope = {
      fixtureNamespace: input.fixtureNamespace,
      caseId: input.caseId,
      roomId: input.roomId,
    };
    const rows = await selectSourceMetadataRowsUsing(
      database,
      scope,
      sql`message_sequence >= ${input.historyStartSequence.toString()}::bigint
        and message_sequence <= ${input.readThroughSequence.toString()}::bigint`,
    );
    if (
      !rowsMatchScopeAndOrder(rows, scope) ||
      rows.some((row) => {
        const sequence = parseDecimalBigint(row.message_sequence ?? "");
        return (
          sequence === null ||
          sequence < input.historyStartSequence ||
          sequence > input.readThroughSequence
        );
      })
    ) {
      return { status: "unavailable" };
    }
    return { status: "available", rows };
  } catch {
    return { status: "unavailable" };
  }
}

/** Reads only requested source IDs; callers must hold the Room authority locks. */
export async function readSharedRuntimeSourceMetadataByIdsUsing(
  database: SourceMetadataDatabase,
  input: SourceMetadataScope & Readonly<{ sourceIds: readonly string[] }>,
): Promise<SharedRuntimeSourceMetadataReadResult> {
  if (
    input.fixtureNamespace.trim().length === 0 ||
    input.caseId.trim().length === 0 ||
    input.roomId.trim().length === 0 ||
    input.sourceIds.some(
      (sourceId) => !sourceIdSchema.safeParse(sourceId).success,
    ) ||
    new Set(input.sourceIds).size !== input.sourceIds.length
  ) {
    return { status: "unavailable" };
  }
  if (input.sourceIds.length === 0) return { status: "available", rows: [] };

  try {
    const scope = {
      fixtureNamespace: input.fixtureNamespace,
      caseId: input.caseId,
      roomId: input.roomId,
    };
    const rows: SharedRuntimeSourceMetadataRow[] = [];
    const expectedIds = new Set(input.sourceIds);
    for (let offset = 0; offset < input.sourceIds.length; offset += 64) {
      const batch = input.sourceIds.slice(offset, offset + 64);
      const batchRows = await selectSourceMetadataRowsUsing(
        database,
        scope,
        sql`id in (${sql.join(
          batch.map((sourceId) => sql`${sourceId}::uuid`),
          sql`, `,
        )})`,
      );
      if (
        batchRows.length !== batch.length ||
        !rowsMatchScopeAndOrder(batchRows, scope)
      ) {
        return { status: "unavailable" };
      }
      for (const row of batchRows) {
        if (!expectedIds.delete(row.id)) return { status: "unavailable" };
      }
      rows.push(...batchRows);
    }
    if (expectedIds.size !== 0 || rows.length !== input.sourceIds.length) {
      return { status: "unavailable" };
    }
    return { status: "available", rows };
  } catch {
    return { status: "unavailable" };
  }
}

function parseDecimalBigint(value: string): bigint | null {
  if (!/^(?:0|[1-9][0-9]*)$/.test(value)) return null;
  const parsed = BigInt(value);
  return parsed <= postgresBigintMaximum ? parsed : null;
}
