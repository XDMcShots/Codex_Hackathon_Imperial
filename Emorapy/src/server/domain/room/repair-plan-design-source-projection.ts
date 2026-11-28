import { and, eq } from "drizzle-orm";

import type { EmorapyDatabase } from "@/server/data/database";
import {
  agreementUnresolvedRecords,
  agreementVersions,
} from "@/server/data/schema/agreement";
import type { ActivityAgreementSource } from "@/server/domain/room/activity-source-policy";
import { repairPlanContextualSelectionDigest } from "@/server/domain/room/repair-plan-contextual-selector";
import { ApplicationError } from "@/shared/contracts/application-error";
import type { RepairPlanSharedDependency } from "@/shared/contracts/repair-plan-contextual-selection";

type ProjectionDatabase =
  | EmorapyDatabase
  | Parameters<Parameters<EmorapyDatabase["transaction"]>[0]>[0];

export async function projectRepairPlanSharedDependenciesUsing(
  database: ProjectionDatabase,
  fixtureNamespace: string,
  caseId: string,
  source: ActivityAgreementSource,
): Promise<readonly RepairPlanSharedDependency[]> {
  if (source.activeAgreementVersion !== null) {
    const [version] = await database
      .select({
        agreementId: agreementVersions.agreementId,
        version: agreementVersions.version,
        status: agreementVersions.status,
        exactText: agreementVersions.exactText,
        purpose: agreementVersions.purpose,
        responsibilityKind: agreementVersions.responsibilityKind,
        responsibleUserId: agreementVersions.responsibleUserId,
        responsibilities: agreementVersions.responsibilities,
        expectedAction: agreementVersions.expectedAction,
        trigger: agreementVersions.trigger,
        exceptions: agreementVersions.exceptions,
        fallback: agreementVersions.fallback,
        reviewCondition: agreementVersions.reviewCondition,
        unresolvedItems: agreementVersions.unresolvedItems,
        sourceFrameId: agreementVersions.sourceFrameId,
        sourceFrameVersion: agreementVersions.sourceFrameVersion,
        sourceManifestHash: agreementVersions.sourceManifestHash,
      })
      .from(agreementVersions)
      .where(
        and(
          eq(agreementVersions.caseId, caseId),
          eq(agreementVersions.version, source.activeAgreementVersion),
          eq(agreementVersions.status, "active"),
          eq(agreementVersions.fixtureNamespace, fixtureNamespace),
        ),
      )
      .limit(1);
    if (!version) throw new ApplicationError("internal_failure");
    return [
      {
        sourceId: `agreement:${version.agreementId}`,
        sourceVersion: version.version,
        contentHash: repairPlanContextualSelectionDigest(version),
      },
    ];
  }

  if (!source.unresolvedId) throw new ApplicationError("internal_failure");
  const [unresolved] = await database
    .select({
      id: agreementUnresolvedRecords.id,
      issueText: agreementUnresolvedRecords.issueText,
      resolutionKind: agreementUnresolvedRecords.resolutionKind,
      sourceFrameId: agreementUnresolvedRecords.sourceFrameId,
      sourceFrameVersion: agreementUnresolvedRecords.sourceFrameVersion,
      sourceManifestHash: agreementUnresolvedRecords.sourceManifestHash,
      unresolvedItems: agreementUnresolvedRecords.unresolvedItems,
    })
    .from(agreementUnresolvedRecords)
    .where(
      and(
        eq(agreementUnresolvedRecords.id, source.unresolvedId),
        eq(agreementUnresolvedRecords.caseId, caseId),
        eq(agreementUnresolvedRecords.fixtureNamespace, fixtureNamespace),
      ),
    )
    .limit(1);
  if (!unresolved) throw new ApplicationError("internal_failure");
  return [
    {
      sourceId: `agreement_unresolved:${unresolved.id}`,
      sourceVersion: 1,
      contentHash: repairPlanContextualSelectionDigest(unresolved),
    },
  ];
}
