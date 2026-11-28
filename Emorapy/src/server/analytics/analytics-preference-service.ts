import { and, eq } from "drizzle-orm";

import type { EmorapyDatabase } from "@/server/data/database";
import { analyticsPreferences } from "@/server/data/schema/analytics-preference";
import { users } from "@/server/data/schema/identity";

export type AnalyticsPreferenceChoice = "granted" | "denied" | "unset";

export type AnalyticsPreferenceActor = Readonly<{
  canonicalIdentity: string;
  preferenceRead: Readonly<{
    status: "available";
    choice:
      | Readonly<{ status: "unset" }>
      | Readonly<{ status: "denied" }>
      | Readonly<{
          status: "granted";
          grant: Readonly<{
            purpose: "product_analytics";
            lane: "account_activity";
            profileVersion: string;
          }>;
        }>;
  }>;
  preferenceEffectiveAt: string | null;
}>;

export type AnalyticsPreferenceUiRead = Readonly<{
  choice: AnalyticsPreferenceChoice;
  policyVersion: string | null;
  updatedAt: string | null;
}>;

export type AnalyticsPreferenceServiceOptions = Readonly<{
  database: EmorapyDatabase;
  fixtureNamespace: string;
  now?: () => Date;
}>;

type PreferenceRow = Readonly<{
  choice: "granted" | "denied" | null;
  policyVersion: string | null;
  updatedAt: Date | null;
}>;

type JoinedActorRow = PreferenceRow &
  Readonly<{
    principalId: string;
    authProvider: string | null;
    authSubject: string | null;
    status: "active" | "disabled";
  }>;

const uuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const clerkSubjectPattern = /^[A-Za-z0-9_-]{1,128}$/;
const policyVersionPattern = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

function timestampIso(value: Date) {
  if (!(value instanceof Date) || !Number.isFinite(value.getTime())) {
    throw new Error("Invalid analytics preference record.");
  }
  return value.toISOString();
}

function storedPreference(row: PreferenceRow) {
  if (row.choice === null) {
    if (row.policyVersion !== null || row.updatedAt !== null) {
      throw new Error("Invalid analytics preference record.");
    }
    return { choice: "unset" as const, policyVersion: null, updatedAt: null };
  }

  if (
    (row.choice !== "granted" && row.choice !== "denied") ||
    row.policyVersion === null ||
    !policyVersionPattern.test(row.policyVersion) ||
    row.updatedAt === null
  ) {
    throw new Error("Invalid analytics preference record.");
  }

  return {
    choice: row.choice,
    policyVersion: row.policyVersion,
    updatedAt: timestampIso(row.updatedAt),
  } as const;
}

function toActor(
  row: JoinedActorRow,
  subject: string,
): AnalyticsPreferenceActor {
  const preference = storedPreference(row);
  const choice =
    preference.choice === "unset"
      ? { status: "unset" as const }
      : preference.choice === "denied"
        ? { status: "denied" as const }
        : {
            status: "granted" as const,
            grant: {
              purpose: "product_analytics" as const,
              lane: "account_activity" as const,
              profileVersion: preference.policyVersion,
            },
          };

  return {
    canonicalIdentity: `clerk:${subject}`,
    preferenceRead: { status: "available", choice },
    preferenceEffectiveAt: preference.updatedAt,
  };
}

function uiRead(row: PreferenceRow): AnalyticsPreferenceUiRead {
  return storedPreference(row);
}

function unsetActor(subject: string): AnalyticsPreferenceActor {
  return {
    canonicalIdentity: `clerk:${subject}`,
    preferenceRead: {
      status: "available",
      choice: { status: "unset" },
    },
    preferenceEffectiveAt: null,
  };
}

function joinPreferenceColumns() {
  return {
    principalId: users.id,
    authProvider: users.authProvider,
    authSubject: users.authSubject,
    status: users.status,
    choice: analyticsPreferences.choice,
    policyVersion: analyticsPreferences.policyVersion,
    updatedAt: analyticsPreferences.updatedAt,
  };
}

function joinedPreferenceQuery(database: EmorapyDatabase) {
  return database
    .select(joinPreferenceColumns())
    .from(users)
    .leftJoin(
      analyticsPreferences,
      and(
        eq(analyticsPreferences.fixtureNamespace, users.fixtureNamespace),
        eq(analyticsPreferences.principalId, users.id),
      ),
    );
}

function activePrincipalScope(principalId: string, fixtureNamespace: string) {
  return and(
    eq(users.fixtureNamespace, fixtureNamespace),
    eq(users.id, principalId),
    eq(users.authProvider, "clerk"),
    eq(users.status, "active"),
  );
}

export function createAnalyticsPreferenceService(
  options: AnalyticsPreferenceServiceOptions,
) {
  const now = options.now ?? (() => new Date());

  async function readByPrincipalId(principalId: string) {
    const [row] = await joinedPreferenceQuery(options.database)
      .where(activePrincipalScope(principalId, options.fixtureNamespace))
      .limit(1);
    return (row as JoinedActorRow | undefined) ?? null;
  }

  async function readByClerkSubject(subject: string) {
    const [row] = await joinedPreferenceQuery(options.database)
      .where(
        and(
          eq(users.fixtureNamespace, options.fixtureNamespace),
          eq(users.authProvider, "clerk"),
          eq(users.authSubject, subject),
        ),
      )
      .limit(1);
    return (row as JoinedActorRow | undefined) ?? null;
  }

  return {
    async readForPrincipal(principalId: string) {
      if (!uuidPattern.test(principalId)) return null;
      const row = await readByPrincipalId(principalId);
      if (!row || row.authProvider !== "clerk" || !row.authSubject) return null;
      return toActor(row, row.authSubject);
    },

    async readForClerkSubject(subject: string) {
      if (!clerkSubjectPattern.test(subject)) return null;
      const row = await readByClerkSubject(subject);
      if (!row) return unsetActor(subject);
      if (
        row.status !== "active" ||
        row.authProvider !== "clerk" ||
        row.authSubject !== subject
      ) {
        return null;
      }
      return toActor(row, subject);
    },

    async readChoice(principalId: string) {
      if (!uuidPattern.test(principalId)) return null;
      const row = await readByPrincipalId(principalId);
      return row ? uiRead(row) : null;
    },

    async setChoice(
      principalId: string,
      input: Readonly<{
        choice: Exclude<AnalyticsPreferenceChoice, "unset">;
        policyVersion: string;
      }>,
    ) {
      if (!uuidPattern.test(principalId)) return null;
      if (
        (input.choice !== "granted" && input.choice !== "denied") ||
        !policyVersionPattern.test(input.policyVersion)
      ) {
        throw new TypeError("Invalid analytics preference input.");
      }

      return options.database.transaction(async (transaction) => {
        const [principal] = await transaction
          .select({ principalId: users.id })
          .from(users)
          .where(activePrincipalScope(principalId, options.fixtureNamespace))
          .for("update")
          .limit(1);

        if (!principal) return null;

        const updatedAt = now();
        if (
          !(updatedAt instanceof Date) ||
          !Number.isFinite(updatedAt.getTime())
        ) {
          throw new TypeError("Invalid analytics preference timestamp.");
        }

        const [row] = await transaction
          .insert(analyticsPreferences)
          .values({
            fixtureNamespace: options.fixtureNamespace,
            principalId,
            choice: input.choice,
            policyVersion: input.policyVersion,
            updatedAt,
          })
          .onConflictDoUpdate({
            target: [
              analyticsPreferences.fixtureNamespace,
              analyticsPreferences.principalId,
            ],
            set: {
              choice: input.choice,
              policyVersion: input.policyVersion,
              updatedAt,
            },
          })
          .returning({
            choice: analyticsPreferences.choice,
            policyVersion: analyticsPreferences.policyVersion,
            updatedAt: analyticsPreferences.updatedAt,
          });

        if (!row)
          throw new Error("Analytics preference write returned no row.");
        return uiRead(row);
      });
    },
  };
}
