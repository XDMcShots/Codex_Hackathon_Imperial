import { sql } from "drizzle-orm";

import type { RelationshipAuthorityTransaction } from "@/server/domain/relationship/relationship-authority-lock";
import { ApplicationError } from "@/shared/contracts/application-error";

export const sharedRuntimeHistoryPolicyRevision =
  "ecr_shared_history/1" as const;

const postgresBigintMaximum = 9_223_372_036_854_775_807n;

type LockedRoomRow = Readonly<{
  case_id: string;
  relationship_id: string;
  message_sequence: string;
}>;

type SharedRuntimeRoomHeadRow = Readonly<{
  fixture_namespace: string;
  room_id: string;
  case_id: string;
  relationship_id: string;
  history_policy_revision: string;
  history_start_sequence: string;
  continuity_epoch: string;
  fence: string;
  created_at: string;
}>;

function parseNonnegativePgBigint(value: string): bigint | null {
  if (!/^(?:0|[1-9][0-9]*)$/.test(value)) return null;
  const parsed = BigInt(value);
  return parsed <= postgresBigintMaximum ? parsed : null;
}

export async function ensureSharedRuntimeHistoryHeadUsing(
  transaction: RelationshipAuthorityTransaction,
  input: Readonly<{
    fixtureNamespace: string;
    roomId: string;
    caseId: string;
    relationshipId: string;
    createdAt: Date;
  }>,
) {
  if (!Number.isFinite(input.createdAt.getTime())) {
    throw new ApplicationError("internal_failure");
  }

  const lockedRoomResult = await transaction.execute<LockedRoomRow>(sql`
    select case_id::text as case_id,
      relationship_id::text as relationship_id,
      message_sequence::text as message_sequence
    from relationship_rooms
    where fixture_namespace = ${input.fixtureNamespace}
      and id = ${input.roomId}::uuid
      and case_id = ${input.caseId}::uuid
      and relationship_id = ${input.relationshipId}::uuid
    for update
  `);
  const lockedRoom = lockedRoomResult.rows[0];
  if (
    !lockedRoom ||
    lockedRoom.case_id !== input.caseId ||
    lockedRoom.relationship_id !== input.relationshipId
  ) {
    throw new ApplicationError("internal_failure");
  }

  const messageSequence = parseNonnegativePgBigint(lockedRoom.message_sequence);
  if (messageSequence === null || messageSequence === postgresBigintMaximum) {
    throw new ApplicationError("internal_failure");
  }
  const proposedStartSequence = messageSequence + 1n;

  await transaction.execute(sql`
    insert into shared_runtime_room_heads (
      fixture_namespace,
      room_id,
      case_id,
      relationship_id,
      history_policy_revision,
      history_start_sequence,
      continuity_epoch,
      fence,
      created_at
    ) values (
      ${input.fixtureNamespace},
      ${input.roomId}::uuid,
      ${input.caseId}::uuid,
      ${input.relationshipId}::uuid,
      ${sharedRuntimeHistoryPolicyRevision},
      ${proposedStartSequence.toString()}::bigint,
      1,
      0,
      ${input.createdAt}
    )
    on conflict (fixture_namespace, room_id) do nothing
  `);

  const headResult = await transaction.execute<SharedRuntimeRoomHeadRow>(sql`
    select fixture_namespace,
      room_id::text as room_id,
      case_id::text as case_id,
      relationship_id::text as relationship_id,
      history_policy_revision,
      history_start_sequence::text as history_start_sequence,
      continuity_epoch::text as continuity_epoch,
      fence::text as fence,
      created_at::text as created_at
    from shared_runtime_room_heads
    where fixture_namespace = ${input.fixtureNamespace}
      and room_id = ${input.roomId}::uuid
    for update
  `);
  const head = headResult.rows[0];
  if (
    !head ||
    head.fixture_namespace !== input.fixtureNamespace ||
    head.room_id !== input.roomId ||
    head.case_id !== input.caseId ||
    head.relationship_id !== input.relationshipId ||
    head.history_policy_revision !== sharedRuntimeHistoryPolicyRevision ||
    parseNonnegativePgBigint(head.history_start_sequence) === null ||
    parseNonnegativePgBigint(head.history_start_sequence) === 0n ||
    parseNonnegativePgBigint(head.continuity_epoch) === null ||
    parseNonnegativePgBigint(head.continuity_epoch) === 0n ||
    parseNonnegativePgBigint(head.fence) === null ||
    typeof head.created_at !== "string" ||
    !Number.isFinite(Date.parse(head.created_at))
  ) {
    throw new ApplicationError("internal_failure");
  }

  return {
    historyStartSequence: head.history_start_sequence,
  } as const;
}
