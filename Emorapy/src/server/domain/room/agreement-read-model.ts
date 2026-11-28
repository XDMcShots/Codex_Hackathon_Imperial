import { and, desc, eq, inArray, isNull } from "drizzle-orm";

import type { EmorapyDatabase } from "@/server/data/database";
import {
  agreementDecisions,
  agreementUnresolvedRecords,
  agreementVersions,
  agreements,
  users,
} from "@/server/data/schema";
import { readCurrentSharedFrameUsing } from "@/server/domain/room/shared-frame-read-model";
import { ApplicationError } from "@/shared/contracts/application-error";
import type {
  AgreementReadModel,
  AgreementVersionReadModel,
} from "@/shared/contracts/room";

type AgreementDatabase =
  | EmorapyDatabase
  | Parameters<Parameters<EmorapyDatabase["transaction"]>[0]>[0];

async function readVersions(
  database: AgreementDatabase,
  fixtureNamespace: string,
  actorUserId: string,
  agreementId: string,
  versions: readonly number[],
) {
  if (versions.length === 0)
    return new Map<number, AgreementVersionReadModel>();
  const rows = await database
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
      authorKind: agreementVersions.authorKind,
      proposerUserId: agreementVersions.proposerUserId,
      supersedesVersion: agreementVersions.supersedesVersion,
      createdAt: agreementVersions.createdAt,
      resolvedAt: agreementVersions.resolvedAt,
      actorDecision: agreementDecisions.decision,
    })
    .from(agreementVersions)
    .leftJoin(
      agreementDecisions,
      and(
        eq(agreementDecisions.agreementId, agreementVersions.agreementId),
        eq(agreementDecisions.agreementVersion, agreementVersions.version),
        eq(agreementDecisions.participantUserId, actorUserId),
        isNull(agreementDecisions.supersededAt),
        eq(agreementDecisions.fixtureNamespace, fixtureNamespace),
      ),
    )
    .where(
      and(
        eq(agreementVersions.agreementId, agreementId),
        inArray(agreementVersions.version, [...versions]),
        eq(agreementVersions.fixtureNamespace, fixtureNamespace),
      ),
    );
  const userIds = [
    ...new Set(
      rows
        .flatMap((row) => [row.responsibleUserId, row.proposerUserId])
        .filter((value): value is string => value !== null),
    ),
  ];
  const displayRows = userIds.length
    ? await database
        .select({ id: users.id, displayName: users.displayName })
        .from(users)
        .where(
          and(
            inArray(users.id, userIds),
            eq(users.fixtureNamespace, fixtureNamespace),
          ),
        )
    : [];
  const displayNames = new Map(
    displayRows.map((user) => [user.id, user.displayName]),
  );
  const result = new Map<number, AgreementVersionReadModel>();
  for (const row of rows) {
    if (
      !Array.isArray(row.responsibilities) ||
      !Array.isArray(row.exceptions)
    ) {
      throw new ApplicationError("internal_failure");
    }
    result.set(row.version, {
      agreementId: row.agreementId,
      version: row.version,
      status: row.status,
      exactText: row.exactText,
      purpose: row.purpose,
      responsibility: {
        kind: row.responsibilityKind,
        participantUserId: row.responsibleUserId,
        participantDisplayName:
          row.responsibilityKind === "participant"
            ? (displayNames.get(row.responsibleUserId!) ?? null)
            : null,
        details: row.responsibilities,
      },
      expectedAction: row.expectedAction,
      trigger: row.trigger,
      exceptions: row.exceptions,
      fallback: row.fallback,
      reviewCondition: row.reviewCondition,
      unresolvedItems: row.unresolvedItems,
      sourceFrame: {
        id: row.sourceFrameId,
        version: row.sourceFrameVersion,
        manifestHash: row.sourceManifestHash,
      },
      authorKind: row.authorKind,
      proposerUserId: row.proposerUserId,
      proposerDisplayName: row.proposerUserId
        ? (displayNames.get(row.proposerUserId) ?? null)
        : null,
      supersedesVersion: row.supersedesVersion,
      actorDecision: row.actorDecision,
      createdAt: row.createdAt.toISOString(),
      resolvedAt: row.resolvedAt?.toISOString() ?? null,
    });
  }
  return result;
}

export async function readAgreementUsing(
  database: AgreementDatabase,
  fixtureNamespace: string,
  actorUserId: string,
  caseId: string,
  currentTime = new Date(),
): Promise<AgreementReadModel | null> {
  const [unresolved] = await database
    .select()
    .from(agreementUnresolvedRecords)
    .where(
      and(
        eq(agreementUnresolvedRecords.caseId, caseId),
        eq(agreementUnresolvedRecords.fixtureNamespace, fixtureNamespace),
      ),
    )
    .orderBy(desc(agreementUnresolvedRecords.createdAt))
    .limit(1);
  const [aggregate] = await database
    .select()
    .from(agreements)
    .where(
      and(
        eq(agreements.caseId, caseId),
        eq(agreements.fixtureNamespace, fixtureNamespace),
      ),
    )
    .limit(1);
  if (!aggregate) {
    return unresolved
      ? {
          id: null,
          latestVersion: 0,
          pending: null,
          active: null,
          latestUnresolved: {
            id: unresolved.id,
            agreementId: null,
            agreementVersion: null,
            issueText: unresolved.issueText,
            resolutionKind: unresolved.resolutionKind,
            unresolvedItems: unresolved.unresolvedItems,
            createdAt: unresolved.createdAt.toISOString(),
          },
          availableActions: [
            "propose_agreement",
            "generate_agreement_draft",
            "skip_agreement",
          ],
        }
      : null;
  }
  const requestedVersions = [
    aggregate.pendingVersion,
    aggregate.activeVersion,
  ].filter((value): value is number => value !== null);
  const versions = await readVersions(
    database,
    fixtureNamespace,
    actorUserId,
    aggregate.id,
    requestedVersions,
  );
  const storedPending = aggregate.pendingVersion
    ? (versions.get(aggregate.pendingVersion) ?? null)
    : null;
  const active = aggregate.activeVersion
    ? (versions.get(aggregate.activeVersion) ?? null)
    : null;
  if (
    (aggregate.pendingVersion !== null && !storedPending) ||
    (aggregate.activeVersion !== null && !active) ||
    (storedPending !== null && storedPending.status !== "proposed") ||
    (active !== null && active.status !== "active")
  ) {
    throw new ApplicationError("internal_failure");
  }
  const currentFrame = storedPending
    ? await readCurrentSharedFrameUsing(
        database,
        fixtureNamespace,
        caseId,
        currentTime,
      )
    : null;
  const pending =
    storedPending &&
    currentFrame?.id === storedPending.sourceFrame.id &&
    currentFrame.version === storedPending.sourceFrame.version &&
    currentFrame.manifestHash === storedPending.sourceFrame.manifestHash
      ? storedPending
      : null;
  const pendingSuppressed = storedPending !== null && pending === null;
  const availableActions: AgreementReadModel["availableActions"][number][] = [
    ...(pending ? ["decide_agreement" as const] : []),
    ...(!pending && !pendingSuppressed
      ? ([
          "propose_agreement",
          "generate_agreement_draft",
          "skip_agreement",
        ] as const)
      : []),
    ...(active ? ["retire_agreement" as const] : []),
  ];
  return {
    id: aggregate.id,
    latestVersion: aggregate.latestVersion,
    pending,
    active,
    latestUnresolved: unresolved
      ? {
          id: unresolved.id,
          agreementId: unresolved.agreementId,
          agreementVersion: unresolved.agreementVersion,
          issueText: unresolved.issueText,
          resolutionKind: unresolved.resolutionKind,
          unresolvedItems: unresolved.unresolvedItems,
          createdAt: unresolved.createdAt.toISOString(),
        }
      : null,
    availableActions,
  };
}
