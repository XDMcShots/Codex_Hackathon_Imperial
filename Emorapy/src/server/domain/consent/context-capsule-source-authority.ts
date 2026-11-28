import { and, asc, eq } from "drizzle-orm";

import type { EmorapyDatabase } from "@/server/data/database";
import {
  capsuleConsentRecords,
  contextCapsuleVersionSources,
  structuredReflectionItems,
  structuredReflectionItemVersions,
} from "@/server/data/schema";
import type {
  CapsuleClaimType,
  ContextCapsuleReadModel,
} from "@/shared/contracts/context-capsule";

type CapsuleTransaction = Parameters<
  Parameters<EmorapyDatabase["transaction"]>[0]
>[0];
export type ContextCapsuleSourceAuthorityDatabase =
  EmorapyDatabase | CapsuleTransaction;

export type ContextCapsuleSourceAuthorityInput = Readonly<{
  fixtureNamespace: string;
  ownerUserId: string;
  caseId: string;
  caseVersion: number;
  capsule: Readonly<{
    id: string;
    version: number;
    displayOrder: number;
    exactText: string;
    claimType: CapsuleClaimType;
    audience: "case_participants";
    purpose: "repair_conversation";
    visibilityScope: "current_case";
    duration: "until_case_closure";
    expectedEffect: string;
    authorType: "private_ai" | "owner";
  }>;
}>;

export async function readContextCapsuleSourceAuthorityUsing(
  database: ContextCapsuleSourceAuthorityDatabase,
  input: ContextCapsuleSourceAuthorityInput,
): Promise<ContextCapsuleReadModel> {
  const sources = await database
    .select({
      ordinal: contextCapsuleVersionSources.ordinal,
      linkedItemId: contextCapsuleVersionSources.structuredItemId,
      linkedItemVersion: contextCapsuleVersionSources.structuredItemVersion,
      currentItemVersion: structuredReflectionItems.currentVersion,
      currentStatus: structuredReflectionItemVersions.confirmationStatus,
      currentSourceVersion:
        structuredReflectionItemVersions.sourceEntityVersion,
      currentOwnerUserId: structuredReflectionItems.ownerUserId,
      currentCaseId: structuredReflectionItems.caseId,
    })
    .from(contextCapsuleVersionSources)
    .innerJoin(
      structuredReflectionItems,
      eq(
        structuredReflectionItems.id,
        contextCapsuleVersionSources.structuredItemId,
      ),
    )
    .innerJoin(
      structuredReflectionItemVersions,
      and(
        eq(
          structuredReflectionItemVersions.itemId,
          structuredReflectionItems.id,
        ),
        eq(
          structuredReflectionItemVersions.version,
          structuredReflectionItems.currentVersion,
        ),
      ),
    )
    .where(
      and(
        eq(contextCapsuleVersionSources.capsuleId, input.capsule.id),
        eq(contextCapsuleVersionSources.capsuleVersion, input.capsule.version),
      ),
    )
    .orderBy(asc(contextCapsuleVersionSources.ordinal));
  const decisions = await database
    .select({ decision: capsuleConsentRecords.decision })
    .from(capsuleConsentRecords)
    .where(
      and(
        eq(capsuleConsentRecords.capsuleId, input.capsule.id),
        eq(capsuleConsentRecords.capsuleVersion, input.capsule.version),
        eq(capsuleConsentRecords.sourceUserId, input.ownerUserId),
        eq(capsuleConsentRecords.fixtureNamespace, input.fixtureNamespace),
      ),
    );
  const values = new Set(decisions.map((decision) => decision.decision));
  const decisionState = values.has("withdraw")
    ? ("withdrawn" as const)
    : values.has("source_approve")
      ? ("source_approved" as const)
      : values.has("reject")
        ? ("rejected" as const)
        : ("proposed_for_share" as const);
  const sourcesCurrent =
    sources.length > 0 &&
    sources.every(
      (source) =>
        source.linkedItemVersion === source.currentItemVersion &&
        source.currentStatus === "confirmed" &&
        source.currentSourceVersion === input.caseVersion &&
        source.currentOwnerUserId === input.ownerUserId &&
        source.currentCaseId === input.caseId,
    );
  const eligibleForFutureCaseUse =
    decisionState === "source_approved" && sourcesCurrent;
  const ineligibilityReasons: ContextCapsuleReadModel["ineligibilityReasons"] =
    [
      ...(decisionState === "proposed_for_share"
        ? (["not_approved"] as const)
        : []),
      ...(decisionState === "rejected" ? (["rejected"] as const) : []),
      ...(decisionState === "withdrawn" ? (["withdrawn"] as const) : []),
      ...(!sourcesCurrent ? (["source_changed"] as const) : []),
    ];
  const availableActions: ContextCapsuleReadModel["availableActions"] =
    decisionState === "proposed_for_share"
      ? ["edit", "approve", "reject"]
      : decisionState === "source_approved"
        ? ["edit", "withdraw"]
        : ["edit"];

  return {
    id: input.capsule.id,
    version: input.capsule.version,
    displayOrder: input.capsule.displayOrder,
    exactText: input.capsule.exactText,
    claimType: input.capsule.claimType,
    audience: input.capsule.audience,
    purpose: input.capsule.purpose,
    scope: input.capsule.visibilityScope,
    duration: input.capsule.duration,
    expectedEffect: input.capsule.expectedEffect,
    authorType: input.capsule.authorType,
    sourceItemIds: sources.map((source) => source.linkedItemId),
    decisionState,
    eligibleForFutureCaseUse,
    ineligibilityReasons,
    availableActions,
  };
}
