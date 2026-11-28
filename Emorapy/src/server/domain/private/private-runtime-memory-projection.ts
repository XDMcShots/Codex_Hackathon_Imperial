import { and, asc, eq, sql } from "drizzle-orm";

import {
  canonicalDigest,
  isWellFormedUnicode,
  sha256Utf8,
} from "@/server/ai/contracts/model-input-vnext-primitives";
import type { EmorapyDatabase } from "@/server/data/database";
import {
  privateLearningProposalVersions,
  privateLearningProposals,
  privateMemoryItems,
  privateMemoryItemVersions,
} from "@/server/data/schema/memory";
import { users } from "@/server/data/schema/identity";
import {
  privateOutcomes,
  privateOutcomeVersions,
} from "@/server/data/schema/outcome";
import { privateMemoryHasApprovedLineage } from "@/server/domain/memory/private-memory-lineage";
import {
  privateLearningEffect,
  privateMemoryClaimTypes,
  type PrivateMemoryCompilerItem,
} from "@/shared/contracts/memory";

type Transaction = Parameters<Parameters<EmorapyDatabase["transaction"]>[0]>[0];

export type PrivateRuntimeMemorySnapshotItem = Readonly<
  PrivateMemoryCompilerItem & {
    ownerUserId: string;
    caseId: string;
    sourceOutcomeId: string;
    sourceOutcomeVersion: number;
    proposalId: string;
    proposalVersion: number;
    contentHash: string;
  }
>;

export type PrivateRuntimeMemorySnapshotResult =
  | Readonly<{
      status: "complete";
      items: readonly PrivateRuntimeMemorySnapshotItem[];
      snapshotDigest: string;
      excludedCount: number;
    }>
  | Readonly<{ status: "not_found" | "capacity_exceeded" | "unavailable" }>;

export type ReadPrivateRuntimeMemorySnapshotInput = Readonly<{
  fixtureNamespace: string;
  ownerUserId: string;
  maxSourceRows: number;
}>;

const ownerOnlyPolicyIdentity = "private_memory_owner_only_v1";

function unavailable(): PrivateRuntimeMemorySnapshotResult {
  return { status: "unavailable" };
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

function isPositiveSafeInteger(value: unknown): value is number {
  return Number.isSafeInteger(value) && typeof value === "number" && value > 0;
}

function isClaimType(
  value: unknown,
): value is PrivateRuntimeMemorySnapshotItem["claimType"] {
  return (
    typeof value === "string" &&
    privateMemoryClaimTypes.some((claimType) => claimType === value)
  );
}

export async function readPrivateRuntimeMemorySnapshotUsing(
  transaction: Transaction,
  input: ReadPrivateRuntimeMemorySnapshotInput,
): Promise<PrivateRuntimeMemorySnapshotResult> {
  try {
    if (
      !isNonEmptyString(input.fixtureNamespace) ||
      !isNonEmptyString(input.ownerUserId) ||
      !isPositiveSafeInteger(input.maxSourceRows) ||
      !Number.isSafeInteger(input.maxSourceRows + 1)
    ) {
      return unavailable();
    }

    const [owner] = await transaction
      .select({ id: users.id })
      .from(users)
      .where(
        and(
          eq(users.fixtureNamespace, input.fixtureNamespace),
          eq(users.id, input.ownerUserId),
        ),
      )
      .limit(1);
    if (!owner) return { status: "not_found" };

    const candidates = await transaction
      .select({
        itemId: privateMemoryItems.id,
        itemProposalId: privateMemoryItems.proposalId,
        itemProposalVersion: privateMemoryItems.proposalVersion,
        itemCaseId: privateMemoryItems.caseId,
        itemOwnerUserId: privateMemoryItems.ownerUserId,
        itemSourceOutcomeId: privateMemoryItems.sourceOutcomeId,
        itemSourceOutcomeVersion: privateMemoryItems.sourceOutcomeVersion,
        itemCurrentVersion: privateMemoryItems.currentVersion,
        itemFixtureNamespace: privateMemoryItems.fixtureNamespace,
        itemCurrentStatus: privateMemoryItems.currentStatus,
        memoryVersionItemId: privateMemoryItemVersions.itemId,
        memoryVersion: privateMemoryItemVersions.version,
        memoryVersionProposalId: privateMemoryItemVersions.proposalId,
        memoryVersionProposalVersion: privateMemoryItemVersions.proposalVersion,
        memoryVersionSourceOutcomeVersion:
          privateMemoryItemVersions.sourceOutcomeVersion,
        memoryVersionStatus: privateMemoryItemVersions.status,
        memoryVersionText: privateMemoryItemVersions.exactText,
        memoryVersionClaimType: privateMemoryItemVersions.claimType,
        memoryVersionPurpose: privateMemoryItemVersions.purpose,
        memoryVersionFixtureNamespace:
          privateMemoryItemVersions.fixtureNamespace,
        proposalId: privateLearningProposals.id,
        proposalCaseId: privateLearningProposals.caseId,
        proposalOwnerUserId: privateLearningProposals.ownerUserId,
        proposalSourceOutcomeId: privateLearningProposals.sourceOutcomeId,
        proposalSourceOutcomeVersion:
          privateLearningProposals.sourceOutcomeVersion,
        proposalFixtureNamespace: privateLearningProposals.fixtureNamespace,
        proposalVersionId: privateLearningProposalVersions.proposalId,
        proposalVersion: privateLearningProposalVersions.version,
        proposalVersionSourceOutcomeVersion:
          privateLearningProposalVersions.sourceOutcomeVersion,
        proposalVersionFixtureNamespace:
          privateLearningProposalVersions.fixtureNamespace,
        outcomeId: privateOutcomes.id,
        outcomeCaseId: privateOutcomes.caseId,
        outcomeOwnerUserId: privateOutcomes.ownerUserId,
        outcomeCurrentVersion: privateOutcomes.currentVersion,
        outcomeCurrentStatus: privateOutcomes.currentStatus,
        outcomeFixtureNamespace: privateOutcomes.fixtureNamespace,
        outcomeVersionId: privateOutcomeVersions.outcomeId,
        outcomeVersion: privateOutcomeVersions.version,
        outcomeVersionStatus: privateOutcomeVersions.status,
        outcomeVersionFixtureNamespace: privateOutcomeVersions.fixtureNamespace,
        hasApprovedLineage: sql<boolean>`${privateMemoryHasApprovedLineage()}`,
      })
      .from(privateMemoryItems)
      .leftJoin(
        privateMemoryItemVersions,
        and(
          eq(privateMemoryItemVersions.itemId, privateMemoryItems.id),
          eq(
            privateMemoryItemVersions.version,
            privateMemoryItems.currentVersion,
          ),
        ),
      )
      .leftJoin(
        privateLearningProposals,
        eq(privateLearningProposals.id, privateMemoryItems.proposalId),
      )
      .leftJoin(
        privateLearningProposalVersions,
        and(
          eq(
            privateLearningProposalVersions.proposalId,
            privateMemoryItems.proposalId,
          ),
          eq(
            privateLearningProposalVersions.version,
            privateMemoryItems.proposalVersion,
          ),
        ),
      )
      .leftJoin(
        privateOutcomes,
        eq(privateOutcomes.id, privateMemoryItems.sourceOutcomeId),
      )
      .leftJoin(
        privateOutcomeVersions,
        and(
          eq(privateOutcomeVersions.outcomeId, privateOutcomes.id),
          eq(privateOutcomeVersions.version, privateOutcomes.currentVersion),
        ),
      )
      .where(
        and(
          eq(privateMemoryItems.fixtureNamespace, input.fixtureNamespace),
          eq(privateMemoryItems.ownerUserId, input.ownerUserId),
          eq(privateMemoryItems.currentStatus, "active"),
        ),
      )
      .orderBy(asc(privateMemoryItems.id))
      .limit(input.maxSourceRows + 1);

    if (candidates.length > input.maxSourceRows) {
      return { status: "capacity_exceeded" };
    }

    const items: PrivateRuntimeMemorySnapshotItem[] = [];
    let excludedCount = 0;

    for (const row of candidates) {
      if (
        row.itemFixtureNamespace !== input.fixtureNamespace ||
        row.itemOwnerUserId !== input.ownerUserId ||
        !isNonEmptyString(row.itemId) ||
        !isPositiveSafeInteger(row.itemCurrentVersion) ||
        !isPositiveSafeInteger(row.itemProposalVersion) ||
        !isPositiveSafeInteger(row.itemSourceOutcomeVersion) ||
        !isNonEmptyString(row.itemProposalId) ||
        !isNonEmptyString(row.itemCaseId) ||
        !isNonEmptyString(row.itemSourceOutcomeId)
      ) {
        return unavailable();
      }

      if (
        row.memoryVersionItemId !== row.itemId ||
        row.memoryVersion !== row.itemCurrentVersion ||
        row.memoryVersionFixtureNamespace !== input.fixtureNamespace ||
        row.memoryVersionProposalId !== row.itemProposalId ||
        row.memoryVersionProposalVersion !== row.itemProposalVersion ||
        row.memoryVersionSourceOutcomeVersion !==
          row.itemSourceOutcomeVersion ||
        row.memoryVersionStatus !== "active"
      ) {
        return unavailable();
      }

      if (
        row.proposalId !== row.itemProposalId ||
        row.proposalFixtureNamespace !== input.fixtureNamespace ||
        row.proposalOwnerUserId !== input.ownerUserId ||
        row.proposalCaseId !== row.itemCaseId ||
        row.proposalSourceOutcomeId !== row.itemSourceOutcomeId ||
        row.proposalSourceOutcomeVersion !== row.itemSourceOutcomeVersion
      ) {
        return unavailable();
      }

      if (
        row.outcomeId !== row.itemSourceOutcomeId ||
        row.outcomeFixtureNamespace !== input.fixtureNamespace ||
        row.outcomeOwnerUserId !== input.ownerUserId ||
        row.outcomeCaseId !== row.itemCaseId ||
        !isPositiveSafeInteger(row.outcomeCurrentVersion) ||
        row.outcomeVersionId !== row.outcomeId ||
        row.outcomeVersion !== row.outcomeCurrentVersion ||
        row.outcomeVersionFixtureNamespace !== input.fixtureNamespace ||
        row.outcomeVersionStatus !== row.outcomeCurrentStatus
      ) {
        return unavailable();
      }

      if (
        row.proposalVersionId !== null &&
        row.proposalVersionFixtureNamespace !== input.fixtureNamespace
      ) {
        return unavailable();
      }

      if (
        row.outcomeCurrentStatus !== "submitted" ||
        row.outcomeCurrentVersion !== row.itemSourceOutcomeVersion
      ) {
        excludedCount += 1;
        continue;
      }

      if (row.hasApprovedLineage !== true) {
        excludedCount += 1;
        continue;
      }

      if (
        typeof row.memoryVersionText !== "string" ||
        row.memoryVersionText.length === 0 ||
        !isWellFormedUnicode(row.memoryVersionText) ||
        !isClaimType(row.memoryVersionClaimType) ||
        row.memoryVersionPurpose !== privateLearningEffect.purpose ||
        !isPositiveSafeInteger(row.proposalVersion) ||
        row.proposalVersionId !== row.itemProposalId ||
        row.proposalVersion !== row.itemProposalVersion ||
        row.proposalVersionSourceOutcomeVersion !== row.itemSourceOutcomeVersion
      ) {
        return unavailable();
      }

      items.push({
        id: row.itemId,
        version: row.itemCurrentVersion,
        exactText: row.memoryVersionText,
        claimType: row.memoryVersionClaimType,
        purpose: privateLearningEffect.purpose,
        ownerUserId: row.itemOwnerUserId,
        caseId: row.itemCaseId,
        sourceOutcomeId: row.itemSourceOutcomeId,
        sourceOutcomeVersion: row.itemSourceOutcomeVersion,
        proposalId: row.itemProposalId,
        proposalVersion: row.itemProposalVersion,
        contentHash: sha256Utf8(row.memoryVersionText),
      });
    }

    return {
      status: "complete",
      items,
      snapshotDigest: canonicalDigest({
        schemaVersion: "private_runtime_memory_snapshot/1",
        fixtureNamespace: input.fixtureNamespace,
        ownerUserId: input.ownerUserId,
        policyIdentity: ownerOnlyPolicyIdentity,
        effect: privateLearningEffect,
        items: items.map((item) => ({
          id: item.id,
          version: item.version,
          contentHash: item.contentHash,
          claimType: item.claimType,
          purpose: item.purpose,
          ownerUserId: item.ownerUserId,
          caseId: item.caseId,
          sourceOutcomeId: item.sourceOutcomeId,
          sourceOutcomeVersion: item.sourceOutcomeVersion,
          proposalId: item.proposalId,
          proposalVersion: item.proposalVersion,
        })),
      }),
      excludedCount,
    };
  } catch {
    return unavailable();
  }
}

export async function readPrivateRuntimeMemorySnapshot(
  database: EmorapyDatabase,
  input: ReadPrivateRuntimeMemorySnapshotInput,
): Promise<PrivateRuntimeMemorySnapshotResult> {
  try {
    return await database.transaction((transaction) =>
      readPrivateRuntimeMemorySnapshotUsing(transaction, input),
    );
  } catch {
    return unavailable();
  }
}
