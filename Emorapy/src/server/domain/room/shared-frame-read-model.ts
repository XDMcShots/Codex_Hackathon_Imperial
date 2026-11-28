import { createHash } from "node:crypto";

import { and, asc, eq, inArray } from "drizzle-orm";

import { sharedFrameOutputSchema } from "@/server/ai/contracts/output/shared-task-outputs";
import type { EmorapyDatabase } from "@/server/data/database";
import {
  capsuleConsentRecords,
  contextCapsules,
  contextCapsuleVersions,
  decisionCoreMemoryManifestItems,
  decisionCoreManifestItems,
  decisionCoreManifests,
  privateOutcomes,
  relationships,
  repairCases,
  sharedClaims,
  sharedClaimVersions,
  sharedFrames,
  sharedMemoryItems,
  sharedMemoryItemVersions,
  users,
} from "@/server/data/schema";
import type { SharedFrameClaimCandidate } from "@/server/domain/room/decision-core-compiler";
import { ApplicationError } from "@/shared/contracts/application-error";
import type {
  SharedFrameReadModel,
  SharedFrameRepresentationQuestionId,
} from "@/shared/contracts/room";

type SharedFrameDatabase =
  | EmorapyDatabase
  | Parameters<Parameters<EmorapyDatabase["transaction"]>[0]>[0];

export async function readExactInterventionFrameCandidates(
  database: SharedFrameDatabase,
  fixtureNamespace: string,
  caseId: string,
  frame: SharedFrameReadModel,
): Promise<readonly SharedFrameClaimCandidate[]> {
  const [frameRow] = await database
    .select({
      id: sharedFrames.id,
      manifestId: sharedFrames.manifestId,
      manifestHash: decisionCoreManifests.manifestHash,
    })
    .from(sharedFrames)
    .innerJoin(
      decisionCoreManifests,
      and(
        eq(decisionCoreManifests.id, sharedFrames.manifestId),
        eq(decisionCoreManifests.fixtureNamespace, fixtureNamespace),
      ),
    )
    .where(
      and(
        eq(sharedFrames.id, frame.id),
        eq(sharedFrames.caseId, caseId),
        eq(sharedFrames.status, "current"),
        eq(sharedFrames.fixtureNamespace, fixtureNamespace),
      ),
    )
    .limit(1);
  if (!frameRow || frameRow.manifestHash !== frame.manifestHash) {
    throw new ApplicationError("invalid_transition");
  }

  const rows = await database
    .select({
      ordinal: decisionCoreManifestItems.ordinal,
      sourceId: decisionCoreManifestItems.sourceId,
      sourceVersion: decisionCoreManifestItems.sourceVersion,
      manifestSourceUserId: decisionCoreManifestItems.sourceUserId,
      manifestContentHash: decisionCoreManifestItems.contentHash,
      authority: decisionCoreManifestItems.authority,
      claimId: sharedClaimVersions.claimId,
      claimVersion: sharedClaimVersions.version,
      sourceCapsuleId: sharedClaimVersions.sourceCapsuleId,
      sourceCapsuleVersion: sharedClaimVersions.sourceCapsuleVersion,
      sourceUserId: sharedClaimVersions.sourceUserId,
      claimType: sharedClaimVersions.claimType,
      audience: sharedClaimVersions.audience,
      purpose: sharedClaimVersions.purpose,
      scope: sharedClaimVersions.visibilityScope,
      duration: sharedClaimVersions.duration,
      expectedEffect: sharedClaimVersions.expectedEffect,
      status: sharedClaimVersions.status,
      exactText: contextCapsuleVersions.exactText,
    })
    .from(decisionCoreManifestItems)
    .innerJoin(
      sharedClaims,
      and(
        eq(sharedClaims.id, decisionCoreManifestItems.claimId),
        eq(sharedClaims.currentVersion, decisionCoreManifestItems.claimVersion),
        eq(sharedClaims.caseId, caseId),
        eq(sharedClaims.fixtureNamespace, fixtureNamespace),
      ),
    )
    .innerJoin(
      sharedClaimVersions,
      and(
        eq(sharedClaimVersions.claimId, sharedClaims.id),
        eq(sharedClaimVersions.version, sharedClaims.currentVersion),
        eq(sharedClaimVersions.fixtureNamespace, fixtureNamespace),
      ),
    )
    .innerJoin(
      contextCapsules,
      and(
        eq(contextCapsules.id, sharedClaimVersions.sourceCapsuleId),
        eq(
          contextCapsules.currentVersion,
          sharedClaimVersions.sourceCapsuleVersion,
        ),
        eq(contextCapsules.caseId, caseId),
        eq(contextCapsules.sourceUserId, sharedClaimVersions.sourceUserId),
        eq(contextCapsules.fixtureNamespace, fixtureNamespace),
      ),
    )
    .innerJoin(
      contextCapsuleVersions,
      and(
        eq(
          contextCapsuleVersions.capsuleId,
          sharedClaimVersions.sourceCapsuleId,
        ),
        eq(
          contextCapsuleVersions.version,
          sharedClaimVersions.sourceCapsuleVersion,
        ),
      ),
    )
    .innerJoin(
      capsuleConsentRecords,
      and(
        eq(capsuleConsentRecords.capsuleId, contextCapsules.id),
        eq(
          capsuleConsentRecords.capsuleVersion,
          contextCapsules.currentVersion,
        ),
        eq(capsuleConsentRecords.sourceUserId, contextCapsules.sourceUserId),
        eq(capsuleConsentRecords.audience, sharedClaimVersions.audience),
        eq(capsuleConsentRecords.purpose, sharedClaimVersions.purpose),
        eq(
          capsuleConsentRecords.visibilityScope,
          sharedClaimVersions.visibilityScope,
        ),
        eq(capsuleConsentRecords.duration, sharedClaimVersions.duration),
        eq(
          capsuleConsentRecords.expectedEffect,
          sharedClaimVersions.expectedEffect,
        ),
        eq(capsuleConsentRecords.decision, "source_approve"),
        eq(capsuleConsentRecords.fixtureNamespace, fixtureNamespace),
      ),
    )
    .where(
      and(
        eq(decisionCoreManifestItems.manifestId, frameRow.manifestId),
        eq(decisionCoreManifestItems.subjectType, "shared_claim"),
        eq(decisionCoreManifestItems.authority, "shared_perspective"),
      ),
    )
    .orderBy(asc(decisionCoreManifestItems.ordinal));

  const withdrawn = rows.length
    ? await database
        .select({ capsuleId: capsuleConsentRecords.capsuleId })
        .from(capsuleConsentRecords)
        .where(
          and(
            inArray(
              capsuleConsentRecords.capsuleId,
              rows.map((row) => row.sourceCapsuleId),
            ),
            eq(capsuleConsentRecords.decision, "withdraw"),
            eq(capsuleConsentRecords.fixtureNamespace, fixtureNamespace),
          ),
        )
    : [];

  if (
    rows.length !== frame.sources.length ||
    withdrawn.length > 0 ||
    rows.some(
      (row, index) =>
        row.ordinal !== index ||
        row.status !== "current" ||
        row.sourceId !== `claim:${row.claimId}:v${row.claimVersion}` ||
        row.sourceVersion !== row.claimVersion ||
        row.manifestSourceUserId !== row.sourceUserId ||
        row.authority !== "shared_perspective" ||
        row.manifestContentHash !==
          createHash("sha256").update(row.exactText).digest("hex"),
    )
  ) {
    throw new ApplicationError("invalid_transition");
  }

  return rows.map((row) => ({
    claimId: row.claimId,
    claimVersion: row.claimVersion,
    sourceCapsuleId: row.sourceCapsuleId,
    sourceCapsuleVersion: row.sourceCapsuleVersion,
    sourceUserId: row.sourceUserId,
    exactText: row.exactText,
    claimType: row.claimType,
    audience: row.audience,
    purpose: row.purpose,
    scope: row.scope,
    duration: row.duration,
    expectedEffect: row.expectedEffect,
  }));
}

const representationQuestionText = {
  check_each_perspective: "Does this preserve what each person chose to share?",
  identify_missing_shared_context:
    "Is any shared context missing before you continue?",
  name_unresolved_difference:
    "Which difference, if any, should remain unresolved?",
} as const satisfies Record<SharedFrameRepresentationQuestionId, string>;

export async function readCurrentSharedFrameUsing(
  database: SharedFrameDatabase,
  fixtureNamespace: string,
  caseId: string,
  currentTime = new Date(),
): Promise<SharedFrameReadModel | null> {
  const [frameRow] = await database
    .select({
      id: sharedFrames.id,
      version: sharedFrames.version,
      output: sharedFrames.output,
      createdAt: sharedFrames.createdAt,
      manifestId: sharedFrames.manifestId,
      manifestHash: decisionCoreManifests.manifestHash,
    })
    .from(sharedFrames)
    .innerJoin(
      decisionCoreManifests,
      and(
        eq(decisionCoreManifests.id, sharedFrames.manifestId),
        eq(decisionCoreManifests.fixtureNamespace, fixtureNamespace),
      ),
    )
    .where(
      and(
        eq(sharedFrames.caseId, caseId),
        eq(sharedFrames.status, "current"),
        eq(sharedFrames.fixtureNamespace, fixtureNamespace),
      ),
    )
    .limit(1);
  if (!frameRow) return null;

  const parsed = sharedFrameOutputSchema.safeParse(frameRow.output);
  if (!parsed.success) {
    if (
      frameRow.output !== null &&
      typeof frameRow.output === "object" &&
      !Array.isArray(frameRow.output) &&
      "schemaVersion" in frameRow.output &&
      frameRow.output.schemaVersion === "1"
    ) {
      return null;
    }
    throw new ApplicationError("internal_failure");
  }
  const output = parsed.data;
  const sourceRows = await database
    .select({
      sourceId: decisionCoreManifestItems.sourceId,
      sourceVersion: decisionCoreManifestItems.sourceVersion,
      sourceUserId: decisionCoreManifestItems.sourceUserId,
      manifestContentHash: decisionCoreManifestItems.contentHash,
      claimId: sharedClaimVersions.claimId,
      claimVersion: sharedClaimVersions.version,
      claimSourceUserId: sharedClaimVersions.sourceUserId,
      sourceCapsuleVersion: sharedClaimVersions.sourceCapsuleVersion,
      claimContentHash: sharedClaimVersions.contentHash,
      sourceDisplayName: users.displayName,
      claimType: sharedClaimVersions.claimType,
      text: contextCapsuleVersions.exactText,
      authority: decisionCoreManifestItems.authority,
    })
    .from(decisionCoreManifestItems)
    .innerJoin(
      sharedClaimVersions,
      and(
        eq(sharedClaimVersions.claimId, decisionCoreManifestItems.claimId),
        eq(sharedClaimVersions.version, decisionCoreManifestItems.claimVersion),
        eq(sharedClaimVersions.fixtureNamespace, fixtureNamespace),
      ),
    )
    .innerJoin(
      contextCapsuleVersions,
      and(
        eq(
          contextCapsuleVersions.capsuleId,
          sharedClaimVersions.sourceCapsuleId,
        ),
        eq(
          contextCapsuleVersions.version,
          sharedClaimVersions.sourceCapsuleVersion,
        ),
      ),
    )
    .innerJoin(
      users,
      and(
        eq(users.id, decisionCoreManifestItems.sourceUserId),
        eq(users.fixtureNamespace, fixtureNamespace),
      ),
    )
    .where(
      and(
        eq(decisionCoreManifestItems.manifestId, frameRow.manifestId),
        eq(decisionCoreManifestItems.subjectType, "shared_claim"),
        eq(decisionCoreManifestItems.authority, "shared_perspective"),
      ),
    )
    .orderBy(asc(decisionCoreManifestItems.ordinal));
  if (sourceRows.length === 0) throw new ApplicationError("internal_failure");
  if (
    sourceRows.some(
      (source) =>
        source.sourceId !== `claim:${source.claimId}:v${source.claimVersion}` ||
        source.claimId === null ||
        source.claimVersion === null ||
        source.sourceUserId === null ||
        source.authority !== "shared_perspective" ||
        source.sourceVersion !== source.claimVersion ||
        source.sourceUserId !== source.claimSourceUserId ||
        source.manifestContentHash !== source.claimContentHash ||
        source.claimContentHash !==
          createHash("sha256").update(source.text).digest("hex"),
    )
  ) {
    throw new ApplicationError("internal_failure");
  }

  const [frameCase] = await database
    .select({
      relationshipId: repairCases.relationshipId,
      caseStatus: repairCases.status,
      relationshipStatus: relationships.status,
    })
    .from(repairCases)
    .innerJoin(
      relationships,
      and(
        eq(relationships.id, repairCases.relationshipId),
        eq(relationships.fixtureNamespace, fixtureNamespace),
      ),
    )
    .where(
      and(
        eq(repairCases.id, caseId),
        eq(repairCases.fixtureNamespace, fixtureNamespace),
      ),
    )
    .limit(1);
  if (!frameCase) throw new ApplicationError("internal_failure");

  const memoryRows = await database
    .select({
      sourceId: decisionCoreMemoryManifestItems.sourceId,
      sourceVersion: decisionCoreMemoryManifestItems.sourceVersion,
      sourceUserId: decisionCoreMemoryManifestItems.sourceUserId,
      manifestContentHash: decisionCoreMemoryManifestItems.contentHash,
      memoryItemId: decisionCoreMemoryManifestItems.memoryItemId,
      memoryItemVersion: decisionCoreMemoryManifestItems.memoryItemVersion,
      authority: decisionCoreMemoryManifestItems.authority,
      itemAuthority: sharedMemoryItemVersions.authority,
      itemVersionStatus: sharedMemoryItemVersions.status,
      itemExpiresAt: sharedMemoryItemVersions.expiresAt,
      itemCurrentVersion: sharedMemoryItems.currentVersion,
      itemCurrentStatus: sharedMemoryItems.currentStatus,
      itemCaseId: sharedMemoryItems.caseId,
      itemRelationshipId: sharedMemoryItems.relationshipId,
      itemSourceUserId: sharedMemoryItems.sourceUserId,
      itemSourceOutcomeVersion: sharedMemoryItems.sourceOutcomeVersion,
      itemContent: sharedMemoryItemVersions.exactText,
      currentSourceOutcomeVersion: privateOutcomes.currentVersion,
      currentSourceOutcomeStatus: privateOutcomes.currentStatus,
      claimType: sharedMemoryItemVersions.claimType,
      target: sharedMemoryItemVersions.target,
      text: sharedMemoryItemVersions.exactText,
      sourceDisplayName: users.displayName,
    })
    .from(decisionCoreMemoryManifestItems)
    .innerJoin(
      sharedMemoryItemVersions,
      and(
        eq(
          sharedMemoryItemVersions.itemId,
          decisionCoreMemoryManifestItems.memoryItemId,
        ),
        eq(
          sharedMemoryItemVersions.version,
          decisionCoreMemoryManifestItems.memoryItemVersion,
        ),
        eq(sharedMemoryItemVersions.fixtureNamespace, fixtureNamespace),
      ),
    )
    .innerJoin(
      sharedMemoryItems,
      and(
        eq(sharedMemoryItems.id, decisionCoreMemoryManifestItems.memoryItemId),
        eq(sharedMemoryItems.fixtureNamespace, fixtureNamespace),
      ),
    )
    .innerJoin(
      users,
      and(
        eq(users.id, decisionCoreMemoryManifestItems.sourceUserId),
        eq(users.fixtureNamespace, fixtureNamespace),
      ),
    )
    .innerJoin(
      privateOutcomes,
      and(
        eq(privateOutcomes.id, sharedMemoryItems.sourceOutcomeId),
        eq(privateOutcomes.fixtureNamespace, fixtureNamespace),
      ),
    )
    .where(eq(decisionCoreMemoryManifestItems.manifestId, frameRow.manifestId))
    .orderBy(asc(decisionCoreMemoryManifestItems.ordinal));
  if (
    memoryRows.some(
      (source) =>
        source.sourceId !==
          `memory:${source.memoryItemId}:v${source.memoryItemVersion}` ||
        source.sourceVersion !== source.memoryItemVersion ||
        source.sourceUserId !== source.itemSourceUserId ||
        source.authority !== source.itemAuthority ||
        (source.target === "case_limited_perspective" &&
          (source.claimType !== "source_perspective" ||
            source.authority !== "shared_perspective")) ||
        (source.target === "durable_shared_perspective" &&
          (source.claimType !== "source_perspective" ||
            !["shared_perspective", "shared_dispute"].includes(
              source.authority,
            ))) ||
        (source.target === "durable_shared_fact" &&
          (source.claimType !== "fact" ||
            source.authority !== "shared_fact")) ||
        (source.target === "durable_shared_agreement" &&
          (source.claimType !== "agreement" ||
            source.authority !== "shared_agreement")) ||
        source.manifestContentHash !==
          createHash("sha256").update(source.itemContent).digest("hex"),
    )
  ) {
    throw new ApplicationError("internal_failure");
  }
  if (
    memoryRows.some(
      (source) =>
        frameCase.relationshipStatus !== "linked" ||
        source.itemCurrentVersion !== source.memoryItemVersion ||
        source.itemCurrentStatus !== "active" ||
        source.itemVersionStatus !== "active" ||
        source.itemExpiresAt.getTime() <= currentTime.getTime() ||
        source.itemRelationshipId !== frameCase.relationshipId ||
        source.currentSourceOutcomeStatus !== "submitted" ||
        source.currentSourceOutcomeVersion !==
          source.itemSourceOutcomeVersion ||
        (source.target === "case_limited_perspective" &&
          (source.itemCaseId !== caseId ||
            frameCase.caseStatus !== "room_active")),
    )
  ) {
    return null;
  }

  return {
    id: frameRow.id,
    version: frameRow.version,
    status: "current",
    generatedAt: frameRow.createdAt.toISOString(),
    manifestHash: frameRow.manifestHash,
    sources: sourceRows.map((source) => ({
      claimId: source.claimId!,
      sourceId: source.sourceId,
      sourceVersion: source.sourceVersion,
      sourceCapsuleVersion: source.sourceCapsuleVersion,
      sourceUserId: source.sourceUserId!,
      sourceDisplayName: source.sourceDisplayName,
      claimType: source.claimType,
      text: source.text,
      authority: "shared_perspective",
    })),
    memorySources: memoryRows.map((source) => ({
      memoryItemId: source.memoryItemId,
      sourceId: source.sourceId,
      sourceVersion: source.sourceVersion,
      sourceUserId: source.sourceUserId,
      sourceDisplayName: source.sourceDisplayName,
      claimType: source.claimType,
      target: source.target,
      text: source.text,
      authority: source.authority,
    })),
    frame: {
      summary: output.userVisibleText,
      facts: output.facts,
      perspectives: output.perspectives,
      disputes: output.disputes,
      unknowns: output.unknowns,
      synthesis: output.provisionalSynthesis ?? null,
      representationQuestions: output.representationQuestions.map(
        (questionId) => ({
          questionId,
          text: representationQuestionText[questionId],
        }),
      ),
    },
  };
}
