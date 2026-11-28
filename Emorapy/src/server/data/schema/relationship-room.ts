import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  foreignKey,
  index,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

import { repairCases } from "./case";
import { users } from "./identity";
import { relationships } from "./relationship";

export const relationshipRooms = pgTable(
  "relationship_rooms",
  {
    id: uuid("id").primaryKey(),
    caseId: uuid("case_id").notNull(),
    relationshipId: uuid("relationship_id")
      .notNull()
      .references(() => relationships.id, { onDelete: "restrict" }),
    sharedRuntimeAdmissionPaused: boolean("shared_runtime_admission_paused")
      .notNull()
      .default(false),
    messageSequence: bigint("message_sequence", { mode: "number" })
      .notNull()
      .default(0),
    eventSequence: bigint("event_sequence", { mode: "number" })
      .notNull()
      .default(0),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    fixtureNamespace: text("fixture_namespace").notNull(),
  },
  (table) => [
    uniqueIndex("relationship_rooms_namespace_id_unique").on(
      table.fixtureNamespace,
      table.id,
    ),
    uniqueIndex("relationship_rooms_case_unique").on(
      table.fixtureNamespace,
      table.caseId,
    ),
    uniqueIndex("relationship_rooms_case_identity_unique").on(
      table.fixtureNamespace,
      table.caseId,
      table.id,
    ),
    uniqueIndex("relationship_rooms_case_scope_unique").on(
      table.fixtureNamespace,
      table.caseId,
      table.relationshipId,
      table.id,
    ),
    index("relationship_rooms_relationship_activity_idx").on(
      table.fixtureNamespace,
      table.relationshipId,
      table.updatedAt,
    ),
    foreignKey({
      columns: [table.fixtureNamespace, table.caseId, table.relationshipId],
      foreignColumns: [
        repairCases.fixtureNamespace,
        repairCases.id,
        repairCases.relationshipId,
      ],
      name: "relationship_rooms_case_scope_fk",
    }).onDelete("restrict"),
    check(
      "relationship_rooms_sequences_nonnegative",
      sql`${table.messageSequence} >= 0 and ${table.eventSequence} >= 0`,
    ),
  ],
);

export const relationshipRoomPreferences = pgTable(
  "relationship_room_preferences",
  {
    roomId: uuid("room_id").notNull(),
    userId: uuid("user_id").notNull(),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    version: bigint("version", { mode: "number" }).notNull().default(1),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    fixtureNamespace: text("fixture_namespace").notNull(),
  },
  (table) => [
    primaryKey({
      columns: [table.fixtureNamespace, table.roomId, table.userId],
    }),
    foreignKey({
      columns: [table.fixtureNamespace, table.roomId],
      foreignColumns: [
        relationshipRooms.fixtureNamespace,
        relationshipRooms.id,
      ],
      name: "relationship_room_preferences_room_scope_fk",
    }).onDelete("restrict"),
    foreignKey({
      columns: [table.fixtureNamespace, table.userId],
      foreignColumns: [users.fixtureNamespace, users.id],
      name: "relationship_room_preferences_user_scope_fk",
    }).onDelete("restrict"),
    index("relationship_room_preferences_user_archive_idx").on(
      table.fixtureNamespace,
      table.userId,
      table.archivedAt,
    ),
    check(
      "relationship_room_preferences_version_positive",
      sql`${table.version} > 0`,
    ),
  ],
);
