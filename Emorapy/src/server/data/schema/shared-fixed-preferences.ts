import { sql } from "drizzle-orm";
import {
  bigint,
  check,
  foreignKey,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";

import {
  sharedFixedPacingOptions,
  sharedFixedQuestionStyles,
  sharedFixedResponseLengths,
} from "../../../shared/contracts/shared-fixed-preferences";
import { relationshipParticipants } from "./relationship";

export const sharedFixedResponseLength = pgEnum(
  "shared_fixed_response_length",
  sharedFixedResponseLengths,
);

export const sharedFixedQuestionStyle = pgEnum(
  "shared_fixed_question_style",
  sharedFixedQuestionStyles,
);

export const sharedFixedPacing = pgEnum(
  "shared_fixed_pacing",
  sharedFixedPacingOptions,
);

export const sharedFixedPreferences = pgTable(
  "shared_fixed_preferences",
  {
    fixtureNamespace: text("fixture_namespace").notNull(),
    relationshipId: uuid("relationship_id").notNull(),
    ownerUserId: uuid("owner_user_id").notNull(),
    responseLength: sharedFixedResponseLength("response_length"),
    questionStyle: sharedFixedQuestionStyle("question_style"),
    pacing: sharedFixedPacing("pacing"),
    currentVersion: bigint("current_version", { mode: "number" })
      .notNull()
      .default(1),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({
      columns: [
        table.fixtureNamespace,
        table.relationshipId,
        table.ownerUserId,
      ],
    }),
    foreignKey({
      columns: [table.relationshipId, table.ownerUserId],
      foreignColumns: [
        relationshipParticipants.relationshipId,
        relationshipParticipants.userId,
      ],
      name: "shared_fixed_preferences_participant_fk",
    }).onDelete("restrict"),
    check(
      "shared_fixed_preferences_version_positive",
      sql`${table.currentVersion} > 0`,
    ),
  ],
);
