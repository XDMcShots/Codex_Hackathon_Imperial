import { createHash } from "node:crypto";

import { and, eq, inArray } from "drizzle-orm";

import type { EmorapyDatabase } from "@/server/data/database";
import { users } from "@/server/data/schema";

const seedTimestamp = new Date("2026-07-19T00:00:00.000Z");

const reviewerRunFixtureKeyPattern =
  /^reviewer-run:([0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}):(maya|daniel)$/;

const fictionalPrincipalDefinitions = [
  {
    fixtureKey: "maya",
    displayName: "Maya",
    avatarKey: "maya",
  },
  {
    fixtureKey: "daniel",
    displayName: "Daniel",
    avatarKey: "daniel",
  },
] as const;

export type FictionalPrincipalKey =
  (typeof fictionalPrincipalDefinitions)[number]["fixtureKey"];

function deterministicFixtureUuid(namespace: string, fixtureKey: string) {
  const bytes = createHash("sha256")
    .update(`emorapy:${namespace}:${fixtureKey}`, "utf8")
    .digest()
    .subarray(0, 16);

  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x50;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;

  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function fictionalPrincipalsForNamespace(fixtureNamespace: string) {
  return fictionalPrincipalDefinitions.map((principal) => ({
    ...principal,
    id: deterministicFixtureUuid(fixtureNamespace, principal.fixtureKey),
  }));
}

export function reviewerRunFixtureKey(
  reviewerRunId: string,
  fictionalPrincipalKey: FictionalPrincipalKey,
) {
  return `reviewer-run:${reviewerRunId}:${fictionalPrincipalKey}`;
}

export function reviewerRunIdFromFixtureKey(fixtureKey: string | null) {
  return fixtureKey?.match(reviewerRunFixtureKeyPattern)?.[1] ?? null;
}

export function pairedFictionalFixtureKey(fixtureKey: string | null) {
  if (fixtureKey === "maya") return "daniel";
  if (fixtureKey === "daniel") return "maya";

  const match = fixtureKey?.match(reviewerRunFixtureKeyPattern);
  if (!match) return null;

  return reviewerRunFixtureKey(
    match[1]!,
    match[2] === "maya" ? "daniel" : "maya",
  );
}

export function fictionalPrincipalsForReviewerRun(
  fixtureNamespace: string,
  reviewerRunId: string,
) {
  return fictionalPrincipalDefinitions.map((principal) => {
    const fixtureKey = reviewerRunFixtureKey(
      reviewerRunId,
      principal.fixtureKey,
    );

    return {
      ...principal,
      fixtureKey,
      id: deterministicFixtureUuid(fixtureNamespace, fixtureKey),
    };
  });
}

export async function seedFictionalPrincipals(
  database: EmorapyDatabase,
  fixtureNamespace: string,
) {
  const principals = fictionalPrincipalsForNamespace(fixtureNamespace);

  await database.transaction(async (transaction) => {
    for (const principal of principals) {
      await transaction
        .insert(users)
        .values({
          ...principal,
          status: "active",
          createdAt: seedTimestamp,
          updatedAt: seedTimestamp,
          version: 1,
          fixtureNamespace,
        })
        .onConflictDoUpdate({
          target: [users.fixtureNamespace, users.fixtureKey],
          set: {
            displayName: principal.displayName,
            avatarKey: principal.avatarKey,
            status: "active",
            updatedAt: seedTimestamp,
          },
        });
    }
  });

  const persistedPrincipals = await database
    .select({
      id: users.id,
      fixtureKey: users.fixtureKey,
      displayName: users.displayName,
      avatarKey: users.avatarKey,
    })
    .from(users)
    .where(
      and(
        eq(users.fixtureNamespace, fixtureNamespace),
        inArray(
          users.fixtureKey,
          fictionalPrincipalDefinitions.map((principal) =>
            String(principal.fixtureKey),
          ),
        ),
      ),
    );

  const fixtureOrder = new Map<string, number>(
    fictionalPrincipalDefinitions.map((principal, index) => [
      principal.fixtureKey,
      index,
    ]),
  );

  return persistedPrincipals.sort(
    (left, right) =>
      (fixtureOrder.get(left.fixtureKey ?? "") ?? Number.MAX_SAFE_INTEGER) -
      (fixtureOrder.get(right.fixtureKey ?? "") ?? Number.MAX_SAFE_INTEGER),
  );
}
