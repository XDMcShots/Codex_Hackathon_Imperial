import { createHash, randomUUID } from "node:crypto";

import { and, asc, eq, sql } from "drizzle-orm";
import { z } from "zod";

import type { ModelAdapter } from "@/server/ai/adapter/model-adapter";
import type { livingMemoryLearningOutputSchema } from "@/server/ai/contracts/output/private-task-outputs";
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
  livingMemoryLearningCandidates,
  livingMemoryLearningRunResults,
  privateModelMessageDependencies,
  privateModelRuns,
} from "@/server/data/schema";
import { ApplicationError } from "@/shared/contracts/application-error";

import type { createLivingMemoryItemService } from "./living-memory-item-service";
import { loadEligibleLivingMemoryCheckpointUsing } from "./living-memory-learning-checkpoint";
import { materializeLivingMemoryLearningCandidatesUsing } from "./living-memory-learning-materialization";
import { livingMemoryExtractionPolicyVersion } from "./living-memory-learning-policy";
import { extractPrivateLivingMemoryCheckpointRequestSchema } from "./living-memory-request-schemas";

type Options = Readonly<{
  database: EmorapyDatabase;
  fixtureNamespace: string;
  enabled: boolean;
  items: Pick<
    ReturnType<typeof createLivingMemoryItemService>,
    "createInTransaction"
  >;
  now?: () => Date;
  createId?: () => string;
  modelAdapterFactory?: (fixture: FakeModelFixtureId) => ModelAdapter;
  modelInputVNextExecutionAdmission?: ModelInputVNextExecutionAdmission;
  forbiddenOutputCanaries?: readonly string[];
}>;

type Transaction = Parameters<Parameters<EmorapyDatabase["transaction"]>[0]>[0];
type LearningOutput = z.infer<typeof livingMemoryLearningOutputSchema>;
type CheckpointInput = z.input<
  typeof extractPrivateLivingMemoryCheckpointRequestSchema
> &
  Readonly<{ idempotencyKey: string; fixture?: FakeModelFixtureId }>;

const commandSchema = extractPrivateLivingMemoryCheckpointRequestSchema.extend({
  idempotencyKey: z.string().regex(/^[A-Za-z0-9_-]{8,128}$/),
  fixture: z.enum(fakeModelFixtureIds).optional(),
});
const taskId = "AI-PRI-MEMORY-001" as const;
const taskVersion = "1.0.0" as const;
const promptVersion = "p1" as const;
const schemaVersion = "1" as const;
function sha256(value: unknown) {
  const serialized = typeof value === "string" ? value : JSON.stringify(value);
  return createHash("sha256").update(serialized, "utf8").digest("hex");
}

export function createLivingMemoryLearningService(options: Options) {
  const now = options.now ?? (() => new Date());
  const createId = options.createId ?? randomUUID;
  const modelAdapterFactory =
    options.modelAdapterFactory ??
    ((fixture: FakeModelFixtureId) => createFakeModelAdapter({ fixture }));
  const admission =
    options.modelInputVNextExecutionAdmission ??
    disabledModelInputVNextExecutionAdmission;

  async function existingRunUsing(
    database: EmorapyDatabase | Transaction,
    ownerUserId: string,
    idempotencyKey: string,
  ) {
    const [run] = await database
      .select()
      .from(privateModelRuns)
      .where(
        and(
          eq(privateModelRuns.fixtureNamespace, options.fixtureNamespace),
          eq(privateModelRuns.ownerUserId, ownerUserId),
          eq(privateModelRuns.taskId, taskId),
          eq(privateModelRuns.idempotencyKey, idempotencyKey),
        ),
      )
      .limit(1);
    return run ?? null;
  }

  async function readRunViewUsing(
    database: EmorapyDatabase | Transaction,
    run: typeof privateModelRuns.$inferSelect,
    requestFingerprint: string,
  ) {
    const [result] = await database
      .select()
      .from(livingMemoryLearningRunResults)
      .where(eq(livingMemoryLearningRunResults.runId, run.id))
      .limit(1);
    if (!result) {
      if (run.failureKind === "pending_execution") {
        throw new ApplicationError("retryable_failure");
      }
      throw new ApplicationError("internal_failure");
    }
    if (result.requestFingerprint !== requestFingerprint) {
      throw new ApplicationError("duplicate_mismatch");
    }
    const candidates = await database
      .select()
      .from(livingMemoryLearningCandidates)
      .where(eq(livingMemoryLearningCandidates.runId, run.id))
      .orderBy(asc(livingMemoryLearningCandidates.ordinal));
    return {
      run: {
        id: run.id,
        status: run.status,
        failureKind: run.failureKind,
        completedAt: run.completedAt?.toISOString() ?? null,
      },
      candidates,
      idempotencyStatus: "replayed" as const,
    };
  }

  async function reserveRun(
    ownerUserId: string,
    request: z.infer<typeof extractPrivateLivingMemoryCheckpointRequestSchema>,
    idempotencyKey: string,
    requestFingerprint: string,
  ) {
    return options.database.transaction(async (transaction) => {
      const prior = await existingRunUsing(
        transaction,
        ownerUserId,
        idempotencyKey,
      );
      if (prior) {
        return {
          kind: "existing" as const,
          view: await readRunViewUsing(transaction, prior, requestFingerprint),
        };
      }
      const checkpoint = await loadEligibleLivingMemoryCheckpointUsing(
        transaction,
        {
          fixtureNamespace: options.fixtureNamespace,
          ownerUserId,
          request,
          lock: true,
        },
      );
      const runId = createId();
      const startedAt = now();
      await transaction.insert(privateModelRuns).values({
        id: runId,
        threadId: request.threadId,
        ownerUserId,
        sourceMessageId: request.checkpointMessageId,
        taskId,
        taskVersion,
        promptVersion,
        schemaVersion,
        idempotencyKey,
        inputManifestHash: checkpoint.inputManifestHash,
        status: "withheld",
        failureKind: "pending_execution",
        returnedModel: null,
        latencyMs: null,
        createdAt: startedAt,
        startedAt,
        completedAt: null,
        fixtureNamespace: options.fixtureNamespace,
      });
      await transaction.insert(privateModelMessageDependencies).values(
        checkpoint.sources.map((source, ordinal) => ({
          runId,
          messageId: source.id,
          messageVersion: source.version,
          ordinal,
          contentHash: source.contentHash,
          fixtureNamespace: options.fixtureNamespace,
        })),
      );
      return { kind: "reserved" as const, runId, checkpoint };
    });
  }

  async function currentCheckpointAuthority(
    ownerUserId: string,
    request: z.infer<typeof extractPrivateLivingMemoryCheckpointRequestSchema>,
    inputManifestHash: string,
  ) {
    try {
      const checkpoint = await loadEligibleLivingMemoryCheckpointUsing(
        options.database,
        {
          fixtureNamespace: options.fixtureNamespace,
          ownerUserId,
          request,
          lock: false,
        },
      );
      return {
        authorityVersion: checkpoint.authorityVersion,
        contextStatus:
          checkpoint.inputManifestHash === inputManifestHash
            ? ("active" as const)
            : ("revoked" as const),
      };
    } catch {
      return {
        authorityVersion: request.expectedAuthorityVersion,
        contextStatus: "revoked" as const,
      };
    }
  }

  async function finalizeRun(
    ownerUserId: string,
    runId: string,
    request: z.infer<typeof extractPrivateLivingMemoryCheckpointRequestSchema>,
    requestFingerprint: string,
    reservedManifestHash: string,
    execution: Awaited<ReturnType<typeof executeModelTask>>,
  ) {
    return options.database.transaction(async (transaction) => {
      await transaction.execute(sql`
        select id from private_model_runs
        where fixture_namespace = ${options.fixtureNamespace}
          and id = ${runId}
          and owner_user_id = ${ownerUserId}
        for update
      `);
      const [run] = await transaction
        .select()
        .from(privateModelRuns)
        .where(
          and(
            eq(privateModelRuns.fixtureNamespace, options.fixtureNamespace),
            eq(privateModelRuns.id, runId),
            eq(privateModelRuns.ownerUserId, ownerUserId),
            eq(privateModelRuns.taskId, taskId),
          ),
        )
        .limit(1);
      if (!run) throw new ApplicationError("not_found");
      if (run.failureKind !== "pending_execution") {
        return readRunViewUsing(transaction, run, requestFingerprint);
      }

      let currentCheckpoint: Awaited<
        ReturnType<typeof loadEligibleLivingMemoryCheckpointUsing>
      > | null = null;
      try {
        currentCheckpoint = await loadEligibleLivingMemoryCheckpointUsing(
          transaction,
          {
            fixtureNamespace: options.fixtureNamespace,
            ownerUserId,
            request,
            lock: true,
          },
        );
      } catch {
        currentCheckpoint = null;
      }
      const authorityCurrent =
        currentCheckpoint?.inputManifestHash === reservedManifestHash;
      const validated =
        execution.status === "validated" &&
        execution.routingSignal === null &&
        authorityCurrent;
      const failureKind = validated
        ? null
        : execution.status === "withheld"
          ? execution.failureKind
          : execution.routingSignal
            ? "private_safety_check_requested"
            : "authority_changed";
      const completedAt = now();
      await transaction
        .update(privateModelRuns)
        .set({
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
          completedAt,
        })
        .where(eq(privateModelRuns.id, runId));

      const output =
        validated && execution.status === "validated"
          ? (execution.output as LearningOutput)
          : null;
      await transaction.insert(livingMemoryLearningRunResults).values({
        runId,
        ownerUserId,
        checkpointSourceMessageId: request.checkpointMessageId,
        extractionPolicyVersion: livingMemoryExtractionPolicyVersion,
        requestFingerprint,
        outputHash: sha256(output ?? { failureKind }),
        candidateCount: output?.candidates.length ?? 0,
        createdAt: completedAt,
        fixtureNamespace: options.fixtureNamespace,
      });

      if (!output || !currentCheckpoint) {
        const [terminalRun] = await transaction
          .select()
          .from(privateModelRuns)
          .where(eq(privateModelRuns.id, runId))
          .limit(1);
        if (!terminalRun) throw new ApplicationError("internal_failure");
        return {
          ...(await readRunViewUsing(
            transaction,
            terminalRun,
            requestFingerprint,
          )),
          idempotencyStatus: "created" as const,
        };
      }

      await materializeLivingMemoryLearningCandidatesUsing(
        transaction,
        {
          fixtureNamespace: options.fixtureNamespace,
          items: options.items,
          createId,
        },
        {
          ownerUserId,
          runId,
          candidates: output.candidates,
          sources: currentCheckpoint.sources,
          completedAt,
        },
      );

      const [terminalRun] = await transaction
        .select()
        .from(privateModelRuns)
        .where(eq(privateModelRuns.id, runId))
        .limit(1);
      if (!terminalRun) throw new ApplicationError("internal_failure");
      return {
        ...(await readRunViewUsing(
          transaction,
          terminalRun,
          requestFingerprint,
        )),
        idempotencyStatus: "created" as const,
      };
    });
  }

  async function extractCheckpoint(
    ownerUserId: string,
    rawInput: CheckpointInput,
  ) {
    if (!options.enabled) throw new ApplicationError("forbidden");
    const parsed = commandSchema.safeParse(rawInput);
    if (!parsed.success) throw new ApplicationError("invalid_request");
    const { idempotencyKey, fixture, ...request } = parsed.data;
    const requestFingerprint = sha256({
      ...request,
      sourceMessageIds: [...request.sourceMessageIds].sort(),
    });

    const prior = await existingRunUsing(
      options.database,
      ownerUserId,
      idempotencyKey,
    );
    if (prior) {
      return readRunViewUsing(options.database, prior, requestFingerprint);
    }

    const reservation = await reserveRun(
      ownerUserId,
      request,
      idempotencyKey,
      requestFingerprint,
    );
    if (reservation.kind === "existing") return reservation.view;

    const execution = await executeModelTask({
      admission,
      createAdapter: () => modelAdapterFactory(fixture ?? "success"),
      request: {
        taskId,
        taskVersion,
        promptVersion,
        schemaVersion,
        operationId: reservation.runId,
        principalScope: `owner:${ownerUserId}`,
        purpose: "living_memory_extraction",
        locale: "en",
        sourceManifest: reservation.checkpoint.sources.map((source) => ({
          sourceId: source.id,
          sourceVersion: source.version,
          authority: "owner_private" as const,
        })),
        content: reservation.checkpoint.sources.map((source) => ({
          sourceId: source.id,
          text: source.content,
        })),
        requestedLivingMemoryEffect: {
          policyVersion: livingMemoryExtractionPolicyVersion,
          target: "owner_private",
          purpose: "personal_model_maintenance",
          maxCandidates: 4,
        },
        currentState: {
          authorityVersion: reservation.checkpoint.authorityVersion,
          contextStatus: "active",
          charterMode: null,
        },
        constraints: {
          allowedProposedActions: ["review_proposal", "continue_without_ai"],
          prohibitedEffects: [
            "authorize",
            "consent",
            "share",
            "diagnose",
            "transition_state",
            "notify",
          ],
        },
      },
      forbiddenOutputCanaries: options.forbiddenOutputCanaries ?? [],
      readCurrentAuthority: () =>
        currentCheckpointAuthority(
          ownerUserId,
          request,
          reservation.checkpoint.inputManifestHash,
        ),
    });

    return finalizeRun(
      ownerUserId,
      reservation.runId,
      request,
      requestFingerprint,
      reservation.checkpoint.inputManifestHash,
      execution,
    );
  }

  return { extractCheckpoint };
}
