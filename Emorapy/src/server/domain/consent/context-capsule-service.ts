import { createHash, randomUUID } from "node:crypto";

import { and, asc, desc, eq, inArray, max, or, sql } from "drizzle-orm";

import type { ModelAdapter } from "@/server/ai/adapter/model-adapter";
import { isRetryableModelTaskFailure } from "@/server/ai/contracts/model-task-failure";
import { contextCapsuleOutputSchema } from "@/server/ai/contracts/output/private-task-outputs";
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
  capsuleConsentRecords,
  contextCapsuleRuns,
  contextCapsules,
  contextCapsuleVersions,
  contextCapsuleVersionSources,
  operationReceipts,
  relationshipParticipants,
  relationships,
  repairCases,
  structuredReflectionItems,
  structuredReflectionItemVersions,
} from "@/server/data/schema";
import { isPostgresUniqueViolation } from "@/server/domain/relationship/relationship-contracts";
import { invalidateParticipantReadinessUsing } from "@/server/domain/case/case-readiness-service";
import { ApplicationError } from "@/shared/contracts/application-error";
import {
  type CapsuleClaimType,
  type ContextCapsuleReadModel,
  type ContextCapsuleReviewReadModel,
  currentCaseCapsuleEffect,
} from "@/shared/contracts/context-capsule";

import { readContextCapsuleSourceAuthorityUsing } from "./context-capsule-source-authority";

type CapsuleTransaction = Parameters<
  Parameters<EmorapyDatabase["transaction"]>[0]
>[0];
type CapsuleDatabase = EmorapyDatabase | CapsuleTransaction;

type Options = Readonly<{
  database: EmorapyDatabase;
  fixtureNamespace: string;
  now?: () => Date;
  createId?: () => string;
  forbiddenOutputCanaries?: readonly string[];
  modelAdapterFactory?: (fixture: FakeModelFixtureId) => ModelAdapter;
  modelInputVNextExecutionAdmission?: ModelInputVNextExecutionAdmission;
}>;

type GenerateInput = Readonly<{
  expectedCaseVersion: number;
  sourceItemIds: readonly string[];
  idempotencyKey: string;
  fixture?: FakeModelFixtureId;
}>;

type CreateHumanInput = Readonly<{
  expectedCaseVersion: number;
  sourceItemIds: readonly string[];
  exactText: string;
  claimType: CapsuleClaimType;
  idempotencyKey: string;
}>;

type EditInput = Readonly<{
  expectedVersion: number;
  exactText: string;
  claimType: CapsuleClaimType;
  idempotencyKey: string;
}>;

type DecideInput = Readonly<{
  expectedVersion: number;
  action: "approve" | "reject" | "withdraw";
  idempotencyKey: string;
}>;

type CommandReceipt = Readonly<{
  operationId: string;
  commandType: string;
  targetId: string;
  resultingVersion: number;
  idempotencyStatus: "created" | "replayed";
  committedAt: string;
}>;

type CommandResult = Readonly<{
  review: ContextCapsuleReviewReadModel;
  receipt: CommandReceipt;
}>;

type SelectedSource = Readonly<{
  id: string;
  version: number;
  itemType: string;
  content: string;
  uncertaintyLabel: "direct" | "tentative" | "unknown";
}>;

const generateCommandType = "context_capsule.generate";
const createCommandType = "context_capsule.create_human";
const editCommandType = "context_capsule.edit";
const decideCommandType = "context_capsule.decide";

function hash(value: unknown) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function validateIdempotencyKey(value: string) {
  if (!/^[A-Za-z0-9_-]{8,128}$/.test(value)) {
    throw new ApplicationError("invalid_request");
  }
}

function normalizeText(value: string) {
  const normalized = value.trim();
  if (normalized.length < 1 || normalized.length > 1_500) {
    throw new ApplicationError("invalid_request");
  }
  return normalized;
}

function validateSelectedIds(sourceItemIds: readonly string[]) {
  if (
    sourceItemIds.length < 1 ||
    sourceItemIds.length > 12 ||
    new Set(sourceItemIds).size !== sourceItemIds.length
  ) {
    throw new ApplicationError("invalid_request");
  }
}

function retryableFailure(failureKind: string | null) {
  return isRetryableModelTaskFailure(failureKind);
}

function sourceId(source: Readonly<{ id: string; version: number }>) {
  return `structured_item:${source.id}:v${source.version}`;
}

export function createContextCapsuleService(options: Options) {
  const now = options.now ?? (() => new Date());
  const createId = options.createId ?? randomUUID;
  const modelAdapterFactory =
    options.modelAdapterFactory ??
    ((fixture: FakeModelFixtureId) => createFakeModelAdapter({ fixture }));
  const modelInputVNextExecutionAdmission =
    options.modelInputVNextExecutionAdmission ??
    disabledModelInputVNextExecutionAdmission;

  async function readOwnedCase(
    database: CapsuleDatabase,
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
    return privateCase;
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

  async function eligibleSourceRows(
    database: CapsuleDatabase,
    ownerUserId: string,
    caseId: string,
    caseVersion: number,
    selectedIds?: readonly string[],
  ): Promise<readonly SelectedSource[]> {
    const selection = selectedIds
      ? inArray(structuredReflectionItems.id, [...selectedIds])
      : undefined;
    const rows = await database
      .select({
        id: structuredReflectionItems.id,
        version: structuredReflectionItems.currentVersion,
        itemType: structuredReflectionItemVersions.itemType,
        content: structuredReflectionItemVersions.content,
        uncertaintyLabel: structuredReflectionItemVersions.uncertaintyLabel,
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
          eq(structuredReflectionItemVersions.confirmationStatus, "confirmed"),
          eq(structuredReflectionItemVersions.sourceEntityVersion, caseVersion),
          selection,
        ),
      )
      .orderBy(
        asc(structuredReflectionItems.displayOrder),
        asc(structuredReflectionItems.id),
      );

    if (!selectedIds) return rows;
    const byId = new Map(rows.map((row) => [row.id, row]));
    return selectedIds
      .map((id) => byId.get(id))
      .filter((row) => row !== undefined);
  }

  async function selectedSources(
    database: CapsuleDatabase,
    ownerUserId: string,
    caseId: string,
    expectedCaseVersion: number,
    selectedIds: readonly string[],
  ) {
    validateSelectedIds(selectedIds);
    const privateCase = await readOwnedCase(database, ownerUserId, caseId);
    assertPreparationStarted(privateCase);
    if (privateCase.version !== expectedCaseVersion) {
      throw new ApplicationError("stale_version", {
        currentVersion: privateCase.version,
        currentState: privateCase.status,
      });
    }
    const sources = await eligibleSourceRows(
      database,
      ownerUserId,
      caseId,
      privateCase.version,
      selectedIds,
    );
    if (sources.length !== selectedIds.length) {
      throw new ApplicationError("invalid_request");
    }
    return { privateCase, sources };
  }

  async function readCapsule(
    database: CapsuleDatabase,
    ownerUserId: string,
    caseId: string,
    caseVersion: number,
    capsule: Readonly<{
      id: string;
      version: number;
      displayOrder: number;
      exactText: string;
      claimType: CapsuleClaimType;
      audience: "case_participants";
      purpose: "repair_conversation";
      visibilityScope: "current_case";
      duration: "until_case_closure";
      expectedEffect: string;
      authorType: "private_ai" | "owner";
    }>,
  ): Promise<ContextCapsuleReadModel> {
    return readContextCapsuleSourceAuthorityUsing(database, {
      fixtureNamespace: options.fixtureNamespace,
      ownerUserId,
      caseId,
      caseVersion,
      capsule,
    });
  }

  async function readReviewUsing(
    database: CapsuleDatabase,
    ownerUserId: string,
    caseId: string,
  ): Promise<ContextCapsuleReviewReadModel> {
    const privateCase = await readOwnedCase(database, ownerUserId, caseId);
    const sources = await eligibleSourceRows(
      database,
      ownerUserId,
      caseId,
      privateCase.version,
    );
    const rows = await database
      .select({
        id: contextCapsules.id,
        version: contextCapsules.currentVersion,
        displayOrder: contextCapsules.displayOrder,
        exactText: contextCapsuleVersions.exactText,
        claimType: contextCapsuleVersions.claimType,
        audience: contextCapsuleVersions.audience,
        purpose: contextCapsuleVersions.purpose,
        visibilityScope: contextCapsuleVersions.visibilityScope,
        duration: contextCapsuleVersions.duration,
        expectedEffect: contextCapsuleVersions.expectedEffect,
        authorType: contextCapsuleVersions.authorType,
      })
      .from(contextCapsules)
      .innerJoin(
        contextCapsuleVersions,
        and(
          eq(contextCapsuleVersions.capsuleId, contextCapsules.id),
          eq(contextCapsuleVersions.version, contextCapsules.currentVersion),
        ),
      )
      .where(
        and(
          eq(contextCapsules.caseId, caseId),
          eq(contextCapsules.sourceUserId, ownerUserId),
          eq(contextCapsules.fixtureNamespace, options.fixtureNamespace),
        ),
      )
      .orderBy(asc(contextCapsules.displayOrder), asc(contextCapsules.id));
    const capsules = await Promise.all(
      rows.map((row) =>
        readCapsule(database, ownerUserId, caseId, privateCase.version, row),
      ),
    );
    const [latestRun] = await database
      .select({
        id: contextCapsuleRuns.id,
        status: contextCapsuleRuns.status,
        failureKind: contextCapsuleRuns.failureKind,
      })
      .from(contextCapsuleRuns)
      .where(
        and(
          eq(contextCapsuleRuns.caseId, caseId),
          eq(contextCapsuleRuns.sourceUserId, ownerUserId),
          eq(contextCapsuleRuns.fixtureNamespace, options.fixtureNamespace),
        ),
      )
      .orderBy(desc(contextCapsuleRuns.sequence))
      .limit(1);

    return {
      caseId,
      caseVersion: privateCase.version,
      effect: currentCaseCapsuleEffect,
      eligibleSources: sources,
      capsules,
      eligibleCapsuleIds: capsules
        .filter((capsule) => capsule.eligibleForFutureCaseUse)
        .map((capsule) => capsule.id),
      latestRun: latestRun
        ? {
            ...latestRun,
            retryable: retryableFailure(latestRun.failureKind),
          }
        : null,
      availableActions: [
        ...(!hasPrivateModelAuthority(privateCase)
          ? []
          : (["generate_draft"] as const)),
        "write_without_ai",
        "keep_all_private",
      ],
    };
  }

  async function getReview(ownerUserId: string, caseId: string) {
    return readReviewUsing(options.database, ownerUserId, caseId);
  }

  async function replayOperation(
    database: CapsuleDatabase,
    ownerUserId: string,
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
          eq(operationReceipts.actorUserId, ownerUserId),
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
      review: await readReviewUsing(database, ownerUserId, caseId),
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

  async function lockCaseAndSources(
    transaction: CapsuleTransaction,
    ownerUserId: string,
    caseId: string,
    sourceItemIds: readonly string[],
  ) {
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
    await transaction
      .select({ id: structuredReflectionItems.id })
      .from(structuredReflectionItems)
      .where(
        and(
          inArray(structuredReflectionItems.id, [...sourceItemIds]),
          eq(structuredReflectionItems.caseId, caseId),
          eq(structuredReflectionItems.ownerUserId, ownerUserId),
          eq(
            structuredReflectionItems.fixtureNamespace,
            options.fixtureNamespace,
          ),
        ),
      )
      .for("update");
  }

  async function insertCapsule(
    transaction: CapsuleTransaction,
    ownerUserId: string,
    caseId: string,
    displayOrder: number,
    sources: readonly SelectedSource[],
    value: Readonly<{
      exactText: string;
      claimType: CapsuleClaimType;
      authorType: "private_ai" | "owner";
      modelRunId: string | null;
    }>,
    currentTime: Date,
  ) {
    const capsuleId = createId();
    await transaction.insert(contextCapsules).values({
      id: capsuleId,
      caseId,
      sourceUserId: ownerUserId,
      currentVersion: 1,
      displayOrder,
      createdAt: currentTime,
      updatedAt: currentTime,
      fixtureNamespace: options.fixtureNamespace,
    });
    await transaction.insert(contextCapsuleVersions).values({
      capsuleId,
      version: 1,
      exactText: normalizeText(value.exactText),
      claimType: value.claimType,
      audience: currentCaseCapsuleEffect.audience,
      purpose: currentCaseCapsuleEffect.purpose,
      visibilityScope: currentCaseCapsuleEffect.scope,
      duration: currentCaseCapsuleEffect.duration,
      expectedEffect: currentCaseCapsuleEffect.expectedEffect,
      initialStatus: "proposed_for_share",
      authorType: value.authorType,
      modelRunId: value.modelRunId,
      supersedesVersion: null,
      createdByUserId: ownerUserId,
      createdAt: currentTime,
    });
    await transaction.insert(contextCapsuleVersionSources).values(
      sources.map((source, ordinal) => ({
        capsuleId,
        capsuleVersion: 1,
        ordinal,
        structuredItemId: source.id,
        structuredItemVersion: source.version,
      })),
    );
    return capsuleId;
  }

  async function generate(
    ownerUserId: string,
    caseId: string,
    input: GenerateInput,
  ): Promise<CommandResult> {
    validateIdempotencyKey(input.idempotencyKey);
    const selected = await selectedSources(
      options.database,
      ownerUserId,
      caseId,
      input.expectedCaseVersion,
      input.sourceItemIds,
    );
    const inputManifestHash = hash(
      selected.sources.map((source) => ({
        id: source.id,
        version: source.version,
      })),
    );
    const requestedEffectHash = hash(currentCaseCapsuleEffect);
    const priorRuns = await options.database
      .select({
        id: contextCapsuleRuns.id,
        idempotencyKey: contextCapsuleRuns.idempotencyKey,
        inputManifestHash: contextCapsuleRuns.inputManifestHash,
        requestedEffectHash: contextCapsuleRuns.requestedEffectHash,
        status: contextCapsuleRuns.status,
        sourceCaseVersion: contextCapsuleRuns.sourceCaseVersion,
        completedAt: contextCapsuleRuns.completedAt,
      })
      .from(contextCapsuleRuns)
      .where(
        and(
          eq(contextCapsuleRuns.caseId, caseId),
          eq(contextCapsuleRuns.sourceUserId, ownerUserId),
          eq(contextCapsuleRuns.fixtureNamespace, options.fixtureNamespace),
          or(
            eq(contextCapsuleRuns.idempotencyKey, input.idempotencyKey),
            and(
              eq(contextCapsuleRuns.inputManifestHash, inputManifestHash),
              eq(contextCapsuleRuns.requestedEffectHash, requestedEffectHash),
              eq(contextCapsuleRuns.status, "validated"),
            ),
          ),
        ),
      );
    const keyReplay = priorRuns.find(
      (run) => run.idempotencyKey === input.idempotencyKey,
    );
    if (
      keyReplay &&
      (keyReplay.inputManifestHash !== inputManifestHash ||
        keyReplay.requestedEffectHash !== requestedEffectHash)
    ) {
      throw new ApplicationError("duplicate_mismatch");
    }
    const replay =
      keyReplay ?? priorRuns.find((run) => run.status === "validated");
    if (replay) {
      return {
        review: await getReview(ownerUserId, caseId),
        receipt: {
          operationId: replay.id,
          commandType: generateCommandType,
          targetId: caseId,
          resultingVersion: replay.sourceCaseVersion,
          idempotencyStatus: "replayed",
          committedAt: replay.completedAt.toISOString(),
        },
      };
    }

    const operationId = createId();
    const request = {
      taskId: "AI-PRI-CAPSULE-001" as const,
      taskVersion: "1.0.0" as const,
      promptVersion: "p1" as const,
      schemaVersion: "2" as const,
      operationId,
      principalScope: `owner:${ownerUserId}`,
      purpose: "context_capsule_draft",
      locale: "en" as const,
      sourceManifest: selected.sources.map((source) => ({
        sourceId: sourceId(source),
        sourceVersion: source.version,
        authority: "owner_private" as const,
      })),
      content: selected.sources.map((source) => ({
        sourceId: sourceId(source),
        text: source.content,
      })),
      requestedEffect: currentCaseCapsuleEffect,
      currentState: {
        authorityVersion: selected.privateCase.version,
        contextStatus: "active" as const,
        charterMode: null,
      },
      constraints: {
        allowedProposedActions: [
          "review_capsule" as const,
          "continue_without_ai" as const,
        ],
        prohibitedEffects: [
          "authorize" as const,
          "consent" as const,
          "share" as const,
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
          authorityVersion:
            current?.version ?? selected.privateCase.version + 1,
          contextStatus:
            current && hasPrivateModelAuthority(current) ? "active" : "revoked",
        };
      },
    });
    const currentTime = now();

    try {
      const receipt = await options.database.transaction(
        async (transaction) => {
          await lockCaseAndSources(
            transaction,
            ownerUserId,
            caseId,
            input.sourceItemIds,
          );
          const currentCase = await readOwnedCase(
            transaction,
            ownerUserId,
            caseId,
          );
          const currentSources = await eligibleSourceRows(
            transaction,
            ownerUserId,
            caseId,
            currentCase.version,
            input.sourceItemIds,
          );
          const sourcesStillCurrent =
            currentCase.version === selected.privateCase.version &&
            currentSources.length === selected.sources.length &&
            currentSources.every(
              (source, index) =>
                source.id === selected.sources[index]?.id &&
                source.version === selected.sources[index]?.version,
            );
          const [concurrent] = await transaction
            .select({
              id: contextCapsuleRuns.id,
              sourceCaseVersion: contextCapsuleRuns.sourceCaseVersion,
              completedAt: contextCapsuleRuns.completedAt,
            })
            .from(contextCapsuleRuns)
            .where(
              and(
                eq(contextCapsuleRuns.caseId, caseId),
                eq(contextCapsuleRuns.sourceUserId, ownerUserId),
                eq(
                  contextCapsuleRuns.fixtureNamespace,
                  options.fixtureNamespace,
                ),
                eq(contextCapsuleRuns.inputManifestHash, inputManifestHash),
                eq(contextCapsuleRuns.requestedEffectHash, requestedEffectHash),
                eq(contextCapsuleRuns.status, "validated"),
              ),
            )
            .limit(1);
          if (concurrent) {
            return {
              operationId: concurrent.id,
              commandType: generateCommandType,
              targetId: caseId,
              resultingVersion: concurrent.sourceCaseVersion,
              idempotencyStatus: "replayed" as const,
              committedAt: concurrent.completedAt.toISOString(),
            };
          }

          const validated =
            execution.status === "validated" && sourcesStillCurrent;
          const failureKind =
            execution.status === "withheld"
              ? execution.failureKind
              : sourcesStillCurrent
                ? null
                : "authority_changed";
          await transaction.insert(contextCapsuleRuns).values({
            id: operationId,
            caseId,
            sourceUserId: ownerUserId,
            sourceCaseVersion: selected.privateCase.version,
            taskId: "AI-PRI-CAPSULE-001",
            taskVersion: "1.0.0",
            promptVersion: "p1",
            schemaVersion: "2",
            configurationVersion: "cfg1",
            idempotencyKey: input.idempotencyKey,
            inputManifestHash,
            requestedEffectHash,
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
            const output = contextCapsuleOutputSchema.parse(execution.output);
            const [{ maximumOrder } = { maximumOrder: null }] =
              await transaction
                .select({ maximumOrder: max(contextCapsules.displayOrder) })
                .from(contextCapsules)
                .where(
                  and(
                    eq(contextCapsules.caseId, caseId),
                    eq(contextCapsules.sourceUserId, ownerUserId),
                    eq(
                      contextCapsules.fixtureNamespace,
                      options.fixtureNamespace,
                    ),
                  ),
                );
            let nextOrder = (maximumOrder ?? -1) + 1;
            const sourcesByModelId = new Map(
              selected.sources.map((source) => [sourceId(source), source]),
            );
            for (const draft of output.capsuleDrafts) {
              const draftSources = draft.sourceIds.map((id) =>
                sourcesByModelId.get(id)!,
              );
              await insertCapsule(
                transaction,
                ownerUserId,
                caseId,
                nextOrder,
                draftSources,
                {
                  exactText: draft.exactText,
                  claimType: draft.claimType,
                  authorType: "private_ai",
                  modelRunId: operationId,
                },
                currentTime,
              );
              nextOrder += 1;
            }
          }

          return {
            operationId,
            commandType: generateCommandType,
            targetId: caseId,
            resultingVersion: selected.privateCase.version,
            idempotencyStatus: "created" as const,
            committedAt: currentTime.toISOString(),
          };
        },
      );
      return { review: await getReview(ownerUserId, caseId), receipt };
    } catch (error) {
      if (!isPostgresUniqueViolation(error)) throw error;
      const [existing] = await options.database
        .select({
          id: contextCapsuleRuns.id,
          sourceCaseVersion: contextCapsuleRuns.sourceCaseVersion,
          completedAt: contextCapsuleRuns.completedAt,
        })
        .from(contextCapsuleRuns)
        .where(
          and(
            eq(contextCapsuleRuns.caseId, caseId),
            eq(contextCapsuleRuns.sourceUserId, ownerUserId),
            eq(contextCapsuleRuns.fixtureNamespace, options.fixtureNamespace),
            eq(contextCapsuleRuns.inputManifestHash, inputManifestHash),
            eq(contextCapsuleRuns.requestedEffectHash, requestedEffectHash),
            eq(contextCapsuleRuns.status, "validated"),
          ),
        )
        .limit(1);
      if (!existing) throw error;
      return {
        review: await getReview(ownerUserId, caseId),
        receipt: {
          operationId: existing.id,
          commandType: generateCommandType,
          targetId: caseId,
          resultingVersion: existing.sourceCaseVersion,
          idempotencyStatus: "replayed",
          committedAt: existing.completedAt.toISOString(),
        },
      };
    }
  }

  async function createHuman(
    ownerUserId: string,
    caseId: string,
    input: CreateHumanInput,
  ): Promise<CommandResult> {
    validateIdempotencyKey(input.idempotencyKey);
    const normalized = {
      caseId,
      expectedCaseVersion: input.expectedCaseVersion,
      sourceItemIds: [...input.sourceItemIds],
      exactText: normalizeText(input.exactText),
      claimType: input.claimType,
    };
    const requestFingerprint = hash(normalized);
    const replay = await replayOperation(
      options.database,
      ownerUserId,
      caseId,
      createCommandType,
      input.idempotencyKey,
      requestFingerprint,
    );
    if (replay) return replay;

    try {
      return await options.database.transaction(async (transaction) => {
        const transactionReplay = await replayOperation(
          transaction,
          ownerUserId,
          caseId,
          createCommandType,
          input.idempotencyKey,
          requestFingerprint,
        );
        if (transactionReplay) return transactionReplay;
        await lockCaseAndSources(
          transaction,
          ownerUserId,
          caseId,
          input.sourceItemIds,
        );
        const selected = await selectedSources(
          transaction,
          ownerUserId,
          caseId,
          input.expectedCaseVersion,
          input.sourceItemIds,
        );
        const [orderRow] = await transaction
          .select({ maximumOrder: max(contextCapsules.displayOrder) })
          .from(contextCapsules)
          .where(
            and(
              eq(contextCapsules.caseId, caseId),
              eq(contextCapsules.sourceUserId, ownerUserId),
              eq(contextCapsules.fixtureNamespace, options.fixtureNamespace),
            ),
          );
        const currentTime = now();
        const capsuleId = await insertCapsule(
          transaction,
          ownerUserId,
          caseId,
          (orderRow?.maximumOrder ?? -1) + 1,
          selected.sources,
          {
            exactText: normalized.exactText,
            claimType: normalized.claimType,
            authorType: "owner",
            modelRunId: null,
          },
          currentTime,
        );
        const operationId = createId();
        await transaction.insert(operationReceipts).values({
          id: operationId,
          actorUserId: ownerUserId,
          commandType: createCommandType,
          idempotencyKey: input.idempotencyKey,
          requestFingerprint,
          targetId: capsuleId,
          resultingVersion: 1,
          committedAt: currentTime,
          fixtureNamespace: options.fixtureNamespace,
        });
        return {
          review: await readReviewUsing(transaction, ownerUserId, caseId),
          receipt: {
            operationId,
            commandType: createCommandType,
            targetId: capsuleId,
            resultingVersion: 1,
            idempotencyStatus: "created",
            committedAt: currentTime.toISOString(),
          },
        };
      });
    } catch (error) {
      if (!isPostgresUniqueViolation(error)) throw error;
      const concurrentReplay = await replayOperation(
        options.database,
        ownerUserId,
        caseId,
        createCommandType,
        input.idempotencyKey,
        requestFingerprint,
      );
      if (!concurrentReplay) throw error;
      return concurrentReplay;
    }
  }

  async function readOwnedCapsule(
    database: CapsuleDatabase,
    ownerUserId: string,
    caseId: string,
    capsuleId: string,
  ) {
    await readOwnedCase(database, ownerUserId, caseId);
    const [capsule] = await database
      .select({
        id: contextCapsules.id,
        currentVersion: contextCapsules.currentVersion,
        displayOrder: contextCapsules.displayOrder,
      })
      .from(contextCapsules)
      .where(
        and(
          eq(contextCapsules.id, capsuleId),
          eq(contextCapsules.caseId, caseId),
          eq(contextCapsules.sourceUserId, ownerUserId),
          eq(contextCapsules.fixtureNamespace, options.fixtureNamespace),
        ),
      )
      .limit(1);
    if (!capsule) throw new ApplicationError("not_found");
    return capsule;
  }

  async function edit(
    ownerUserId: string,
    caseId: string,
    capsuleId: string,
    input: EditInput,
  ): Promise<CommandResult> {
    validateIdempotencyKey(input.idempotencyKey);
    const normalized = {
      caseId,
      capsuleId,
      expectedVersion: input.expectedVersion,
      exactText: normalizeText(input.exactText),
      claimType: input.claimType,
    };
    const requestFingerprint = hash(normalized);
    const replay = await replayOperation(
      options.database,
      ownerUserId,
      caseId,
      editCommandType,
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
        const transactionReplay = await replayOperation(
          transaction,
          ownerUserId,
          caseId,
          editCommandType,
          input.idempotencyKey,
          requestFingerprint,
        );
        if (transactionReplay) return transactionReplay;
        await transaction.execute(sql`
          select id
          from context_capsules
          where id = ${capsuleId}
            and case_id = ${caseId}
            and source_user_id = ${ownerUserId}
            and fixture_namespace = ${options.fixtureNamespace}
          for update
        `);
        const capsule = await readOwnedCapsule(
          transaction,
          ownerUserId,
          caseId,
          capsuleId,
        );
        const [current] = await transaction
          .select()
          .from(contextCapsuleVersions)
          .where(
            and(
              eq(contextCapsuleVersions.capsuleId, capsuleId),
              eq(contextCapsuleVersions.version, capsule.currentVersion),
            ),
          )
          .limit(1);
        if (!current) throw new ApplicationError("internal_failure");
        if (capsule.currentVersion !== input.expectedVersion) {
          throw new ApplicationError("stale_version", {
            currentVersion: capsule.currentVersion,
            currentState: "capsule_draft",
          });
        }
        const sources = await transaction
          .select()
          .from(contextCapsuleVersionSources)
          .where(
            and(
              eq(contextCapsuleVersionSources.capsuleId, capsuleId),
              eq(
                contextCapsuleVersionSources.capsuleVersion,
                capsule.currentVersion,
              ),
            ),
          )
          .orderBy(asc(contextCapsuleVersionSources.ordinal));
        const nextVersion = capsule.currentVersion + 1;
        const currentTime = now();
        const operationId = createId();
        await transaction.insert(contextCapsuleVersions).values({
          capsuleId,
          version: nextVersion,
          exactText: normalized.exactText,
          claimType: normalized.claimType,
          audience: current.audience,
          purpose: current.purpose,
          visibilityScope: current.visibilityScope,
          duration: current.duration,
          expectedEffect: current.expectedEffect,
          initialStatus: "proposed_for_share",
          authorType: "owner",
          modelRunId: null,
          supersedesVersion: capsule.currentVersion,
          createdByUserId: ownerUserId,
          createdAt: currentTime,
        });
        await transaction.insert(contextCapsuleVersionSources).values(
          sources.map((source) => ({
            capsuleId,
            capsuleVersion: nextVersion,
            ordinal: source.ordinal,
            structuredItemId: source.structuredItemId,
            structuredItemVersion: source.structuredItemVersion,
          })),
        );
        await transaction
          .update(contextCapsules)
          .set({ currentVersion: nextVersion, updatedAt: currentTime })
          .where(eq(contextCapsules.id, capsuleId));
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
          commandType: editCommandType,
          idempotencyKey: input.idempotencyKey,
          requestFingerprint,
          targetId: capsuleId,
          resultingVersion: nextVersion,
          committedAt: currentTime,
          fixtureNamespace: options.fixtureNamespace,
        });
        return {
          review: await readReviewUsing(transaction, ownerUserId, caseId),
          receipt: {
            operationId,
            commandType: editCommandType,
            targetId: capsuleId,
            resultingVersion: nextVersion,
            idempotencyStatus: "created",
            committedAt: currentTime.toISOString(),
          },
        };
      });
    } catch (error) {
      if (!isPostgresUniqueViolation(error)) throw error;
      const concurrentReplay = await replayOperation(
        options.database,
        ownerUserId,
        caseId,
        editCommandType,
        input.idempotencyKey,
        requestFingerprint,
      );
      if (!concurrentReplay) throw error;
      return concurrentReplay;
    }
  }

  async function decide(
    ownerUserId: string,
    caseId: string,
    capsuleId: string,
    input: DecideInput,
  ): Promise<CommandResult> {
    validateIdempotencyKey(input.idempotencyKey);
    const normalized = {
      caseId,
      capsuleId,
      expectedVersion: input.expectedVersion,
      action: input.action,
    };
    const requestFingerprint = hash(normalized);
    const replay = await replayOperation(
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
        const transactionReplay = await replayOperation(
          transaction,
          ownerUserId,
          caseId,
          decideCommandType,
          input.idempotencyKey,
          requestFingerprint,
        );
        if (transactionReplay) return transactionReplay;
        await transaction.execute(sql`
          select id
          from context_capsules
          where id = ${capsuleId}
            and case_id = ${caseId}
            and source_user_id = ${ownerUserId}
            and fixture_namespace = ${options.fixtureNamespace}
          for update
        `);
        const capsule = await readOwnedCapsule(
          transaction,
          ownerUserId,
          caseId,
          capsuleId,
        );
        const [version] = await transaction
          .select()
          .from(contextCapsuleVersions)
          .where(
            and(
              eq(contextCapsuleVersions.capsuleId, capsuleId),
              eq(contextCapsuleVersions.version, capsule.currentVersion),
            ),
          )
          .limit(1);
        if (!version) throw new ApplicationError("internal_failure");
        if (capsule.currentVersion !== input.expectedVersion) {
          throw new ApplicationError("stale_version", {
            currentVersion: capsule.currentVersion,
            currentState: "capsule_draft",
          });
        }
        const prior = await transaction
          .select({ decision: capsuleConsentRecords.decision })
          .from(capsuleConsentRecords)
          .where(
            and(
              eq(capsuleConsentRecords.capsuleId, capsuleId),
              eq(capsuleConsentRecords.capsuleVersion, capsule.currentVersion),
              eq(capsuleConsentRecords.sourceUserId, ownerUserId),
              eq(
                capsuleConsentRecords.fixtureNamespace,
                options.fixtureNamespace,
              ),
            ),
          );
        const decisions = new Set(prior.map((record) => record.decision));
        const currentState = decisions.has("withdraw")
          ? "withdrawn"
          : decisions.has("source_approve")
            ? "source_approved"
            : decisions.has("reject")
              ? "rejected"
              : "proposed_for_share";
        const allowed =
          (input.action === "approve" &&
            currentState === "proposed_for_share") ||
          (input.action === "reject" &&
            currentState === "proposed_for_share") ||
          (input.action === "withdraw" && currentState === "source_approved");
        if (!allowed) {
          throw new ApplicationError("invalid_transition", {
            currentVersion: capsule.currentVersion,
            currentState,
          });
        }
        if (input.action === "approve") {
          const currentReadModel = await readCapsule(
            transaction,
            ownerUserId,
            caseId,
            (await readOwnedCase(transaction, ownerUserId, caseId)).version,
            {
              id: capsule.id,
              version: capsule.currentVersion,
              displayOrder: capsule.displayOrder,
              exactText: version.exactText,
              claimType: version.claimType,
              audience: version.audience,
              purpose: version.purpose,
              visibilityScope: version.visibilityScope,
              duration: version.duration,
              expectedEffect: version.expectedEffect,
              authorType: version.authorType,
            },
          );
          if (
            currentReadModel.ineligibilityReasons.includes("source_changed")
          ) {
            throw new ApplicationError("stale_version", {
              currentVersion: capsule.currentVersion,
              currentState: "source_changed",
            });
          }
        }
        const decision =
          input.action === "approve"
            ? ("source_approve" as const)
            : input.action === "reject"
              ? ("reject" as const)
              : ("withdraw" as const);
        const operationId = createId();
        const currentTime = now();
        await transaction.insert(operationReceipts).values({
          id: operationId,
          actorUserId: ownerUserId,
          commandType: decideCommandType,
          idempotencyKey: input.idempotencyKey,
          requestFingerprint,
          targetId: capsuleId,
          resultingVersion: capsule.currentVersion,
          committedAt: currentTime,
          fixtureNamespace: options.fixtureNamespace,
        });
        await transaction.insert(capsuleConsentRecords).values({
          id: createId(),
          capsuleId,
          capsuleVersion: capsule.currentVersion,
          sourceUserId: ownerUserId,
          decision,
          audience: version.audience,
          purpose: version.purpose,
          visibilityScope: version.visibilityScope,
          duration: version.duration,
          expectedEffect: version.expectedEffect,
          operationId,
          createdAt: currentTime,
          fixtureNamespace: options.fixtureNamespace,
        });
        await invalidateParticipantReadinessUsing(
          transaction,
          options.fixtureNamespace,
          ownerUserId,
          caseId,
          currentTime,
        );
        return {
          review: await readReviewUsing(transaction, ownerUserId, caseId),
          receipt: {
            operationId,
            commandType: decideCommandType,
            targetId: capsuleId,
            resultingVersion: capsule.currentVersion,
            idempotencyStatus: "created",
            committedAt: currentTime.toISOString(),
          },
        };
      });
    } catch (error) {
      if (!isPostgresUniqueViolation(error)) throw error;
      const concurrentReplay = await replayOperation(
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

  return { createHuman, decide, edit, generate, getReview };
}
