import { createHash, randomUUID } from "node:crypto";

import { and, asc, desc, eq, max, or, sql } from "drizzle-orm";

import type { ModelAdapter } from "@/server/ai/adapter/model-adapter";
import { isRetryableModelTaskFailure } from "@/server/ai/contracts/model-task-failure";
import { privateReflectionOutputSchema } from "@/server/ai/contracts/output/private-task-outputs";
import {
  createFakeModelAdapter,
  type FakeModelFixtureId,
} from "@/server/ai/fake/fake-model-adapter";
import { executeModelTask } from "@/server/ai/pipeline/execute-model-task";
import {
  disabledModelInputVNextExecutionAdmission,
  type ModelInputVNextExecutionAdmission,
} from "@/server/ai/pipeline/model-input-vnext-execution-admission";
import type { EmorapyDatabase } from "@/server/data/database";
import { lockRelationshipAuthorityForCaseUsing } from "@/server/domain/relationship/relationship-authority-lock";
import {
  casePrivatePreparations,
  operationReceipts,
  relationshipParticipants,
  relationships,
  repairCases,
  structuredReflectionItems,
  structuredReflectionItemVersions,
  structuredReflectionRuns,
} from "@/server/data/schema";
import type { DecideStructuredReflectionItemInput } from "@/server/domain/case/structured-reflection-request-schemas";
import { invalidateParticipantReadinessUsing } from "@/server/domain/case/case-readiness-service";
import { isPostgresUniqueViolation } from "@/server/domain/relationship/relationship-contracts";
import { ApplicationError } from "@/shared/contracts/application-error";
import type {
  StructuredReflectionItemType,
  StructuredReflectionReadModel,
} from "@/shared/contracts/structured-reflection";

type ReflectionTransaction = Parameters<
  Parameters<EmorapyDatabase["transaction"]>[0]
>[0];
type ReflectionDatabase = EmorapyDatabase | ReflectionTransaction;

type Options = Readonly<{
  database: EmorapyDatabase;
  fixtureNamespace: string;
  now?: () => Date;
  createId?: () => string;
  forbiddenOutputCanaries?: readonly string[];
  modelAdapterFactory?: (fixture: FakeModelFixtureId) => ModelAdapter;
  modelInputVNextExecutionAdmission?: ModelInputVNextExecutionAdmission;
}>;

type AddOwnerItemInput = Readonly<{
  expectedCaseVersion: number;
  itemType: StructuredReflectionItemType;
  content: string;
  uncertaintyLabel: "direct" | "tentative" | "unknown";
  idempotencyKey: string;
}>;

type RunInput = Readonly<{
  expectedCaseVersion: number;
  idempotencyKey: string;
  fixture?: FakeModelFixtureId;
}>;

type DecisionInput = DecideStructuredReflectionItemInput &
  Readonly<{ idempotencyKey: string }>;

type CommandReceipt = Readonly<{
  operationId: string;
  commandType: string;
  targetId: string;
  resultingVersion: number;
  idempotencyStatus: "created" | "replayed";
  committedAt: string;
}>;

type CommandResult = Readonly<{
  review: StructuredReflectionReadModel;
  receipt: CommandReceipt;
}>;

const addCommandType = "structured_reflection.add_owner_item";
const decideCommandType = "structured_reflection.decide_item";

function validateIdempotencyKey(value: string) {
  if (!/^[A-Za-z0-9_-]{8,128}$/.test(value)) {
    throw new ApplicationError("invalid_request");
  }
}

function fingerprint(value: Readonly<Record<string, unknown>>) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function manifestHash(caseId: string, caseVersion: number) {
  return createHash("sha256")
    .update(`private_case_incident:${caseId}:${caseVersion}`, "utf8")
    .digest("hex");
}

function retryableFailure(failureKind: string | null) {
  return isRetryableModelTaskFailure(failureKind);
}

function normalizeContent(value: string) {
  const normalized = value.trim();

  if (normalized.length < 1 || normalized.length > 1_000) {
    throw new ApplicationError("invalid_request");
  }

  return normalized;
}

export function createStructuredReflectionService(options: Options) {
  const now = options.now ?? (() => new Date());
  const createId = options.createId ?? randomUUID;
  const modelAdapterFactory =
    options.modelAdapterFactory ??
    ((fixture: FakeModelFixtureId) => createFakeModelAdapter({ fixture }));
  const modelInputVNextExecutionAdmission =
    options.modelInputVNextExecutionAdmission ??
    disabledModelInputVNextExecutionAdmission;

  async function readOwnedCase(
    database: ReflectionDatabase,
    ownerUserId: string,
    caseId: string,
  ) {
    const [privateCase] = await database
      .select({
        id: repairCases.id,
        version: casePrivatePreparations.version,
        status: repairCases.status,
        relationshipStatus: relationships.status,
        relationshipAccessEndedAt: relationshipParticipants.accessEndedAt,
        incidentPrompt: casePrivatePreparations.incidentPromptPrivate,
        startedAt: casePrivatePreparations.startedAt,
      })
      .from(casePrivatePreparations)
      .innerJoin(
        repairCases,
        eq(repairCases.id, casePrivatePreparations.caseId),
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
      .where(
        and(
          eq(casePrivatePreparations.caseId, caseId),
          eq(casePrivatePreparations.ownerUserId, ownerUserId),
          eq(
            casePrivatePreparations.fixtureNamespace,
            options.fixtureNamespace,
          ),
          eq(repairCases.fixtureNamespace, options.fixtureNamespace),
        ),
      )
      .limit(1);

    if (
      !privateCase ||
      (privateCase.status !== "private_draft" &&
        privateCase.status !== "awaiting_partner" &&
        privateCase.status !== "partner_preparing" &&
        privateCase.status !== "room_ready" &&
        privateCase.status !== "room_active")
    ) {
      throw new ApplicationError("not_found");
    }

    return { ...privateCase, incidentPrompt: privateCase.incidentPrompt ?? "" };
  }

  function hasPrivateModelAuthority(
    privateCase: Awaited<ReturnType<typeof readOwnedCase>>,
  ) {
    return (
      privateCase.status !== "room_ready" &&
      privateCase.status !== "room_active" &&
      privateCase.relationshipStatus === "linked" &&
      privateCase.relationshipAccessEndedAt === null
    );
  }

  function assertPreparationStarted(
    privateCase: Awaited<ReturnType<typeof readOwnedCase>>,
  ) {
    if (!privateCase.startedAt) {
      throw new ApplicationError("invalid_transition", {
        currentVersion: privateCase.version,
        currentState: privateCase.status,
        availableActions: ["edit"],
      });
    }
  }

  async function readReviewUsing(
    database: ReflectionDatabase,
    ownerUserId: string,
    caseId: string,
  ): Promise<StructuredReflectionReadModel> {
    const privateCase = await readOwnedCase(database, ownerUserId, caseId);
    const rows = await database
      .select({
        id: structuredReflectionItems.id,
        version: structuredReflectionItems.currentVersion,
        displayOrder: structuredReflectionItems.displayOrder,
        itemType: structuredReflectionItemVersions.itemType,
        content: structuredReflectionItemVersions.content,
        sourceType: structuredReflectionItemVersions.sourceType,
        confirmationStatus: structuredReflectionItemVersions.confirmationStatus,
        uncertaintyLabel: structuredReflectionItemVersions.uncertaintyLabel,
        sourceCaseVersion: structuredReflectionItemVersions.sourceEntityVersion,
      })
      .from(structuredReflectionItems)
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
          eq(structuredReflectionItems.caseId, caseId),
          eq(structuredReflectionItems.ownerUserId, ownerUserId),
          eq(
            structuredReflectionItems.fixtureNamespace,
            options.fixtureNamespace,
          ),
        ),
      )
      .orderBy(
        asc(structuredReflectionItems.displayOrder),
        asc(structuredReflectionItems.id),
      );

    const [latestRun] = await database
      .select({
        id: structuredReflectionRuns.id,
        sourceCaseVersion: structuredReflectionRuns.sourceCaseVersion,
        status: structuredReflectionRuns.status,
        failureKind: structuredReflectionRuns.failureKind,
      })
      .from(structuredReflectionRuns)
      .where(
        and(
          eq(structuredReflectionRuns.caseId, caseId),
          eq(structuredReflectionRuns.ownerUserId, ownerUserId),
          eq(
            structuredReflectionRuns.fixtureNamespace,
            options.fixtureNamespace,
          ),
        ),
      )
      .orderBy(
        desc(structuredReflectionRuns.createdAt),
        desc(structuredReflectionRuns.id),
      )
      .limit(1);

    const items = rows.map((row) => {
      const sourceCurrent = row.sourceCaseVersion === privateCase.version;

      return {
        ...row,
        sourceCurrent,
        eligibleForCapsule:
          sourceCurrent && row.confirmationStatus === "confirmed",
      };
    });

    return {
      caseId,
      caseVersion: privateCase.version,
      sourceText: privateCase.incidentPrompt,
      items,
      latestRun: latestRun
        ? {
            ...latestRun,
            retryable: retryableFailure(latestRun.failureKind),
          }
        : null,
      eligibleItemIds: items
        .filter((item) => item.eligibleForCapsule)
        .map((item) => item.id),
      availableActions: [
        ...(!hasPrivateModelAuthority(privateCase)
          ? []
          : (["generate_proposals"] as const)),
        "add_owner_item",
        "review_proposals",
        "continue_without_ai",
      ],
    };
  }

  async function replayCommand(
    database: ReflectionDatabase,
    actorUserId: string,
    caseId: string,
    commandType: string,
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
    if (receipt.requestFingerprint !== requestFingerprint) {
      throw new ApplicationError("duplicate_mismatch");
    }

    return {
      review: await readReviewUsing(database, actorUserId, caseId),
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

  async function getReview(ownerUserId: string, caseId: string) {
    return readReviewUsing(options.database, ownerUserId, caseId);
  }

  async function runReflection(
    ownerUserId: string,
    caseId: string,
    input: RunInput,
  ): Promise<CommandResult> {
    validateIdempotencyKey(input.idempotencyKey);
    const source = await readOwnedCase(options.database, ownerUserId, caseId);
    assertPreparationStarted(source);

    if (source.version !== input.expectedCaseVersion) {
      throw new ApplicationError("stale_version", {
        currentVersion: source.version,
        currentState: source.status,
      });
    }
    if (source.incidentPrompt === "") {
      throw new ApplicationError("invalid_transition", {
        currentVersion: source.version,
        currentState: source.status,
        availableActions: ["edit"],
      });
    }

    const priorRuns = await options.database
      .select({
        id: structuredReflectionRuns.id,
        sourceCaseVersion: structuredReflectionRuns.sourceCaseVersion,
        idempotencyKey: structuredReflectionRuns.idempotencyKey,
        status: structuredReflectionRuns.status,
        completedAt: structuredReflectionRuns.completedAt,
      })
      .from(structuredReflectionRuns)
      .where(
        and(
          eq(structuredReflectionRuns.caseId, caseId),
          eq(structuredReflectionRuns.ownerUserId, ownerUserId),
          eq(
            structuredReflectionRuns.fixtureNamespace,
            options.fixtureNamespace,
          ),
          or(
            eq(structuredReflectionRuns.idempotencyKey, input.idempotencyKey),
            and(
              eq(structuredReflectionRuns.sourceCaseVersion, source.version),
              eq(structuredReflectionRuns.status, "validated"),
            ),
          ),
        ),
      );

    const keyReplay = priorRuns.find(
      (run) => run.idempotencyKey === input.idempotencyKey,
    );
    if (keyReplay && keyReplay.sourceCaseVersion !== source.version) {
      throw new ApplicationError("duplicate_mismatch");
    }
    const replay =
      keyReplay ?? priorRuns.find((run) => run.status === "validated");
    if (replay) {
      return {
        review: await getReview(ownerUserId, caseId),
        receipt: {
          operationId: replay.id,
          commandType: "structured_reflection.generate",
          targetId: caseId,
          resultingVersion: replay.sourceCaseVersion,
          idempotencyStatus: "replayed",
          committedAt: replay.completedAt.toISOString(),
        },
      };
    }

    const operationId = createId();
    const sourceId = `private_case_incident:${caseId}`;
    const request = {
      taskId: "AI-PRI-REFLECT-001" as const,
      taskVersion: "1.0.0" as const,
      promptVersion: "p1" as const,
      schemaVersion: "1" as const,
      operationId,
      principalScope: `owner:${ownerUserId}`,
      purpose: "private_reflection",
      locale: "en" as const,
      sourceManifest: [
        {
          sourceId,
          sourceVersion: source.version,
          authority: "owner_private" as const,
        },
      ],
      content: [{ sourceId, text: source.incidentPrompt }],
      currentState: {
        authorityVersion: source.version,
        contextStatus: "active" as const,
        charterMode: "structured" as const,
      },
      constraints: {
        allowedProposedActions: ["continue_without_ai" as const],
        prohibitedEffects: [
          "authorize" as const,
          "consent" as const,
          "share" as const,
          "diagnose" as const,
          "transition_state" as const,
          "notify" as const,
        ],
      },
    };
    const execution = await executeModelTask({
      admission: modelInputVNextExecutionAdmission,
      createAdapter: () => modelAdapterFactory(input.fixture ?? "success"),
      request,
      forbiddenOutputCanaries: options.forbiddenOutputCanaries ?? [],
      readCurrentAuthority: async () => {
        const current = await readOwnedCase(
          options.database,
          ownerUserId,
          caseId,
        ).catch(() => null);
        return {
          authorityVersion: current?.version ?? source.version + 1,
          contextStatus:
            current && hasPrivateModelAuthority(current) ? "active" : "revoked",
        };
      },
    });
    const currentTime = now();

    try {
      const receipt = await options.database.transaction(
        async (transaction) => {
          await lockRelationshipAuthorityForCaseUsing(
            transaction,
            options.fixtureNamespace,
            caseId,
          );
          await transaction.execute(sql`
          select case_id
          from case_private_preparations
          where case_id = ${caseId}
            and owner_user_id = ${ownerUserId}
            and fixture_namespace = ${options.fixtureNamespace}
          for update
        `);
          const currentCase = await readOwnedCase(
            transaction,
            ownerUserId,
            caseId,
          );
          const [concurrent] = await transaction
            .select({
              id: structuredReflectionRuns.id,
              sourceCaseVersion: structuredReflectionRuns.sourceCaseVersion,
              completedAt: structuredReflectionRuns.completedAt,
            })
            .from(structuredReflectionRuns)
            .where(
              and(
                eq(structuredReflectionRuns.caseId, caseId),
                eq(structuredReflectionRuns.ownerUserId, ownerUserId),
                eq(
                  structuredReflectionRuns.fixtureNamespace,
                  options.fixtureNamespace,
                ),
                eq(structuredReflectionRuns.sourceCaseVersion, source.version),
                eq(structuredReflectionRuns.status, "validated"),
              ),
            )
            .limit(1);

          if (concurrent) {
            return {
              operationId: concurrent.id,
              commandType: "structured_reflection.generate",
              targetId: caseId,
              resultingVersion: concurrent.sourceCaseVersion,
              idempotencyStatus: "replayed" as const,
              committedAt: concurrent.completedAt.toISOString(),
            };
          }

          const authorityStillCurrent = currentCase.version === source.version;
          const validated =
            execution.status === "validated" && authorityStillCurrent;
          const failureKind =
            execution.status === "withheld"
              ? execution.failureKind
              : authorityStillCurrent
                ? null
                : "authority_changed";

          await transaction.insert(structuredReflectionRuns).values({
            id: operationId,
            caseId,
            ownerUserId,
            sourceCaseVersion: source.version,
            taskId: "AI-PRI-REFLECT-001",
            taskVersion: "1.0.0",
            promptVersion: "p1",
            schemaVersion: "1",
            configurationVersion: "cfg1",
            idempotencyKey: input.idempotencyKey,
            inputManifestHash: manifestHash(caseId, source.version),
            status: validated ? "validated" : "withheld",
            failureKind,
            returnedModel:
              validated && execution.status === "validated"
                ? execution.returnedModel
                : null,
            latencyMs:
              validated && execution.status === "validated"
                ? execution.latencyMs
                : null,
            createdAt: currentTime,
            completedAt: currentTime,
            fixtureNamespace: options.fixtureNamespace,
          });

          if (validated && execution.status === "validated") {
            const output = privateReflectionOutputSchema.parse(
              execution.output,
            );
            const [orderRow] = await transaction
              .select({
                maximumOrder: max(structuredReflectionItems.displayOrder),
              })
              .from(structuredReflectionItems)
              .where(
                and(
                  eq(structuredReflectionItems.caseId, caseId),
                  eq(structuredReflectionItems.ownerUserId, ownerUserId),
                  eq(
                    structuredReflectionItems.fixtureNamespace,
                    options.fixtureNamespace,
                  ),
                ),
              );
            const firstOrder = (orderRow?.maximumOrder ?? -1) + 1;

            for (const [index, distinction] of output.distinctions.entries()) {
              const itemId = createId();
              await transaction.insert(structuredReflectionItems).values({
                id: itemId,
                caseId,
                ownerUserId,
                currentVersion: 1,
                displayOrder: firstOrder + index,
                createdAt: currentTime,
                updatedAt: currentTime,
                fixtureNamespace: options.fixtureNamespace,
              });
              await transaction
                .insert(structuredReflectionItemVersions)
                .values({
                  itemId,
                  version: 1,
                  sourceEntityType: "private_case_incident",
                  sourceEntityId: caseId,
                  sourceEntityVersion: source.version,
                  itemType: distinction.type,
                  content: distinction.text,
                  sourceType: "ai_suggested",
                  confirmationStatus: "proposed",
                  uncertaintyLabel: distinction.confidenceLabel,
                  modelRunId: operationId,
                  supersedesVersion: null,
                  decisionActor: "private_ai",
                  createdByUserId: null,
                  createdAt: currentTime,
                });
            }
          }

          return {
            operationId,
            commandType: "structured_reflection.generate",
            targetId: caseId,
            resultingVersion: source.version,
            idempotencyStatus: "created" as const,
            committedAt: currentTime.toISOString(),
          };
        },
      );

      return {
        review: await getReview(ownerUserId, caseId),
        receipt,
      };
    } catch (error) {
      if (!isPostgresUniqueViolation(error)) throw error;

      const [existing] = await options.database
        .select({
          id: structuredReflectionRuns.id,
          sourceCaseVersion: structuredReflectionRuns.sourceCaseVersion,
          completedAt: structuredReflectionRuns.completedAt,
        })
        .from(structuredReflectionRuns)
        .where(
          and(
            eq(structuredReflectionRuns.caseId, caseId),
            eq(structuredReflectionRuns.ownerUserId, ownerUserId),
            eq(
              structuredReflectionRuns.fixtureNamespace,
              options.fixtureNamespace,
            ),
            eq(structuredReflectionRuns.sourceCaseVersion, source.version),
            eq(structuredReflectionRuns.status, "validated"),
          ),
        )
        .limit(1);

      if (!existing) throw error;
      return {
        review: await getReview(ownerUserId, caseId),
        receipt: {
          operationId: existing.id,
          commandType: "structured_reflection.generate",
          targetId: caseId,
          resultingVersion: existing.sourceCaseVersion,
          idempotencyStatus: "replayed",
          committedAt: existing.completedAt.toISOString(),
        },
      };
    }
  }

  async function addOwnerItem(
    ownerUserId: string,
    caseId: string,
    input: AddOwnerItemInput,
  ): Promise<CommandResult> {
    validateIdempotencyKey(input.idempotencyKey);
    const normalized = {
      expectedCaseVersion: input.expectedCaseVersion,
      itemType: input.itemType,
      content: normalizeContent(input.content),
      uncertaintyLabel: input.uncertaintyLabel,
    };
    const requestFingerprint = fingerprint({ caseId, ...normalized });
    const replay = await replayCommand(
      options.database,
      ownerUserId,
      caseId,
      addCommandType,
      input.idempotencyKey,
      requestFingerprint,
    );
    if (replay) return replay;

    try {
      return await options.database.transaction(async (transaction) => {
        await lockRelationshipAuthorityForCaseUsing(
          transaction,
          options.fixtureNamespace,
          caseId,
        );
        const transactionReplay = await replayCommand(
          transaction,
          ownerUserId,
          caseId,
          addCommandType,
          input.idempotencyKey,
          requestFingerprint,
        );
        if (transactionReplay) return transactionReplay;

        await transaction.execute(sql`
          select case_id
          from case_private_preparations
          where case_id = ${caseId}
            and owner_user_id = ${ownerUserId}
            and fixture_namespace = ${options.fixtureNamespace}
          for update
        `);
        const privateCase = await readOwnedCase(
          transaction,
          ownerUserId,
          caseId,
        );
        assertPreparationStarted(privateCase);
        if (privateCase.version !== normalized.expectedCaseVersion) {
          throw new ApplicationError("stale_version", {
            currentVersion: privateCase.version,
            currentState: privateCase.status,
          });
        }

        const [orderRow] = await transaction
          .select({ maximumOrder: max(structuredReflectionItems.displayOrder) })
          .from(structuredReflectionItems)
          .where(
            and(
              eq(structuredReflectionItems.caseId, caseId),
              eq(structuredReflectionItems.ownerUserId, ownerUserId),
              eq(
                structuredReflectionItems.fixtureNamespace,
                options.fixtureNamespace,
              ),
            ),
          );
        const currentTime = now();
        const itemId = createId();
        const operationId = createId();
        await transaction.insert(structuredReflectionItems).values({
          id: itemId,
          caseId,
          ownerUserId,
          currentVersion: 1,
          displayOrder: (orderRow?.maximumOrder ?? -1) + 1,
          createdAt: currentTime,
          updatedAt: currentTime,
          fixtureNamespace: options.fixtureNamespace,
        });
        await transaction.insert(structuredReflectionItemVersions).values({
          itemId,
          version: 1,
          sourceEntityType: "private_case_incident",
          sourceEntityId: caseId,
          sourceEntityVersion: privateCase.version,
          itemType: normalized.itemType,
          content: normalized.content,
          sourceType: "owner_written",
          confirmationStatus:
            normalized.uncertaintyLabel === "direct"
              ? "confirmed"
              : "uncertain",
          uncertaintyLabel: normalized.uncertaintyLabel,
          modelRunId: null,
          supersedesVersion: null,
          decisionActor: "owner",
          createdByUserId: ownerUserId,
          createdAt: currentTime,
        });
        await transaction.insert(operationReceipts).values({
          id: operationId,
          actorUserId: ownerUserId,
          commandType: addCommandType,
          idempotencyKey: input.idempotencyKey,
          requestFingerprint,
          targetId: itemId,
          resultingVersion: 1,
          committedAt: currentTime,
          fixtureNamespace: options.fixtureNamespace,
        });

        return {
          review: await readReviewUsing(transaction, ownerUserId, caseId),
          receipt: {
            operationId,
            commandType: addCommandType,
            targetId: itemId,
            resultingVersion: 1,
            idempotencyStatus: "created",
            committedAt: currentTime.toISOString(),
          },
        };
      });
    } catch (error) {
      if (!isPostgresUniqueViolation(error)) throw error;
      const concurrentReplay = await replayCommand(
        options.database,
        ownerUserId,
        caseId,
        addCommandType,
        input.idempotencyKey,
        requestFingerprint,
      );
      if (!concurrentReplay) throw error;
      return concurrentReplay;
    }
  }

  async function decideItem(
    ownerUserId: string,
    caseId: string,
    itemId: string,
    input: DecisionInput,
  ): Promise<CommandResult> {
    validateIdempotencyKey(input.idempotencyKey);
    const normalized = {
      ...input,
      ...(input.action === "correct"
        ? { content: normalizeContent(input.content) }
        : {}),
      idempotencyKey: undefined,
    };
    const requestFingerprint = fingerprint({ caseId, itemId, ...normalized });
    const replay = await replayCommand(
      options.database,
      ownerUserId,
      caseId,
      decideCommandType,
      input.idempotencyKey,
      requestFingerprint,
    );
    if (replay) return replay;

    try {
      return await options.database.transaction(async (transaction) => {
        await lockRelationshipAuthorityForCaseUsing(
          transaction,
          options.fixtureNamespace,
          caseId,
        );
        const transactionReplay = await replayCommand(
          transaction,
          ownerUserId,
          caseId,
          decideCommandType,
          input.idempotencyKey,
          requestFingerprint,
        );
        if (transactionReplay) return transactionReplay;
        await readOwnedCase(transaction, ownerUserId, caseId);
        await transaction.execute(sql`
          select id
          from structured_reflection_items
          where id = ${itemId}
            and case_id = ${caseId}
            and owner_user_id = ${ownerUserId}
            and fixture_namespace = ${options.fixtureNamespace}
          for update
        `);
        const [item] = await transaction
          .select({
            currentVersion: structuredReflectionItems.currentVersion,
          })
          .from(structuredReflectionItems)
          .where(
            and(
              eq(structuredReflectionItems.id, itemId),
              eq(structuredReflectionItems.caseId, caseId),
              eq(structuredReflectionItems.ownerUserId, ownerUserId),
              eq(
                structuredReflectionItems.fixtureNamespace,
                options.fixtureNamespace,
              ),
            ),
          )
          .limit(1);
        if (!item) throw new ApplicationError("not_found");
        const [current] = await transaction
          .select()
          .from(structuredReflectionItemVersions)
          .where(
            and(
              eq(structuredReflectionItemVersions.itemId, itemId),
              eq(structuredReflectionItemVersions.version, item.currentVersion),
            ),
          )
          .limit(1);
        if (!current) throw new ApplicationError("internal_failure");
        if (item.currentVersion !== input.expectedVersion) {
          throw new ApplicationError("stale_version", {
            currentVersion: item.currentVersion,
            currentState: current.confirmationStatus,
          });
        }

        const nextVersion = item.currentVersion + 1;
        const next =
          input.action === "correct"
            ? {
                itemType: input.itemType,
                content: normalizeContent(input.content),
                confirmationStatus: input.confirmationStatus,
                uncertaintyLabel: input.uncertaintyLabel,
              }
            : {
                itemType: current.itemType,
                content: current.content,
                confirmationStatus:
                  input.action === "confirm"
                    ? ("confirmed" as const)
                    : input.action === "reject"
                      ? ("rejected" as const)
                      : ("uncertain" as const),
                uncertaintyLabel:
                  input.action === "confirm"
                    ? ("direct" as const)
                    : input.action === "mark_uncertain"
                      ? input.uncertaintyLabel
                      : current.uncertaintyLabel,
              };
        const currentTime = now();
        const operationId = createId();
        await transaction.insert(structuredReflectionItemVersions).values({
          itemId,
          version: nextVersion,
          sourceEntityType: current.sourceEntityType,
          sourceEntityId: current.sourceEntityId,
          sourceEntityVersion: current.sourceEntityVersion,
          itemType: next.itemType,
          content: next.content,
          sourceType: "owner_correction",
          confirmationStatus: next.confirmationStatus,
          uncertaintyLabel: next.uncertaintyLabel,
          modelRunId: null,
          supersedesVersion: item.currentVersion,
          decisionActor: "owner",
          createdByUserId: ownerUserId,
          createdAt: currentTime,
        });
        await transaction
          .update(structuredReflectionItems)
          .set({ currentVersion: nextVersion, updatedAt: currentTime })
          .where(eq(structuredReflectionItems.id, itemId));
        await invalidateParticipantReadinessUsing(
          transaction,
          options.fixtureNamespace,
          ownerUserId,
          caseId,
          currentTime,
        );
        await transaction.insert(operationReceipts).values({
          id: operationId,
          actorUserId: ownerUserId,
          commandType: decideCommandType,
          idempotencyKey: input.idempotencyKey,
          requestFingerprint,
          targetId: itemId,
          resultingVersion: nextVersion,
          committedAt: currentTime,
          fixtureNamespace: options.fixtureNamespace,
        });

        return {
          review: await readReviewUsing(transaction, ownerUserId, caseId),
          receipt: {
            operationId,
            commandType: decideCommandType,
            targetId: itemId,
            resultingVersion: nextVersion,
            idempotencyStatus: "created",
            committedAt: currentTime.toISOString(),
          },
        };
      });
    } catch (error) {
      if (!isPostgresUniqueViolation(error)) throw error;
      const concurrentReplay = await replayCommand(
        options.database,
        ownerUserId,
        caseId,
        decideCommandType,
        input.idempotencyKey,
        requestFingerprint,
      );
      if (!concurrentReplay) throw error;
      return concurrentReplay;
    }
  }

  return { addOwnerItem, decideItem, getReview, runReflection };
}
