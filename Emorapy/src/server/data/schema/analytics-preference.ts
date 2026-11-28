import { sql } from "drizzle-orm";
import {
  check,
  foreignKey,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";

import { users } from "./identity";

export type AnalyticsPreferenceChoice = "granted" | "denied";

export const analyticsPreferences = pgTable(
  "analytics_preferences",
  {
    fixtureNamespace: text("fixture_namespace").notNull(),
    principalId: uuid("principal_id").notNull(),
    choice: text("choice").$type<AnalyticsPreferenceChoice>().notNull(),
    policyVersion: text("policy_version").notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    primaryKey({
      columns: [table.fixtureNamespace, table.principalId],
      name: "analytics_preferences_namespace_principal_pk",
    }),
    foreignKey({
      columns: [table.fixtureNamespace, table.principalId],
      foreignColumns: [users.fixtureNamespace, users.id],
      name: "analytics_preferences_principal_scope_fk",
    }).onDelete("restrict"),
    check(
      "analytics_preferences_choice_check",
      sql`${table.choice} in ('granted', 'denied')`,
    ),
    check(
      "analytics_preferences_policy_version_check",
      sql`${table.policyVersion} ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$'`,
    ),
  ],
);
