import { and, asc, eq, isNull } from "drizzle-orm";

import { contentFreeCanonicalDigest } from "@/server/ai/provider-control/provider-execution-profile";
import type { EmorapyDatabase } from "@/server/data/database";
import {
  relationshipParticipants,
  relationships,
  sharedFixedPreferences,
  users,
} from "@/server/data/schema";
import { ApplicationError } from "@/shared/contracts/application-error";
import type { SharedFixedPreferencesPolicy } from "@/shared/contracts/shared-fixed-preferences";

type Transaction = Parameters<Parameters<EmorapyDatabase["transaction"]>[0]>[0];
type Executor = EmorapyDatabase | Transaction;

export type SharedFixedPreferencesPolicyObservation =
  | Readonly<{
      kind: "available";
      policy: SharedFixedPreferencesPolicy;
      decisionIdentity: string;
    }>
  | Readonly<{
      kind: "unavailable";
      reason: "relationship_unavailable" | "preferences_unset";
    }>;

type Input = Readonly<{
  fixtureNamespace: string;
  relationshipId: string;
}>;

function mergeChoice<T extends string>(
  first: T | null,
  second: T | null,
  neutral: T,
): T {
  if (first !== null && second !== null && first !== second) return neutral;
  return first ?? second ?? neutral;
}

function assertPositiveVersion(value: number, minimum = 1): void {
  if (!Number.isSafeInteger(value) || value < minimum) {
    throw new ApplicationError("internal_failure");
  }
}

export async function observeSharedFixedPreferencesPolicyUsing(
  executor: Executor,
  input: Input,
): Promise<SharedFixedPreferencesPolicyObservation> {
  if (
    typeof input.fixtureNamespace !== "string" ||
    input.fixtureNamespace.length === 0 ||
    typeof input.relationshipId !== "string"
  ) {
    return { kind: "unavailable", reason: "relationship_unavailable" };
  }

  const rows = await executor
    .select({
      relationshipId: relationships.id,
      relationshipStatus: relationships.status,
      relationshipVersion: relationships.version,
      userId: relationshipParticipants.userId,
      participantVersion: relationshipParticipants.version,
      userStatus: users.status,
      preferenceVersion: sharedFixedPreferences.currentVersion,
      responseLength: sharedFixedPreferences.responseLength,
      questionStyle: sharedFixedPreferences.questionStyle,
      pacing: sharedFixedPreferences.pacing,
    })
    .from(relationships)
    .innerJoin(
      relationshipParticipants,
      and(
        eq(relationshipParticipants.relationshipId, relationships.id),
        eq(
          relationshipParticipants.fixtureNamespace,
          relationships.fixtureNamespace,
        ),
      ),
    )
    .innerJoin(
      users,
      and(
        eq(users.id, relationshipParticipants.userId),
        eq(users.fixtureNamespace, relationshipParticipants.fixtureNamespace),
      ),
    )
    .leftJoin(
      sharedFixedPreferences,
      and(
        eq(
          sharedFixedPreferences.fixtureNamespace,
          relationships.fixtureNamespace,
        ),
        eq(sharedFixedPreferences.relationshipId, relationships.id),
        eq(sharedFixedPreferences.ownerUserId, relationshipParticipants.userId),
      ),
    )
    .where(
      and(
        eq(relationships.fixtureNamespace, input.fixtureNamespace),
        eq(relationships.id, input.relationshipId),
        eq(relationships.status, "linked"),
        isNull(relationshipParticipants.accessEndedAt),
        eq(users.status, "active"),
      ),
    )
    .orderBy(asc(relationshipParticipants.userId))
    .limit(3);

  if (rows.length !== 2) {
    return { kind: "unavailable", reason: "relationship_unavailable" };
  }

  const [first, second] = rows;
  if (!first || !second) {
    return { kind: "unavailable", reason: "relationship_unavailable" };
  }

  assertPositiveVersion(first.relationshipVersion);
  assertPositiveVersion(second.relationshipVersion);
  assertPositiveVersion(first.participantVersion);
  assertPositiveVersion(second.participantVersion);
  if (first.preferenceVersion !== null) {
    assertPositiveVersion(first.preferenceVersion);
  }
  if (second.preferenceVersion !== null) {
    assertPositiveVersion(second.preferenceVersion);
  }

  const hasAnyChoice = rows.some(
    (participant) =>
      participant.responseLength !== null ||
      participant.questionStyle !== null ||
      participant.pacing !== null,
  );
  if (!hasAnyChoice) {
    return { kind: "unavailable", reason: "preferences_unset" };
  }

  const policy: SharedFixedPreferencesPolicy = {
    policyVersion: "shared_fixed_preferences_delivery_v1",
    role: "actor_free_non_evidence_room_policy",
    responseLength: mergeChoice(
      first.responseLength,
      second.responseLength,
      "balanced",
    ),
    questionStyle: mergeChoice(
      first.questionStyle,
      second.questionStyle,
      "mixed",
    ),
    pacing: mergeChoice(first.pacing, second.pacing, "standard"),
  };

  const decisionIdentity = contentFreeCanonicalDigest(
    "emorapy.shared_fixed_preferences_decision.v1",
    {
      fixtureNamespace: input.fixtureNamespace,
      relationshipId: input.relationshipId,
      relationshipVersion: first.relationshipVersion,
      participants: rows.map((participant) => ({
        userId: participant.userId,
        participantVersion: participant.participantVersion,
        preferenceVersion: participant.preferenceVersion ?? 0,
        responseLength: participant.responseLength,
        questionStyle: participant.questionStyle,
        pacing: participant.pacing,
      })),
      policy,
    },
  );

  return { kind: "available", policy, decisionIdentity };
}
