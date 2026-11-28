import { sql } from "drizzle-orm";
import {
  bigint,
  check,
  index,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

export const principalStatus = pgEnum("principal_status", [
  "active",
  "disabled",
]);

export const users = pgTable(
  "users",
  {
    id: uuid("id").primaryKey(),
    fixtureKey: text("fixture_key"),
    authProvider: text("auth_provider"),
    authSubject: text("auth_subject"),
    connectionCode: text("connection_code"),
    displayName: text("display_name").notNull(),
    avatarKey: text("avatar_key").notNull(),
    status: principalStatus("status").notNull().default("active"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    version: bigint("version", { mode: "number" }).notNull().default(1),
    fixtureNamespace: text("fixture_namespace").notNull(),
  },
  (table) => [
    uniqueIndex("users_namespace_id_unique").on(
      table.fixtureNamespace,
      table.id,
    ),
    uniqueIndex("users_fixture_namespace_key_unique").on(
      table.fixtureNamespace,
      table.fixtureKey,
    ),
    uniqueIndex("users_namespace_auth_subject_unique").on(
      table.fixtureNamespace,
      table.authProvider,
      table.authSubject,
    ),
    uniqueIndex("users_namespace_connection_code_unique").on(
      table.fixtureNamespace,
      table.connectionCode,
    ),
    check(
      "users_auth_identity_pair_check",
      sql`(${table.authProvider} is null and ${table.authSubject} is null) or (${table.authProvider} = 'clerk' and ${table.authSubject} is not null)`,
    ),
    check(
      "users_connection_code_format_check",
      sql`${table.connectionCode} is null or ${table.connectionCode} ~ '^[A-HJ-NP-Z2-9]{12}$'`,
    ),
    check("users_version_positive", sql`${table.version} > 0`),
  ],
);

export const applicationSessions = pgTable(
  "application_sessions",
  {
    id: uuid("id").primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    environment: text("environment").notNull(),
    issuedAt: timestamp("issued_at", { withTimezone: true }).notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }),
    fixtureNamespace: text("fixture_namespace").notNull(),
  },
  (table) => [
    index("application_sessions_user_expiry_idx").on(
      table.userId,
      table.expiresAt,
    ),
    index("application_sessions_fixture_namespace_idx").on(
      table.fixtureNamespace,
    ),
    check(
      "application_sessions_environment_check",
      sql`${table.environment} in ('local', 'test', 'preview', 'hosted_demo')`,
    ),
    check(
      "application_sessions_expiry_after_issue",
      sql`${table.expiresAt} > ${table.issuedAt}`,
    ),
  ],
);
