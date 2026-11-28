import { and, eq, inArray, isNull } from "drizzle-orm";
import { z } from "zod";

import type { EmorapyDatabase } from "@/server/data/database";
import type { SharedFixedPreferencesAllocationReader } from "@/server/domain/personal-context/shared-fixed-preferences-rollout";
import {
  relationshipParticipants,
  relationships,
  sharedFixedPreferences,
  users,
} from "@/server/data/schema";
import { lockRelationshipAuthorityUsing } from "@/server/domain/relationship/relationship-authority-lock";
import { ApplicationError } from "@/shared/contracts/application-error";
import {
  saveSharedFixedPreferencesRequestSchema,
  type SharedFixedPreferences,
  type SharedFixedPreferencesReadResult,
  type SharedFixedPreferencesSaveResult,
  type SharedFixedPreferencesView,
} from "@/shared/contracts/shared-fixed-preferences";

type Options = Readonly<{
  database: EmorapyDatabase;
  fixtureNamespace: string;
  allocationEnabledUsing?: SharedFixedPreferencesAllocationReader;
  now?: () => Date;
}>;

type Transaction = Parameters<Parameters<EmorapyDatabase["transaction"]>[0]>[0];
type SaveInput = z.input<typeof saveSharedFixedPreferencesRequestSchema>;
type Database = EmorapyDatabase | Transaction;
const ownerUserIdSchema = z.string().uuid();

const emptyPreferences: SharedFixedPreferences = {
  responseLength: null,
  questionStyle: null,
  pacing: null,
};

function preferencesMatch(
  first: SharedFixedPreferences,
  second: SharedFixedPreferences,
) {
  return (
    first.responseLength === second.responseLength &&
    first.questionStyle === second.questionStyle &&
    first.pacing === second.pacing
  );
}

function makeView(
  relationship: Readonly<{
    id: string;
    status: "linked" | "paused";
    version: number;
    featureEnabled: boolean;
  }>,
  setting: Readonly<{
    version: number;
    preferences: SharedFixedPreferences;
  }>,
): SharedFixedPreferencesView {
  return {
    relationshipId: relationship.id,
    relationshipStatus: relationship.status,
    relationshipVersion: relationship.version,
    version: setting.version,
    preferences: setting.preferences,
    permissions: {
      canSet: relationship.status === "linked" && relationship.featureEnabled,
      canWithdraw: true,
      featureEnabled: relationship.featureEnabled,
    },
  };
}

export function createSharedFixedPreferencesService(options: Options) {
  const now = options.now ?? (() => new Date());

  async function readUsing(
    database: Database,
    ownerUserId: string,
  ): Promise<SharedFixedPreferencesReadResult> {
    const [relationship] = await database
      .select({
        id: relationships.id,
        status: relationships.status,
        version: relationships.version,
      })
      .from(relationshipParticipants)
      .innerJoin(
        relationships,
        and(
          eq(relationships.id, relationshipParticipants.relationshipId),
          eq(relationships.fixtureNamespace, options.fixtureNamespace),
        ),
      )
      .innerJoin(
        users,
        and(
          eq(users.id, relationshipParticipants.userId),
          eq(users.fixtureNamespace, options.fixtureNamespace),
        ),
      )
      .where(
        and(
          eq(
            relationshipParticipants.fixtureNamespace,
            options.fixtureNamespace,
          ),
          eq(relationshipParticipants.userId, ownerUserId),
          isNull(relationshipParticipants.accessEndedAt),
          eq(users.status, "active"),
          inArray(relationships.status, ["linked", "paused"]),
        ),
      )
      .limit(1);

    if (!relationship) {
      return { kind: "unavailable", reason: "relationship_unavailable" };
    }

    const eligibleRelationship =
      relationship.status === "linked"
        ? { ...relationship, status: "linked" as const }
        : relationship.status === "paused"
          ? { ...relationship, status: "paused" as const }
          : null;
    if (!eligibleRelationship) {
      return { kind: "unavailable", reason: "relationship_unavailable" };
    }

    return readRelationshipAndSettingUsing(
      database,
      ownerUserId,
      eligibleRelationship,
    );
  }

  async function readRelationshipAndSettingUsing(
    database: Database,
    ownerUserId: string,
    relationship: Readonly<{
      id: string;
      status: "linked" | "paused";
      version: number;
    }>,
  ): Promise<SharedFixedPreferencesReadResult> {
    const participants = await database
      .select({
        userId: relationshipParticipants.userId,
        userStatus: users.status,
      })
      .from(relationshipParticipants)
      .innerJoin(
        users,
        and(
          eq(users.id, relationshipParticipants.userId),
          eq(users.fixtureNamespace, options.fixtureNamespace),
        ),
      )
      .where(
        and(
          eq(
            relationshipParticipants.fixtureNamespace,
            options.fixtureNamespace,
          ),
          eq(relationshipParticipants.relationshipId, relationship.id),
          isNull(relationshipParticipants.accessEndedAt),
        ),
      );
    if (
      participants.length !== 2 ||
      participants.some((participant) => participant.userStatus !== "active") ||
      !participants.some((participant) => participant.userId === ownerUserId)
    ) {
      return { kind: "unavailable", reason: "relationship_unavailable" };
    }

    const [row] = await database
      .select()
      .from(sharedFixedPreferences)
      .where(
        and(
          eq(sharedFixedPreferences.fixtureNamespace, options.fixtureNamespace),
          eq(sharedFixedPreferences.relationshipId, relationship.id),
          eq(sharedFixedPreferences.ownerUserId, ownerUserId),
        ),
      )
      .limit(1);

    if (
      !Number.isSafeInteger(relationship.version) ||
      relationship.version < 1 ||
      (row &&
        (!Number.isSafeInteger(row.currentVersion) || row.currentVersion < 1))
    ) {
      throw new ApplicationError("internal_failure");
    }

    const featureEnabled = options.allocationEnabledUsing
      ? await options.allocationEnabledUsing(database, relationship.id)
      : true;
    if (!featureEnabled && !row) {
      return { kind: "unavailable", reason: "feature_not_enabled" };
    }

    return {
      kind: "available",
      setting: makeView(
        { ...relationship, featureEnabled },
        {
          version: row?.currentVersion ?? 0,
          preferences: row
            ? {
                responseLength: row.responseLength,
                questionStyle: row.questionStyle,
                pacing: row.pacing,
              }
            : emptyPreferences,
        },
      ),
    };
  }

  async function read(ownerUserId: string) {
    if (!ownerUserIdSchema.safeParse(ownerUserId).success) {
      return {
        kind: "unavailable",
        reason: "relationship_unavailable",
      } as const;
    }
    return options.database.transaction(
      (transaction) => readUsing(transaction, ownerUserId),
      { isolationLevel: "repeatable read", accessMode: "read only" },
    );
  }

  async function save(
    ownerUserId: string,
    rawInput: SaveInput,
  ): Promise<SharedFixedPreferencesSaveResult> {
    const parsed = saveSharedFixedPreferencesRequestSchema.safeParse(rawInput);
    if (!ownerUserIdSchema.safeParse(ownerUserId).success || !parsed.success) {
      throw new ApplicationError("invalid_request");
    }

    const { relationshipId, expectedVersion, preferences } = parsed.data;

    return options.database.transaction(async (transaction) => {
      await lockRelationshipAuthorityUsing(
        transaction,
        options.fixtureNamespace,
        relationshipId,
      );

      const currentRead = await readUsing(transaction, ownerUserId);
      if (
        currentRead.kind !== "available" ||
        currentRead.setting.relationshipId !== relationshipId
      ) {
        throw new ApplicationError("forbidden");
      }
      const relationship = {
        id: currentRead.setting.relationshipId,
        status: currentRead.setting.relationshipStatus,
        version: currentRead.setting.relationshipVersion,
        featureEnabled: currentRead.setting.permissions.featureEnabled,
      };
      if (
        !Number.isSafeInteger(relationship.version) ||
        relationship.version < 1
      ) {
        throw new ApplicationError("internal_failure");
      }

      const [current] = await transaction
        .select()
        .from(sharedFixedPreferences)
        .where(
          and(
            eq(
              sharedFixedPreferences.fixtureNamespace,
              options.fixtureNamespace,
            ),
            eq(sharedFixedPreferences.relationshipId, relationshipId),
            eq(sharedFixedPreferences.ownerUserId, ownerUserId),
          ),
        )
        .for("update");
      const currentPreferences: SharedFixedPreferences = current
        ? {
            responseLength: current.responseLength,
            questionStyle: current.questionStyle,
            pacing: current.pacing,
          }
        : emptyPreferences;
      const currentVersion = current?.currentVersion ?? 0;
      if (
        !Number.isSafeInteger(currentVersion) ||
        currentVersion < 0 ||
        currentVersion >= Number.MAX_SAFE_INTEGER
      ) {
        throw new ApplicationError("internal_failure");
      }

      if (preferencesMatch(currentPreferences, preferences)) {
        return {
          kind: "unchanged",
          setting: makeView(relationship, {
            version: currentVersion,
            preferences: currentPreferences,
          }),
        };
      }

      if (currentVersion !== expectedVersion) {
        throw new ApplicationError("stale_version", {
          currentVersion,
          currentState: relationship.status,
        });
      }

      const isWithdrawal = Object.values(preferences).every(
        (value) => value === null,
      );
      if (relationship.status === "paused" && !isWithdrawal) {
        throw new ApplicationError("relationship_paused");
      }
      if (!relationship.featureEnabled && !isWithdrawal) {
        throw new ApplicationError("forbidden");
      }

      const nextVersion = currentVersion + 1;
      const changedAt = now();
      if (current) {
        const [updated] = await transaction
          .update(sharedFixedPreferences)
          .set({
            responseLength: preferences.responseLength,
            questionStyle: preferences.questionStyle,
            pacing: preferences.pacing,
            currentVersion: nextVersion,
            updatedAt: changedAt,
          })
          .where(
            and(
              eq(
                sharedFixedPreferences.fixtureNamespace,
                options.fixtureNamespace,
              ),
              eq(sharedFixedPreferences.relationshipId, relationshipId),
              eq(sharedFixedPreferences.ownerUserId, ownerUserId),
              eq(sharedFixedPreferences.currentVersion, currentVersion),
            ),
          )
          .returning();
        if (!updated) throw new ApplicationError("internal_failure");
        return {
          kind: "saved",
          setting: makeView(relationship, {
            version: updated.currentVersion,
            preferences: {
              responseLength: updated.responseLength,
              questionStyle: updated.questionStyle,
              pacing: updated.pacing,
            },
          }),
        };
      } else {
        const [inserted] = await transaction
          .insert(sharedFixedPreferences)
          .values({
            fixtureNamespace: options.fixtureNamespace,
            relationshipId,
            ownerUserId,
            responseLength: preferences.responseLength,
            questionStyle: preferences.questionStyle,
            pacing: preferences.pacing,
            currentVersion: nextVersion,
            createdAt: changedAt,
            updatedAt: changedAt,
          })
          .returning();
        if (!inserted) throw new ApplicationError("internal_failure");
        return {
          kind: "saved",
          setting: makeView(relationship, {
            version: inserted.currentVersion,
            preferences: {
              responseLength: inserted.responseLength,
              questionStyle: inserted.questionStyle,
              pacing: inserted.pacing,
            },
          }),
        };
      }
    });
  }

  return { read, save };
}
