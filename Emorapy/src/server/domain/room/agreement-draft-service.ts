import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";

import { and, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";

import type { ModelAdapter } from "@/server/ai/adapter/model-adapter";
import { applicationErrorForModelTaskFailure } from "@/server/ai/contracts/model-task-failure";
import { agreementProposalOutputSchema } from "@/server/ai/contracts/output/shared-task-outputs";
import { modelTaskRegistry } from "@/server/ai/contracts/task-registry";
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
  agreementDraftRuns,
  agreements,
  agreementVersions,
  decisionCoreManifestItems,
  decisionCoreManifests,
  operationReceipts,
  protocolModules,
  repairCases,
  roomCharterVersions,
  roomDomainEvents,
} from "@/server/data/schema";
import { readAgreementUsing } from "@/server/domain/room/agreement-read-model";
import { compileAgreementDecisionCore } from "@/server/domain/room/decision-core-compiler";
import { authorizeRoomUsing } from "@/server/domain/room/room-service";
import { roomAgreementDraftRequestSchema } from "@/server/domain/room/room-request-schemas";
import { readCurrentSharedFrameUsing } from "@/server/domain/room/shared-frame-read-model";
import { ApplicationError } from "@/shared/contracts/application-error";
import { getSharedAiSourceTimeEnvironment } from "@/server/config/shared-ai-source-time-environment";
import {
  createSharedModelExecutionReadinessResolver,
  type SharedModelExecutionReadinessResolver,
} from "@/server/runtime/shared-model-execution-readiness";
import {
  agreementDraftRequestFingerprint,
  readAgreementDraftAdmissionUsing,
} from "@/server/domain/room/agreement-draft-admission";

type Options = Readonly<{
  database: EmorapyDatabase;
  fixtureNamespace: string;
  now?: () => Date;
  monotonicNow?: () => number;
  createId?: () => string;
  modelAdapterFactory?: (fixture: FakeModelFixtureId) => ModelAdapter;
  modelInputVNextExecutionAdmission?: ModelInputVNextExecutionAdmission;
  forbiddenOutputCanaries?: readonly string[];
  sharedModelExecutionReadiness?: SharedModelExecutionReadinessResolver;
}>;

const inputSchema = roomAgreementDraftRequestSchema.extend({
  idempotencyKey: z.string().regex(/^[A-Za-z0-9_-]{8,128}$/),
  fixture: z
    .enum([
      "success",
      "refusal",
      "invalid_schema",
      "extra_effect_field",
      "wrong_provenance",
      "hidden_content_canary",
      "timeout",
      "rate_limited",
      "delayed_success",
      "revoked_context",
      "safety_signal",
    ])
    .optional(),
});
const commandType = "agreement.generate_draft";

function failureError(kind: string) {
  if (
    kind === "max_output_tokens" ||
    kind === "max_output_tokens_exhausted" ||
    kind === "max_output_tokens_retry_budget_exhausted"
  )
    return new ApplicationError("model_output_limit");
  if (kind === "safety_signal") return new ApplicationError("safety_hold");
  return applicationErrorForModelTaskFailure(kind);
}

async function readAuthority(
  database:
    | EmorapyDatabase
    | Parameters<Parameters<EmorapyDatabase["transaction"]>[0]>[0],
  options: Options,
  actorUserId: string,
  caseId: string,
) {
  const room = await authorizeRoomUsing(
    database,
    options.fixtureNamespace,
    actorUserId,
    caseId,
  );
  const charters = await database
    .select()
    .from(roomCharterVersions)
    .where(
      and(
        eq(roomCharterVersions.caseId, caseId),
        inArray(roomCharterVersions.status, ["effective", "pending"]),
        eq(roomCharterVersions.fixtureNamespace, options.fixtureNamespace),
      ),
    );
  const charter = charters.find((item) => item.status === "effective");
  const pendingCharter = charters.find((item) => item.status === "pending");
  const frame = await readCurrentSharedFrameUsing(
    database,
    options.fixtureNamespace,
    caseId,
  );
  const [aggregate] = await database
    .select()
    .from(agreements)
    .where(
      and(
        eq(agreements.caseId, caseId),
        eq(agreements.fixtureNamespace, options.fixtureNamespace),
      ),
    )
    .limit(1);
  const [exchange] = await database
    .select({ status: protocolModules.status })
    .from(protocolModules)
    .where(
      and(
        eq(protocolModules.caseId, caseId),
        eq(protocolModules.moduleType, "perspective_exchange"),
        eq(protocolModules.fixtureNamespace, options.fixtureNamespace),
      ),
    )
    .limit(1);
  return {
    room,
    charter: charter ?? null,
    pendingCharter: pendingCharter ?? null,
    frame,
    aggregate: aggregate ?? null,
    exchange: exchange ?? null,
  };
}

function assertExpected(
  authority: Awaited<ReturnType<typeof readAuthority>>,
  input: z.infer<typeof inputSchema>,
) {
  if (
    authority.room.roomVersion !== input.expectedRoomVersion ||
    !authority.charter ||
    authority.pendingCharter ||
    authority.charter.version !== input.expectedCharterVersion ||
    authority.charter.mode === "listen" ||
    !authority.frame ||
    authority.aggregate?.pendingVersion != null ||
    (authority.exchange &&
      ["offered", "active"].includes(authority.exchange.status)) ||
    (authority.aggregate?.latestVersion ?? 0) !==
      input.expectedLatestAgreementVersion ||
    (authority.aggregate?.pendingVersion ?? null) !==
      input.expectedPendingAgreementVersion ||
    (authority.aggregate?.activeVersion ?? null) !==
      input.expectedActiveAgreementVersion
  ) {
    throw new ApplicationError("stale_version");
  }
}

export function createAgreementDraftService(options: Options) {
  const now = options.now ?? (() => new Date());
  const monotonicNow = options.monotonicNow ?? (() => performance.now());
  const createId = options.createId ?? randomUUID;
  const modelAdapterFactory =
    options.modelAdapterFactory ??
    ((fixture: FakeModelFixtureId) => createFakeModelAdapter({ fixture }));
  const modelInputVNextExecutionAdmission =
    options.modelInputVNextExecutionAdmission ??
    disabledModelInputVNextExecutionAdmission;
  const readModelReadiness =
    options.sharedModelExecutionReadiness ??
    createSharedModelExecutionReadinessResolver({
      provider: "fake",
      database: options.database,
      fixtureNamespace: options.fixtureNamespace,
      sourceTimeEnvironment: getSharedAiSourceTimeEnvironment(),
    });

  async function replay(
    actorUserId: string,
    caseId: string,
    key: string,
    requestFingerprint: string,
  ) {
    const [run] = await options.database
      .select()
      .from(agreementDraftRuns)
      .where(
        and(
          eq(agreementDraftRuns.actorUserId, actorUserId),
          eq(agreementDraftRuns.caseId, caseId),
          eq(agreementDraftRuns.idempotencyKey, key),
          eq(agreementDraftRuns.fixtureNamespace, options.fixtureNamespace),
        ),
      )
      .limit(1);
    if (!run) return null;
    await authorizeRoomUsing(
      options.database,
      options.fixtureNamespace,
      actorUserId,
      caseId,
    );
    if (run.requestFingerprint !== requestFingerprint)
      throw new ApplicationError("duplicate_mismatch");
    if (run.status === "pending") throw new ApplicationError("conflict");
    if (run.status === "withheld")
      throw failureError(run.failureKind ?? "invalid_output_schema");
    const agreement = await readAgreementUsing(
      options.database,
      options.fixtureNamespace,
      actorUserId,
      caseId,
      now(),
    );
    if (!agreement?.id) throw new ApplicationError("internal_failure");
    return {
      agreement,
      receipt: {
        operationId: run.id,
        commandType,
        targetId: agreement.id,
        resultingVersion: agreement.latestVersion,
        idempotencyStatus: "replayed" as const,
        committedAt: run.completedAt!.toISOString(),
      },
    };
  }

  async function markWithheld(runId: string, failureKind: string) {
    await options.database
      .update(agreementDraftRuns)
      .set({ status: "withheld", failureKind, completedAt: now() })
      .where(
        and(
          eq(agreementDraftRuns.id, runId),
          eq(agreementDraftRuns.status, "pending"),
          eq(agreementDraftRuns.fixtureNamespace, options.fixtureNamespace),
        ),
      );
  }

  async function generate(
    actorUserId: string,
    caseId: string,
    rawInput: z.input<typeof inputSchema>,
  ) {
    const parsed = inputSchema.safeParse(rawInput);
    if (!parsed.success) throw new ApplicationError("invalid_request");
    const input = parsed.data;
    const requestFingerprint = agreementDraftRequestFingerprint(caseId, input);
    const existing = await replay(
      actorUserId,
      caseId,
      input.idempotencyKey,
      requestFingerprint,
    );
    if (existing) return existing;
    // Readiness may use the connection pool. Resolve it before holding a
    // transaction connection, but disclose denial only after authorization.
    const executionReadiness = await readModelReadiness("AI-SHR-AGREEMENT-001");
    const prepared = await options.database.transaction(async (transaction) => {
      await lockRelationshipAuthorityForCaseUsing(
        transaction,
        options.fixtureNamespace,
        caseId,
      );
      await transaction.execute(
        sql`select id from repair_cases where id = ${caseId} and fixture_namespace = ${options.fixtureNamespace} for update`,
      );
      const [transactionExisting] = await transaction
        .select({
          requestFingerprint: agreementDraftRuns.requestFingerprint,
          status: agreementDraftRuns.status,
        })
        .from(agreementDraftRuns)
        .where(
          and(
            eq(agreementDraftRuns.actorUserId, actorUserId),
            eq(agreementDraftRuns.caseId, caseId),
            eq(agreementDraftRuns.idempotencyKey, input.idempotencyKey),
            eq(agreementDraftRuns.fixtureNamespace, options.fixtureNamespace),
          ),
        )
        .limit(1);
      const authority = await readAuthority(
        transaction,
        options,
        actorUserId,
        caseId,
      );
      if (transactionExisting) {
        if (transactionExisting.requestFingerprint !== requestFingerprint) {
          throw new ApplicationError("duplicate_mismatch");
        }
        throw new ApplicationError("conflict");
      }
      assertExpected(authority, input);
      if (!executionReadiness.ready) {
        throw new ApplicationError("model_unavailable");
      }
      const runId = createId();
      const compiled = compileAgreementDecisionCore({
        operationId: runId,
        caseId,
        roomVersion: authority.room.roomVersion,
        charterVersion: authority.charter!.version,
        charterMode: authority.charter!.mode,
        currentFrameId: authority.frame!.id,
        currentFrameVersion: authority.frame!.version,
        currentFrameManifestHash: authority.frame!.manifestHash,
        sources: authority.frame!.sources,
      });
      if (
        await readAgreementDraftAdmissionUsing(transaction, {
          fixtureNamespace: options.fixtureNamespace,
          actorUserId,
          caseId,
          requestFingerprint,
          manifestHash: compiled.manifestHash,
        })
      ) {
        throw new ApplicationError("conflict");
      }
      const manifestId = createId();
      const currentTime = now();
      await transaction.insert(decisionCoreManifests).values({
        id: manifestId,
        caseId,
        operationId: runId,
        taskId: "AI-SHR-AGREEMENT-001",
        roomVersion: authority.room.roomVersion,
        charterVersionId: authority.charter!.id,
        charterVersion: authority.charter!.version,
        charterMode: authority.charter!.mode,
        manifestHash: compiled.manifestHash,
        createdByUserId: actorUserId,
        createdAt: currentTime,
        fixtureNamespace: options.fixtureNamespace,
      });
      await transaction.insert(decisionCoreManifestItems).values(
        compiled.items.map((item) => ({
          manifestId,
          ordinal: item.ordinal,
          subjectType: "shared_claim" as const,
          sourceId: item.sourceId,
          sourceVersion: item.sourceVersion,
          sourceUserId: item.sourceUserId,
          claimId: item.claimId,
          claimVersion: item.claimVersion,
          roomMessageId: null,
          authority: item.authority,
          contentHash: item.contentHash,
        })),
      );
      const configuration = modelTaskRegistry["AI-SHR-AGREEMENT-001"];
      await transaction.insert(agreementDraftRuns).values({
        id: runId,
        caseId,
        actorUserId,
        idempotencyKey: input.idempotencyKey,
        requestFingerprint,
        manifestId,
        taskVersion: configuration.taskVersion,
        promptVersion: configuration.promptVersion,
        schemaVersion: configuration.schemaVersion,
        status: "pending",
        createdAt: currentTime,
        fixtureNamespace: options.fixtureNamespace,
      });
      return {
        runId,
        manifestId,
        manifestHash: compiled.manifestHash,
        request: compiled.request,
      };
    });
    const configuration = modelTaskRegistry["AI-SHR-AGREEMENT-001"];
    const retryConfiguration = configuration.outputTokenRetry;
    let adapter: ModelAdapter | null = null;
    const createAdapter = () => {
      adapter ??= modelAdapterFactory(input.fixture ?? "success");
      return adapter;
    };
    const forbiddenOutputCanaries = options.forbiddenOutputCanaries ?? [
      "missing-test-canary",
    ];
    const readExecutionAuthority = async () => {
      try {
        const current = await readAuthority(
          options.database,
          options,
          actorUserId,
          caseId,
        );
        return {
          authorityVersion: current.room.roomVersion,
          contextStatus:
            current.charter &&
            !current.pendingCharter &&
            current.charter.version === input.expectedCharterVersion &&
            current.charter.mode !== "listen" &&
            current.frame
              ? ("active" as const)
              : ("revoked" as const),
        };
      } catch {
        return {
          authorityVersion: input.expectedRoomVersion + 1,
          contextStatus: "revoked" as const,
        };
      }
    };
    const executionStartedAt = monotonicNow();
    let execution = await executeModelTask({
      admission: modelInputVNextExecutionAdmission,
      createAdapter,
      request: prepared.request,
      forbiddenOutputCanaries,
      readCurrentAuthority: readExecutionAuthority,
    });

    if (
      execution.status === "withheld" &&
      execution.failureKind === "max_output_tokens" &&
      retryConfiguration
    ) {
      const retryAuthority = await readAuthority(
        options.database,
        options,
        actorUserId,
        caseId,
      );
      try {
        assertExpected(retryAuthority, input);
      } catch (error) {
        await markWithheld(prepared.runId, "authority_changed");
        throw error;
      }
      const current = compileAgreementDecisionCore({
        operationId: prepared.runId,
        caseId,
        roomVersion: retryAuthority.room.roomVersion,
        charterVersion: retryAuthority.charter!.version,
        charterMode: retryAuthority.charter!.mode,
        currentFrameId: retryAuthority.frame!.id,
        currentFrameVersion: retryAuthority.frame!.version,
        currentFrameManifestHash: retryAuthority.frame!.manifestHash,
        sources: retryAuthority.frame!.sources,
      });
      if (current.manifestHash !== prepared.manifestHash) {
        await markWithheld(prepared.runId, "authority_changed");
        throw new ApplicationError("stale_version");
      }
      const remainingTimeoutMs =
        retryConfiguration.totalTimeoutMs -
        (monotonicNow() - executionStartedAt);
      if (remainingTimeoutMs < 5_000) {
        await markWithheld(
          prepared.runId,
          "max_output_tokens_retry_budget_exhausted",
        );
        throw new ApplicationError("model_output_limit");
      }
      execution = await executeModelTask({
        admission: modelInputVNextExecutionAdmission,
        createAdapter,
        request: prepared.request,
        forbiddenOutputCanaries,
        readCurrentAuthority: readExecutionAuthority,
        invocationOptions: {
          attemptNumber: retryConfiguration.maxAttempts,
          maxOutputTokens: retryConfiguration.maxOutputTokens,
        },
        timeoutMs: Math.min(configuration.timeoutMs, remainingTimeoutMs),
      });
    }

    if (execution.status === "withheld") {
      const failureKind =
        execution.failureKind === "max_output_tokens"
          ? "max_output_tokens_exhausted"
          : execution.failureKind;
      await markWithheld(prepared.runId, failureKind);
      throw failureError(failureKind);
    }
    if (execution.routingSignal) {
      await markWithheld(prepared.runId, "safety_signal");
      throw new ApplicationError("safety_hold");
    }
    const parsedOutput = agreementProposalOutputSchema.safeParse(
      execution.output,
    );
    if (!parsedOutput.success || parsedOutput.data.proposals.length !== 1) {
      await markWithheld(prepared.runId, "invalid_output_schema");
      throw new ApplicationError("invalid_model_output");
    }
    const output = parsedOutput.data;
    const committed = await options.database.transaction(
      async (transaction) => {
        await lockRelationshipAuthorityForCaseUsing(
          transaction,
          options.fixtureNamespace,
          caseId,
        );
        await transaction.execute(
          sql`select id from repair_cases where id = ${caseId} and fixture_namespace = ${options.fixtureNamespace} for update`,
        );
        const authority = await readAuthority(
          transaction,
          options,
          actorUserId,
          caseId,
        );
        try {
          assertExpected(authority, input);
        } catch {
          return null;
        }
        const current = compileAgreementDecisionCore({
          operationId: prepared.runId,
          caseId,
          roomVersion: authority.room.roomVersion,
          charterVersion: authority.charter!.version,
          charterMode: authority.charter!.mode,
          currentFrameId: authority.frame!.id,
          currentFrameVersion: authority.frame!.version,
          currentFrameManifestHash: authority.frame!.manifestHash,
          sources: authority.frame!.sources,
        });
        if (current.manifestHash !== prepared.manifestHash) return null;
        const currentTime = now();
        const agreementId = authority.aggregate?.id ?? createId();
        const version = (authority.aggregate?.latestVersion ?? 0) + 1;
        const proposal = output.proposals[0]!;
        await transaction.insert(operationReceipts).values({
          id: prepared.runId,
          actorUserId,
          commandType,
          idempotencyKey: input.idempotencyKey,
          requestFingerprint,
          targetId: agreementId,
          resultingVersion: version,
          committedAt: currentTime,
          fixtureNamespace: options.fixtureNamespace,
        });
        if (!authority.aggregate) {
          await transaction.insert(agreements).values({
            id: agreementId,
            caseId,
            latestVersion: 0,
            createdAt: currentTime,
            updatedAt: currentTime,
            fixtureNamespace: options.fixtureNamespace,
          });
        }
        await transaction.insert(agreementVersions).values({
          agreementId,
          version,
          caseId,
          status: "proposed",
          exactText: proposal.exactText,
          purpose: output.userVisibleText,
          responsibilityKind: "both",
          responsibleUserId: null,
          responsibilities: proposal.responsibilities,
          expectedAction: proposal.expectedAction,
          trigger: proposal.trigger,
          exceptions: proposal.exceptions,
          fallback:
            "If the action is not possible, name that limitation when reasonably able.",
          reviewCondition: proposal.reviewCondition,
          unresolvedItems: output.unresolvedItems,
          sourceFrameId: authority.frame!.id,
          sourceFrameVersion: authority.frame!.version,
          sourceManifestHash: authority.frame!.manifestHash,
          authorKind: "ai_draft",
          proposerUserId: null,
          aiRunId: prepared.runId,
          supersedesVersion:
            authority.aggregate && authority.aggregate.latestVersion > 0
              ? authority.aggregate.latestVersion
              : null,
          operationId: prepared.runId,
          createdAt: currentTime,
          fixtureNamespace: options.fixtureNamespace,
        });
        await transaction
          .update(agreements)
          .set({
            latestVersion: version,
            pendingVersion: version,
            updatedAt: currentTime,
          })
          .where(eq(agreements.id, agreementId));
        await transaction
          .update(agreementDraftRuns)
          .set({
            status: "validated",
            output,
            returnedModel: execution.returnedModel,
            latencyMs: execution.latencyMs,
            completedAt: currentTime,
          })
          .where(
            and(
              eq(agreementDraftRuns.id, prepared.runId),
              eq(agreementDraftRuns.status, "pending"),
            ),
          );
        const roomVersion = authority.room.roomVersion + 1;
        await transaction
          .update(repairCases)
          .set({ version: roomVersion, updatedAt: currentTime })
          .where(
            and(
              eq(repairCases.id, caseId),
              eq(repairCases.version, authority.room.roomVersion),
              eq(repairCases.fixtureNamespace, options.fixtureNamespace),
            ),
          );
        await transaction.insert(roomDomainEvents).values({
          id: createId(),
          caseId,
          agreementId,
          eventType: "room_agreement.changed",
          roomVersion,
          createdAt: currentTime,
          fixtureNamespace: options.fixtureNamespace,
        });
        return { agreementId, version, committedAt: currentTime };
      },
    );
    if (!committed) {
      await markWithheld(prepared.runId, "authority_changed");
      throw new ApplicationError("retryable_failure");
    }
    const agreement = await readAgreementUsing(
      options.database,
      options.fixtureNamespace,
      actorUserId,
      caseId,
      committed.committedAt,
    );
    if (!agreement) throw new ApplicationError("internal_failure");
    return {
      agreement,
      receipt: {
        operationId: prepared.runId,
        commandType,
        targetId: committed.agreementId,
        resultingVersion: committed.version,
        idempotencyStatus: "created" as const,
        committedAt: committed.committedAt.toISOString(),
      },
    };
  }
  return { generate };
}
