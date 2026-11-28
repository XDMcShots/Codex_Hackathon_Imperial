import { and, asc, eq, gt } from "drizzle-orm";

import type { EmorapyDatabase } from "@/server/data/database";
import {
  personalContextItems,
  personalContextItemVersions,
  privateMemoryItems,
  privateMemoryItemVersions,
  sharedMemoryItems,
  sharedMemoryItemVersions,
} from "@/server/data/schema";
import { hashLivingMemoryContent } from "@/server/domain/living-memory/living-memory-policy";
import type { LegacyMemoryAdapterEntry } from "@/shared/contracts/living-memory";

type Database =
  | EmorapyDatabase
  | Parameters<Parameters<EmorapyDatabase["transaction"]>[0]>[0];

function personalContextClass(
  kind: typeof personalContextItems.$inferSelect.kind,
): "communication_preference" | "support_preference" {
  return kind === "support_mode"
    ? "support_preference"
    : "communication_preference";
}

export async function loadLegacyPersonalMemoryEntriesUsing(
  database: Database,
  fixtureNamespace: string,
  ownerUserId: string,
): Promise<readonly LegacyMemoryAdapterEntry[]> {
  const preferences = await database
    .select({
      id: personalContextItems.id,
      version: personalContextItems.currentVersion,
      ownerUserId: personalContextItems.ownerUserId,
      kind: personalContextItems.kind,
      statement: personalContextItemVersions.ownerFacingLabel,
      supportImplication: personalContextItemVersions.effect,
      contentHash: personalContextItemVersions.contentHash,
    })
    .from(personalContextItems)
    .innerJoin(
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

  const privateMemory = await database
    .select({
      id: privateMemoryItems.id,
      version: privateMemoryItems.currentVersion,
      ownerUserId: privateMemoryItems.ownerUserId,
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
    .where(
      and(
        eq(privateMemoryItems.fixtureNamespace, fixtureNamespace),
        eq(privateMemoryItems.ownerUserId, ownerUserId),
        eq(privateMemoryItems.currentStatus, "active"),
      ),
    )
    .orderBy(asc(privateMemoryItems.createdAt));

  return [
    ...preferences.map((entry): LegacyMemoryAdapterEntry => ({
      sourceAuthority: "legacy_personal_context",
      sourceId: entry.id,
      sourceVersion: entry.version,
      sourceContentHash: entry.contentHash,
      ownerUserId: entry.ownerUserId,
      relationshipId: null,
      memoryClass: personalContextClass(entry.kind),
      statement: entry.statement,
      supportImplication: entry.supportImplication,
      sensitivity: "low",
      assertionAuthority: "owner_self_statement",
    })),
    ...privateMemory.map((entry): LegacyMemoryAdapterEntry => ({
      sourceAuthority: "legacy_private_memory",
      sourceId: entry.id,
      sourceVersion: entry.version,
      sourceContentHash: hashLivingMemoryContent({
        exactText: entry.exactText,
        claimType: entry.claimType,
      }),
      ownerUserId: entry.ownerUserId,
      relationshipId: null,
      memoryClass:
        entry.claimType === "goal"
          ? "goal"
          : entry.claimType === "need"
            ? "need"
            : "owner_attributed_perspective",
      statement: entry.exactText,
      supportImplication:
        "Treat this as owner-relative context; preserve uncertainty and do not convert it into a partner fact.",
      sensitivity: "moderate",
      assertionAuthority: "owner_attributed_perspective",
    })),
  ];
}

export async function loadLegacyRelationshipMemoryEntriesUsing(
  database: Database,
  fixtureNamespace: string,
  relationshipId: string,
  currentTime: Date,
): Promise<readonly LegacyMemoryAdapterEntry[]> {
  const sharedMemory = await database
    .select({
      id: sharedMemoryItems.id,
      version: sharedMemoryItems.currentVersion,
      relationshipId: sharedMemoryItems.relationshipId,
      exactText: sharedMemoryItemVersions.exactText,
      authority: sharedMemoryItemVersions.authority,
    })
    .from(sharedMemoryItems)
    .innerJoin(
      sharedMemoryItemVersions,
      and(
        eq(sharedMemoryItemVersions.itemId, sharedMemoryItems.id),
        eq(sharedMemoryItemVersions.version, sharedMemoryItems.currentVersion),
      ),
    )
    .where(
      and(
        eq(sharedMemoryItems.fixtureNamespace, fixtureNamespace),
        eq(sharedMemoryItems.relationshipId, relationshipId),
        eq(sharedMemoryItems.currentStatus, "active"),
        gt(sharedMemoryItemVersions.expiresAt, currentTime),
      ),
    )
    .orderBy(asc(sharedMemoryItems.createdAt));

  return sharedMemory.map((entry): LegacyMemoryAdapterEntry => ({
    sourceAuthority: "legacy_shared_memory",
    sourceId: entry.id,
    sourceVersion: entry.version,
    sourceContentHash: hashLivingMemoryContent({
      exactText: entry.exactText,
      authority: entry.authority,
    }),
    ownerUserId: null,
    relationshipId: entry.relationshipId,
    memoryClass:
      entry.authority === "shared_agreement" ? "goal" : "unresolved_hypothesis",
    statement: entry.exactText,
    supportImplication:
      "Preserve this governed Shared authority and its exact attribution in relationship support.",
    sensitivity: "moderate",
    assertionAuthority:
      entry.authority === "shared_fact"
        ? "bilateral_shared_fact"
        : entry.authority === "shared_agreement"
          ? "bilateral_shared_agreement"
          : "shared_visible_observation",
  }));
}
