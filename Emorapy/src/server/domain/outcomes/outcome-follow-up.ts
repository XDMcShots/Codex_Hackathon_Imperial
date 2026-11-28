import { and, eq } from "drizzle-orm";

import type { EmorapyDatabase } from "@/server/data/database";
import { privateOutcomes, privateOutcomeVersions } from "@/server/data/schema";
import { privateOutcomePromptSchemaVersion } from "@/shared/contracts/outcome";

type Transaction = Parameters<Parameters<EmorapyDatabase["transaction"]>[0]>[0];

export async function createPrivateOutcomeFollowUpsUsing(
  transaction: Transaction,
  input: Readonly<{
    fixtureNamespace: string;
    caseId: string;
    participantUserIds: readonly string[];
    roundId: string | null;
    roundVersion: number | null;
    planId: string | null;
    planVersion: number | null;
    status: "awaiting_completion_report" | "available";
    operationId: string;
    createdAt: Date;
    createId: () => string;
  }>,
) {
  for (const ownerUserId of input.participantUserIds) {
    const outcomeId = input.createId();
    await transaction.insert(privateOutcomes).values({
      id: outcomeId,
      caseId: input.caseId,
      ownerUserId,
      sourceRoundId: input.roundId,
      sourceRoundVersion: input.roundVersion,
      sourcePlanId: input.planId,
      sourcePlanVersion: input.planVersion,
      promptSchemaVersion: privateOutcomePromptSchemaVersion,
      currentVersion: 1,
      currentStatus: input.status,
      createdAt: input.createdAt,
      updatedAt: input.createdAt,
      fixtureNamespace: input.fixtureNamespace,
    });
    await transaction.insert(privateOutcomeVersions).values({
      outcomeId,
      version: 1,
      status: input.status,
      operationId: input.operationId,
      createdAt: input.createdAt,
      fixtureNamespace: input.fixtureNamespace,
    });
  }
}

export async function openInactivePrivateOutcomeFollowUpsUsing(
  transaction: Transaction,
  input: Readonly<{
    fixtureNamespace: string;
    caseId: string;
    roundId: string | null;
    roundVersion: number | null;
    planId: string;
    planVersion: number;
    operationId: string;
    changedAt: Date;
  }>,
) {
  const outcomes = await transaction
    .select()
    .from(privateOutcomes)
    .where(
      and(
        eq(privateOutcomes.caseId, input.caseId),
        eq(privateOutcomes.sourcePlanId, input.planId),
        eq(privateOutcomes.fixtureNamespace, input.fixtureNamespace),
      ),
    );

  for (const outcome of outcomes) {
    if (outcome.currentStatus !== "awaiting_completion_report") continue;
    const nextVersion = outcome.currentVersion + 1;
    await transaction.insert(privateOutcomeVersions).values({
      outcomeId: outcome.id,
      version: nextVersion,
      status: "available",
      operationId: input.operationId,
      createdAt: input.changedAt,
      fixtureNamespace: input.fixtureNamespace,
    });
    await transaction
      .update(privateOutcomes)
      .set({
        sourceRoundVersion: input.roundVersion,
        sourcePlanVersion: input.planVersion,
        currentVersion: nextVersion,
        currentStatus: "available",
        updatedAt: input.changedAt,
      })
      .where(eq(privateOutcomes.id, outcome.id));
  }
}
