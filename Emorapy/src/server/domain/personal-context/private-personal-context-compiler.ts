import { and, asc, eq } from "drizzle-orm";

import type { EmorapyDatabase } from "@/server/data/database";
import {
  personalContextItems,
  personalContextItemVersions,
} from "@/server/data/schema";
import type {
  PersonalContextPreference,
  PersonalContextPreferenceKind,
} from "@/shared/contracts/personal-context";
import {
  compilePrivateConversationDeliveryPolicy,
  isPersonalContextPreference,
  personalContextDeliveryPolicyVersion,
  personalContextPrivatePurpose,
} from "@/server/domain/personal-context/personal-context-policy";

export type PrivatePersonalContextDependency = Readonly<{
  itemId: string;
  itemVersion: number;
  ordinal: number;
  purpose: typeof personalContextPrivatePurpose;
  policyVersion: typeof personalContextDeliveryPolicyVersion;
  contentHash: string;
}>;

export type PrivatePersonalContextCompilation = Readonly<{
  deliveryPolicy: ReturnType<typeof compilePrivateConversationDeliveryPolicy>;
  dependencies: readonly PrivatePersonalContextDependency[];
}>;

export type PrivatePersonalContextSnapshotEntry = Readonly<
  PrivatePersonalContextDependency & {
    kind: PersonalContextPreferenceKind;
    normalizedValue: string;
    effect: string;
  }
>;

export type PrivatePersonalContextSnapshot = Readonly<{
  deliveryPolicy: ReturnType<typeof compilePrivateConversationDeliveryPolicy>;
  entries: readonly PrivatePersonalContextSnapshotEntry[];
  dependencies: readonly PrivatePersonalContextDependency[];
}>;

type Transaction = Parameters<Parameters<EmorapyDatabase["transaction"]>[0]>[0];
type Database = EmorapyDatabase | Transaction;

export async function readPrivatePersonalContextSnapshotUsing(
  database: Database,
  fixtureNamespace: string,
  ownerUserId: string,
): Promise<PrivatePersonalContextSnapshot> {
  const rows = await database
    .select({
      itemId: personalContextItems.id,
      itemVersion: personalContextItems.currentVersion,
      kind: personalContextItems.kind,
      normalizedValue: personalContextItemVersions.normalizedValue,
      effect: personalContextItemVersions.effect,
      purpose: personalContextItemVersions.purpose,
      policyVersion: personalContextItemVersions.deliveryPolicyVersion,
      contentHash: personalContextItemVersions.contentHash,
    })
    .from(personalContextItems)
    .leftJoin(
      personalContextItemVersions,
      and(
        eq(personalContextItemVersions.itemId, personalContextItems.id),
        eq(
          personalContextItemVersions.version,
          personalContextItems.currentVersion,
        ),
        eq(
          personalContextItemVersions.ownerUserId,
          personalContextItems.ownerUserId,
        ),
        eq(
          personalContextItemVersions.fixtureNamespace,
          personalContextItems.fixtureNamespace,
        ),
      ),
    )
    .where(
      and(
        eq(personalContextItems.fixtureNamespace, fixtureNamespace),
        eq(personalContextItems.ownerUserId, ownerUserId),
        eq(personalContextItems.currentStatus, "active"),
      ),
    )
    .orderBy(asc(personalContextItems.kind));

  const preferences: PersonalContextPreference[] = rows.map((row) => {
    const preference = {
      kind: row.kind,
      value: row.normalizedValue ?? "",
    };
    if (
      !isPersonalContextPreference(preference) ||
      row.normalizedValue === null ||
      row.purpose !== personalContextPrivatePurpose ||
      row.policyVersion !== personalContextDeliveryPolicyVersion ||
      typeof row.contentHash !== "string" ||
      !/^[a-f0-9]{64}$/.test(row.contentHash)
    ) {
      throw new Error("Personal Context contains an invalid active version.");
    }
    return preference;
  });

  const deliveryPolicy = compilePrivateConversationDeliveryPolicy(preferences);
  const expectedEffectByKind: Record<PersonalContextPreferenceKind, string> = {
    response_length: deliveryPolicy.responseLength,
    directness: deliveryPolicy.directness,
    pacing: deliveryPolicy.pacing,
    question_style: deliveryPolicy.questionStyle,
    support_mode: deliveryPolicy.supportMode,
  };
  const entries = rows.map(
    (row, ordinal): PrivatePersonalContextSnapshotEntry => {
      const preference = preferences[ordinal];
      const contentHash = row.contentHash;
      const effect = row.effect;
      if (
        !preference ||
        typeof contentHash !== "string" ||
        typeof effect !== "string" ||
        effect !== expectedEffectByKind[preference.kind]
      ) {
        throw new Error("Personal Context contains an invalid active effect.");
      }
      return {
        itemId: row.itemId,
        itemVersion: row.itemVersion,
        ordinal,
        purpose: personalContextPrivatePurpose,
        policyVersion: personalContextDeliveryPolicyVersion,
        contentHash,
        kind: preference.kind,
        normalizedValue: preference.value,
        effect,
      };
    },
  );
  const dependencies = entries.map(
    (entry): PrivatePersonalContextDependency => ({
      itemId: entry.itemId,
      itemVersion: entry.itemVersion,
      ordinal: entry.ordinal,
      purpose: entry.purpose,
      policyVersion: entry.policyVersion,
      contentHash: entry.contentHash,
    }),
  );

  return {
    deliveryPolicy,
    entries,
    dependencies,
  };
}

export async function compilePrivatePersonalContextUsing(
  database: Database,
  fixtureNamespace: string,
  ownerUserId: string,
): Promise<PrivatePersonalContextCompilation> {
  const snapshot = await readPrivatePersonalContextSnapshotUsing(
    database,
    fixtureNamespace,
    ownerUserId,
  );
  return {
    deliveryPolicy: snapshot.deliveryPolicy,
    dependencies: snapshot.dependencies,
  };
}

export function samePrivatePersonalContextDependencies(
  left: readonly PrivatePersonalContextDependency[],
  right: readonly PrivatePersonalContextDependency[],
): boolean {
  return (
    left.length === right.length &&
    left.every((dependency, index) => {
      const candidate = right[index];
      return (
        candidate?.itemId === dependency.itemId &&
        candidate.itemVersion === dependency.itemVersion &&
        candidate.ordinal === dependency.ordinal &&
        candidate.purpose === dependency.purpose &&
        candidate.policyVersion === dependency.policyVersion &&
        candidate.contentHash === dependency.contentHash
      );
    })
  );
}
