import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";

import type { EmorapyDatabase } from "@/server/data/database";
import { relationshipRoomPreferences } from "@/server/data/schema";
import { lockRelationshipAuthorityUsing } from "@/server/domain/relationship/relationship-authority-lock";
import { loadRoomAuthoritySnapshotUsing } from "@/server/domain/room/room-authority-snapshot";
import { resolveRoomCapabilities } from "@/server/domain/room/room-capability-resolver";
import { ApplicationError } from "@/shared/contracts/application-error";

type Options = Readonly<{
  database: EmorapyDatabase;
  fixtureNamespace: string;
  now?: () => Date;
}>;

const archiveInputSchema = z
  .object({
    archived: z.boolean(),
    expectedVersion: z.number().int().nonnegative(),
  })
  .strict();
const roomIdSchema = z.string().uuid();

export function createRoomPreferenceService(options: Options) {
  const now = options.now ?? (() => new Date());

  async function setArchived(
    actorUserId: string,
    roomId: string,
    rawInput: z.input<typeof archiveInputSchema>,
  ) {
    const parsed = archiveInputSchema.safeParse(rawInput);
    if (!parsed.success || !roomIdSchema.safeParse(roomId).success) {
      throw new ApplicationError("invalid_request");
    }
    const input = parsed.data;
    const candidate = await loadRoomAuthoritySnapshotUsing(
      options.database,
      options.fixtureNamespace,
      actorUserId,
      roomId,
    );
    if (!candidate) throw new ApplicationError("not_found");

    return options.database.transaction(async (transaction) => {
      await lockRelationshipAuthorityUsing(
        transaction,
        options.fixtureNamespace,
        candidate.relationshipId,
      );
      await transaction.execute(sql`
        select id
        from repair_cases
        where id = ${candidate.caseId}
          and fixture_namespace = ${options.fixtureNamespace}
        for update
      `);
      await transaction.execute(sql`
        select id
        from relationship_rooms
        where id = ${roomId}
          and case_id = ${candidate.caseId}
          and relationship_id = ${candidate.relationshipId}
          and fixture_namespace = ${options.fixtureNamespace}
        for update
      `);

      const current = await loadRoomAuthoritySnapshotUsing(
        transaction,
        options.fixtureNamespace,
        actorUserId,
        roomId,
      );
      if (!current) throw new ApplicationError("not_found");
      if (!resolveRoomCapabilities(current).discover.allowed) {
        throw new ApplicationError("not_found");
      }

      const [preference] = await transaction
        .select({
          archivedAt: relationshipRoomPreferences.archivedAt,
          version: relationshipRoomPreferences.version,
        })
        .from(relationshipRoomPreferences)
        .where(
          and(
            eq(relationshipRoomPreferences.roomId, roomId),
            eq(relationshipRoomPreferences.userId, actorUserId),
            eq(
              relationshipRoomPreferences.fixtureNamespace,
              options.fixtureNamespace,
            ),
          ),
        )
        .limit(1)
        .for("update");
      const currentVersion = preference?.version ?? 0;
      if (input.expectedVersion !== currentVersion) {
        throw new ApplicationError("stale_version", { currentVersion });
      }

      const updatedAt = now();
      const archivedAt = input.archived ? updatedAt : null;
      const version = currentVersion + 1;

      if (preference) {
        await transaction
          .update(relationshipRoomPreferences)
          .set({ archivedAt, updatedAt, version })
          .where(
            and(
              eq(relationshipRoomPreferences.roomId, roomId),
              eq(relationshipRoomPreferences.userId, actorUserId),
              eq(
                relationshipRoomPreferences.fixtureNamespace,
                options.fixtureNamespace,
              ),
              eq(relationshipRoomPreferences.version, currentVersion),
            ),
          );
      } else {
        await transaction.insert(relationshipRoomPreferences).values({
          roomId,
          userId: actorUserId,
          archivedAt,
          updatedAt,
          version,
          fixtureNamespace: options.fixtureNamespace,
        });
      }

      return {
        roomId,
        archivedAt: archivedAt?.toISOString() ?? null,
        version,
      };
    });
  }

  return { setArchived };
}
