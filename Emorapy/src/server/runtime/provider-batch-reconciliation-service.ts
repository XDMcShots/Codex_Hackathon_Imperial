import { createHash, randomUUID } from "node:crypto";

import { and, asc, eq, sql } from "drizzle-orm";

import {
  freezeProviderBatchManifest,
  providerBatchEndpointClasses,
  providerBatchEvidenceDigest,
  providerBatchEvidenceVersion,
  providerBatchObservationSchema,
  providerBatchReconciliationProfileDigest,
  type ProviderBatchManifestInput,
  type ProviderBatchObservation,
  type ProviderBatchStatus,
} from "@/server/ai/provider-control/provider-batch-reconciliation-profile";
import {
  buildProviderBatchResultPartition,
  ProviderBatchResultPartitionError,
} from "@/server/ai/provider-control/provider-batch-result-partition";
import { contentFreeCanonicalDigest } from "@/server/ai/provider-control/provider-execution-profile";
import {
  providerFilesLifecycleProfileDigest,
  validateProviderFileMetadata,
  type ProviderFileMetadata,
} from "@/server/ai/provider-control/provider-files-lifecycle-profile";
import type { EmorapyDatabase } from "@/server/data/database";
import {
  providerBatchExpectedItems,
  providerBatchFileBindings,
  providerBatchObservations,
  providerBatchOperationBindings,
  providerBatchReconciliationReceipts,
  providerBatchResources,
  providerBatchResultItems,
  providerBudgetReservations,
  providerExposureAttempts,
  providerFileLifecycleEvents,
  providerFileResources,
  providerOperationNodes,
} from "@/server/data/schema/provider-operation";

const terminalStatuses = new Set<ProviderBatchStatus>([
  "failed",
  "completed",
  "expired",
  "cancelled",
]);
const allowedTransitions: Readonly<
  Record<ProviderBatchStatus, readonly ProviderBatchStatus[]>
> = {
  validating: [
    "validating",
    "in_progress",
    "finalizing",
    "completed",
    "expired",
    "failed",
    "cancelling",
    "cancelled",
  ],
  failed: ["failed"],
  in_progress: [
    "in_progress",
    "finalizing",
    "completed",
    "expired",
    "cancelling",
    "cancelled",
  ],
  finalizing: ["finalizing", "completed", "expired", "cancelling", "cancelled"],
  completed: ["completed"],
  expired: ["expired"],
  cancelling: ["cancelling", "cancelled"],
  cancelled: ["cancelled"],
};
export class ProviderBatchReconciliationInvariantError extends Error {
  readonly code: string;

  constructor(code: string) {
    super(code);
    this.name = "ProviderBatchReconciliationInvariantError";
    this.code = code;
  }
}

function fail(code: string): never {
  throw new ProviderBatchReconciliationInvariantError(code);
}

type ServiceOptions = Readonly<{
  database: EmorapyDatabase;
  fixtureNamespace: string;
  now?: () => Date;
  createId?: () => string;
}>;

type DerivedFileInput = Readonly<{
  role: "output" | "error";
  metadata: ProviderFileMetadata;
}>;

function digestRawContent(content: string): string {
  return createHash("sha256").update(content, "utf8").digest("hex");
}

export function createProviderBatchReconciliationService(
  options: ServiceOptions,
) {
  const now = options.now ?? (() => new Date());
  const createId = options.createId ?? randomUUID;

  async function requireBatchAttempt(
    attemptId: string,
    endpointClass: (typeof providerBatchEndpointClasses)[number],
  ) {
    const [row] = await options.database
      .select({
        attempt: providerExposureAttempts,
        node: providerOperationNodes,
        binding: providerBatchOperationBindings,
      })
      .from(providerExposureAttempts)
      .innerJoin(
        providerOperationNodes,
        and(
          eq(providerOperationNodes.nodeId, providerExposureAttempts.nodeId),
          eq(providerOperationNodes.graphId, providerExposureAttempts.graphId),
          eq(
            providerOperationNodes.fixtureNamespace,
            providerExposureAttempts.fixtureNamespace,
          ),
        ),
      )
      .innerJoin(
        providerBatchOperationBindings,
        and(
          eq(
            providerBatchOperationBindings.nodeId,
            providerExposureAttempts.nodeId,
          ),
          eq(
            providerBatchOperationBindings.graphId,
            providerExposureAttempts.graphId,
          ),
          eq(
            providerBatchOperationBindings.fixtureNamespace,
            providerExposureAttempts.fixtureNamespace,
          ),
        ),
      )
      .where(
        and(
          eq(
            providerExposureAttempts.fixtureNamespace,
            options.fixtureNamespace,
          ),
          eq(providerExposureAttempts.attemptId, attemptId),
        ),
      )
      .limit(1);
    if (
      !row ||
      row.node.endpointClass !== endpointClass ||
      row.binding.reconciliationProfileDigest !==
        providerBatchReconciliationProfileDigest ||
      row.attempt.providerBatchReconciliationProfileDigest !==
        providerBatchReconciliationProfileDigest
    ) {
      fail("provider_batch_attempt_not_bound");
    }
    return row;
  }

  async function requireBatchResource(resourceId: string) {
    const [resource] = await options.database
      .select()
      .from(providerBatchResources)
      .where(
        and(
          eq(providerBatchResources.fixtureNamespace, options.fixtureNamespace),
          eq(providerBatchResources.resourceId, resourceId),
        ),
      )
      .limit(1);
    if (!resource) fail("provider_batch_resource_missing");
    return resource;
  }

  function validateObservationAgainstResource(
    observation: ProviderBatchObservation,
    resource: typeof providerBatchResources.$inferSelect,
  ) {
    if (
      observation.providerBatchId !== resource.providerBatchId ||
      observation.endpoint !== resource.endpoint ||
      observation.completionWindow !== resource.completionWindow ||
      observation.model !== resource.requestedModel ||
      observation.requestCounts.total !== resource.expectedItemCount ||
      observation.createdAt.getTime() !==
        resource.providerCreatedAt.getTime() ||
      observation.expiresAt.getTime() !== resource.providerExpiresAt.getTime()
    ) {
      fail("provider_batch_observation_identity_mismatch");
    }
  }

  return {
    async recordCreatedBatch(
      input: Readonly<{
        attemptId: string;
        inputFileResourceId: string;
        manifest: ProviderBatchManifestInput;
        observation: ProviderBatchObservation;
      }>,
    ) {
      const frozen = freezeProviderBatchManifest(input.manifest);
      const observation = providerBatchObservationSchema.parse(
        input.observation,
      );
      const origin = await requireBatchAttempt(
        input.attemptId,
        "batches_create",
      );
      if (
        origin.attempt.providerOutcome !== "completed" ||
        origin.attempt.validationOutcome !== "validated" ||
        origin.attempt.publicationOutcome !== "withheld" ||
        !["validating", "in_progress"].includes(observation.status)
      ) {
        fail("provider_batch_create_attempt_not_validated");
      }

      return options.database.transaction(async (transaction) => {
        const [inputFile] = await transaction
          .select()
          .from(providerFileResources)
          .where(
            and(
              eq(
                providerFileResources.fixtureNamespace,
                options.fixtureNamespace,
              ),
              eq(providerFileResources.resourceId, input.inputFileResourceId),
            ),
          )
          .limit(1);
        if (
          !inputFile ||
          inputFile.graphId !== origin.attempt.graphId ||
          inputFile.role !== "input" ||
          inputFile.providerFileId !== observation.inputFileId ||
          inputFile.artifactDigest !== frozen.manifest.inputArtifactDigest ||
          inputFile.lifecycleProfileDigest !==
            providerFilesLifecycleProfileDigest
        ) {
          fail("provider_batch_input_file_not_admissible");
        }
        const [contentEvidence] = await transaction
          .select({ eventId: providerFileLifecycleEvents.eventId })
          .from(providerFileLifecycleEvents)
          .where(
            and(
              eq(
                providerFileLifecycleEvents.fixtureNamespace,
                options.fixtureNamespace,
              ),
              eq(providerFileLifecycleEvents.resourceId, inputFile.resourceId),
              eq(providerFileLifecycleEvents.eventType, "content_ingested"),
            ),
          )
          .limit(1);
        const [reservation] = await transaction
          .select()
          .from(providerBudgetReservations)
          .where(
            and(
              eq(
                providerBudgetReservations.fixtureNamespace,
                options.fixtureNamespace,
              ),
              eq(providerBudgetReservations.graphId, origin.attempt.graphId),
            ),
          )
          .limit(1);
        if (
          !contentEvidence ||
          !reservation ||
          origin.node.worstCaseInputTokens !==
            frozen.manifest.budget.worstCaseInputTokens ||
          origin.node.worstCaseOutputTokens !==
            frozen.manifest.budget.worstCaseOutputTokens ||
          origin.node.worstCaseNanoUsd !==
            frozen.manifest.budget.worstCaseNanoUsd ||
          reservation.reservedInputTokens < origin.node.worstCaseInputTokens ||
          reservation.reservedOutputTokens <
            origin.node.worstCaseOutputTokens ||
          reservation.reservedNanoUsd < origin.node.worstCaseNanoUsd ||
          observation.model !== frozen.manifest.requestedModel ||
          observation.requestCounts.total !== frozen.manifest.customIds.length
        ) {
          fail("provider_batch_manifest_not_admissible");
        }
        const resourceId = createId();
        const [resource] = await transaction
          .insert(providerBatchResources)
          .values({
            resourceId,
            graphId: origin.attempt.graphId,
            originAttemptId: origin.attempt.attemptId,
            inputFileResourceId: inputFile.resourceId,
            providerBatchId: observation.providerBatchId,
            manifestDigest: frozen.digest,
            reconciliationProfileDigest:
              providerBatchReconciliationProfileDigest,
            providerExecutionProfileDigest:
              frozen.manifest.providerExecutionProfileDigest,
            modelMappingDigest: frozen.manifest.modelMappingDigest,
            requestedModel: frozen.manifest.requestedModel,
            endpoint: frozen.manifest.endpoint,
            completionWindow: frozen.manifest.completionWindow,
            outputExpirySeconds: frozen.manifest.outputExpiresAfter.seconds,
            candidateManifestDigest: frozen.manifest.candidateManifestDigest,
            waveDigest: frozen.manifest.waveDigest,
            expectedCustomIdsDigest: frozen.expectedCustomIdsDigest,
            expectedItemCount: frozen.manifest.customIds.length,
            worstCaseInputTokens: frozen.manifest.budget.worstCaseInputTokens,
            worstCaseOutputTokens: frozen.manifest.budget.worstCaseOutputTokens,
            worstCaseNanoUsd: frozen.manifest.budget.worstCaseNanoUsd,
            providerCreatedAt: observation.createdAt,
            providerExpiresAt: observation.expiresAt,
            createdAt: now(),
            fixtureNamespace: options.fixtureNamespace,
          })
          .onConflictDoNothing()
          .returning();
        if (!resource) fail("provider_batch_registration_conflict");
        await transaction.insert(providerBatchExpectedItems).values(
          frozen.manifest.customIds.map((customId, ordinal) => ({
            itemId: createId(),
            batchResourceId: resource.resourceId,
            customId,
            ordinal,
            fixtureNamespace: options.fixtureNamespace,
          })),
        );
        const evidenceDigest = providerBatchEvidenceDigest({
          version: providerBatchEvidenceVersion,
          eventType: "batch_created",
          batchResourceId: resource.resourceId,
          manifestDigest: resource.manifestDigest,
          status: observation.status,
          requestCounts: observation.requestCounts,
        });
        await transaction.insert(providerBatchObservations).values({
          observationId: createId(),
          batchResourceId: resource.resourceId,
          attemptId: origin.attempt.attemptId,
          status: observation.status,
          totalCount: observation.requestCounts.total,
          completedCount: observation.requestCounts.completed,
          failedCount: observation.requestCounts.failed,
          outputProviderFileId: observation.outputFileId,
          errorProviderFileId: observation.errorFileId,
          evidenceDigest,
          observedAt: now(),
          fixtureNamespace: options.fixtureNamespace,
        });
        return resource;
      });
    },

    async recordObservation(
      input: Readonly<{
        attemptId: string;
        batchResourceId: string;
        endpointClass: "batches_retrieve" | "batches_cancel";
        observation: ProviderBatchObservation;
        derivedFiles?: readonly DerivedFileInput[];
      }>,
    ) {
      const observation = providerBatchObservationSchema.parse(
        input.observation,
      );
      const [attempt, resource] = await Promise.all([
        requireBatchAttempt(input.attemptId, input.endpointClass),
        requireBatchResource(input.batchResourceId),
      ]);
      if (
        attempt.attempt.graphId !== resource.graphId ||
        attempt.attempt.providerOutcome !== "completed" ||
        attempt.attempt.validationOutcome !== "validated" ||
        (input.endpointClass === "batches_cancel" &&
          !["cancelling", "cancelled"].includes(observation.status))
      ) {
        fail("provider_batch_observation_attempt_not_validated");
      }
      validateObservationAgainstResource(observation, resource);

      return options.database.transaction(async (transaction) => {
        await transaction.execute(sql`
          select resource_id
          from provider_batch_resources
          where fixture_namespace = ${options.fixtureNamespace}
            and resource_id = ${resource.resourceId}
          for update
        `);
        const [existingReceipt] = await transaction
          .select({
            batchResourceId:
              providerBatchReconciliationReceipts.batchResourceId,
          })
          .from(providerBatchReconciliationReceipts)
          .where(
            and(
              eq(
                providerBatchReconciliationReceipts.fixtureNamespace,
                options.fixtureNamespace,
              ),
              eq(
                providerBatchReconciliationReceipts.batchResourceId,
                resource.resourceId,
              ),
            ),
          )
          .limit(1);
        if (existingReceipt) fail("provider_batch_already_reconciled");
        const observations = await transaction
          .select()
          .from(providerBatchObservations)
          .where(
            and(
              eq(
                providerBatchObservations.fixtureNamespace,
                options.fixtureNamespace,
              ),
              eq(
                providerBatchObservations.batchResourceId,
                resource.resourceId,
              ),
            ),
          )
          .orderBy(asc(providerBatchObservations.observedAt));
        const previous = observations.at(-1);
        if (
          !previous ||
          !allowedTransitions[previous.status as ProviderBatchStatus].includes(
            observation.status,
          )
        ) {
          fail("provider_batch_status_transition_invalid");
        }
        if (
          !terminalStatuses.has(observation.status) &&
          (observation.outputFileId !== null ||
            observation.errorFileId !== null)
        ) {
          fail("provider_batch_nonterminal_file_identity");
        }
        const derivedByRole = new Map(
          (input.derivedFiles ?? []).map((file) => [file.role, file]),
        );
        if (
          derivedByRole.size !== (input.derivedFiles ?? []).length ||
          (observation.outputFileId !== null) !== derivedByRole.has("output") ||
          (observation.errorFileId !== null) !== derivedByRole.has("error")
        ) {
          fail("provider_batch_derived_file_set_mismatch");
        }
        const observationId = createId();
        const observedAt = new Date(
          Math.max(now().getTime(), previous.observedAt.getTime() + 1),
        );
        const evidenceDigest = providerBatchEvidenceDigest({
          version: providerBatchEvidenceVersion,
          eventType: "batch_observed",
          batchResourceId: resource.resourceId,
          status: observation.status,
          requestCounts: observation.requestCounts,
          outputProviderFileIdDigest: observation.outputFileId
            ? contentFreeCanonicalDigest(
                "emorapy.provider_file_id.v1",
                observation.outputFileId,
              )
            : null,
          errorProviderFileIdDigest: observation.errorFileId
            ? contentFreeCanonicalDigest(
                "emorapy.provider_file_id.v1",
                observation.errorFileId,
              )
            : null,
        });
        const [stored] = await transaction
          .insert(providerBatchObservations)
          .values({
            observationId,
            batchResourceId: resource.resourceId,
            attemptId: attempt.attempt.attemptId,
            status: observation.status,
            totalCount: observation.requestCounts.total,
            completedCount: observation.requestCounts.completed,
            failedCount: observation.requestCounts.failed,
            outputProviderFileId: observation.outputFileId,
            errorProviderFileId: observation.errorFileId,
            evidenceDigest,
            observedAt,
            fixtureNamespace: options.fixtureNamespace,
          })
          .onConflictDoNothing()
          .returning();
        if (!stored) fail("provider_batch_observation_conflict");
        for (const role of ["output", "error"] as const) {
          const derived = derivedByRole.get(role);
          if (!derived) continue;
          let metadata: ProviderFileMetadata;
          try {
            metadata = validateProviderFileMetadata(derived.metadata, role);
          } catch {
            fail("provider_batch_derived_file_metadata_invalid");
          }
          const expectedId =
            role === "output"
              ? observation.outputFileId
              : observation.errorFileId;
          if (metadata.providerFileId !== expectedId) {
            fail("provider_batch_derived_file_identity_mismatch");
          }
          const fileResourceId = createId();
          const [fileResource] = await transaction
            .insert(providerFileResources)
            .values({
              resourceId: fileResourceId,
              graphId: resource.graphId,
              originAttemptId: attempt.attempt.attemptId,
              providerFileId: metadata.providerFileId,
              role,
              artifactKey: `batch_${role}`,
              artifactDigest: providerBatchEvidenceDigest({
                manifestDigest: resource.manifestDigest,
                role,
                providerFileId: metadata.providerFileId,
              }),
              filename: metadata.filename,
              bytes: metadata.bytes,
              providerCreatedAt: metadata.createdAt,
              providerExpiresAt: metadata.expiresAt,
              lifecycleProfileDigest: providerFilesLifecycleProfileDigest,
              createdAt: now(),
              fixtureNamespace: options.fixtureNamespace,
            })
            .returning();
          if (!fileResource) fail("provider_batch_derived_file_conflict");
          await transaction.insert(providerBatchFileBindings).values({
            resourceId: fileResource.resourceId,
            batchResourceId: resource.resourceId,
            observationId,
            role,
            fixtureNamespace: options.fixtureNamespace,
          });
        }
        return stored;
      });
    },

    async reconcileTerminalResult(
      input: Readonly<{
        batchResourceId: string;
        outputContent?: string;
        errorContent?: string;
      }>,
    ) {
      const resource = await requireBatchResource(input.batchResourceId);
      return options.database.transaction(async (transaction) => {
        await transaction.execute(sql`
          select resource_id
          from provider_batch_resources
          where fixture_namespace = ${options.fixtureNamespace}
            and resource_id = ${resource.resourceId}
          for update
        `);
        const observations = await transaction
          .select()
          .from(providerBatchObservations)
          .where(
            and(
              eq(
                providerBatchObservations.fixtureNamespace,
                options.fixtureNamespace,
              ),
              eq(
                providerBatchObservations.batchResourceId,
                resource.resourceId,
              ),
            ),
          )
          .orderBy(asc(providerBatchObservations.observedAt));
        const terminal = observations.at(-1);
        if (
          !terminal ||
          !terminalStatuses.has(terminal.status as ProviderBatchStatus)
        ) {
          fail("provider_batch_terminal_observation_missing");
        }
        const expected = await transaction
          .select()
          .from(providerBatchExpectedItems)
          .where(
            and(
              eq(
                providerBatchExpectedItems.fixtureNamespace,
                options.fixtureNamespace,
              ),
              eq(
                providerBatchExpectedItems.batchResourceId,
                resource.resourceId,
              ),
            ),
          )
          .orderBy(asc(providerBatchExpectedItems.ordinal));
        const bindings = await transaction
          .select({
            binding: providerBatchFileBindings,
            resource: providerFileResources,
          })
          .from(providerBatchFileBindings)
          .innerJoin(
            providerFileResources,
            eq(
              providerFileResources.resourceId,
              providerBatchFileBindings.resourceId,
            ),
          )
          .where(
            and(
              eq(
                providerBatchFileBindings.fixtureNamespace,
                options.fixtureNamespace,
              ),
              eq(
                providerBatchFileBindings.batchResourceId,
                resource.resourceId,
              ),
            ),
          );
        const contentByRole = new Map<"output" | "error", string>([
          ...(input.outputContent === undefined
            ? []
            : [["output", input.outputContent] as const]),
          ...(input.errorContent === undefined
            ? []
            : [["error", input.errorContent] as const]),
        ]);
        if (
          bindings.length !== contentByRole.size ||
          bindings.some(
            ({ binding }) =>
              !contentByRole.has(binding.role as "output" | "error"),
          )
        ) {
          fail("provider_batch_result_file_set_mismatch");
        }
        for (const { binding, resource: fileResource } of bindings) {
          const role = binding.role as "output" | "error";
          const content = contentByRole.get(role)!;
          const [event] = await transaction
            .select()
            .from(providerFileLifecycleEvents)
            .where(
              and(
                eq(
                  providerFileLifecycleEvents.fixtureNamespace,
                  options.fixtureNamespace,
                ),
                eq(
                  providerFileLifecycleEvents.resourceId,
                  fileResource.resourceId,
                ),
                eq(providerFileLifecycleEvents.eventType, "content_ingested"),
              ),
            )
            .limit(1);
          const lineCount =
            content.length === 0
              ? 0
              : content.split("\n").filter((line) => line.length > 0).length;
          if (
            !event ||
            event.contentDigest !== digestRawContent(content) ||
            event.contentBytes !== Buffer.byteLength(content, "utf8") ||
            event.lineCount !== lineCount
          ) {
            fail("provider_batch_result_content_not_ingested");
          }
        }
        let partition: ReturnType<typeof buildProviderBatchResultPartition>;
        try {
          partition = buildProviderBatchResultPartition({
            expectedCustomIds: expected.map((item) => item.customId),
            status: terminal.status as
              "failed" | "completed" | "expired" | "cancelled",
            completedCount: terminal.completedCount,
            failedCount: terminal.failedCount,
            outputContent: input.outputContent ?? "",
            errorContent: input.errorContent ?? "",
          });
        } catch (error) {
          if (error instanceof ProviderBatchResultPartitionError) {
            fail(error.code);
          }
          throw error;
        }
        const evidenceDigest = providerBatchEvidenceDigest({
          version: providerBatchEvidenceVersion,
          batchResourceId: resource.resourceId,
          observationId: terminal.observationId,
          status: terminal.status,
          partitionDigest: partition.partitionDigest,
        });
        const [receipt] = await transaction
          .insert(providerBatchReconciliationReceipts)
          .values({
            batchResourceId: resource.resourceId,
            observationId: terminal.observationId,
            status: terminal.status,
            outputCount: partition.outputCount,
            errorCount: partition.errorCount,
            blockedCount: partition.blockedCount,
            partitionDigest: partition.partitionDigest,
            evidenceDigest,
            decision: "reconciled_exactly_once",
            createdAt: now(),
            fixtureNamespace: options.fixtureNamespace,
          })
          .onConflictDoNothing()
          .returning();
        if (!receipt) fail("provider_batch_reconciliation_conflict");
        await transaction.insert(providerBatchResultItems).values(
          partition.resultItems.map((item) => ({
            itemId: createId(),
            batchResourceId: resource.resourceId,
            ...item,
            fixtureNamespace: options.fixtureNamespace,
          })),
        );
        return { receipt, resultItems: partition.resultItems } as const;
      });
    },
  };
}
