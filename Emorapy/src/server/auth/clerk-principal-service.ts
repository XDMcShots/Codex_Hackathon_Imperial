import { randomBytes, randomUUID } from "node:crypto";

import { and, eq, isNull, sql } from "drizzle-orm";

import type { CurrentPrincipal } from "@/server/auth/current-principal-contract";
import type { AuthEnvironment } from "@/server/config/auth-environment";
import type { EmorapyDatabase } from "@/server/data/database";
import { users } from "@/server/data/schema";
import { ApplicationError } from "@/shared/contracts/application-error";

const connectionCodeAlphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

type ClerkEnvironment = Extract<AuthEnvironment, { provider: "clerk" }>;

type ServiceOptions = Readonly<{
  database: EmorapyDatabase;
  fixtureNamespace: string;
  environment: ClerkEnvironment;
  now?: () => Date;
  createId?: () => string;
  createConnectionCode?: () => string;
}>;

type PrincipalRow = Readonly<{
  id: string;
  fixtureKey: string | null;
  displayName: string;
  avatarKey: string;
  connectionCode: string | null;
}>;

function isUniqueViolation(error: unknown) {
  const visited = new Set<object>();
  let current = error;

  while (typeof current === "object" && current !== null) {
    if (visited.has(current)) return false;
    visited.add(current);

    if ("code" in current && current.code === "23505") return true;
    current = "cause" in current ? current.cause : undefined;
  }

  return false;
}

export function createConnectionCode() {
  return [...randomBytes(12)]
    .map((byte) => connectionCodeAlphabet[byte % connectionCodeAlphabet.length])
    .join("");
}

function readModel(row: PrincipalRow, production: boolean): CurrentPrincipal {
  if (production && row.fixtureKey !== null) {
    throw new ApplicationError("internal_failure");
  }
  return {
    id: row.id,
    displayName: row.displayName,
    avatarKey: row.avatarKey,
    fictional: !production,
    authProvider: "clerk",
    connectionCode: row.connectionCode,
    sessionExpiresAt: null,
    availableActions: ["sign_out"],
  };
}

function normalizedDisplayName(displayName: string) {
  const normalized = displayName.replace(/\s+/g, " ").trim().slice(0, 80);
  return normalized || "Guest participant";
}

export function createClerkPrincipalService(options: ServiceOptions) {
  const production = options.environment.principalMode === "production";
  const now = options.now ?? (() => new Date());
  const createId = options.createId ?? randomUUID;
  const nextConnectionCode =
    options.createConnectionCode ?? createConnectionCode;

  async function readBySubject(subject: string) {
    const [row] = await options.database
      .select({
        id: users.id,
        fixtureKey: users.fixtureKey,
        displayName: users.displayName,
        avatarKey: users.avatarKey,
        connectionCode: users.connectionCode,
      })
      .from(users)
      .where(
        and(
          eq(users.fixtureNamespace, options.fixtureNamespace),
          eq(users.authProvider, "clerk"),
          eq(users.authSubject, subject),
          eq(users.status, "active"),
        ),
      )
      .limit(1);

    return row ?? null;
  }

  async function provision(subject: string, displayName: string) {
    const existing = await readBySubject(subject);
    if (existing) return readModel(existing, production);

    const fixtureKey = production
      ? null
      : subject === options.environment.mayaUserId
        ? "maya"
        : subject === options.environment.danielUserId
          ? "daniel"
          : null;
    const currentTime = now();

    for (let attempt = 0; attempt < 4; attempt += 1) {
      const connectionCode = nextConnectionCode();

      try {
        const row = await options.database.transaction(async (transaction) => {
          const [insideExisting] = await transaction
            .select({
              id: users.id,
              fixtureKey: users.fixtureKey,
              displayName: users.displayName,
              avatarKey: users.avatarKey,
              connectionCode: users.connectionCode,
            })
            .from(users)
            .where(
              and(
                eq(users.fixtureNamespace, options.fixtureNamespace),
                eq(users.authProvider, "clerk"),
                eq(users.authSubject, subject),
                eq(users.status, "active"),
              ),
            )
            .limit(1);
          if (insideExisting) return insideExisting;

          if (fixtureKey) {
            const [mapped] = await transaction
              .update(users)
              .set({
                authProvider: "clerk",
                authSubject: subject,
                connectionCode,
                updatedAt: currentTime,
                version: sql`${users.version} + 1`,
              })
              .where(
                and(
                  eq(users.fixtureNamespace, options.fixtureNamespace),
                  eq(users.fixtureKey, fixtureKey),
                  eq(users.status, "active"),
                  isNull(users.authProvider),
                  isNull(users.authSubject),
                ),
              )
              .returning({
                id: users.id,
                fixtureKey: users.fixtureKey,
                displayName: users.displayName,
                avatarKey: users.avatarKey,
                connectionCode: users.connectionCode,
              });

            if (!mapped) throw new ApplicationError("internal_failure");
            return mapped;
          }

          const [created] = await transaction
            .insert(users)
            .values({
              id: createId(),
              fixtureKey: null,
              authProvider: "clerk",
              authSubject: subject,
              connectionCode,
              displayName: normalizedDisplayName(displayName),
              avatarKey: "participant",
              status: "active",
              createdAt: currentTime,
              updatedAt: currentTime,
              version: 1,
              fixtureNamespace: options.fixtureNamespace,
            })
            .returning({
              id: users.id,
              fixtureKey: users.fixtureKey,
              displayName: users.displayName,
              avatarKey: users.avatarKey,
              connectionCode: users.connectionCode,
            });

          if (!created) throw new ApplicationError("internal_failure");
          return created;
        });

        return readModel(row, production);
      } catch (error) {
        if (fixtureKey) {
          const concurrentlyMapped = await readBySubject(subject);
          if (concurrentlyMapped)
            return readModel(concurrentlyMapped, production);
        }

        if (!isUniqueViolation(error)) throw error;
        const concurrentlyCreated = await readBySubject(subject);
        if (concurrentlyCreated)
          return readModel(concurrentlyCreated, production);
      }
    }

    throw new ApplicationError("internal_failure");
  }

  return {
    provision,
    resolveExisting: async (subject: string) => {
      const row = await readBySubject(subject);
      return row ? readModel(row, production) : null;
    },
  };
}
