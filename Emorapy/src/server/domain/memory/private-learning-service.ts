import { createHash, randomUUID } from "node:crypto";

import { and, desc, eq, sql } from "drizzle-orm";
import { z } from "zod";

import type { ModelAdapter } from "@/server/ai/adapter/model-adapter";
import {
  createFakeModelAdapter,
  fakeModelFixtureIds,
  type FakeModelFixtureId,
} from "@/server/ai/fake/fake-model-adapter";
import { executeModelTask } from "@/server/ai/pipeline/execute-model-task";
import {
  disabledModelInputVNextExecutionAdmission,
  type ModelInputVNextExecutionAdmission,
} from "@/server/ai/pipeline/model-input-vnext-execution-admission";
import type { EmorapyDatabase } from "@/server/data/database";
import {
  operationReceipts,
  privateLearningProposalVersions,
  privateLearningProposals,
  privateLearningRuns,
  privateMemoryItems,
  privateMemoryItemVersions,
  privateOutcomes,
  privateOutcomeVersions,
} from "@/server/data/schema";
import {
  decidePrivateLearningProposalRequestSchema,
  editPrivateLearningProposalRequestSchema,
  generatePrivateLearningRequestSchema,
  withdrawPrivateMemoryRequestSchema,
} from "@/server/domain/memory/private-learning-request-schemas";
import { readPrivateLearningUsing } from "@/server/domain/memory/private-memory-read-model";
import { lockRelationshipAuthorityForCaseUsing } from "@/server/domain/relationship/relationship-authority-lock";
import { authorizeSafetyParticipantUsing } from "@/server/domain/safety/safety-read-model";
import { offerPrivateModelSafetyCheckUsing } from "@/server/domain/safety/safety-service";
import { perspectiveExchangeFingerprint } from "@/server/domain/room/perspective-exchange-service-contracts";
import { ApplicationError } from "@/shared/contracts/application-error";
import {
  privateLearningEffect,
  type PrivateMemoryClaimType,
} from "@/shared/contracts/memory";

type Options = Readonly<{
  database: EmorapyDatabase;
  fixtureNamespace: string;
  now?: () => Date;
  createId?: () => string;
  modelAdapterFactory?: (fixture: FakeModelFixtureId) => ModelAdapter;
  modelInputVNextExecutionAdmission?: ModelInputVNextExecutionAdmission;
  forbiddenOutputCanaries?: readonly string[];
}>;
type Transaction = Parameters<Parameters<EmorapyDatabase["transaction"]>[0]>[0];
type GenerateInput = z.input<typeof generatePrivateLearningRequestSchema> &
  Readonly<{ idempotencyKey: string; fixture?: FakeModelFixtureId }>;
type EditInput = z.input<typeof editPrivateLearningProposalRequestSchema> &
  Readonly<{ idempotencyKey: string }>;
type DecideInput = z.input<typeof decidePrivateLearningProposalRequestSchema> &
  Readonly<{ idempotencyKey: string }>;
type WithdrawInput = z.input<typeof withdrawPrivateMemoryRequestSchema> &
  Readonly<{ idempotencyKey: string }>;

const idempotencyKeySchema = z.string().regex(/^[A-Za-z0-9_-]{8,128}$/);
const generateCommandSchema = generatePrivateLearningRequestSchema.extend({
  idempotencyKey: idempotencyKeySchema,
  fixture: z.enum(fakeModelFixtureIds).optional(),
});
const editCommandSchema = editPrivateLearningProposalRequestSchema.extend({
  idempotencyKey: idempotencyKeySchema,
});
const decideCommandSchema = decidePrivateLearningProposalRequestSchema.extend({
  idempotencyKey: idempotencyKeySchema,
});
const withdrawCommandSchema = withdrawPrivateMemoryRequestSchema.extend({
  idempotencyKey: idempotencyKeySchema,
});
const generateCommand = "private_learning.generate";
const editCommand = "private_learning.edit";
const decideCommand = "private_learning.decide";
const withdrawCommand = "private_memory.withdraw";

function hash(value: unknown) {
  return createHash("sha256")
    .update(JSON.stringify(value), "utf8")
    .digest("hex");
}

function receiptModel(receipt: typeof operationReceipts.$inferSelect) {
  return {
    operationId: receipt.id,
    commandType: receipt.commandType,
    targetId: receipt.targetId,
    resultingVersion: receipt.resultingVersion,
    idempotencyStatus: "replayed" as const,
    committedAt: receipt.committedAt.toISOString(),
  };
}

export function createPrivateLearningService(options: Options) {
  const now = options.now ?? (() => new Date());
  const createId = options.createId ?? randomUUID;
  const modelAdapterFactory =
    options.modelAdapterFactory ??
    ((fixture: FakeModelFixtureId) => createFakeModelAdapter({ fixture }));
  const modelInputVNextExecutionAdmission =
    options.modelInputVNextExecutionAdmission ??
    disabledModelInputVNextExecutionAdmission;

  async function getLearning(ownerUserId: string, caseId: string) {
    return readPrivateLearningUsing(
      options.database,
      options.fixtureNamespace,
      ownerUserId,
      caseId,
    );
  }

  async function sourceUsing(
    database: EmorapyDatabase | Transaction,
    ownerUserId: string,
    caseId: string,
  ) {
    const [source] = await database
      .select({
        id: privateOutcomes.id,
        version: privateOutcomes.currentVersion,
        status: privateOutcomes.currentStatus,
        activityEffect: privateOutcomeVersions.activityEffect,
        insight: privateOutcomeVersions.shareableInsightDraft,
        privateSupportRequested: privateOutcomeVersions.privateSupportRequested,
      })
      .from(privateOutcomes)
      .innerJoin(
        privateOutcomeVersions,
        and(
          eq(privateOutcomeVersions.outcomeId, privateOutcomes.id),
          eq(privateOutcomeVersions.version, privateOutcomes.currentVersion),
        ),
      )
      .where(
        and(
          eq(privateOutcomes.fixtureNamespace, options.fixtureNamespace),
          eq(privateOutcomes.ownerUserId, ownerUserId),
          eq(privateOutcomes.caseId, caseId),
        ),
      )
      .orderBy(desc(privateOutcomes.createdAt), desc(privateOutcomes.id))
      .limit(1);
    if (!source) throw new ApplicationError("not_found");
    return source;
  }

  async function proposalUsing(
    database: EmorapyDatabase | Transaction,
    ownerUserId: string,
    sourceOutcomeId: string,
  ) {
    const [proposal] = await database
      .select({
        id: privateLearningProposals.id,
        version: privateLearningProposals.currentVersion,
        status: privateLearningProposals.currentStatus,
        sourceOutcomeVersion: privateLearningProposals.sourceOutcomeVersion,
        operationId: privateLearningProposalVersions.operationId,
      })
      .from(privateLearningProposals)
      .innerJoin(
        privateLearningProposalVersions,
        and(
          eq(
            privateLearningProposalVersions.proposalId,
            privateLearningProposals.id,
          ),
          eq(
            privateLearningProposalVersions.version,
            privateLearningProposals.currentVersion,
          ),
        ),
      )
      .where(
        and(
          eq(
            privateLearningProposals.fixtureNamespace,
            options.fixtureNamespace,
          ),
          eq(privateLearningProposals.ownerUserId, ownerUserId),
          eq(privateLearningProposals.sourceOutcomeId, sourceOutcomeId),
        ),
      )
      .limit(1);
    return proposal ?? null;
  }

  function requireEligibleSource(
    source: Awaited<ReturnType<typeof sourceUsing>>,
    expectedVersion: number,
  ) {
    if (source.version !== expectedVersion) {
      throw new ApplicationError("stale_version");
    }
    if (
      source.status !== "submitted" ||
      !source.insight?.trim() ||
      source.activityEffect === "added_stress" ||
      source.privateSupportRequested
    ) {
      throw new ApplicationError("invalid_transition");
    }
    return { ...source, insight: source.insight.trim() };
  }

  async function replayOperation(
    database: EmorapyDatabase | Transaction,
    ownerUserId: string,
    commandType: string,
    key: string,
    fingerprint: string,
    caseId: string,
  ) {
    const [receipt] = await database
      .select()
      .from(operationReceipts)
      .where(
        and(
          eq(operationReceipts.fixtureNamespace, options.fixtureNamespace),
          eq(operationReceipts.actorUserId, ownerUserId),
          eq(operationReceipts.commandType, commandType),
          eq(operationReceipts.idempotencyKey, key),
        ),
      )
      .limit(1);
    if (!receipt) return null;
    if (receipt.requestFingerprint !== fingerprint) {
      throw new ApplicationError("duplicate_mismatch");
    }
    return {
      learning: await readPrivateLearningUsing(
        database,
        options.fixtureNamespace,
        ownerUserId,
        caseId,
      ),
      receipt: receiptModel(receipt),
    };
  }

  async function replayGenerateRun(
    database: EmorapyDatabase | Transaction,
    ownerUserId: string,
    caseId: string,
    run: typeof privateLearningRuns.$inferSelect,
    inputManifestHash: string,
    requestedEffectHash: string,
  ) {
    if (
      run.inputManifestHash !== inputManifestHash ||
      run.requestedEffectHash !== requestedEffectHash
    ) {
      throw new ApplicationError("duplicate_mismatch");
    }
    const [receipt] = await database
      .select()
      .from(operationReceipts)
      .where(eq(operationReceipts.id, run.id))
      .limit(1);
    return {
      learning: await readPrivateLearningUsing(
        database,
        options.fixtureNamespace,
        ownerUserId,
        caseId,
      ),
      receipt: receipt
        ? receiptModel(receipt)
        : {
            operationId: run.id,
            commandType: generateCommand,
            targetId: caseId,
            resultingVersion: run.sourceOutcomeVersion,
            idempotencyStatus: "replayed" as const,
            committedAt: run.completedAt.toISOString(),
          },
    };
  }

  async function replayExistingProposal(
    database: EmorapyDatabase | Transaction,
    ownerUserId: string,
    caseId: string,
    proposal: NonNullable<Awaited<ReturnType<typeof proposalUsing>>>,
  ) {
    const [receipt] = await database
      .select()
      .from(operationReceipts)
      .where(eq(operationReceipts.id, proposal.operationId))
      .limit(1);
    return {
      learning: await readPrivateLearningUsing(
        database,
        options.fixtureNamespace,
        ownerUserId,
        caseId,
      ),
      receipt: receipt
        ? receiptModel(receipt)
        : {
            operationId: proposal.operationId,
            commandType: generateCommand,
            targetId: proposal.id,
            resultingVersion: proposal.version,
            idempotencyStatus: "replayed" as const,
            committedAt: now().toISOString(),
          },
    };
  }

  async function lockOutcome(
    transaction: Transaction,
    ownerUserId: string,
    caseId: string,
  ) {
    await transaction.execute(sql`
      select id from private_outcomes
      where fixture_namespace = ${options.fixtureNamespace}
        and owner_user_id = ${ownerUserId}
        and case_id = ${caseId}
      order by id
      for update
    `);
  }

  async function lockCase(transaction: Transaction, caseId: string) {
    await transaction.execute(sql`
      select id from repair_cases
      where id = ${caseId}
        and fixture_namespace = ${options.fixtureNamespace}
      for update
    `);
  }

  async function generate(
    ownerUserId: string,
    caseId: string,
    rawInput: GenerateInput,
  ) {
    const parsed = generateCommandSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new ApplicationError("invalid_request");
    }
    const source = await options.database.transaction(async (transaction) => {
      await lockCase(transaction, caseId);
      await lockOutcome(transaction, ownerUserId, caseId);
      const current = requireEligibleSource(
        await sourceUsing(transaction, ownerUserId, caseId),
        parsed.data.expectedOutcomeVersion,
      );
      if (current.id !== parsed.data.expectedOutcomeId)
        throw new ApplicationError("stale_version");
      return current;
    });
    const inputManifestHash = hash({
      outcomeId: source.id,
      version: source.version,
      insight: source.insight,
    });
    const requestedEffectHash = hash(privateLearningEffect);
    const [priorRun] = await options.database
      .select()
      .from(privateLearningRuns)
      .where(
        and(
          eq(privateLearningRuns.fixtureNamespace, options.fixtureNamespace),
          eq(privateLearningRuns.ownerUserId, ownerUserId),
          eq(privateLearningRuns.idempotencyKey, rawInput.idempotencyKey),
        ),
      )
      .limit(1);
    if (priorRun) {
      return replayGenerateRun(
        options.database,
        ownerUserId,
        caseId,
        priorRun,
        inputManifestHash,
        requestedEffectHash,
      );
    }

    const existing = await proposalUsing(
      options.database,
      ownerUserId,
      source.id,
    );
    if (
      existing &&
      existing.sourceOutcomeVersion === source.version &&
      existing.status !== "invalidated"
    ) {
      return replayExistingProposal(
        options.database,
        ownerUserId,
        caseId,
        existing,
      );
    }

    const runId = createId();
    const sourceId = `private_outcome:${source.id}`;
    let validatedSafetySignal = false;
    let authorityReadFailed = false;
    const execution = await executeModelTask({
      admission: modelInputVNextExecutionAdmission,
      createAdapter: () => modelAdapterFactory(rawInput.fixture ?? "success"),
      request: {
        taskId: "AI-PRI-LEARNING-001" as const,
        taskVersion: "1.0.0" as const,
        promptVersion: "p1" as const,
        schemaVersion: "1" as const,
        operationId: runId,
        principalScope: `owner:${ownerUserId}`,
        purpose: "private_learning_proposal",
        locale: "en" as const,
        sourceManifest: [
          {
            sourceId,
            sourceVersion: source.version,
            authority: "owner_private" as const,
          },
        ],
        content: [{ sourceId, text: source.insight }],
        requestedLearningEffect: privateLearningEffect,
        currentState: {
          authorityVersion: source.version,
          contextStatus: "active" as const,
          charterMode: null,
        },
        constraints: {
          allowedProposedActions: [
            "review_proposal" as const,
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
      },
      forbiddenOutputCanaries: options.forbiddenOutputCanaries ?? [],
      onValidatedPrivateLearningSafetySignal: () => {
        validatedSafetySignal = true;
      },
      readCurrentAuthority: async () => {
        const current = await sourceUsing(
          options.database,
          ownerUserId,
          caseId,
        ).catch(() => {
          authorityReadFailed = true;
          return null;
        });
        const active =
          current?.status === "submitted" &&
          current.id === source.id &&
          current.version === source.version &&
          Boolean(current.insight?.trim()) &&
          current.activityEffect !== "added_stress" &&
          !current.privateSupportRequested;
        return {
          authorityVersion: current?.version ?? source.version + 1,
          contextStatus: active ? ("active" as const) : ("revoked" as const),
        };
      },
    });
    const changedAt = now();

    return options.database.transaction(async (transaction) => {
      if (validatedSafetySignal) {
        await lockRelationshipAuthorityForCaseUsing(
          transaction,
          options.fixtureNamespace,
          caseId,
        );
      }
      await lockCase(transaction, caseId);
      await lockOutcome(transaction, ownerUserId, caseId);
      const current = await sourceUsing(transaction, ownerUserId, caseId);
      const staleSafetySignal =
        validatedSafetySignal &&
        !authorityReadFailed &&
        ((execution.status === "withheld" &&
          execution.failureKind === "context_revoked") ||
          (execution.status === "validated" &&
            execution.routingSignal === "private_safety_check_requested")) &&
        current.id !== source.id;
      const offerStaleSafety = async () => {
        if (!staleSafetySignal) return;
        const [original] = await transaction
          .select({
            version: privateOutcomes.currentVersion,
            status: privateOutcomes.currentStatus,
          })
          .from(privateOutcomes)
          .where(
            and(
              eq(privateOutcomes.fixtureNamespace, options.fixtureNamespace),
              eq(privateOutcomes.ownerUserId, ownerUserId),
              eq(privateOutcomes.caseId, caseId),
              eq(privateOutcomes.id, source.id),
            ),
          )
          .limit(1);
        if (
          original?.version !== source.version ||
          original.status !== "submitted"
        )
          return;
        let authority;
        try {
          authority = await authorizeSafetyParticipantUsing(
            transaction,
            options.fixtureNamespace,
            ownerUserId,
            caseId,
          );
        } catch (error) {
          if (
            error instanceof ApplicationError &&
            [
              "not_found",
              "case_closed",
              "relationship_paused",
              "relationship_unlinked",
            ].includes(error.code)
          )
            return;
          throw error;
        }
        if (authority.caseStatus !== "room_active") return;
        await offerPrivateModelSafetyCheckUsing(transaction, {
          fixtureNamespace: options.fixtureNamespace,
          ownerUserId,
          caseId,
          sourceId: runId,
          changedAt,
          createId,
        });
      };
      const transactionPriorRuns = await transaction
        .select()
        .from(privateLearningRuns)
        .where(
          and(
            eq(privateLearningRuns.fixtureNamespace, options.fixtureNamespace),
            eq(privateLearningRuns.ownerUserId, ownerUserId),
            eq(privateLearningRuns.idempotencyKey, rawInput.idempotencyKey),
          ),
        )
        .limit(1);
      const transactionPriorRun = transactionPriorRuns[0];
      if (transactionPriorRun) {
        const replay = await replayGenerateRun(
          transaction,
          ownerUserId,
          caseId,
          transactionPriorRun,
          inputManifestHash,
          requestedEffectHash,
        );
        await offerStaleSafety();
        return replay;
      }
      const transactionExisting = await proposalUsing(
        transaction,
        ownerUserId,
        source.id,
      );
      if (
        transactionExisting &&
        transactionExisting.sourceOutcomeVersion === source.version &&
        transactionExisting.status !== "invalidated"
      ) {
        const replay = await replayExistingProposal(
          transaction,
          ownerUserId,
          caseId,
          transactionExisting,
        );
        await offerStaleSafety();
        return replay;
      }
      const stillEligible =
        current.id === source.id &&
        current.version === source.version &&
        current.status === "submitted" &&
        Boolean(current.insight?.trim()) &&
        current.activityEffect !== "added_stress" &&
        !current.privateSupportRequested;
      const validated =
        execution.status === "validated" &&
        execution.routingSignal === null &&
        stillEligible;
      const failureKind =
        execution.status === "withheld"
          ? execution.failureKind
          : execution.routingSignal
            ? "private_safety_check_requested"
            : "authority_changed";

      await transaction.insert(privateLearningRuns).values({
        id: runId,
        caseId,
        ownerUserId,
        sourceOutcomeId: source.id,
        sourceOutcomeVersion: source.version,
        taskId: "AI-PRI-LEARNING-001",
        taskVersion: "1.0.0",
        promptVersion: "p1",
        schemaVersion: "1",
        idempotencyKey: rawInput.idempotencyKey,
        inputManifestHash,
        requestedEffectHash,
        status: validated ? "validated" : "withheld",
        failureKind: validated ? null : failureKind,
        returnedModel:
          validated && execution.status === "validated"
            ? execution.returnedModel
            : null,
        latencyMs:
          validated && execution.status === "validated"
            ? execution.latencyMs
            : null,
        createdAt: changedAt,
        completedAt: changedAt,
        fixtureNamespace: options.fixtureNamespace,
      });

      if (!validated || execution.status !== "validated") {
        if (failureKind === "private_safety_check_requested" && stillEligible) {
          await offerPrivateModelSafetyCheckUsing(transaction, {
            fixtureNamespace: options.fixtureNamespace,
            ownerUserId,
            caseId,
            sourceId: runId,
            changedAt,
            createId,
          });
        } else {
          await offerStaleSafety();
        }
        return {
          learning: await readPrivateLearningUsing(
            transaction,
            options.fixtureNamespace,
            ownerUserId,
            caseId,
          ),
          receipt: {
            operationId: runId,
            commandType: generateCommand,
            targetId: caseId,
            resultingVersion: source.version,
            idempotencyStatus: "not_applicable" as const,
            committedAt: changedAt.toISOString(),
          },
        };
      }

      const output = execution.output as {
        proposal: {
          exactText: string;
          claimType: PrivateMemoryClaimType;
        };
      };
      const proposalId = transactionExisting?.id ?? createId();
      const nextVersion = transactionExisting
        ? transactionExisting.version + 1
        : 1;
      const fingerprint = perspectiveExchangeFingerprint({
        caseId,
        sourceOutcomeId: source.id,
        sourceOutcomeVersion: source.version,
        effect: privateLearningEffect,
      });
      await transaction.insert(operationReceipts).values({
        id: runId,
        actorUserId: ownerUserId,
        commandType: generateCommand,
        idempotencyKey: rawInput.idempotencyKey,
        requestFingerprint: fingerprint,
        targetId: proposalId,
        resultingVersion: nextVersion,
        committedAt: changedAt,
        fixtureNamespace: options.fixtureNamespace,
      });
      if (transactionExisting) {
        await transaction
          .update(privateLearningProposals)
          .set({
            sourceOutcomeVersion: source.version,
            currentVersion: nextVersion,
            currentStatus: "draft",
            updatedAt: changedAt,
            resolvedAt: null,
          })
          .where(eq(privateLearningProposals.id, proposalId));
      } else {
        await transaction.insert(privateLearningProposals).values({
          id: proposalId,
          caseId,
          ownerUserId,
          sourceOutcomeId: source.id,
          sourceOutcomeVersion: source.version,
          currentVersion: nextVersion,
          currentStatus: "draft",
          createdAt: changedAt,
          updatedAt: changedAt,
          fixtureNamespace: options.fixtureNamespace,
        });
      }
      await transaction.insert(privateLearningProposalVersions).values({
        proposalId,
        version: nextVersion,
        sourceOutcomeVersion: source.version,
        status: "draft",
        exactText: output.proposal.exactText.trim(),
        claimType: output.proposal.claimType,
        proposedTarget: privateLearningEffect.proposedTarget,
        audience: privateLearningEffect.audience,
        purpose: privateLearningEffect.purpose,
        visibilityScope: privateLearningEffect.scope,
        duration: privateLearningEffect.duration,
        expectedEffect: privateLearningEffect.expectedEffect,
        authorType: "private_ai",
        modelRunId: runId,
        operationId: runId,
        createdAt: changedAt,
        fixtureNamespace: options.fixtureNamespace,
      });
      return {
        learning: await readPrivateLearningUsing(
          transaction,
          options.fixtureNamespace,
          ownerUserId,
          caseId,
        ),
        receipt: {
          operationId: runId,
          commandType: generateCommand,
          targetId: proposalId,
          resultingVersion: nextVersion,
          idempotencyStatus: "created" as const,
          committedAt: changedAt.toISOString(),
        },
      };
    });
  }

  async function edit(
    ownerUserId: string,
    caseId: string,
    proposalId: string,
    rawInput: EditInput,
  ) {
    const parsed = editCommandSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new ApplicationError("invalid_request");
    }
    const fingerprint = perspectiveExchangeFingerprint({
      caseId,
      proposalId,
      ...parsed.data,
    });
    const replay = await replayOperation(
      options.database,
      ownerUserId,
      editCommand,
      rawInput.idempotencyKey,
      fingerprint,
      caseId,
    );
    if (replay) return replay;
    return options.database.transaction(async (transaction) => {
      await lockCase(transaction, caseId);
      await transaction.execute(sql`
        select id from private_learning_proposals
        where id = ${proposalId}
          and fixture_namespace = ${options.fixtureNamespace}
          and owner_user_id = ${ownerUserId}
          and case_id = ${caseId}
        for update
      `);
      const transactionReplay = await replayOperation(
        transaction,
        ownerUserId,
        editCommand,
        rawInput.idempotencyKey,
        fingerprint,
        caseId,
      );
      if (transactionReplay) return transactionReplay;
      const [proposal] = await transaction
        .select()
        .from(privateLearningProposals)
        .where(
          and(
            eq(privateLearningProposals.id, proposalId),
            eq(privateLearningProposals.ownerUserId, ownerUserId),
            eq(privateLearningProposals.caseId, caseId),
            eq(
              privateLearningProposals.fixtureNamespace,
              options.fixtureNamespace,
            ),
          ),
        )
        .limit(1);
      if (!proposal) throw new ApplicationError("not_found");
      if (
        proposal.currentVersion !== parsed.data.expectedProposalVersion ||
        proposal.currentStatus !== "draft"
      ) {
        throw new ApplicationError("stale_version");
      }
      const [currentVersion] = await transaction
        .select()
        .from(privateLearningProposalVersions)
        .where(
          and(
            eq(privateLearningProposalVersions.proposalId, proposalId),
            eq(
              privateLearningProposalVersions.version,
              proposal.currentVersion,
            ),
          ),
        )
        .limit(1);
      if (!currentVersion) throw new ApplicationError("not_found");
      const operationId = createId();
      const nextVersion = proposal.currentVersion + 1;
      const changedAt = now();
      await transaction.insert(operationReceipts).values({
        id: operationId,
        actorUserId: ownerUserId,
        commandType: editCommand,
        idempotencyKey: rawInput.idempotencyKey,
        requestFingerprint: fingerprint,
        targetId: proposalId,
        resultingVersion: nextVersion,
        committedAt: changedAt,
        fixtureNamespace: options.fixtureNamespace,
      });
      await transaction.insert(privateLearningProposalVersions).values({
        ...currentVersion,
        version: nextVersion,
        exactText: parsed.data.exactText,
        authorType: "owner",
        modelRunId: null,
        operationId,
        createdAt: changedAt,
      });
      await transaction
        .update(privateLearningProposals)
        .set({ currentVersion: nextVersion, updatedAt: changedAt })
        .where(eq(privateLearningProposals.id, proposalId));
      return {
        learning: await readPrivateLearningUsing(
          transaction,
          options.fixtureNamespace,
          ownerUserId,
          caseId,
        ),
        receipt: {
          operationId,
          commandType: editCommand,
          targetId: proposalId,
          resultingVersion: nextVersion,
          idempotencyStatus: "created" as const,
          committedAt: changedAt.toISOString(),
        },
      };
    });
  }

  async function decide(
    ownerUserId: string,
    caseId: string,
    proposalId: string,
    rawInput: DecideInput,
  ) {
    const parsed = decideCommandSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new ApplicationError("invalid_request");
    }
    const fingerprint = perspectiveExchangeFingerprint({
      caseId,
      proposalId,
      ...parsed.data,
    });
    const replay = await replayOperation(
      options.database,
      ownerUserId,
      decideCommand,
      rawInput.idempotencyKey,
      fingerprint,
      caseId,
    );
    if (replay) return replay;
    return options.database.transaction(async (transaction) => {
      await lockCase(transaction, caseId);
      if (parsed.data.decision === "approve")
        await lockOutcome(transaction, ownerUserId, caseId);
      await transaction.execute(sql`
        select id from private_learning_proposals
        where id = ${proposalId}
          and fixture_namespace = ${options.fixtureNamespace}
          and owner_user_id = ${ownerUserId}
          and case_id = ${caseId}
        for update
      `);
      const transactionReplay = await replayOperation(
        transaction,
        ownerUserId,
        decideCommand,
        rawInput.idempotencyKey,
        fingerprint,
        caseId,
      );
      if (transactionReplay) return transactionReplay;
      const [proposal] = await transaction
        .select()
        .from(privateLearningProposals)
        .where(
          and(
            eq(privateLearningProposals.id, proposalId),
            eq(privateLearningProposals.ownerUserId, ownerUserId),
            eq(privateLearningProposals.caseId, caseId),
            eq(
              privateLearningProposals.fixtureNamespace,
              options.fixtureNamespace,
            ),
          ),
        )
        .limit(1);
      if (!proposal) throw new ApplicationError("not_found");
      if (
        proposal.currentVersion !== parsed.data.expectedProposalVersion ||
        proposal.currentStatus !== "draft"
      ) {
        throw new ApplicationError("stale_version");
      }
      const source = requireEligibleSource(
        await sourceUsing(transaction, ownerUserId, caseId),
        proposal.sourceOutcomeVersion,
      );
      if (
        parsed.data.decision === "approve" &&
        source.id !== proposal.sourceOutcomeId
      )
        throw new ApplicationError("stale_version");
      const [currentVersion] = await transaction
        .select()
        .from(privateLearningProposalVersions)
        .where(
          and(
            eq(privateLearningProposalVersions.proposalId, proposalId),
            eq(
              privateLearningProposalVersions.version,
              proposal.currentVersion,
            ),
          ),
        )
        .limit(1);
      if (!currentVersion) throw new ApplicationError("not_found");
      const operationId = createId();
      const nextProposalVersion = proposal.currentVersion + 1;
      const changedAt = now();
      const nextStatus =
        parsed.data.decision === "approve" ? "approved" : "rejected";
      await transaction.insert(operationReceipts).values({
        id: operationId,
        actorUserId: ownerUserId,
        commandType: decideCommand,
        idempotencyKey: rawInput.idempotencyKey,
        requestFingerprint: fingerprint,
        targetId: proposalId,
        resultingVersion: nextProposalVersion,
        committedAt: changedAt,
        fixtureNamespace: options.fixtureNamespace,
      });
      await transaction.insert(privateLearningProposalVersions).values({
        ...currentVersion,
        version: nextProposalVersion,
        status: nextStatus,
        authorType: "owner",
        modelRunId: null,
        operationId,
        createdAt: changedAt,
      });
      await transaction
        .update(privateLearningProposals)
        .set({
          currentVersion: nextProposalVersion,
          currentStatus: nextStatus,
          updatedAt: changedAt,
          resolvedAt: changedAt,
        })
        .where(eq(privateLearningProposals.id, proposalId));

      if (parsed.data.decision === "approve") {
        const [existingMemory] = await transaction
          .select()
          .from(privateMemoryItems)
          .where(
            and(
              eq(privateMemoryItems.fixtureNamespace, options.fixtureNamespace),
              eq(privateMemoryItems.ownerUserId, ownerUserId),
              eq(privateMemoryItems.proposalId, proposalId),
            ),
          )
          .limit(1);
        const itemId = existingMemory?.id ?? createId();
        const nextMemoryVersion = existingMemory
          ? existingMemory.currentVersion + 1
          : 1;
        if (existingMemory) {
          await transaction
            .update(privateMemoryItems)
            .set({
              proposalVersion: nextProposalVersion,
              sourceOutcomeVersion: source.version,
              currentVersion: nextMemoryVersion,
              currentStatus: "active",
              updatedAt: changedAt,
              withdrawnAt: null,
              invalidatedAt: null,
            })
            .where(eq(privateMemoryItems.id, itemId));
        } else {
          await transaction.insert(privateMemoryItems).values({
            id: itemId,
            proposalId,
            proposalVersion: nextProposalVersion,
            caseId,
            ownerUserId,
            sourceOutcomeId: source.id,
            sourceOutcomeVersion: source.version,
            currentVersion: nextMemoryVersion,
            currentStatus: "active",
            createdAt: changedAt,
            updatedAt: changedAt,
            fixtureNamespace: options.fixtureNamespace,
          });
        }
        await transaction.insert(privateMemoryItemVersions).values({
          itemId,
          version: nextMemoryVersion,
          proposalId,
          proposalVersion: nextProposalVersion,
          sourceOutcomeVersion: source.version,
          status: "active",
          exactText: currentVersion.exactText,
          claimType: currentVersion.claimType,
          purpose: privateLearningEffect.purpose,
          duration: privateLearningEffect.duration,
          expectedEffect: privateLearningEffect.expectedEffect,
          operationId,
          createdAt: changedAt,
          fixtureNamespace: options.fixtureNamespace,
        });
      }
      return {
        learning: await readPrivateLearningUsing(
          transaction,
          options.fixtureNamespace,
          ownerUserId,
          caseId,
        ),
        receipt: {
          operationId,
          commandType: decideCommand,
          targetId: proposalId,
          resultingVersion: nextProposalVersion,
          idempotencyStatus: "created" as const,
          committedAt: changedAt.toISOString(),
        },
      };
    });
  }

  async function withdraw(
    ownerUserId: string,
    caseId: string,
    memoryId: string,
    rawInput: WithdrawInput,
  ) {
    const parsed = withdrawCommandSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new ApplicationError("invalid_request");
    }
    const fingerprint = perspectiveExchangeFingerprint({
      caseId,
      memoryId,
      ...parsed.data,
    });
    const replay = await replayOperation(
      options.database,
      ownerUserId,
      withdrawCommand,
      rawInput.idempotencyKey,
      fingerprint,
      caseId,
    );
    if (replay) return replay;
    return options.database.transaction(async (transaction) => {
      await lockCase(transaction, caseId);
      await transaction.execute(sql`
        select id from private_memory_items
        where id = ${memoryId}
          and fixture_namespace = ${options.fixtureNamespace}
          and owner_user_id = ${ownerUserId}
          and case_id = ${caseId}
        for update
      `);
      const transactionReplay = await replayOperation(
        transaction,
        ownerUserId,
        withdrawCommand,
        rawInput.idempotencyKey,
        fingerprint,
        caseId,
      );
      if (transactionReplay) return transactionReplay;
      const [memory] = await transaction
        .select()
        .from(privateMemoryItems)
        .where(
          and(
            eq(privateMemoryItems.id, memoryId),
            eq(privateMemoryItems.ownerUserId, ownerUserId),
            eq(privateMemoryItems.caseId, caseId),
            eq(privateMemoryItems.fixtureNamespace, options.fixtureNamespace),
          ),
        )
        .limit(1);
      if (!memory) throw new ApplicationError("not_found");
      if (
        memory.currentVersion !== parsed.data.expectedMemoryVersion ||
        memory.currentStatus !== "active"
      ) {
        throw new ApplicationError("stale_version");
      }
      const [currentVersion] = await transaction
        .select()
        .from(privateMemoryItemVersions)
        .where(
          and(
            eq(privateMemoryItemVersions.itemId, memoryId),
            eq(privateMemoryItemVersions.version, memory.currentVersion),
          ),
        )
        .limit(1);
      if (!currentVersion) throw new ApplicationError("not_found");
      const operationId = createId();
      const nextVersion = memory.currentVersion + 1;
      const changedAt = now();
      await transaction.insert(operationReceipts).values({
        id: operationId,
        actorUserId: ownerUserId,
        commandType: withdrawCommand,
        idempotencyKey: rawInput.idempotencyKey,
        requestFingerprint: fingerprint,
        targetId: memoryId,
        resultingVersion: nextVersion,
        committedAt: changedAt,
        fixtureNamespace: options.fixtureNamespace,
      });
      await transaction.insert(privateMemoryItemVersions).values({
        ...currentVersion,
        version: nextVersion,
        status: "withdrawn",
        operationId,
        createdAt: changedAt,
      });
      await transaction
        .update(privateMemoryItems)
        .set({
          currentVersion: nextVersion,
          currentStatus: "withdrawn",
          updatedAt: changedAt,
          withdrawnAt: changedAt,
        })
        .where(eq(privateMemoryItems.id, memoryId));
      const proposalNextVersion = memory.proposalVersion + 1;
      const [proposalVersion] = await transaction
        .select()
        .from(privateLearningProposalVersions)
        .where(
          and(
            eq(privateLearningProposalVersions.proposalId, memory.proposalId),
            eq(privateLearningProposalVersions.version, memory.proposalVersion),
          ),
        )
        .limit(1);
      if (proposalVersion) {
        await transaction.insert(privateLearningProposalVersions).values({
          ...proposalVersion,
          version: proposalNextVersion,
          status: "invalidated",
          authorType: "owner",
          modelRunId: null,
          operationId,
          createdAt: changedAt,
        });
        await transaction
          .update(privateLearningProposals)
          .set({
            currentVersion: proposalNextVersion,
            currentStatus: "invalidated",
            updatedAt: changedAt,
            resolvedAt: changedAt,
          })
          .where(eq(privateLearningProposals.id, memory.proposalId));
      }
      return {
        learning: await readPrivateLearningUsing(
          transaction,
          options.fixtureNamespace,
          ownerUserId,
          caseId,
        ),
        receipt: {
          operationId,
          commandType: withdrawCommand,
          targetId: memoryId,
          resultingVersion: nextVersion,
          idempotencyStatus: "created" as const,
          committedAt: changedAt.toISOString(),
        },
      };
    });
  }

  return { getLearning, generate, edit, decide, withdraw };
}

export type PrivateLearningService = ReturnType<
  typeof createPrivateLearningService
>;
