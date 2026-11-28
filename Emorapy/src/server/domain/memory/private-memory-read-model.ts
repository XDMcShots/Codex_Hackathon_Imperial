import { and, desc, eq } from "drizzle-orm";

import { isRetryableModelTaskFailure } from "@/server/ai/contracts/model-task-failure";
import type { EmorapyDatabase } from "@/server/data/database";
import {
  privateLearningProposalVersions,
  privateLearningProposals,
  privateLearningRuns,
  privateMemoryItems,
  privateMemoryItemVersions,
  privateOutcomes,
  privateOutcomeVersions,
} from "@/server/data/schema";
import { ApplicationError } from "@/shared/contracts/application-error";
import { privateMemoryHasApprovedLineage } from "@/server/domain/memory/private-memory-lineage";
import {
  privateLearningEffect,
  privateReflectionMemoryLimit,
  type PrivateLearningReadModel,
  type PrivateMemoryCompilerItem,
} from "@/shared/contracts/memory";

type Database =
  | EmorapyDatabase
  | Parameters<Parameters<EmorapyDatabase["transaction"]>[0]>[0];

async function ownedOutcome(
  database: Database,
  fixtureNamespace: string,
  ownerUserId: string,
  caseId: string,
) {
  const [outcome] = await database
    .select({
      id: privateOutcomes.id,
      version: privateOutcomes.currentVersion,
      status: privateOutcomes.currentStatus,
      activityEffect: privateOutcomeVersions.activityEffect,
      shareableInsightDraft: privateOutcomeVersions.shareableInsightDraft,
      privateSupportRequested: privateOutcomeVersions.privateSupportRequested,
    })
    .from(privateOutcomes)
    .innerJoin(
      privateOutcomeVersions,
      and(
        eq(privateOutcomeVersions.outcomeId, privateOutcomes.id),
        eq(privateOutcomeVersions.version, privateOutcomes.currentVersion),
      ),
    )
    .where(
      and(
        eq(privateOutcomes.fixtureNamespace, fixtureNamespace),
        eq(privateOutcomes.caseId, caseId),
        eq(privateOutcomes.ownerUserId, ownerUserId),
      ),
    )
    .orderBy(desc(privateOutcomes.createdAt), desc(privateOutcomes.id))
    .limit(1);
  return outcome ?? null;
}

export async function readPrivateLearningUsing(
  database: Database,
  fixtureNamespace: string,
  ownerUserId: string,
  caseId: string,
): Promise<PrivateLearningReadModel> {
  const outcome = await ownedOutcome(
    database,
    fixtureNamespace,
    ownerUserId,
    caseId,
  );
  if (!outcome) throw new ApplicationError("not_found");

  const [proposal] = await database
    .select({
      id: privateLearningProposals.id,
      version: privateLearningProposals.currentVersion,
      status: privateLearningProposals.currentStatus,
      sourceOutcomeVersion: privateLearningProposals.sourceOutcomeVersion,
      exactText: privateLearningProposalVersions.exactText,
      claimType: privateLearningProposalVersions.claimType,
      authorType: privateLearningProposalVersions.authorType,
      createdAt: privateLearningProposalVersions.createdAt,
    })
    .from(privateLearningProposals)
    .innerJoin(
      privateLearningProposalVersions,
      and(
        eq(
          privateLearningProposalVersions.proposalId,
          privateLearningProposals.id,
        ),
        eq(
          privateLearningProposalVersions.version,
          privateLearningProposals.currentVersion,
        ),
      ),
    )
    .where(
      and(
        eq(privateLearningProposals.fixtureNamespace, fixtureNamespace),
        eq(privateLearningProposals.caseId, caseId),
        eq(privateLearningProposals.ownerUserId, ownerUserId),
        eq(privateLearningProposals.sourceOutcomeId, outcome.id),
      ),
    )
    .limit(1);

  const [memory] = proposal
    ? await database
        .select({
          id: privateMemoryItems.id,
          version: privateMemoryItems.currentVersion,
          status: privateMemoryItems.currentStatus,
          sourceOutcomeVersion: privateMemoryItems.sourceOutcomeVersion,
          exactText: privateMemoryItemVersions.exactText,
          claimType: privateMemoryItemVersions.claimType,
          updatedAt: privateMemoryItems.updatedAt,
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
            eq(privateMemoryItems.proposalId, proposal.id),
          ),
        )
        .limit(1)
    : [];

  const [latestRun] = await database
    .select({
      id: privateLearningRuns.id,
      status: privateLearningRuns.status,
      failureKind: privateLearningRuns.failureKind,
    })
    .from(privateLearningRuns)
    .where(
      and(
        eq(privateLearningRuns.fixtureNamespace, fixtureNamespace),
        eq(privateLearningRuns.caseId, caseId),
        eq(privateLearningRuns.ownerUserId, ownerUserId),
      ),
    )
    .orderBy(desc(privateLearningRuns.createdAt), desc(privateLearningRuns.id))
    .limit(1);

  const sourceEligible =
    outcome.status === "submitted" &&
    Boolean(outcome.shareableInsightDraft?.trim());
  const learningRouteUnavailable =
    sourceEligible &&
    (outcome.activityEffect === "added_stress" ||
      outcome.privateSupportRequested);
  const currentProposal =
    proposal && proposal.sourceOutcomeVersion === outcome.version
      ? proposal
      : null;
  const currentMemory =
    memory && memory.sourceOutcomeVersion === outcome.version ? memory : null;

  const availableActions: Array<
    PrivateLearningReadModel["availableActions"][number]
  > = [];
  if (
    sourceEligible &&
    !learningRouteUnavailable &&
    (!currentProposal || currentProposal.status === "invalidated")
  ) {
    availableActions.push("generate_proposal");
  }
  if (currentProposal?.status === "draft") {
    availableActions.push(
      "edit_proposal",
      "approve_proposal",
      "reject_proposal",
    );
  }
  if (currentMemory?.status === "active") {
    availableActions.push("withdraw_memory");
  }

  return {
    caseId,
    sourceOutcomeId: outcome.id,
    sourceOutcomeVersion: outcome.version,
    eligibility: learningRouteUnavailable
      ? "learning_route_unavailable"
      : sourceEligible
        ? "eligible"
        : "unavailable",
    proposal: currentProposal
      ? {
          ...currentProposal,
          authorType: currentProposal.authorType as "private_ai" | "owner",
          effect: privateLearningEffect,
          createdAt: currentProposal.createdAt.toISOString(),
        }
      : null,
    memory: currentMemory
      ? {
          ...currentMemory,
          effect: privateLearningEffect,
          updatedAt: currentMemory.updatedAt.toISOString(),
        }
      : null,
    latestRun: latestRun
      ? {
          ...latestRun,
          retryable: isRetryableModelTaskFailure(latestRun.failureKind),
        }
      : null,
    privacyBoundary:
      "Only you can review this proposal and private memory. It never enters the shared room or your partner's account.",
    availableActions,
  };
}

export async function compilePrivateMemoryUsing(
  database: Database,
  fixtureNamespace: string,
  ownerUserId: string,
  purpose: typeof privateLearningEffect.purpose,
): Promise<readonly PrivateMemoryCompilerItem[]> {
  const items = await database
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
        eq(privateMemoryItemVersions.purpose, purpose),
        privateMemoryHasApprovedLineage(),
      ),
    )
    .orderBy(desc(privateMemoryItems.updatedAt), desc(privateMemoryItems.id))
    .limit(privateReflectionMemoryLimit);
  return items.map((item) => ({ ...item, purpose }));
}
