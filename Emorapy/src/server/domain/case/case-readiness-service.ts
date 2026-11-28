import { createHash, randomUUID } from "node:crypto";

import { and, asc, eq, isNull, sql } from "drizzle-orm";
import { z } from "zod";

import type { EmorapyDatabase } from "@/server/data/database";
import {
  capsuleConsentRecords,
  caseParticipantReadiness,
  caseParticipantReadinessCapsules,
  caseParticipantReadinessVersions,
  caseParticipants,
  casePrivatePreparations,
  contextCapsules,
  contextCapsuleVersionSources,
  operationReceipts,
  relationshipParticipants,
  relationships,
  repairCases,
  structuredReflectionItems,
  structuredReflectionItemVersions,
} from "@/server/data/schema";
import { caseReadinessCommandSchema } from "@/server/domain/case/case-readiness-request-schemas";
import { isPostgresUniqueViolation } from "@/server/domain/relationship/relationship-contracts";
import { lockRelationshipAuthorityForCaseUsing } from "@/server/domain/relationship/relationship-authority-lock";
import { ApplicationError } from "@/shared/contracts/application-error";
import type {
  CaseReadinessBlocker,
  CaseReadinessReadModel,
} from "@/shared/contracts/case-readiness";

type ReadinessTransaction = Parameters<
  Parameters<EmorapyDatabase["transaction"]>[0]
>[0];
export type ReadinessDatabase = EmorapyDatabase | ReadinessTransaction;

type Options = Readonly<{
  database: EmorapyDatabase;
  fixtureNamespace: string;
  now?: () => Date;
  createId?: () => string;
}>;

const serviceInputSchema = z.discriminatedUnion("action", [
  caseReadinessCommandSchema.options[0].extend({
    idempotencyKey: z.string().regex(/^[A-Za-z0-9_-]{8,128}$/),
  }),
  caseReadinessCommandSchema.options[1].extend({
    idempotencyKey: z.string().regex(/^[A-Za-z0-9_-]{8,128}$/),
  }),
]);
export type CaseReadinessCommandInput = z.infer<typeof serviceInputSchema>;

type Receipt = Readonly<{
  operationId: string;
  commandType: string;
  targetId: string;
  resultingVersion: number;
  idempotencyStatus: "created" | "replayed";
  committedAt: string;
}>;

type CommandResult = Readonly<{
  readiness: CaseReadinessReadModel;
  receipt: Receipt;
}>;

type EligibleCapsule = Readonly<{ id: string; version: number }>;
type OwnerAuthority = Readonly<{
  preparationVersion: number;
  preparationStarted: boolean;
  preparationReady: boolean;
  readinessVersion: number;
  latestAction: "mark_ready" | "return_to_preparation" | "invalidate" | null;
  boundPreparationVersion: number | null;
  manifest: readonly EligibleCapsule[];
  eligible: readonly EligibleCapsule[];
  valid: boolean;
}>;

const commandType = "case_readiness.change";
function fingerprint(value: unknown) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function sameManifest(
  left: readonly EligibleCapsule[],
  right: readonly EligibleCapsule[],
) {
  return (
    left.length === right.length &&
    left.every(
      (entry, index) =>
        entry.id === right[index]?.id &&
        entry.version === right[index]?.version,
    )
  );
}

async function currentEligibleCapsules(
  database: ReadinessDatabase,
  fixtureNamespace: string,
  ownerUserId: string,
  caseId: string,
  preparationVersion: number,
): Promise<readonly EligibleCapsule[]> {
  const rows = await database
    .select({
      capsuleId: contextCapsules.id,
      capsuleVersion: contextCapsules.currentVersion,
      displayOrder: contextCapsules.displayOrder,
      linkedItemVersion: contextCapsuleVersionSources.structuredItemVersion,
      currentItemVersion: structuredReflectionItems.currentVersion,
      currentStatus: structuredReflectionItemVersions.confirmationStatus,
      currentSourceVersion:
        structuredReflectionItemVersions.sourceEntityVersion,
      currentOwnerUserId: structuredReflectionItems.ownerUserId,
      currentCaseId: structuredReflectionItems.caseId,
      decision: capsuleConsentRecords.decision,
    })
    .from(contextCapsules)
    .innerJoin(
      contextCapsuleVersionSources,
      and(
        eq(contextCapsuleVersionSources.capsuleId, contextCapsules.id),
        eq(
          contextCapsuleVersionSources.capsuleVersion,
          contextCapsules.currentVersion,
        ),
      ),
    )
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
    .leftJoin(
      capsuleConsentRecords,
      and(
        eq(capsuleConsentRecords.capsuleId, contextCapsules.id),
        eq(
          capsuleConsentRecords.capsuleVersion,
          contextCapsules.currentVersion,
        ),
        eq(capsuleConsentRecords.sourceUserId, ownerUserId),
        eq(capsuleConsentRecords.fixtureNamespace, fixtureNamespace),
      ),
    )
    .where(
      and(
        eq(contextCapsules.caseId, caseId),
        eq(contextCapsules.sourceUserId, ownerUserId),
        eq(contextCapsules.fixtureNamespace, fixtureNamespace),
      ),
    )
    .orderBy(asc(contextCapsules.displayOrder), asc(contextCapsules.id));

  const grouped = new Map<
    string,
    {
      capsule: EligibleCapsule;
      sourcesCurrent: boolean;
      decisions: Set<string>;
    }
  >();
  for (const row of rows) {
    const current = grouped.get(row.capsuleId) ?? {
      capsule: { id: row.capsuleId, version: row.capsuleVersion },
      sourcesCurrent: true,
      decisions: new Set<string>(),
    };
    current.sourcesCurrent &&=
      row.linkedItemVersion === row.currentItemVersion &&
      row.currentStatus === "confirmed" &&
      row.currentSourceVersion === preparationVersion &&
      row.currentOwnerUserId === ownerUserId &&
      row.currentCaseId === caseId;
    if (row.decision) current.decisions.add(row.decision);
    grouped.set(row.capsuleId, current);
  }
  return [...grouped.values()]
    .filter(
      (entry) =>
        entry.sourcesCurrent &&
        entry.decisions.has("source_approve") &&
        !entry.decisions.has("withdraw"),
    )
    .map((entry) => entry.capsule);
}

async function readOwnerAuthority(
  database: ReadinessDatabase,
  fixtureNamespace: string,
  ownerUserId: string,
  caseId: string,
): Promise<OwnerAuthority> {
  const [preparation] = await database
    .select({
      version: casePrivatePreparations.version,
      startedAt: casePrivatePreparations.startedAt,
      readiness: casePrivatePreparations.readiness,
    })
    .from(casePrivatePreparations)
    .innerJoin(
      caseParticipants,
      and(
        eq(caseParticipants.caseId, casePrivatePreparations.caseId),
        eq(caseParticipants.userId, ownerUserId),
        eq(caseParticipants.fixtureNamespace, fixtureNamespace),
      ),
    )
    .where(
      and(
        eq(casePrivatePreparations.caseId, caseId),
        eq(casePrivatePreparations.ownerUserId, ownerUserId),
        eq(casePrivatePreparations.fixtureNamespace, fixtureNamespace),
      ),
    )
    .limit(1);
  if (!preparation) throw new ApplicationError("not_found");
  const [stable] = await database
    .select({ currentVersion: caseParticipantReadiness.currentVersion })
    .from(caseParticipantReadiness)
    .where(
      and(
        eq(caseParticipantReadiness.caseId, caseId),
        eq(caseParticipantReadiness.ownerUserId, ownerUserId),
        eq(caseParticipantReadiness.fixtureNamespace, fixtureNamespace),
      ),
    )
    .limit(1);
  const readinessVersion = stable?.currentVersion ?? 0;
  const [latest] = readinessVersion
    ? await database
        .select({
          action: caseParticipantReadinessVersions.action,
          preparationVersion:
            caseParticipantReadinessVersions.preparationVersion,
        })
        .from(caseParticipantReadinessVersions)
        .where(
          and(
            eq(caseParticipantReadinessVersions.caseId, caseId),
            eq(caseParticipantReadinessVersions.ownerUserId, ownerUserId),
            eq(caseParticipantReadinessVersions.version, readinessVersion),
            eq(
              caseParticipantReadinessVersions.fixtureNamespace,
              fixtureNamespace,
            ),
          ),
        )
        .limit(1)
    : [];
  const manifest = latest
    ? await database
        .select({
          id: caseParticipantReadinessCapsules.capsuleId,
          version: caseParticipantReadinessCapsules.capsuleVersion,
        })
        .from(caseParticipantReadinessCapsules)
        .where(
          and(
            eq(caseParticipantReadinessCapsules.caseId, caseId),
            eq(caseParticipantReadinessCapsules.ownerUserId, ownerUserId),
            eq(
              caseParticipantReadinessCapsules.readinessVersion,
              readinessVersion,
            ),
          ),
        )
        .orderBy(asc(caseParticipantReadinessCapsules.ordinal))
    : [];
  const eligible = await currentEligibleCapsules(
    database,
    fixtureNamespace,
    ownerUserId,
    caseId,
    preparation.version,
  );
  const valid =
    latest?.action === "mark_ready" &&
    latest.preparationVersion === preparation.version &&
    preparation.startedAt !== null &&
    preparation.readiness === "ready_for_structure" &&
    eligible.length > 0 &&
    sameManifest(manifest, eligible);
  return {
    preparationVersion: preparation.version,
    preparationStarted: preparation.startedAt !== null,
    preparationReady: preparation.readiness === "ready_for_structure",
    readinessVersion,
    latestAction: latest?.action ?? null,
    boundPreparationVersion: latest?.preparationVersion ?? null,
    manifest,
    eligible,
    valid,
  };
}

function selfReadModel(authority: OwnerAuthority) {
  const blockers: CaseReadinessBlocker[] = [];
  if (!authority.preparationStarted) blockers.push("preparation_not_started");
  else if (!authority.preparationReady) blockers.push("preparation_not_ready");
  if (authority.eligible.length === 0)
    blockers.push("no_source_approved_capsule");
  if (
    authority.latestAction === "mark_ready" &&
    !authority.valid &&
    blockers.length === 0
  ) {
    blockers.push("readiness_stale");
  }
  return {
    state: authority.valid ? ("ready" as const) : ("not_ready" as const),
    readinessVersion: authority.readinessVersion,
    preparationVersion: authority.preparationVersion,
    blockers,
    availableActions: authority.valid
      ? (["return_to_preparation"] as const)
      : blockers.length === 0
        ? (["mark_ready"] as const)
        : blockers.length === 1 && blockers[0] === "readiness_stale"
          ? (["mark_ready"] as const)
          : [],
  };
}

export async function readReadinessUsing(
  database: ReadinessDatabase,
  fixtureNamespace: string,
  actorUserId: string,
  caseId: string,
): Promise<CaseReadinessReadModel> {
  const [repairCase] = await database
    .select({
      status: repairCases.status,
      relationshipId: repairCases.relationshipId,
      relationshipStatus: relationships.status,
      actorAccessEndedAt: relationshipParticipants.accessEndedAt,
    })
    .from(repairCases)
    .innerJoin(
      caseParticipants,
      and(
        eq(caseParticipants.caseId, repairCases.id),
        eq(caseParticipants.userId, actorUserId),
        eq(caseParticipants.fixtureNamespace, fixtureNamespace),
      ),
    )
    .innerJoin(
      relationships,
      and(
        eq(relationships.id, repairCases.relationshipId),
        eq(relationships.fixtureNamespace, fixtureNamespace),
      ),
    )
    .innerJoin(
      relationshipParticipants,
      and(
        eq(relationshipParticipants.relationshipId, repairCases.relationshipId),
        eq(relationshipParticipants.userId, actorUserId),
        eq(relationshipParticipants.fixtureNamespace, fixtureNamespace),
      ),
    )
    .where(
      and(
        eq(repairCases.id, caseId),
        eq(repairCases.fixtureNamespace, fixtureNamespace),
      ),
    )
    .limit(1);
  if (
    !repairCase ||
    (repairCase.status !== "partner_preparing" &&
      repairCase.status !== "room_ready")
  ) {
    throw new ApplicationError("not_found");
  }
  if (repairCase.relationshipStatus === "paused") {
    throw new ApplicationError("relationship_paused");
  }
  if (
    repairCase.relationshipStatus !== "linked" ||
    repairCase.actorAccessEndedAt !== null
  ) {
    throw new ApplicationError("relationship_unlinked");
  }
  const activeRelationshipParticipants = await database
    .select({ userId: relationshipParticipants.userId })
    .from(relationshipParticipants)
    .where(
      and(
        eq(relationshipParticipants.relationshipId, repairCase.relationshipId),
        eq(relationshipParticipants.fixtureNamespace, fixtureNamespace),
        isNull(relationshipParticipants.accessEndedAt),
      ),
    );
  if (activeRelationshipParticipants.length !== 2) {
    throw new ApplicationError("relationship_unlinked");
  }
  const activeRelationshipParticipantIds = new Set(
    activeRelationshipParticipants.map((participant) => participant.userId),
  );
  const participants = await database
    .select({
      userId: caseParticipants.userId,
      status: caseParticipants.status,
    })
    .from(caseParticipants)
    .where(
      and(
        eq(caseParticipants.caseId, caseId),
        eq(caseParticipants.fixtureNamespace, fixtureNamespace),
      ),
    );
  const partner = participants.find(
    (participant) => participant.userId !== actorUserId,
  );
  if (
    participants.length !== 2 ||
    !partner ||
    participants.some(
      (participant) =>
        !activeRelationshipParticipantIds.has(participant.userId),
    )
  ) {
    throw new ApplicationError("relationship_unlinked");
  }
  if (
    participants.some(
      (participant) =>
        participant.status !== "joined" &&
        participant.status !== "preparing" &&
        participant.status !== "ready",
    )
  ) {
    throw new ApplicationError("invalid_transition");
  }
  const [self, other] = await Promise.all([
    readOwnerAuthority(database, fixtureNamespace, actorUserId, caseId),
    readOwnerAuthority(database, fixtureNamespace, partner.userId, caseId),
  ]);
  const roomReady = self.valid && other.valid;
  return {
    caseId,
    caseState: roomReady ? "room_ready" : "partner_preparing",
    self: selfReadModel(self),
    partnerState: other.valid ? "ready" : "not_ready",
    handoff: roomReady
      ? {
          state: "room_ready",
          roomAvailable: true,
          message:
            "Both participants are ready. Entering explicitly opens the shared human room in Listen mode.",
        }
      : null,
  };
}

export async function invalidateParticipantReadinessUsing(
  database: ReadinessDatabase,
  fixtureNamespace: string,
  ownerUserId: string,
  caseId: string,
  currentTime: Date,
) {
  await database.execute(sql`
    select id
    from repair_cases
    where id = ${caseId}
      and fixture_namespace = ${fixtureNamespace}
    for update
  `);
  await database.execute(sql`
    select case_id
    from case_participant_readiness
    where case_id = ${caseId}
      and owner_user_id = ${ownerUserId}
      and fixture_namespace = ${fixtureNamespace}
    for update
  `);
  const [stable] = await database
    .select({ currentVersion: caseParticipantReadiness.currentVersion })
    .from(caseParticipantReadiness)
    .where(
      and(
        eq(caseParticipantReadiness.caseId, caseId),
        eq(caseParticipantReadiness.ownerUserId, ownerUserId),
        eq(caseParticipantReadiness.fixtureNamespace, fixtureNamespace),
      ),
    )
    .limit(1);
  if (stable && stable.currentVersion > 0) {
    const [latest] = await database
      .select({ action: caseParticipantReadinessVersions.action })
      .from(caseParticipantReadinessVersions)
      .where(
        and(
          eq(caseParticipantReadinessVersions.caseId, caseId),
          eq(caseParticipantReadinessVersions.ownerUserId, ownerUserId),
          eq(caseParticipantReadinessVersions.version, stable.currentVersion),
          eq(
            caseParticipantReadinessVersions.fixtureNamespace,
            fixtureNamespace,
          ),
        ),
      )
      .limit(1);
    if (latest?.action === "mark_ready") {
      const invalidationVersion = stable.currentVersion + 1;
      await database.insert(caseParticipantReadinessVersions).values({
        caseId,
        ownerUserId,
        version: invalidationVersion,
        action: "invalidate",
        preparationVersion: null,
        operationId: randomUUID(),
        createdAt: currentTime,
        fixtureNamespace,
      });
      await database
        .update(caseParticipantReadiness)
        .set({
          currentVersion: invalidationVersion,
          updatedAt: currentTime,
        })
        .where(
          and(
            eq(caseParticipantReadiness.caseId, caseId),
            eq(caseParticipantReadiness.ownerUserId, ownerUserId),
            eq(caseParticipantReadiness.fixtureNamespace, fixtureNamespace),
          ),
        );
    }
  }
  await database
    .update(caseParticipants)
    .set({
      status: "preparing",
      readyAt: null,
      nextActionCode: "review_readiness",
      version: sql`${caseParticipants.version} + 1`,
    })
    .where(
      and(
        eq(caseParticipants.caseId, caseId),
        eq(caseParticipants.userId, ownerUserId),
        eq(caseParticipants.status, "ready"),
        eq(caseParticipants.fixtureNamespace, fixtureNamespace),
      ),
    );
  await database
    .update(caseParticipants)
    .set({ nextActionCode: "wait_for_partner" })
    .where(
      and(
        eq(caseParticipants.caseId, caseId),
        eq(caseParticipants.status, "ready"),
        eq(caseParticipants.fixtureNamespace, fixtureNamespace),
      ),
    );
  await database
    .update(repairCases)
    .set({
      status: "partner_preparing",
      updatedAt: currentTime,
      version: sql`${repairCases.version} + 1`,
    })
    .where(
      and(
        eq(repairCases.id, caseId),
        eq(repairCases.status, "room_ready"),
        eq(repairCases.fixtureNamespace, fixtureNamespace),
      ),
    );
}

export function createCaseReadinessService(options: Options) {
  const now = options.now ?? (() => new Date());
  const createId = options.createId ?? randomUUID;

  async function getReadiness(actorUserId: string, caseId: string) {
    return readReadinessUsing(
      options.database,
      options.fixtureNamespace,
      actorUserId,
      caseId,
    );
  }

  async function replay(
    database: ReadinessDatabase,
    actorUserId: string,
    caseId: string,
    idempotencyKey: string,
    requestFingerprint: string,
  ): Promise<CommandResult | null> {
    const [receipt] = await database
      .select()
      .from(operationReceipts)
      .where(
        and(
          eq(operationReceipts.fixtureNamespace, options.fixtureNamespace),
          eq(operationReceipts.actorUserId, actorUserId),
          eq(operationReceipts.commandType, commandType),
          eq(operationReceipts.idempotencyKey, idempotencyKey),
        ),
      )
      .limit(1);
    if (!receipt) return null;
    const readiness = await readReadinessUsing(
      database,
      options.fixtureNamespace,
      actorUserId,
      caseId,
    );
    if (
      receipt.targetId !== caseId ||
      receipt.requestFingerprint !== requestFingerprint
    ) {
      throw new ApplicationError("duplicate_mismatch");
    }
    return {
      readiness,
      receipt: {
        operationId: receipt.id,
        commandType: receipt.commandType,
        targetId: receipt.targetId,
        resultingVersion: receipt.resultingVersion,
        idempotencyStatus: "replayed",
        committedAt: receipt.committedAt.toISOString(),
      },
    };
  }

  async function changeReadiness(
    actorUserId: string,
    caseId: string,
    rawInput: CaseReadinessCommandInput,
  ): Promise<CommandResult> {
    const parsed = serviceInputSchema.safeParse(rawInput);
    if (!parsed.success) throw new ApplicationError("invalid_request");
    const input = parsed.data;
    const requestFingerprint = fingerprint({
      caseId,
      ...input,
      idempotencyKey: undefined,
    });
    const initialReplay = await replay(
      options.database,
      actorUserId,
      caseId,
      input.idempotencyKey,
      requestFingerprint,
    );
    if (initialReplay) return initialReplay;

    try {
      return await options.database.transaction(async (transaction) => {
        await lockRelationshipAuthorityForCaseUsing(
          transaction,
          options.fixtureNamespace,
          caseId,
        );
        await transaction.execute(sql`
          select id from repair_cases
          where id = ${caseId}
            and fixture_namespace = ${options.fixtureNamespace}
          for update
        `);
        const transactionReplay = await replay(
          transaction,
          actorUserId,
          caseId,
          input.idempotencyKey,
          requestFingerprint,
        );
        if (transactionReplay) return transactionReplay;
        await readReadinessUsing(
          transaction,
          options.fixtureNamespace,
          actorUserId,
          caseId,
        );
        const current = await readOwnerAuthority(
          transaction,
          options.fixtureNamespace,
          actorUserId,
          caseId,
        );
        if (current.readinessVersion !== input.expectedReadinessVersion) {
          throw new ApplicationError("stale_version", {
            currentVersion: current.readinessVersion,
            currentState: current.valid ? "ready" : "not_ready",
          });
        }
        if (input.action === "mark_ready") {
          if (current.preparationVersion !== input.expectedPreparationVersion) {
            throw new ApplicationError("stale_version", {
              currentVersion: current.preparationVersion,
              currentState: "private_preparation",
            });
          }
          const blockers = selfReadModel(current).blockers.filter(
            (blocker) => blocker !== "readiness_stale",
          );
          if (blockers.length > 0) {
            throw new ApplicationError("consent_required", {
              currentVersion: current.readinessVersion,
              currentState: blockers[0]!,
              availableActions: [],
            });
          }
        } else if (!current.valid) {
          throw new ApplicationError("invalid_transition", {
            currentVersion: current.readinessVersion,
            currentState: "not_ready",
          });
        }

        const currentTime = now();
        const operationId = createId();
        const nextVersion = current.readinessVersion + 1;
        await transaction
          .insert(caseParticipantReadiness)
          .values({
            caseId,
            ownerUserId: actorUserId,
            currentVersion: 0,
            updatedAt: currentTime,
            fixtureNamespace: options.fixtureNamespace,
          })
          .onConflictDoNothing();
        await transaction.insert(caseParticipantReadinessVersions).values({
          caseId,
          ownerUserId: actorUserId,
          version: nextVersion,
          action: input.action,
          preparationVersion:
            input.action === "mark_ready" ? current.preparationVersion : null,
          operationId,
          createdAt: currentTime,
          fixtureNamespace: options.fixtureNamespace,
        });
        if (input.action === "mark_ready") {
          await transaction.insert(caseParticipantReadinessCapsules).values(
            current.eligible.map((capsule, ordinal) => ({
              caseId,
              ownerUserId: actorUserId,
              readinessVersion: nextVersion,
              ordinal,
              capsuleId: capsule.id,
              capsuleVersion: capsule.version,
            })),
          );
        }
        await transaction
          .update(caseParticipantReadiness)
          .set({ currentVersion: nextVersion, updatedAt: currentTime })
          .where(
            and(
              eq(caseParticipantReadiness.caseId, caseId),
              eq(caseParticipantReadiness.ownerUserId, actorUserId),
              eq(
                caseParticipantReadiness.fixtureNamespace,
                options.fixtureNamespace,
              ),
            ),
          );
        await transaction
          .update(caseParticipants)
          .set({
            status: input.action === "mark_ready" ? "ready" : "preparing",
            readyAt: input.action === "mark_ready" ? currentTime : null,
            nextActionCode:
              input.action === "mark_ready"
                ? "wait_for_partner"
                : "continue_private_preparation",
            version: sql`${caseParticipants.version} + 1`,
          })
          .where(
            and(
              eq(caseParticipants.caseId, caseId),
              eq(caseParticipants.userId, actorUserId),
              eq(caseParticipants.fixtureNamespace, options.fixtureNamespace),
            ),
          );

        const participants = await transaction
          .select({ userId: caseParticipants.userId })
          .from(caseParticipants)
          .where(
            and(
              eq(caseParticipants.caseId, caseId),
              eq(caseParticipants.fixtureNamespace, options.fixtureNamespace),
            ),
          );
        const authorities = await Promise.all(
          participants.map((participant) =>
            readOwnerAuthority(
              transaction,
              options.fixtureNamespace,
              participant.userId,
              caseId,
            ),
          ),
        );
        const roomReady =
          participants.length === 2 &&
          authorities.every((entry) => entry.valid);
        await transaction
          .update(repairCases)
          .set({
            status: roomReady ? "room_ready" : "partner_preparing",
            updatedAt: currentTime,
            version: sql`${repairCases.version} + 1`,
          })
          .where(
            and(
              eq(repairCases.id, caseId),
              eq(repairCases.fixtureNamespace, options.fixtureNamespace),
            ),
          );
        if (roomReady) {
          await transaction
            .update(caseParticipants)
            .set({ nextActionCode: "enter_when_available" })
            .where(
              and(
                eq(caseParticipants.caseId, caseId),
                eq(caseParticipants.fixtureNamespace, options.fixtureNamespace),
              ),
            );
        } else {
          await transaction
            .update(caseParticipants)
            .set({ nextActionCode: "wait_for_partner" })
            .where(
              and(
                eq(caseParticipants.caseId, caseId),
                eq(caseParticipants.status, "ready"),
                eq(caseParticipants.fixtureNamespace, options.fixtureNamespace),
              ),
            );
        }
        await transaction.insert(operationReceipts).values({
          id: operationId,
          actorUserId,
          commandType,
          idempotencyKey: input.idempotencyKey,
          requestFingerprint,
          targetId: caseId,
          resultingVersion: nextVersion,
          committedAt: currentTime,
          fixtureNamespace: options.fixtureNamespace,
        });
        return {
          readiness: await readReadinessUsing(
            transaction,
            options.fixtureNamespace,
            actorUserId,
            caseId,
          ),
          receipt: {
            operationId,
            commandType,
            targetId: caseId,
            resultingVersion: nextVersion,
            idempotencyStatus: "created",
            committedAt: currentTime.toISOString(),
          },
        };
      });
    } catch (error) {
      if (!isPostgresUniqueViolation(error)) throw error;
      const concurrentReplay = await replay(
        options.database,
        actorUserId,
        caseId,
        input.idempotencyKey,
        requestFingerprint,
      );
      if (!concurrentReplay) throw error;
      return concurrentReplay;
    }
  }

  return { changeReadiness, getReadiness };
}
