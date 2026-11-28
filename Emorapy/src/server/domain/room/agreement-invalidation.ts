import { and, eq, inArray } from "drizzle-orm";

import type { EmorapyDatabase } from "@/server/data/database";
import { agreements, agreementVersions } from "@/server/data/schema";
import { ApplicationError } from "@/shared/contracts/application-error";

type Transaction = Parameters<Parameters<EmorapyDatabase["transaction"]>[0]>[0];

export async function invalidatePendingAgreementsForFramesUsing(
  transaction: Transaction,
  input: Readonly<{
    fixtureNamespace: string;
    frameIds: readonly string[];
    operationId: string;
    changedAt: Date;
  }>,
) {
  if (input.frameIds.length === 0) return { invalidatedAgreementCount: 0 };

  const pending = await transaction
    .select({
      agreementId: agreements.id,
      version: agreementVersions.version,
    })
    .from(agreements)
    .innerJoin(
      agreementVersions,
      and(
        eq(agreementVersions.agreementId, agreements.id),
        eq(agreementVersions.version, agreements.pendingVersion),
        eq(agreementVersions.status, "proposed"),
        inArray(agreementVersions.sourceFrameId, [...input.frameIds]),
        eq(agreementVersions.fixtureNamespace, input.fixtureNamespace),
      ),
    )
    .where(eq(agreements.fixtureNamespace, input.fixtureNamespace));

  for (const row of pending) {
    const invalidated = await transaction
      .update(agreementVersions)
      .set({
        status: "invalidated",
        resolvedAt: input.changedAt,
        invalidatedAt: input.changedAt,
        invalidatedByOperationId: input.operationId,
      })
      .where(
        and(
          eq(agreementVersions.agreementId, row.agreementId),
          eq(agreementVersions.version, row.version),
          eq(agreementVersions.status, "proposed"),
          eq(agreementVersions.fixtureNamespace, input.fixtureNamespace),
        ),
      )
      .returning({ agreementId: agreementVersions.agreementId });
    if (invalidated.length !== 1)
      throw new ApplicationError("internal_failure");

    const advanced = await transaction
      .update(agreements)
      .set({ pendingVersion: null, updatedAt: input.changedAt })
      .where(
        and(
          eq(agreements.id, row.agreementId),
          eq(agreements.pendingVersion, row.version),
          eq(agreements.fixtureNamespace, input.fixtureNamespace),
        ),
      )
      .returning({ id: agreements.id });
    if (advanced.length !== 1) throw new ApplicationError("internal_failure");
  }

  return { invalidatedAgreementCount: pending.length };
}
