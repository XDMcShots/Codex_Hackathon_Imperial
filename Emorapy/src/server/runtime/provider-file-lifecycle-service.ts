import { randomUUID } from "node:crypto";

import { and, eq } from "drizzle-orm";
import { z } from "zod";

import {
  providerFileEvidenceDigest,
  providerFilesEndpointClasses,
  providerFilesLifecycleEvidenceVersion,
  providerFilesLifecycleProfileDigest,
  validateProviderFileMetadata,
  type ProviderFileMetadata,
} from "@/server/ai/provider-control/provider-files-lifecycle-profile";
import { contentFreeCanonicalDigest } from "@/server/ai/provider-control/provider-execution-profile";
import type { EmorapyDatabase } from "@/server/data/database";
import {
  providerExposureAttempts,
  providerFileInventoryReceipts,
  providerFileLifecycleEvents,
  providerFileResources,
  providerOperationNodes,
} from "@/server/data/schema/provider-operation";

const digestSchema = z.string().regex(/^[a-f0-9]{64}$/);
const artifactKeySchema = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[a-z0-9]+(?:_[a-z0-9]+)*$/);
const providerFileIdSchema = z
  .string()
  .min(1)
  .max(256)
  .regex(/^file-[A-Za-z0-9][A-Za-z0-9_-]*$/);
const safePositiveInteger = z
  .number()
  .int()
  .min(1)
  .max(Number.MAX_SAFE_INTEGER);

export class ProviderFileLifecycleInvariantError extends Error {
  readonly code: string;

  constructor(code: string) {
    super(code);
    this.name = "ProviderFileLifecycleInvariantError";
    this.code = code;
  }
}

function fail(code: string): never {
  throw new ProviderFileLifecycleInvariantError(code);
}

type ServiceOptions = Readonly<{
  database: EmorapyDatabase;
  fixtureNamespace: string;
  now?: () => Date;
  createId?: () => string;
}>;

export function createProviderFileLifecycleService(options: ServiceOptions) {
  const now = options.now ?? (() => new Date());
  const createId = options.createId ?? randomUUID;

  async function requireFileAttempt(
    attemptId: string,
    endpointClass: (typeof providerFilesEndpointClasses)[number],
  ) {
    const [row] = await options.database
      .select({
        attempt: providerExposureAttempts,
        node: providerOperationNodes,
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
      row.attempt.providerFilesLifecycleProfileDigest !==
        providerFilesLifecycleProfileDigest
    ) {
      fail("provider_file_attempt_not_bound");
    }
    return row;
  }

  async function requireResource(resourceId: string) {
    const [resource] = await options.database
      .select()
      .from(providerFileResources)
      .where(
        and(
          eq(providerFileResources.fixtureNamespace, options.fixtureNamespace),
          eq(providerFileResources.resourceId, resourceId),
        ),
      )
      .limit(1);
    if (!resource) fail("provider_file_resource_missing");
    return resource;
  }

  async function deletionEvents(resourceId: string) {
    const events = await options.database
      .select()
      .from(providerFileLifecycleEvents)
      .where(
        and(
          eq(
            providerFileLifecycleEvents.fixtureNamespace,
            options.fixtureNamespace,
          ),
          eq(providerFileLifecycleEvents.resourceId, resourceId),
        ),
      );
    return events.filter((event) =>
      ["deletion_confirmed", "deletion_unknown"].includes(event.eventType),
    );
  }

  return {
    async recordCreatedInputFile(
      input: Readonly<{
        attemptId: string;
        artifactKey: string;
        artifactDigest: string;
        metadata: ProviderFileMetadata;
      }>,
    ) {
      const parsed = z
        .object({
          attemptId: z.uuid(),
          artifactKey: artifactKeySchema,
          artifactDigest: digestSchema,
        })
        .strict()
        .safeParse({
          attemptId: input.attemptId,
          artifactKey: input.artifactKey,
          artifactDigest: input.artifactDigest,
        });
      if (!parsed.success) fail("provider_file_registration_invalid");
      let metadata: ProviderFileMetadata;
      try {
        metadata = validateProviderFileMetadata(input.metadata, "input");
      } catch {
        fail("provider_file_metadata_invalid");
      }
      const origin = await requireFileAttempt(input.attemptId, "files_create");
      if (
        origin.attempt.providerOutcome !== "completed" ||
        origin.attempt.validationOutcome !== "validated" ||
        origin.attempt.publicationOutcome !== "withheld"
      ) {
        fail("provider_file_create_attempt_not_validated");
      }
      const [resource] = await options.database
        .insert(providerFileResources)
        .values({
          resourceId: createId(),
          graphId: origin.attempt.graphId,
          originAttemptId: origin.attempt.attemptId,
          providerFileId: metadata.providerFileId,
          role: "input",
          artifactKey: parsed.data.artifactKey,
          artifactDigest: parsed.data.artifactDigest,
          filename: metadata.filename,
          bytes: metadata.bytes,
          providerCreatedAt: metadata.createdAt,
          providerExpiresAt: metadata.expiresAt,
          lifecycleProfileDigest: providerFilesLifecycleProfileDigest,
          createdAt: now(),
          fixtureNamespace: options.fixtureNamespace,
        })
        .onConflictDoNothing()
        .returning();
      if (!resource) fail("provider_file_registration_conflict");
      return resource;
    },

    async recordContentIngested(
      input: Readonly<{
        attemptId: string;
        resourceId: string;
        contentDigest: string;
        contentBytes: number;
        lineCount: number;
      }>,
    ) {
      const parsed = z
        .object({
          attemptId: z.uuid(),
          resourceId: z.uuid(),
          contentDigest: digestSchema,
          contentBytes: safePositiveInteger.max(209_715_200),
          lineCount: safePositiveInteger.max(50_000),
        })
        .strict()
        .safeParse(input);
      if (!parsed.success) fail("provider_file_content_evidence_invalid");
      const [attempt, resource] = await Promise.all([
        requireFileAttempt(parsed.data.attemptId, "files_content"),
        requireResource(parsed.data.resourceId),
      ]);
      if (
        attempt.attempt.graphId !== resource.graphId ||
        attempt.attempt.providerOutcome !== "completed" ||
        attempt.attempt.validationOutcome !== "validated" ||
        parsed.data.contentBytes !== resource.bytes ||
        (resource.role === "input" &&
          parsed.data.contentDigest !== resource.artifactDigest) ||
        (await deletionEvents(resource.resourceId)).length > 0
      ) {
        fail("provider_file_content_evidence_not_admissible");
      }
      const evidenceDigest = providerFileEvidenceDigest({
        version: providerFilesLifecycleEvidenceVersion,
        eventType: "content_ingested",
        resourceId: resource.resourceId,
        artifactDigest: resource.artifactDigest,
        contentDigest: parsed.data.contentDigest,
        contentBytes: parsed.data.contentBytes,
        lineCount: parsed.data.lineCount,
      });
      const [event] = await options.database
        .insert(providerFileLifecycleEvents)
        .values({
          eventId: createId(),
          resourceId: resource.resourceId,
          attemptId: attempt.attempt.attemptId,
          eventType: "content_ingested",
          evidenceDigest,
          contentDigest: parsed.data.contentDigest,
          contentBytes: parsed.data.contentBytes,
          lineCount: parsed.data.lineCount,
          createdAt: now(),
          fixtureNamespace: options.fixtureNamespace,
        })
        .onConflictDoNothing()
        .returning();
      if (!event) fail("provider_file_content_evidence_conflict");
      return event;
    },

    async recordDeletionOutcome(
      input: Readonly<{
        attemptId: string;
        resourceId: string;
      }>,
    ) {
      const parsed = z
        .object({ attemptId: z.uuid(), resourceId: z.uuid() })
        .strict()
        .safeParse(input);
      if (!parsed.success) fail("provider_file_deletion_evidence_invalid");
      const [attempt, resource] = await Promise.all([
        requireFileAttempt(parsed.data.attemptId, "files_delete"),
        requireResource(parsed.data.resourceId),
      ]);
      if (
        attempt.attempt.graphId !== resource.graphId ||
        (await deletionEvents(resource.resourceId)).length > 0
      ) {
        fail("provider_file_deletion_evidence_not_admissible");
      }
      let eventType: "deletion_confirmed" | "deletion_unknown";
      if (
        attempt.attempt.providerOutcome === "completed" &&
        attempt.attempt.validationOutcome === "validated"
      ) {
        eventType = "deletion_confirmed";
      } else if (
        attempt.attempt.providerOutcome === "delivery_unknown" &&
        attempt.attempt.validationOutcome === "rejected"
      ) {
        eventType = "deletion_unknown";
      } else {
        fail("provider_file_deletion_attempt_not_terminal");
      }
      const evidenceDigest = providerFileEvidenceDigest({
        version: providerFilesLifecycleEvidenceVersion,
        eventType,
        resourceId: resource.resourceId,
        providerFileIdDigest: contentFreeCanonicalDigest(
          "emorapy.provider_file_id.v1",
          resource.providerFileId,
        ),
      });
      const [event] = await options.database
        .insert(providerFileLifecycleEvents)
        .values({
          eventId: createId(),
          resourceId: resource.resourceId,
          attemptId: attempt.attempt.attemptId,
          eventType,
          evidenceDigest,
          contentDigest: null,
          contentBytes: null,
          lineCount: null,
          createdAt: now(),
          fixtureNamespace: options.fixtureNamespace,
        })
        .onConflictDoNothing()
        .returning();
      if (!event) fail("provider_file_deletion_evidence_conflict");
      return event;
    },

    async reconcileFinalInventory(
      input: Readonly<{
        attemptId: string;
        observedProviderFileIds: readonly string[];
        pageCount: number;
        paginationComplete: boolean;
      }>,
    ) {
      const parsed = z
        .object({
          attemptId: z.uuid(),
          observedProviderFileIds: z.array(providerFileIdSchema).max(50_000),
          pageCount: safePositiveInteger,
          paginationComplete: z.boolean(),
        })
        .strict()
        .safeParse(input);
      if (!parsed.success) fail("provider_file_inventory_evidence_invalid");
      const attempt = await requireFileAttempt(
        parsed.data.attemptId,
        "files_list",
      );
      if (
        attempt.attempt.providerOutcome !== "completed" ||
        attempt.attempt.validationOutcome !== "validated"
      ) {
        fail("provider_file_inventory_attempt_not_validated");
      }
      const resources = await options.database
        .select()
        .from(providerFileResources)
        .where(
          eq(providerFileResources.fixtureNamespace, options.fixtureNamespace),
        );
      const events = await options.database
        .select()
        .from(providerFileLifecycleEvents)
        .where(
          eq(
            providerFileLifecycleEvents.fixtureNamespace,
            options.fixtureNamespace,
          ),
        );
      const deletedResourceIds = new Set(
        events
          .filter((event) => event.eventType === "deletion_confirmed")
          .map((event) => event.resourceId),
      );
      const expectedActiveIds = resources
        .filter((resource) => !deletedResourceIds.has(resource.resourceId))
        .map((resource) => resource.providerFileId)
        .sort();
      const observedIds = [
        ...new Set(parsed.data.observedProviderFileIds),
      ].sort();
      if (observedIds.length !== parsed.data.observedProviderFileIds.length) {
        fail("provider_file_inventory_duplicate_id");
      }
      const declaredIds = new Set(
        resources.map((resource) => resource.providerFileId),
      );
      const observedSet = new Set(observedIds);
      const undeclaredCount = observedIds.filter(
        (providerFileId) => !declaredIds.has(providerFileId),
      ).length;
      const missingCount = expectedActiveIds.filter(
        (providerFileId) => !observedSet.has(providerFileId),
      ).length;
      const reconciled =
        parsed.data.paginationComplete &&
        expectedActiveIds.length === 0 &&
        observedIds.length === 0 &&
        undeclaredCount === 0 &&
        missingCount === 0;
      const expectedActiveDigest = contentFreeCanonicalDigest(
        "emorapy.provider_file_inventory_expected.v1",
        expectedActiveIds,
      );
      const observedDigest = contentFreeCanonicalDigest(
        "emorapy.provider_file_inventory_observed.v1",
        observedIds,
      );
      const decision = reconciled
        ? "reconciled_absent"
        : "rejected_inventory_drift";
      const evidenceDigest = providerFileEvidenceDigest({
        version: providerFilesLifecycleEvidenceVersion,
        decision,
        expectedActiveDigest,
        observedDigest,
        expectedCount: expectedActiveIds.length,
        observedCount: observedIds.length,
        undeclaredCount,
        missingCount,
        pageCount: parsed.data.pageCount,
        paginationComplete: parsed.data.paginationComplete,
      });
      const [receipt] = await options.database
        .insert(providerFileInventoryReceipts)
        .values({
          attemptId: attempt.attempt.attemptId,
          lifecycleProfileDigest: providerFilesLifecycleProfileDigest,
          expectedActiveDigest,
          observedDigest,
          expectedCount: expectedActiveIds.length,
          observedCount: observedIds.length,
          undeclaredCount,
          missingCount,
          pageCount: parsed.data.pageCount,
          paginationState: parsed.data.paginationComplete
            ? "complete"
            : "incomplete",
          decision,
          evidenceDigest,
          createdAt: now(),
          fixtureNamespace: options.fixtureNamespace,
        })
        .onConflictDoNothing()
        .returning();
      if (!receipt) fail("provider_file_inventory_evidence_conflict");
      return receipt;
    },
  };
}
