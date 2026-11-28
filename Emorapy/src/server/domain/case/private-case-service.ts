import { createHash, randomUUID } from "node:crypto";

import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";

import type { EmorapyDatabase } from "@/server/data/database";
import {
  casePrivatePreparations,
  caseParticipants,
  operationReceipts,
  relationshipRoomPreferences,
  relationshipRooms,
  relationshipParticipants,
  relationships,
  repairCases,
  users,
} from "@/server/data/schema";
import { isPostgresUniqueViolation } from "@/server/domain/relationship/relationship-contracts";
import {
  lockLinkedRelationshipForCaseCreationUsing,
  lockRelationshipAuthorityForCaseUsing,
} from "@/server/domain/relationship/relationship-authority-lock";
import { invalidateParticipantReadinessUsing } from "@/server/domain/case/case-readiness-service";
import { resolveRoomCapabilities } from "@/server/domain/room/room-capability-resolver";
import { ApplicationError } from "@/shared/contracts/application-error";
import type {
  PrivateCaseReadiness,
  PrivateCaseReadModel,
  PrivateCaseSummary,
} from "@/shared/contracts/private-case";
import { isNeutralTopic } from "@/shared/contracts/neutral-topic";

type CaseTransaction = Parameters<
  Parameters<EmorapyDatabase["transaction"]>[0]
>[0];
type CaseDatabase = EmorapyDatabase | CaseTransaction;

type Runtime = Readonly<{
  database: EmorapyDatabase;
  fixtureNamespace: string;
  now: () => Date;
  createId: () => string;
}>;

type CommandReceipt = Readonly<{
  operationId: string;
  commandType: string;
  targetId: string;
  resultingVersion: number;
  idempotencyStatus: "not_applicable" | "created" | "replayed";
  committedAt: string;
}>;

type CommandResult = Readonly<{
  case: PrivateCaseReadModel;
  receipt: CommandReceipt;
}>;

function summaryPresentation(
  status: string,
  relationshipStatus: string,
): Pick<PrivateCaseSummary, "publicStage" | "nextAction"> {
  switch (status) {
    case "private_draft":
      return {
        publicStage: "Private draft",
        nextAction: "Continue private preparation",
      };
    case "awaiting_partner":
      return {
        publicStage: "Awaiting partner",
        nextAction: "Continue private preparation",
      };
    case "partner_preparing":
      return {
        publicStage: "Partner preparing",
        nextAction: "Review readiness",
      };
    case "room_ready":
      return { publicStage: "Room ready", nextAction: "Review readiness" };
    case "room_active":
      return {
        publicStage:
          relationshipStatus === "paused"
            ? "Shared activity paused"
            : "Room active",
        nextAction: "Open Room",
      };
    case "paused":
      return {
        publicStage:
          relationshipStatus === "paused"
            ? "Shared activity paused"
            : "Room paused",
        nextAction: "Open Room",
      };
    case "safety_hold":
      return {
        publicStage: "Shared space unavailable",
        nextAction: "Open Room",
      };
    case "withdrawn":
    case "closed":
      return { publicStage: "Room closed", nextAction: "Open Room" };
    default:
      throw new ApplicationError("internal_failure");
  }
}

export type CreatePrivateCaseInput = Readonly<{
  privateTitle: string;
  neutralTopic: string;
  incidentPrompt: string;
  desiredOutcome: string;
  readiness: PrivateCaseReadiness;
  idempotencyKey: string;
}>;

export type CreateRoomDraftInput = Readonly<{
  neutralTopic: string;
  idempotencyKey: string;
}>;

export type UpdatePrivateCaseInput = Readonly<{
  expectedVersion: number;
  privateTitle?: string | undefined;
  neutralTopic?: string | undefined;
  incidentPrompt?: string | undefined;
  desiredOutcome?: string | undefined;
  readiness?: PrivateCaseReadiness | undefined;
}>;

export type DiscardPrivateCaseInput = Readonly<{
  expectedVersion: number;
  confirmed: boolean;
  idempotencyKey: string;
}>;

const createCommandType = "private_case.create";
const createRoomDraftCommandType = "relationship_room.create_draft";
const discardCommandType = "private_case.discard";

function fingerprint(value: Readonly<Record<string, unknown>>) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function validateIdempotencyKey(value: string) {
  if (!/^[A-Za-z0-9_-]{8,128}$/.test(value)) {
    throw new ApplicationError("invalid_request");
  }
}

function normalizeText(value: string, maximum: number) {
  const normalized = value.trim();

  if (normalized.length < 1 || normalized.length > maximum) {
    throw new ApplicationError("invalid_request");
  }

  return normalized;
}

function normalizeCreateInput(input: CreatePrivateCaseInput) {
  if (!isNeutralTopic(input.neutralTopic)) {
    throw new ApplicationError("invalid_request");
  }
  return {
    privateTitle: normalizeText(input.privateTitle, 120),
    neutralTopic: normalizeText(input.neutralTopic, 120),
    incidentPrompt: normalizeText(input.incidentPrompt, 4_000),
    desiredOutcome: normalizeText(input.desiredOutcome, 1_000),
    readiness: input.readiness,
  };
}

function assertReadiness(value: string): asserts value is PrivateCaseReadiness {
  if (value !== "drafting" && value !== "ready_for_structure") {
    throw new ApplicationError("invalid_request");
  }
}

type OwnedPreparationRow = Readonly<{
  id: string;
  relationshipId: string;
  createdByUserId: string;
  ownerUserId: string;
  neutralTopic: string;
  status: string;
  privateTitle: string | null;
  incidentPromptPrivate: string | null;
  desiredOutcomePrivate: string | null;
  readiness: string;
  startedAt: Date | null;
  updatedAt: Date;
  version: number;
}>;

function toReadModel(row: OwnedPreparationRow): PrivateCaseReadModel {
  assertReadiness(row.readiness);
  if (
    row.status !== "private_draft" &&
    row.status !== "awaiting_partner" &&
    row.status !== "partner_preparing" &&
    row.status !== "room_ready" &&
    row.status !== "room_active" &&
    row.status !== "withdrawn"
  ) {
    throw new ApplicationError("invalid_transition");
  }
  return {
    id: row.id,
    relationshipId: row.relationshipId,
    caseRole: row.createdByUserId === row.ownerUserId ? "creator" : "partner",
    version: row.version,
    status: row.status === "withdrawn" ? "discarded" : row.status,
    privateTitle: row.privateTitle ?? "",
    neutralTopic: row.neutralTopic,
    incidentPrompt: row.incidentPromptPrivate ?? "",
    desiredOutcome: row.desiredOutcomePrivate ?? "",
    readiness: row.readiness,
    updatedAt: row.updatedAt.toISOString(),
    availableActions:
      row.status === "private_draft" && row.createdByUserId === row.ownerUserId
        ? (["edit", "discard", "continue_privately"] as const)
        : row.status !== "withdrawn"
          ? (["edit", "continue_privately"] as const)
          : [],
  };
}

async function readCaseUsing(
  runtime: Runtime,
  database: CaseDatabase,
  ownerUserId: string,
  caseId: string,
) {
  const [row] = await database
    .select({
      id: repairCases.id,
      relationshipId: repairCases.relationshipId,
      createdByUserId: repairCases.createdByUserId,
      ownerUserId: casePrivatePreparations.ownerUserId,
      neutralTopic: repairCases.neutralTopic,
      status: repairCases.status,
      privateTitle: casePrivatePreparations.privateTitle,
      incidentPromptPrivate: casePrivatePreparations.incidentPromptPrivate,
      desiredOutcomePrivate: casePrivatePreparations.desiredOutcomePrivate,
      readiness: casePrivatePreparations.readiness,
      startedAt: casePrivatePreparations.startedAt,
      updatedAt: casePrivatePreparations.updatedAt,
      version: casePrivatePreparations.version,
    })
    .from(repairCases)
    .innerJoin(
      caseParticipants,
      and(
        eq(caseParticipants.caseId, repairCases.id),
        eq(caseParticipants.userId, ownerUserId),
        eq(caseParticipants.fixtureNamespace, runtime.fixtureNamespace),
      ),
    )
    .innerJoin(
      casePrivatePreparations,
      and(
        eq(casePrivatePreparations.caseId, repairCases.id),
        eq(casePrivatePreparations.ownerUserId, ownerUserId),
        eq(casePrivatePreparations.fixtureNamespace, runtime.fixtureNamespace),
      ),
    )
    .where(
      and(
        eq(repairCases.id, caseId),
        eq(repairCases.fixtureNamespace, runtime.fixtureNamespace),
      ),
    )
    .limit(1);

  if (!row) {
    throw new ApplicationError("not_found");
  }

  return toReadModel(row);
}

async function replayReceipt(
  runtime: Runtime,
  database: CaseDatabase,
  actorUserId: string,
  commandType: string,
  idempotencyKey: string,
  requestFingerprint: string,
): Promise<CommandResult | null> {
  const [receipt] = await database
    .select()
    .from(operationReceipts)
    .where(
      and(
        eq(operationReceipts.fixtureNamespace, runtime.fixtureNamespace),
        eq(operationReceipts.actorUserId, actorUserId),
        eq(operationReceipts.commandType, commandType),
        eq(operationReceipts.idempotencyKey, idempotencyKey),
      ),
    )
    .limit(1);

  if (!receipt) {
    return null;
  }

  if (receipt.requestFingerprint !== requestFingerprint) {
    throw new ApplicationError("duplicate_mismatch");
  }

  return {
    case: await readCaseUsing(runtime, database, actorUserId, receipt.targetId),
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

export function createPrivateCaseService(
  options: Readonly<{
    database: EmorapyDatabase;
    fixtureNamespace: string;
    now?: () => Date;
    createId?: () => string;
  }>,
) {
  const runtime: Runtime = {
    database: options.database,
    fixtureNamespace: options.fixtureNamespace,
    now: options.now ?? (() => new Date()),
    createId: options.createId ?? randomUUID,
  };

  async function getCase(ownerUserId: string, caseId: string) {
    return readCaseUsing(runtime, options.database, ownerUserId, caseId);
  }

  async function listActiveCaseSummaries(
    ownerUserId: string,
  ): Promise<readonly PrivateCaseSummary[]> {
    const rows = await options.database
      .select({
        id: repairCases.id,
        roomId: relationshipRooms.id,
        version: casePrivatePreparations.version,
        archiveVersion: relationshipRoomPreferences.version,
        archivedAt: relationshipRoomPreferences.archivedAt,
        status: repairCases.status,
        relationshipId: repairCases.relationshipId,
        relationshipStatus: relationships.status,
        relationshipAccessEndedAt: relationshipParticipants.accessEndedAt,
        participantStatus: caseParticipants.status,
        neutralTopic: repairCases.neutralTopic,
        messageSequence: relationshipRooms.messageSequence,
        eventSequence: relationshipRooms.eventSequence,
        updatedAt: repairCases.updatedAt,
      })
      .from(repairCases)
      .innerJoin(
        caseParticipants,
        and(
          eq(caseParticipants.caseId, repairCases.id),
          eq(caseParticipants.userId, ownerUserId),
          eq(caseParticipants.fixtureNamespace, options.fixtureNamespace),
        ),
      )
      .innerJoin(
        casePrivatePreparations,
        and(
          eq(casePrivatePreparations.caseId, repairCases.id),
          eq(casePrivatePreparations.ownerUserId, ownerUserId),
          eq(
            casePrivatePreparations.fixtureNamespace,
            options.fixtureNamespace,
          ),
        ),
      )
      .innerJoin(
        relationships,
        and(
          eq(relationships.id, repairCases.relationshipId),
          eq(relationships.fixtureNamespace, options.fixtureNamespace),
        ),
      )
      .innerJoin(
        relationshipParticipants,
        and(
          eq(
            relationshipParticipants.relationshipId,
            repairCases.relationshipId,
          ),
          eq(relationshipParticipants.userId, ownerUserId),
          eq(
            relationshipParticipants.fixtureNamespace,
            options.fixtureNamespace,
          ),
        ),
      )
      .leftJoin(
        relationshipRooms,
        and(
          eq(relationshipRooms.caseId, repairCases.id),
          eq(relationshipRooms.fixtureNamespace, options.fixtureNamespace),
        ),
      )
      .leftJoin(
        relationshipRoomPreferences,
        and(
          eq(relationshipRoomPreferences.roomId, relationshipRooms.id),
          eq(relationshipRoomPreferences.userId, ownerUserId),
          eq(
            relationshipRoomPreferences.fixtureNamespace,
            options.fixtureNamespace,
          ),
        ),
      )
      .where(eq(repairCases.fixtureNamespace, options.fixtureNamespace))
      .orderBy(desc(repairCases.updatedAt), desc(repairCases.id));

    const summaries: PrivateCaseSummary[] = [];
    const privateStages = new Set([
      "private_draft",
      "awaiting_partner",
      "partner_preparing",
      "room_ready",
    ]);

    for (const row of rows) {
      if (!row.roomId) {
        if (
          row.relationshipStatus === "unlinked" ||
          row.relationshipAccessEndedAt !== null ||
          !privateStages.has(row.status)
        ) {
          continue;
        }
      } else {
        const capabilities = resolveRoomCapabilities({
          roomId: row.roomId,
          caseId: row.id,
          relationshipId: row.relationshipId,
          relationshipStatus: row.relationshipStatus,
          actorAccessEnded: row.relationshipAccessEndedAt !== null,
          caseStatus: row.status,
          actorParticipantStatus: row.participantStatus,
          effectiveCharterMode: null,
          pendingCharter: false,
          sharedActivityOccurred:
            (row.messageSequence ?? 0) > 0 || (row.eventSequence ?? 0) > 0,
        });
        if (
          !capabilities.discover.allowed ||
          (!privateStages.has(row.status) &&
            capabilities.history.visibility === "none")
        ) {
          continue;
        }
      }

      summaries.push({
        id: row.id,
        roomId: row.roomId,
        version: row.version,
        archiveVersion: row.archiveVersion ?? 0,
        archivedAt: row.archivedAt?.toISOString() ?? null,
        neutralTopic: row.neutralTopic,
        ...summaryPresentation(row.status, row.relationshipStatus),
        updatedAt: row.updatedAt.toISOString(),
      });
    }

    const sharedCaseIds = summaries
      .filter(
        (summary) =>
          summary.roomId !== null && summary.nextAction === "Open Room",
      )
      .map((summary) => summary.id);
    if (sharedCaseIds.length > 0) {
      const roster = await options.database
        .select({
          caseId: caseParticipants.caseId,
          displayName: users.displayName,
        })
        .from(caseParticipants)
        .innerJoin(
          users,
          and(
            eq(users.id, caseParticipants.userId),
            eq(users.fixtureNamespace, options.fixtureNamespace),
          ),
        )
        .where(
          and(
            inArray(caseParticipants.caseId, sharedCaseIds),
            eq(caseParticipants.fixtureNamespace, options.fixtureNamespace),
          ),
        )
        .orderBy(asc(users.id));
      return summaries.map((summary) => ({
        ...summary,
        ...(sharedCaseIds.includes(summary.id)
          ? {
              participantNames: roster
                .filter((row) => row.caseId === summary.id)
                .map((row) => row.displayName),
            }
          : {}),
      }));
    }
    return summaries;
  }

  async function createCase(
    actorUserId: string,
    input: CreatePrivateCaseInput,
  ): Promise<CommandResult> {
    validateIdempotencyKey(input.idempotencyKey);
    const normalized = normalizeCreateInput(input);
    assertReadiness(normalized.readiness);
    const requestFingerprint = fingerprint(normalized);
    const initialReplay = await replayReceipt(
      runtime,
      options.database,
      actorUserId,
      createCommandType,
      input.idempotencyKey,
      requestFingerprint,
    );

    if (initialReplay) {
      return initialReplay;
    }

    try {
      return await options.database.transaction(async (transaction) => {
        const replay = await replayReceipt(
          runtime,
          transaction,
          actorUserId,
          createCommandType,
          input.idempotencyKey,
          requestFingerprint,
        );

        if (replay) {
          return replay;
        }

        const relationshipId = await lockLinkedRelationshipForCaseCreationUsing(
          transaction,
          options.fixtureNamespace,
          actorUserId,
        );

        const currentTime = runtime.now();
        const caseId = runtime.createId();
        const operationId = runtime.createId();

        await transaction.insert(repairCases).values({
          id: caseId,
          relationshipId,
          createdByUserId: actorUserId,
          neutralTopic: normalized.neutralTopic,
          privateTitle: normalized.privateTitle,
          incidentPromptPrivate: normalized.incidentPrompt,
          desiredOutcomePrivate: normalized.desiredOutcome,
          readiness: normalized.readiness,
          status: "private_draft",
          createdAt: currentTime,
          updatedAt: currentTime,
          version: 1,
          fixtureNamespace: options.fixtureNamespace,
        });
        await transaction.insert(caseParticipants).values({
          caseId,
          userId: actorUserId,
          status: "preparing",
          joinedAt: currentTime,
          version: 1,
          nextActionCode: "continue_private_preparation",
          fixtureNamespace: options.fixtureNamespace,
        });
        await transaction.insert(casePrivatePreparations).values({
          caseId,
          ownerUserId: actorUserId,
          privateTitle: normalized.privateTitle,
          incidentPromptPrivate: normalized.incidentPrompt,
          desiredOutcomePrivate: normalized.desiredOutcome,
          readiness: normalized.readiness,
          startedAt: currentTime,
          createdAt: currentTime,
          updatedAt: currentTime,
          version: 1,
          fixtureNamespace: options.fixtureNamespace,
        });
        await transaction.insert(operationReceipts).values({
          id: operationId,
          actorUserId,
          commandType: createCommandType,
          idempotencyKey: input.idempotencyKey,
          requestFingerprint,
          targetId: caseId,
          resultingVersion: 1,
          committedAt: currentTime,
          fixtureNamespace: options.fixtureNamespace,
        });

        return {
          case: await readCaseUsing(runtime, transaction, actorUserId, caseId),
          receipt: {
            operationId,
            commandType: createCommandType,
            targetId: caseId,
            resultingVersion: 1,
            idempotencyStatus: "created",
            committedAt: currentTime.toISOString(),
          },
        };
      });
    } catch (error) {
      if (!isPostgresUniqueViolation(error)) {
        throw error;
      }

      const replay = await replayReceipt(
        runtime,
        options.database,
        actorUserId,
        createCommandType,
        input.idempotencyKey,
        requestFingerprint,
      );

      if (replay) {
        return replay;
      }

      throw new ApplicationError("conflict", { cause: error });
    }
  }

  async function createRoomDraft(
    actorUserId: string,
    input: CreateRoomDraftInput,
  ): Promise<CommandResult> {
    validateIdempotencyKey(input.idempotencyKey);
    if (!isNeutralTopic(input.neutralTopic)) {
      throw new ApplicationError("invalid_request");
    }
    const neutralTopic = normalizeText(input.neutralTopic, 120);
    const requestFingerprint = fingerprint({ neutralTopic });
    const initialReplay = await replayReceipt(
      runtime,
      options.database,
      actorUserId,
      createRoomDraftCommandType,
      input.idempotencyKey,
      requestFingerprint,
    );
    if (initialReplay) return initialReplay;

    try {
      return await options.database.transaction(async (transaction) => {
        const concurrentReplay = await replayReceipt(
          runtime,
          transaction,
          actorUserId,
          createRoomDraftCommandType,
          input.idempotencyKey,
          requestFingerprint,
        );
        if (concurrentReplay) return concurrentReplay;

        const relationshipId = await lockLinkedRelationshipForCaseCreationUsing(
          transaction,
          options.fixtureNamespace,
          actorUserId,
        );
        const currentTime = runtime.now();
        const caseId = runtime.createId();
        const operationId = runtime.createId();

        await transaction.insert(repairCases).values({
          id: caseId,
          relationshipId,
          createdByUserId: actorUserId,
          neutralTopic,
          privateTitle: null,
          incidentPromptPrivate: null,
          desiredOutcomePrivate: null,
          readiness: "drafting",
          status: "private_draft",
          createdAt: currentTime,
          updatedAt: currentTime,
          version: 1,
          fixtureNamespace: options.fixtureNamespace,
        });
        await transaction.insert(caseParticipants).values({
          caseId,
          userId: actorUserId,
          status: "joined",
          joinedAt: currentTime,
          version: 1,
          nextActionCode: "review_room_invitation",
          fixtureNamespace: options.fixtureNamespace,
        });
        await transaction.insert(casePrivatePreparations).values({
          caseId,
          ownerUserId: actorUserId,
          privateTitle: null,
          incidentPromptPrivate: null,
          desiredOutcomePrivate: null,
          readiness: "drafting",
          startedAt: null,
          createdAt: currentTime,
          updatedAt: currentTime,
          version: 1,
          fixtureNamespace: options.fixtureNamespace,
        });
        await transaction.insert(operationReceipts).values({
          id: operationId,
          actorUserId,
          commandType: createRoomDraftCommandType,
          idempotencyKey: input.idempotencyKey,
          requestFingerprint,
          targetId: caseId,
          resultingVersion: 1,
          committedAt: currentTime,
          fixtureNamespace: options.fixtureNamespace,
        });

        return {
          case: await readCaseUsing(runtime, transaction, actorUserId, caseId),
          receipt: {
            operationId,
            commandType: createRoomDraftCommandType,
            targetId: caseId,
            resultingVersion: 1,
            idempotencyStatus: "created" as const,
            committedAt: currentTime.toISOString(),
          },
        };
      });
    } catch (error) {
      if (!isPostgresUniqueViolation(error)) throw error;
      const replay = await replayReceipt(
        runtime,
        options.database,
        actorUserId,
        createRoomDraftCommandType,
        input.idempotencyKey,
        requestFingerprint,
      );
      if (replay) return replay;
      throw new ApplicationError("conflict", { cause: error });
    }
  }

  async function updatePreparation(
    actorUserId: string,
    caseId: string,
    input: UpdatePrivateCaseInput,
  ): Promise<CommandResult> {
    if (!Number.isInteger(input.expectedVersion) || input.expectedVersion < 1) {
      throw new ApplicationError("invalid_request");
    }

    const preparationChanges = {
      ...(input.privateTitle === undefined
        ? {}
        : { privateTitle: normalizeText(input.privateTitle, 120) }),
      ...(input.incidentPrompt === undefined
        ? {}
        : {
            incidentPromptPrivate: normalizeText(input.incidentPrompt, 4_000),
          }),
      ...(input.desiredOutcome === undefined
        ? {}
        : {
            desiredOutcomePrivate: normalizeText(input.desiredOutcome, 1_000),
          }),
      ...(input.readiness === undefined ? {} : { readiness: input.readiness }),
    };
    const neutralTopic =
      input.neutralTopic === undefined
        ? undefined
        : normalizeText(input.neutralTopic, 120);

    if (neutralTopic !== undefined && !isNeutralTopic(neutralTopic)) {
      throw new ApplicationError("invalid_request");
    }

    if (Object.keys(preparationChanges).length === 0 && !neutralTopic) {
      throw new ApplicationError("invalid_request");
    }
    if (input.readiness !== undefined) {
      assertReadiness(input.readiness);
    }

    return options.database.transaction(async (transaction) => {
      await lockRelationshipAuthorityForCaseUsing(
        transaction,
        options.fixtureNamespace,
        caseId,
      );
      await transaction.execute(sql`
        select case_id
        from case_private_preparations
        where case_id = ${caseId}
          and owner_user_id = ${actorUserId}
          and fixture_namespace = ${options.fixtureNamespace}
        for update
      `);
      const current = await readCaseUsing(
        runtime,
        transaction,
        actorUserId,
        caseId,
      );

      if (
        current.status !== "private_draft" &&
        current.status !== "awaiting_partner" &&
        current.status !== "partner_preparing" &&
        current.status !== "room_ready" &&
        current.status !== "room_active"
      ) {
        throw new ApplicationError("invalid_transition");
      }
      if (current.version !== input.expectedVersion) {
        throw new ApplicationError("stale_version", {
          currentVersion: current.version,
          currentState: current.status,
        });
      }

      const currentTime = runtime.now();
      const nextVersion = current.version + 1;
      const operationId = runtime.createId();

      if (
        current.privateTitle === "" &&
        (input.privateTitle === undefined ||
          input.incidentPrompt === undefined ||
          input.desiredOutcome === undefined)
      ) {
        throw new ApplicationError("invalid_request");
      }
      if (neutralTopic !== undefined && neutralTopic !== current.neutralTopic) {
        const [sharedCase] = await transaction
          .select({
            createdByUserId: repairCases.createdByUserId,
            status: repairCases.status,
          })
          .from(repairCases)
          .where(
            and(
              eq(repairCases.id, caseId),
              eq(repairCases.fixtureNamespace, options.fixtureNamespace),
            ),
          )
          .limit(1);
        if (
          sharedCase?.createdByUserId !== actorUserId ||
          sharedCase.status !== "private_draft"
        ) {
          throw new ApplicationError("forbidden");
        }
        await transaction
          .update(repairCases)
          .set({
            neutralTopic,
            updatedAt: currentTime,
            version: sql`${repairCases.version} + 1`,
          })
          .where(
            and(
              eq(repairCases.id, caseId),
              eq(repairCases.fixtureNamespace, options.fixtureNamespace),
            ),
          );
      }
      await transaction
        .update(casePrivatePreparations)
        .set({
          ...preparationChanges,
          startedAt: current.privateTitle === "" ? currentTime : undefined,
          updatedAt: currentTime,
          version: nextVersion,
        })
        .where(
          and(
            eq(casePrivatePreparations.caseId, caseId),
            eq(casePrivatePreparations.ownerUserId, actorUserId),
            eq(
              casePrivatePreparations.fixtureNamespace,
              options.fixtureNamespace,
            ),
          ),
        );
      await invalidateParticipantReadinessUsing(
        transaction,
        options.fixtureNamespace,
        actorUserId,
        caseId,
        currentTime,
      );
      if (current.privateTitle === "" && current.status !== "room_active") {
        await transaction
          .update(caseParticipants)
          .set({
            status: "preparing",
            nextActionCode: "continue_private_preparation",
            version: sql`${caseParticipants.version} + 1`,
          })
          .where(
            and(
              eq(caseParticipants.caseId, caseId),
              eq(caseParticipants.userId, actorUserId),
              eq(caseParticipants.status, "joined"),
              eq(caseParticipants.fixtureNamespace, options.fixtureNamespace),
            ),
          );
      }

      return {
        case: await readCaseUsing(runtime, transaction, actorUserId, caseId),
        receipt: {
          operationId,
          commandType: "private_case.preparation.update",
          targetId: caseId,
          resultingVersion: nextVersion,
          idempotencyStatus: "not_applicable",
          committedAt: currentTime.toISOString(),
        },
      };
    });
  }

  async function discardCase(
    actorUserId: string,
    caseId: string,
    input: DiscardPrivateCaseInput,
  ): Promise<CommandResult> {
    if (!input.confirmed) {
      throw new ApplicationError("invalid_request");
    }
    validateIdempotencyKey(input.idempotencyKey);
    const requestFingerprint = fingerprint({
      caseId,
      expectedVersion: input.expectedVersion,
      confirmed: true,
    });
    const initialReplay = await replayReceipt(
      runtime,
      options.database,
      actorUserId,
      discardCommandType,
      input.idempotencyKey,
      requestFingerprint,
    );

    if (initialReplay) {
      return initialReplay;
    }

    return options.database.transaction(async (transaction) => {
      await lockRelationshipAuthorityForCaseUsing(
        transaction,
        options.fixtureNamespace,
        caseId,
      );
      await transaction.execute(sql`
        select id
        from repair_cases
        where id = ${caseId}
          and created_by_user_id = ${actorUserId}
          and fixture_namespace = ${options.fixtureNamespace}
        for update
      `);
      const replay = await replayReceipt(
        runtime,
        transaction,
        actorUserId,
        discardCommandType,
        input.idempotencyKey,
        requestFingerprint,
      );

      if (replay) {
        return replay;
      }

      const current = await readCaseUsing(
        runtime,
        transaction,
        actorUserId,
        caseId,
      );

      if (current.status !== "private_draft") {
        throw new ApplicationError("invalid_transition");
      }
      if (current.version !== input.expectedVersion) {
        throw new ApplicationError("stale_version", {
          currentVersion: current.version,
          currentState: current.status,
        });
      }

      const currentTime = runtime.now();
      const nextVersion = current.version + 1;
      const operationId = runtime.createId();
      await transaction
        .update(repairCases)
        .set({
          status: "withdrawn",
          publicStatusReason: "owner_discarded_unshared_draft",
          updatedAt: currentTime,
          closedAt: currentTime,
          version: sql`${repairCases.version} + 1`,
        })
        .where(
          and(
            eq(repairCases.id, caseId),
            eq(repairCases.createdByUserId, actorUserId),
            eq(repairCases.fixtureNamespace, options.fixtureNamespace),
          ),
        );
      await transaction
        .update(casePrivatePreparations)
        .set({ updatedAt: currentTime, version: nextVersion })
        .where(
          and(
            eq(casePrivatePreparations.caseId, caseId),
            eq(casePrivatePreparations.ownerUserId, actorUserId),
            eq(
              casePrivatePreparations.fixtureNamespace,
              options.fixtureNamespace,
            ),
          ),
        );
      await transaction
        .update(caseParticipants)
        .set({
          status: "withdrawn",
          completedAt: currentTime,
          version: sql`${caseParticipants.version} + 1`,
          nextActionCode: "none",
        })
        .where(
          and(
            eq(caseParticipants.caseId, caseId),
            eq(caseParticipants.userId, actorUserId),
            eq(caseParticipants.fixtureNamespace, options.fixtureNamespace),
          ),
        );
      await transaction.insert(operationReceipts).values({
        id: operationId,
        actorUserId,
        commandType: discardCommandType,
        idempotencyKey: input.idempotencyKey,
        requestFingerprint,
        targetId: caseId,
        resultingVersion: nextVersion,
        committedAt: currentTime,
        fixtureNamespace: options.fixtureNamespace,
      });

      return {
        case: await readCaseUsing(runtime, transaction, actorUserId, caseId),
        receipt: {
          operationId,
          commandType: discardCommandType,
          targetId: caseId,
          resultingVersion: nextVersion,
          idempotencyStatus: "created",
          committedAt: currentTime.toISOString(),
        },
      };
    });
  }

  return {
    createRoomDraft,
    createCase,
    discardCase,
    getCase,
    listActiveCaseSummaries,
    updatePreparation,
  };
}
