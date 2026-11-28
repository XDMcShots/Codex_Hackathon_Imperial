import { createHash } from "node:crypto";

import { and, eq } from "drizzle-orm";

import type { EmorapyDatabase } from "@/server/data/database";
import {
  agreementDraftRuns,
  decisionCoreManifests,
} from "@/server/data/schema";
import { ApplicationError } from "@/shared/contracts/application-error";

type Database =
  | EmorapyDatabase
  | Parameters<Parameters<EmorapyDatabase["transaction"]>[0]>[0];
type Boundary = Readonly<{
  expectedRoomVersion: number;
  expectedLatestAgreementVersion: number;
  expectedPendingAgreementVersion: number | null;
  expectedActiveAgreementVersion: number | null;
  expectedCharterVersion: number;
}>;

// Preserve the original schema-normalized fingerprint, including field order.
// Neither the transport key nor a fake-test outcome creates a new intent.
export function agreementDraftRequestFingerprint(
  caseId: string,
  input: Boundary,
) {
  return createHash("sha256")
    .update(
      JSON.stringify({
        caseId,
        expectedRoomVersion: input.expectedRoomVersion,
        expectedLatestAgreementVersion: input.expectedLatestAgreementVersion,
        expectedPendingAgreementVersion: input.expectedPendingAgreementVersion,
        expectedActiveAgreementVersion: input.expectedActiveAgreementVersion,
        expectedCharterVersion: input.expectedCharterVersion,
      }),
    )
    .digest("hex");
}

// Call only after current room/source authorization. The command additionally
// holds its relationship/case locks through this lookup and run insertion.
export async function readAgreementDraftAdmissionUsing(
  database: Database,
  input: Readonly<{
    fixtureNamespace: string;
    actorUserId: string;
    caseId: string;
    requestFingerprint: string;
    manifestHash: string;
  }>,
): Promise<"pending" | "withheld" | "validated" | null> {
  const [run] = await database
    .select({ status: agreementDraftRuns.status })
    .from(agreementDraftRuns)
    .innerJoin(
      decisionCoreManifests,
      and(
        eq(agreementDraftRuns.manifestId, decisionCoreManifests.id),
        eq(decisionCoreManifests.fixtureNamespace, input.fixtureNamespace),
        eq(decisionCoreManifests.caseId, input.caseId),
        eq(decisionCoreManifests.createdByUserId, input.actorUserId),
        eq(decisionCoreManifests.taskId, "AI-SHR-AGREEMENT-001"),
        eq(decisionCoreManifests.manifestHash, input.manifestHash),
      ),
    )
    .where(
      and(
        eq(agreementDraftRuns.fixtureNamespace, input.fixtureNamespace),
        eq(agreementDraftRuns.actorUserId, input.actorUserId),
        eq(agreementDraftRuns.caseId, input.caseId),
        eq(agreementDraftRuns.requestFingerprint, input.requestFingerprint),
      ),
    )
    .limit(1);
  if (!run) return null;
  if (!["pending", "withheld", "validated"].includes(run.status)) {
    throw new ApplicationError("internal_failure");
  }
  return run.status as "pending" | "withheld" | "validated";
}
