import { and, eq, sql } from "drizzle-orm";

import { canonicalDigest } from "@/server/ai/contracts/model-input-vnext-primitives";
import type { ScopeProjection } from "@/server/ai/conversation-runtime/contracts/context";
import type { EmorapyDatabase } from "@/server/data/database";
import { privateThreadContextAuthorities } from "@/server/data/schema/private";
import { users } from "@/server/data/schema/identity";
import {
  readPrivatePersonalContextSnapshotUsing,
  type PrivatePersonalContextDependency,
  type PrivatePersonalContextSnapshot,
} from "@/server/domain/personal-context/private-personal-context-compiler";
import {
  compilePrivateConversationDeliveryPolicy,
  personalContextDeliveryPolicyVersion,
  personalContextTaxonomyPolicyVersion,
} from "@/server/domain/personal-context/personal-context-policy";

type Transaction = Parameters<Parameters<EmorapyDatabase["transaction"]>[0]>[0];

type ProfileProjection = ScopeProjection["profileProjections"][number];
type ProfilePolicy =
  ScopeProjection["authorityRevisions"]["profilePolicies"][number];

type AllowedProjection = Readonly<{
  status: "allowed";
  profileProjections: readonly ProfileProjection[];
  profilePolicies: readonly ProfilePolicy[];
  deliveryPolicy: PrivatePersonalContextSnapshot["deliveryPolicy"];
  dependencies: readonly PrivatePersonalContextDependency[];
}>;

export {
  privateRuntimePreferenceFeatureRevision,
  privateRuntimePreferenceLegacyRevision,
} from "./private-runtime-capabilities";

export type PrivateRuntimeEffectivePreferenceProjectionResult =
  | AllowedProjection
  | Readonly<{ status: "authority_changed" | "not_found" | "unavailable" }>;

export type PrivateRuntimePreferenceProjectionResult =
  | AllowedProjection
  | Readonly<{ status: "not_found" }>
  | Readonly<{ status: "unavailable" }>;

const ownerOnlyPolicyRevision = "1";
const ownerOnlySharingPolicyRef = "personal_context_owner_only_v1";

export function emptyPrivateRuntimePreferenceProjection(): AllowedProjection {
  return {
    status: "allowed",
    profileProjections: [],
    profilePolicies: [],
    deliveryPolicy: compilePrivateConversationDeliveryPolicy([]),
    dependencies: [],
  };
}

function projectSnapshot(
  fixtureNamespace: string,
  ownerUserId: string,
  snapshot: PrivatePersonalContextSnapshot,
): AllowedProjection {
  if (snapshot.entries.length === 0) {
    return {
      status: "allowed",
      profileProjections: [],
      profilePolicies: [],
      deliveryPolicy: snapshot.deliveryPolicy,
      dependencies: [],
    };
  }

  const profileRevision = `sha256:${canonicalDigest({
    schemaVersion: "private_personal_context_identity/1",
    fixtureNamespace,
    ownerUserId,
    taxonomyPolicyVersion: personalContextTaxonomyPolicyVersion,
    deliveryPolicyVersion: personalContextDeliveryPolicyVersion,
    entries: snapshot.entries.map((entry) => ({
      itemId: entry.itemId,
      itemVersion: entry.itemVersion,
      kind: entry.kind,
      normalizedValue: entry.normalizedValue,
      effect: entry.effect,
      purpose: entry.purpose,
      policyVersion: entry.policyVersion,
      contentHash: entry.contentHash,
    })),
  })}`;

  return {
    status: "allowed",
    profileProjections: [
      {
        ownerId: ownerUserId,
        profileRevision,
        policyRevision: ownerOnlyPolicyRevision,
        entries: snapshot.entries.map((entry) => ({
          entryId: entry.itemId,
          revision: String(entry.itemVersion),
          kind: "preference",
          value: entry.effect,
          evidenceRefs: [],
          status: "user_confirmed",
          sharingPolicyRef: ownerOnlySharingPolicyRef,
        })),
      },
    ],
    profilePolicies: [
      { ownerId: ownerUserId, revision: ownerOnlyPolicyRevision },
    ],
    deliveryPolicy: snapshot.deliveryPolicy,
    dependencies: snapshot.dependencies,
  };
}

export async function loadPrivateRuntimePreferenceProjectionUsing(
  transaction: Transaction,
  fixtureNamespace: string,
  ownerUserId: string,
): Promise<PrivateRuntimePreferenceProjectionResult> {
  try {
    const ownerLock = await transaction.execute(sql`
      select id
      from users
      where fixture_namespace = ${fixtureNamespace}
        and id = ${ownerUserId}
      for share
    `);
    if (ownerLock.rowCount !== 1) {
      return { status: "not_found" };
    }

    const snapshot = await readPrivatePersonalContextSnapshotUsing(
      transaction,
      fixtureNamespace,
      ownerUserId,
    );
    return projectSnapshot(fixtureNamespace, ownerUserId, snapshot);
  } catch {
    return { status: "unavailable" };
  }
}

export async function loadPrivateRuntimePreferenceProjection(
  database: EmorapyDatabase,
  fixtureNamespace: string,
  ownerUserId: string,
): Promise<PrivateRuntimePreferenceProjectionResult> {
  try {
    return await database.transaction((transaction) =>
      loadPrivateRuntimePreferenceProjectionUsing(
        transaction,
        fixtureNamespace,
        ownerUserId,
      ),
    );
  } catch {
    return { status: "unavailable" };
  }
}

export async function loadPrivateRuntimeEffectivePreferenceProjectionUsing(
  transaction: Transaction,
  fixtureNamespace: string,
  ownerUserId: string,
  threadId: string,
  expectedContinuityEpoch: string,
): Promise<PrivateRuntimeEffectivePreferenceProjectionResult> {
  try {
    const [authority] = await transaction
      .select({
        ownerUserId: privateThreadContextAuthorities.ownerUserId,
        threadId: privateThreadContextAuthorities.threadId,
        fixtureNamespace: privateThreadContextAuthorities.fixtureNamespace,
        continuityEpoch: privateThreadContextAuthorities.continuityEpoch,
        contextMode: privateThreadContextAuthorities.contextMode,
      })
      .from(privateThreadContextAuthorities)
      .where(
        and(
          eq(
            privateThreadContextAuthorities.fixtureNamespace,
            fixtureNamespace,
          ),
          eq(privateThreadContextAuthorities.ownerUserId, ownerUserId),
          eq(privateThreadContextAuthorities.threadId, threadId),
        ),
      )
      .for("share")
      .limit(1);
    if (
      !authority ||
      authority.fixtureNamespace !== fixtureNamespace ||
      authority.ownerUserId !== ownerUserId ||
      authority.threadId !== threadId ||
      authority.continuityEpoch.toString() !== expectedContinuityEpoch
    ) {
      return { status: "authority_changed" };
    }

    if (authority.contextMode === "current_segment_only") {
      const [owner] = await transaction
        .select({ id: users.id })
        .from(users)
        .where(
          and(
            eq(users.fixtureNamespace, fixtureNamespace),
            eq(users.id, ownerUserId),
          ),
        )
        .for("share")
        .limit(1);
      if (!owner) return { status: "not_found" };
      return emptyPrivateRuntimePreferenceProjection();
    }
    if (authority.contextMode !== "ordinary") {
      return { status: "unavailable" };
    }

    return await loadPrivateRuntimePreferenceProjectionUsing(
      transaction,
      fixtureNamespace,
      ownerUserId,
    );
  } catch {
    return { status: "unavailable" };
  }
}

export async function loadPrivateRuntimeEffectivePreferenceProjection(
  database: EmorapyDatabase,
  fixtureNamespace: string,
  ownerUserId: string,
  threadId: string,
  expectedContinuityEpoch: string,
): Promise<PrivateRuntimeEffectivePreferenceProjectionResult> {
  try {
    return await database.transaction((transaction) =>
      loadPrivateRuntimeEffectivePreferenceProjectionUsing(
        transaction,
        fixtureNamespace,
        ownerUserId,
        threadId,
        expectedContinuityEpoch,
      ),
    );
  } catch {
    return { status: "unavailable" };
  }
}
