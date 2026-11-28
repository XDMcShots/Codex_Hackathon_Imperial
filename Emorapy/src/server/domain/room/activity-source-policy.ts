import { and, desc, eq } from "drizzle-orm";

import type { EmorapyDatabase } from "@/server/data/database";
import { agreements, agreementUnresolvedRecords } from "@/server/data/schema";

type ActivitySourceDatabase =
  | EmorapyDatabase
  | Parameters<Parameters<EmorapyDatabase["transaction"]>[0]>[0];

export type ActivityAgreementSource = Readonly<{
  latestAgreementVersion: number;
  activeAgreementVersion: number | null;
  unresolvedId: string | null;
}>;

export async function readCurrentActivityAgreementSourceUsing(
  database: ActivitySourceDatabase,
  fixtureNamespace: string,
  caseId: string,
): Promise<ActivityAgreementSource | null> {
  const [agreement] = await database
    .select({
      latestVersion: agreements.latestVersion,
      pendingVersion: agreements.pendingVersion,
      activeVersion: agreements.activeVersion,
    })
    .from(agreements)
    .where(
      and(
        eq(agreements.caseId, caseId),
        eq(agreements.fixtureNamespace, fixtureNamespace),
      ),
    )
    .limit(1);
  if (agreement?.pendingVersion) return null;
  if (agreement?.activeVersion) {
    return {
      latestAgreementVersion: agreement.latestVersion,
      activeAgreementVersion: agreement.activeVersion,
      unresolvedId: null,
    };
  }
  const [unresolved] = await database
    .select({
      id: agreementUnresolvedRecords.id,
      agreementVersion: agreementUnresolvedRecords.agreementVersion,
      sourceAgreementLatestVersion:
        agreementUnresolvedRecords.sourceAgreementLatestVersion,
    })
    .from(agreementUnresolvedRecords)
    .where(
      and(
        eq(agreementUnresolvedRecords.caseId, caseId),
        eq(agreementUnresolvedRecords.fixtureNamespace, fixtureNamespace),
      ),
    )
    .orderBy(desc(agreementUnresolvedRecords.createdAt))
    .limit(1);
  if (!unresolved) return null;
  const unresolvedIsCurrent =
    (!agreement &&
      (unresolved.sourceAgreementLatestVersion === 0 ||
        unresolved.sourceAgreementLatestVersion === null)) ||
    (agreement !== undefined &&
      (unresolved.sourceAgreementLatestVersion ??
        unresolved.agreementVersion) === agreement.latestVersion);
  if (!unresolvedIsCurrent) return null;
  return {
    latestAgreementVersion: agreement?.latestVersion ?? 0,
    activeAgreementVersion: null,
    unresolvedId: unresolved.id,
  };
}
