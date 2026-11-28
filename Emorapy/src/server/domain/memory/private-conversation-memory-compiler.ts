import { createHash } from "node:crypto";

import { and, eq, inArray } from "drizzle-orm";

import type { EmorapyDatabase } from "@/server/data/database";
import {
  privateMemoryItems,
  privateMemoryItemVersions,
  privateOutcomes,
} from "@/server/data/schema";
import { compilePrivateMemoryUsing } from "@/server/domain/memory/private-memory-read-model";
import { privateMemoryHasApprovedLineage } from "@/server/domain/memory/private-memory-lineage";
import { privateConversationContextLimits } from "@/shared/contracts/private-conversation-context";
import type { PrivateMemoryCompilerItem } from "@/shared/contracts/memory";

type Database =
  | EmorapyDatabase
  | Parameters<Parameters<EmorapyDatabase["transaction"]>[0]>[0];

export { privateConversationContextLimits };

export type PrivateConversationMemoryDependency = PrivateMemoryCompilerItem &
  Readonly<{
    ordinal: number;
    contentHash: string;
  }>;

export function selectPrivateConversationMemoryLane(
  candidates: readonly PrivateMemoryCompilerItem[],
  transcriptCharacters: number,
): readonly PrivateConversationMemoryDependency[] {
  const remainingTotalCapacity = Math.max(
    0,
    privateConversationContextLimits.totalSourceCharacters -
      transcriptCharacters,
  );
  const memoryCapacity = Math.min(
    privateConversationContextLimits.memoryCharacters,
    remainingTotalCapacity,
  );
  const selected: PrivateMemoryCompilerItem[] = [];
  let selectedCharacters = 0;

  for (const candidate of candidates) {
    if (
      selected.length >= privateConversationContextLimits.memoryItems ||
      selectedCharacters >= memoryCapacity
    ) {
      break;
    }
    if (candidate.exactText.length > memoryCapacity - selectedCharacters) {
      continue;
    }
    selected.push(candidate);
    selectedCharacters += candidate.exactText.length;
  }

  return selected.map((item, ordinal) => ({
    ...item,
    ordinal,
    contentHash: createHash("sha256")
      .update(item.exactText, "utf8")
      .digest("hex"),
  }));
}

export async function compilePrivateConversationMemoryUsing(
  database: Database,
  fixtureNamespace: string,
  ownerUserId: string,
  transcriptCharacters: number,
): Promise<readonly PrivateConversationMemoryDependency[]> {
  const candidates = await compilePrivateMemoryUsing(
    database,
    fixtureNamespace,
    ownerUserId,
    "future_private_support",
  );
  return selectPrivateConversationMemoryLane(candidates, transcriptCharacters);
}

export function samePrivateConversationMemoryDependencies(
  left: readonly PrivateConversationMemoryDependency[],
  right: readonly PrivateConversationMemoryDependency[],
) {
  return (
    left.length === right.length &&
    left.every((item, index) => {
      const current = right[index];
      return (
        current?.id === item.id &&
        current.version === item.version &&
        current.ordinal === item.ordinal &&
        current.purpose === item.purpose &&
        current.claimType === item.claimType &&
        current.contentHash === item.contentHash
      );
    })
  );
}

export function privateConversationMemoryDependenciesRemainEligible(
  expected: readonly PrivateConversationMemoryDependency[],
  current: readonly PrivateMemoryCompilerItem[],
) {
  return expected.every((dependency) =>
    current.some(
      (candidate) =>
        candidate.id === dependency.id &&
        candidate.version === dependency.version &&
        candidate.purpose === dependency.purpose &&
        candidate.claimType === dependency.claimType &&
        createHash("sha256")
          .update(candidate.exactText, "utf8")
          .digest("hex") === dependency.contentHash,
    ),
  );
}

export async function reauthorizePrivateConversationMemoryUsing(
  database: Database,
  fixtureNamespace: string,
  ownerUserId: string,
  expected: readonly PrivateConversationMemoryDependency[],
) {
  if (expected.length === 0) return true;

  const current = await database
    .select({
      id: privateMemoryItems.id,
      version: privateMemoryItems.currentVersion,
      exactText: privateMemoryItemVersions.exactText,
      claimType: privateMemoryItemVersions.claimType,
    })
    .from(privateMemoryItems)
    .innerJoin(
      privateMemoryItemVersions,
      and(
        eq(privateMemoryItemVersions.itemId, privateMemoryItems.id),
        eq(
          privateMemoryItemVersions.version,
          privateMemoryItems.currentVersion,
        ),
      ),
    )
    .innerJoin(
      privateOutcomes,
      and(
        eq(privateOutcomes.id, privateMemoryItems.sourceOutcomeId),
        eq(privateOutcomes.ownerUserId, ownerUserId),
        eq(privateOutcomes.caseId, privateMemoryItems.caseId),
        eq(privateOutcomes.fixtureNamespace, fixtureNamespace),
        eq(
          privateOutcomes.currentVersion,
          privateMemoryItems.sourceOutcomeVersion,
        ),
        eq(privateOutcomes.currentStatus, "submitted"),
      ),
    )
    .where(
      and(
        eq(privateMemoryItems.fixtureNamespace, fixtureNamespace),
        eq(privateMemoryItems.ownerUserId, ownerUserId),
        eq(privateMemoryItems.currentStatus, "active"),
        eq(privateMemoryItemVersions.purpose, "future_private_support"),
        privateMemoryHasApprovedLineage(),
        inArray(
          privateMemoryItems.id,
          expected.map((dependency) => dependency.id),
        ),
      ),
    );
  return privateConversationMemoryDependenciesRemainEligible(
    expected,
    current.map((item) => ({
      ...item,
      purpose: "future_private_support" as const,
    })),
  );
}
