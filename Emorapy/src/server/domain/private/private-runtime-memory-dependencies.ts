import { isDeepStrictEqual } from "node:util";

import { and, asc, eq } from "drizzle-orm";
import { z } from "zod";

import {
  isWellFormedUnicode,
  sha256Utf8,
} from "@/server/ai/contracts/model-input-vnext-primitives";
import {
  privateMemoryProjectionSchema,
  type PrivateMemoryProjection,
} from "@/server/ai/conversation-runtime/contracts/context";
import type { EmorapyDatabase } from "@/server/data/database";
import { privateModelMemoryDependencies } from "@/server/data/schema/memory";
import { privateModelRuns } from "@/server/data/schema/private";
import {
  privateMemoryItemVersions,
  privateMemoryItems,
} from "@/server/data/schema/memory";
import {
  privateLearningEffect,
  privateMemoryClaimTypes,
} from "@/shared/contracts/memory";

type Transaction = Parameters<Parameters<EmorapyDatabase["transaction"]>[0]>[0];

const nonemptyTextSchema = z.string().min(1);
const uuidSchema = z.string().uuid();
const positiveSafeIntegerSchema = z
  .number()
  .int()
  .positive()
  .refine(Number.isSafeInteger);
const digestSchema = z.string().regex(/^[a-f0-9]{64}$/);

const memoryProjectionsSchema = z
  .array(privateMemoryProjectionSchema)
  .superRefine((projections, context) => {
    const ids = projections.map(({ id }) => id);
    if (new Set(ids).size !== ids.length) {
      context.addIssue({
        code: "custom",
        path: [],
        message: "Memory dependency ids must be unique.",
      });
    }
  });

const capturedMemoryInputSchema = z
  .object({
    fixtureNamespace: nonemptyTextSchema.max(128),
    ownerUserId: uuidSchema,
    threadId: uuidSchema,
    operationId: uuidSchema,
    startedAt: z.date().nullable(),
  })
  .strict();

const inputSchema = z
  .object({
    fixtureNamespace: nonemptyTextSchema.max(128),
    ownerUserId: uuidSchema,
    threadId: uuidSchema,
    operationId: uuidSchema,
    startedAt: z.date().nullable(),
    capture: z.boolean(),
    memoryProjections: memoryProjectionsSchema,
  })
  .strict();

export type CaptureOrMatchPrivateRuntimeMemoryDependenciesInput = Readonly<
  Omit<z.infer<typeof inputSchema>, "memoryProjections"> & {
    memoryProjections: readonly PrivateMemoryProjection[];
  }
>;

export type PrivateRuntimeMemoryDependencyBindingResult = Readonly<{
  status: "captured" | "matched" | "changed" | "unavailable";
}>;

type CapturedInput = Readonly<{
  fixtureNamespace: string;
  ownerUserId: string;
  threadId: string;
  operationId: string;
  startedAt: Date;
  capture: boolean;
  memoryProjections: readonly PrivateMemoryProjection[];
}>;

type DependencyIdentity = Readonly<{ itemId: string; itemVersion: number }>;

export type ReadPrivateRuntimeCapturedMemoryInput = Readonly<{
  fixtureNamespace: string;
  ownerUserId: string;
  threadId: string;
  operationId: string;
  startedAt: Date | null;
}>;

export type PrivateRuntimeCapturedMemoryResult = Readonly<
  | {
      status: "available";
      memoryProjections: readonly PrivateMemoryProjection[];
    }
  | { status: "unavailable" }
>;

type CapturedMemoryIdentity = Readonly<{
  fixtureNamespace: string;
  ownerUserId: string;
  threadId: string;
  operationId: string;
  startedAt: Date;
}>;

function captureMemoryIdentity(input: unknown): CapturedMemoryIdentity | null {
  try {
    const parsed = capturedMemoryInputSchema.safeParse(input);
    if (!parsed.success || parsed.data.startedAt === null) return null;
    return {
      fixtureNamespace: parsed.data.fixtureNamespace,
      ownerUserId: parsed.data.ownerUserId,
      threadId: parsed.data.threadId,
      operationId: parsed.data.operationId,
      startedAt: new Date(parsed.data.startedAt.getTime()),
    };
  } catch {
    return null;
  }
}

function captureInput(input: unknown): CapturedInput | null {
  try {
    const parsed = inputSchema.safeParse(input);
    if (!parsed.success || parsed.data.startedAt === null) return null;
    return {
      fixtureNamespace: parsed.data.fixtureNamespace,
      ownerUserId: parsed.data.ownerUserId,
      threadId: parsed.data.threadId,
      operationId: parsed.data.operationId,
      startedAt: new Date(parsed.data.startedAt.getTime()),
      capture: parsed.data.capture,
      memoryProjections: parsed.data.memoryProjections,
    };
  } catch {
    return null;
  }
}

function dependencyIdentities(
  projections: readonly PrivateMemoryProjection[],
): readonly DependencyIdentity[] {
  return projections
    .map(({ id, version }) => ({ itemId: id, itemVersion: version }))
    .sort((left, right) => left.itemId.localeCompare(right.itemId));
}

export async function captureOrMatchPrivateRuntimeMemoryDependenciesUsing(
  transaction: Transaction,
  untrustedInput: CaptureOrMatchPrivateRuntimeMemoryDependenciesInput,
): Promise<PrivateRuntimeMemoryDependencyBindingResult> {
  const input = captureInput(untrustedInput);
  if (input === null) return { status: "unavailable" };
  if (
    input.memoryProjections.some(
      (projection) => projection.ownerId !== input.ownerUserId,
    )
  ) {
    return { status: "changed" };
  }

  try {
    const [run] = await transaction
      .select({
        fixtureNamespace: privateModelRuns.fixtureNamespace,
        ownerUserId: privateModelRuns.ownerUserId,
        threadId: privateModelRuns.threadId,
        taskId: privateModelRuns.taskId,
        status: privateModelRuns.status,
        failureKind: privateModelRuns.failureKind,
        startedAt: privateModelRuns.startedAt,
        completedAt: privateModelRuns.completedAt,
        inputManifestHash: privateModelRuns.inputManifestHash,
      })
      .from(privateModelRuns)
      .where(
        and(
          eq(privateModelRuns.fixtureNamespace, input.fixtureNamespace),
          eq(privateModelRuns.ownerUserId, input.ownerUserId),
          eq(privateModelRuns.threadId, input.threadId),
          eq(privateModelRuns.id, input.operationId),
        ),
      )
      .for("update")
      .limit(1);
    if (
      !run ||
      run.fixtureNamespace !== input.fixtureNamespace ||
      run.ownerUserId !== input.ownerUserId ||
      run.threadId !== input.threadId ||
      run.taskId !== "AI-PRI-CONVERSE-001" ||
      run.status !== "withheld" ||
      run.failureKind !== "pending_execution" ||
      !(run.startedAt instanceof Date) ||
      run.startedAt.getTime() !== input.startedAt.getTime() ||
      run.completedAt !== null
    ) {
      return { status: "unavailable" };
    }

    const storedRows = await transaction
      .select({
        runId: privateModelMemoryDependencies.runId,
        itemId: privateModelMemoryDependencies.itemId,
        itemVersion: privateModelMemoryDependencies.itemVersion,
        fixtureNamespace: privateModelMemoryDependencies.fixtureNamespace,
      })
      .from(privateModelMemoryDependencies)
      .where(eq(privateModelMemoryDependencies.runId, input.operationId))
      .orderBy(asc(privateModelMemoryDependencies.itemId))
      .for("update");

    if (
      storedRows.some(
        (row) =>
          row.runId !== input.operationId ||
          row.fixtureNamespace !== input.fixtureNamespace ||
          !uuidSchema.safeParse(row.itemId).success ||
          !positiveSafeIntegerSchema.safeParse(row.itemVersion).success,
      ) ||
      new Set(storedRows.map(({ itemId }) => itemId)).size !== storedRows.length
    ) {
      return { status: "unavailable" };
    }

    const stored = storedRows.map(({ itemId, itemVersion }) => ({
      itemId,
      itemVersion,
    }));
    if (
      !isDeepStrictEqual(
        stored,
        stored
          .slice()
          .sort((left, right) => left.itemId.localeCompare(right.itemId)),
      )
    ) {
      return { status: "unavailable" };
    }
    const expected = dependencyIdentities(input.memoryProjections);

    if (input.capture) {
      if (run.inputManifestHash !== null || storedRows.length !== 0) {
        return { status: "unavailable" };
      }
      if (expected.length > 0) {
        await transaction.insert(privateModelMemoryDependencies).values(
          expected.map(({ itemId, itemVersion }) => ({
            runId: input.operationId,
            itemId,
            itemVersion,
            fixtureNamespace: input.fixtureNamespace,
          })),
        );
      }
      return { status: "captured" };
    }

    if (
      typeof run.inputManifestHash !== "string" ||
      !digestSchema.safeParse(run.inputManifestHash).success
    ) {
      return { status: "unavailable" };
    }
    return isDeepStrictEqual(stored, expected)
      ? { status: "matched" }
      : { status: "changed" };
  } catch {
    return { status: "unavailable" };
  }
}

export async function readPrivateRuntimeCapturedMemoryUsing(
  transaction: Transaction,
  untrustedInput: ReadPrivateRuntimeCapturedMemoryInput,
): Promise<PrivateRuntimeCapturedMemoryResult> {
  const input = captureMemoryIdentity(untrustedInput);
  if (input === null) return { status: "unavailable" };

  try {
    const [run] = await transaction
      .select({
        fixtureNamespace: privateModelRuns.fixtureNamespace,
        ownerUserId: privateModelRuns.ownerUserId,
        threadId: privateModelRuns.threadId,
        taskId: privateModelRuns.taskId,
        status: privateModelRuns.status,
        failureKind: privateModelRuns.failureKind,
        startedAt: privateModelRuns.startedAt,
        completedAt: privateModelRuns.completedAt,
        inputManifestHash: privateModelRuns.inputManifestHash,
      })
      .from(privateModelRuns)
      .where(
        and(
          eq(privateModelRuns.fixtureNamespace, input.fixtureNamespace),
          eq(privateModelRuns.ownerUserId, input.ownerUserId),
          eq(privateModelRuns.threadId, input.threadId),
          eq(privateModelRuns.id, input.operationId),
        ),
      )
      .for("update")
      .limit(1);
    if (
      !run ||
      run.fixtureNamespace !== input.fixtureNamespace ||
      run.ownerUserId !== input.ownerUserId ||
      run.threadId !== input.threadId ||
      run.taskId !== "AI-PRI-CONVERSE-001" ||
      run.status !== "withheld" ||
      run.failureKind !== "pending_execution" ||
      !(run.startedAt instanceof Date) ||
      run.startedAt.getTime() !== input.startedAt.getTime() ||
      run.completedAt !== null ||
      typeof run.inputManifestHash !== "string" ||
      !digestSchema.safeParse(run.inputManifestHash).success
    ) {
      return { status: "unavailable" };
    }

    return readMemoryDependenciesUsing(transaction, {
      fixtureNamespace: input.fixtureNamespace,
      ownerUserId: input.ownerUserId,
      operationId: input.operationId,
    });
  } catch {
    return { status: "unavailable" };
  }
}

export type ReadPrivateRuntimePublishedMemoryInput = Readonly<{
  fixtureNamespace: string;
  ownerUserId: string;
  threadId: string;
  operationId: string;
  sourceManifestDigest: string;
}>;

type CapturedPublishedMemoryIdentity = Readonly<{
  fixtureNamespace: string;
  ownerUserId: string;
  threadId: string;
  operationId: string;
  sourceManifestDigest: string;
}>;

function capturePublishedMemoryIdentity(
  input: unknown,
): CapturedPublishedMemoryIdentity | null {
  try {
    const parsed = z
      .object({
        fixtureNamespace: nonemptyTextSchema.max(128),
        ownerUserId: uuidSchema,
        threadId: uuidSchema,
        operationId: uuidSchema,
        sourceManifestDigest: digestSchema,
      })
      .strict()
      .safeParse(input);
    if (!parsed.success) return null;
    return {
      fixtureNamespace: parsed.data.fixtureNamespace,
      ownerUserId: parsed.data.ownerUserId,
      threadId: parsed.data.threadId,
      operationId: parsed.data.operationId,
      sourceManifestDigest: parsed.data.sourceManifestDigest,
    };
  } catch {
    return null;
  }
}

async function readMemoryDependenciesUsing(
  transaction: Transaction,
  input: Readonly<{
    fixtureNamespace: string;
    ownerUserId: string;
    operationId: string;
  }>,
): Promise<PrivateRuntimeCapturedMemoryResult> {
  try {
    const rows = await transaction
      .select({
        dependencyRunId: privateModelMemoryDependencies.runId,
        dependencyItemId: privateModelMemoryDependencies.itemId,
        dependencyItemVersion: privateModelMemoryDependencies.itemVersion,
        dependencyNamespace: privateModelMemoryDependencies.fixtureNamespace,
        itemId: privateMemoryItems.id,
        itemOwnerUserId: privateMemoryItems.ownerUserId,
        itemNamespace: privateMemoryItems.fixtureNamespace,
        versionItemId: privateMemoryItemVersions.itemId,
        version: privateMemoryItemVersions.version,
        versionNamespace: privateMemoryItemVersions.fixtureNamespace,
        versionStatus: privateMemoryItemVersions.status,
        exactText: privateMemoryItemVersions.exactText,
        claimType: privateMemoryItemVersions.claimType,
        purpose: privateMemoryItemVersions.purpose,
        duration: privateMemoryItemVersions.duration,
        expectedEffect: privateMemoryItemVersions.expectedEffect,
      })
      .from(privateModelMemoryDependencies)
      .leftJoin(
        privateMemoryItems,
        and(
          eq(privateMemoryItems.id, privateModelMemoryDependencies.itemId),
          eq(
            privateMemoryItems.fixtureNamespace,
            privateModelMemoryDependencies.fixtureNamespace,
          ),
        ),
      )
      .leftJoin(
        privateMemoryItemVersions,
        and(
          eq(
            privateMemoryItemVersions.itemId,
            privateModelMemoryDependencies.itemId,
          ),
          eq(
            privateMemoryItemVersions.version,
            privateModelMemoryDependencies.itemVersion,
          ),
          eq(
            privateMemoryItemVersions.fixtureNamespace,
            privateModelMemoryDependencies.fixtureNamespace,
          ),
        ),
      )
      .where(eq(privateModelMemoryDependencies.runId, input.operationId))
      .orderBy(asc(privateModelMemoryDependencies.itemId));

    const projections: PrivateMemoryProjection[] = [];
    const seenIds = new Set<string>();
    for (const row of rows) {
      if (
        row.dependencyRunId !== input.operationId ||
        row.dependencyNamespace !== input.fixtureNamespace ||
        !uuidSchema.safeParse(row.dependencyItemId).success ||
        !positiveSafeIntegerSchema.safeParse(row.dependencyItemVersion)
          .success ||
        seenIds.has(row.dependencyItemId) ||
        row.itemId !== row.dependencyItemId ||
        row.itemOwnerUserId !== input.ownerUserId ||
        row.itemNamespace !== input.fixtureNamespace ||
        row.versionItemId !== row.dependencyItemId ||
        row.version !== row.dependencyItemVersion ||
        row.versionNamespace !== input.fixtureNamespace ||
        row.versionStatus !== "active" ||
        typeof row.exactText !== "string" ||
        row.exactText.length === 0 ||
        !isWellFormedUnicode(row.exactText) ||
        !privateMemoryClaimTypes.some(
          (claimType) => claimType === row.claimType,
        ) ||
        row.purpose !== privateLearningEffect.purpose ||
        row.duration !== privateLearningEffect.duration ||
        row.expectedEffect !== privateLearningEffect.expectedEffect
      ) {
        return { status: "unavailable" };
      }
      seenIds.add(row.dependencyItemId);

      const projection = privateMemoryProjectionSchema.safeParse({
        schemaVersion: "private_memory/1",
        id: row.dependencyItemId,
        version: row.dependencyItemVersion,
        ownerId: input.ownerUserId,
        purpose: privateLearningEffect.purpose,
        claimType: row.claimType,
        exactText: row.exactText,
        contentHash: sha256Utf8(row.exactText),
        sharingPolicyRef: "private_memory_owner_only_v1",
        status: "owner_approved",
      });
      if (!projection.success) return { status: "unavailable" };
      projections.push(projection.data);
    }

    const validated = memoryProjectionsSchema.safeParse(projections);
    if (!validated.success) return { status: "unavailable" };
    return { status: "available", memoryProjections: validated.data };
  } catch {
    return { status: "unavailable" };
  }
}

export async function readPrivateRuntimePublishedMemoryUsing(
  transaction: Transaction,
  untrustedInput: ReadPrivateRuntimePublishedMemoryInput,
): Promise<PrivateRuntimeCapturedMemoryResult> {
  const input = capturePublishedMemoryIdentity(untrustedInput);
  if (input === null) return { status: "unavailable" };

  try {
    const [run] = await transaction
      .select({
        fixtureNamespace: privateModelRuns.fixtureNamespace,
        ownerUserId: privateModelRuns.ownerUserId,
        threadId: privateModelRuns.threadId,
        taskId: privateModelRuns.taskId,
        status: privateModelRuns.status,
        failureKind: privateModelRuns.failureKind,
        startedAt: privateModelRuns.startedAt,
        completedAt: privateModelRuns.completedAt,
        inputManifestHash: privateModelRuns.inputManifestHash,
      })
      .from(privateModelRuns)
      .where(
        and(
          eq(privateModelRuns.fixtureNamespace, input.fixtureNamespace),
          eq(privateModelRuns.ownerUserId, input.ownerUserId),
          eq(privateModelRuns.threadId, input.threadId),
          eq(privateModelRuns.id, input.operationId),
        ),
      )
      .limit(1);
    if (
      !run ||
      run.fixtureNamespace !== input.fixtureNamespace ||
      run.ownerUserId !== input.ownerUserId ||
      run.threadId !== input.threadId ||
      run.taskId !== "AI-PRI-CONVERSE-001" ||
      run.status !== "validated" ||
      run.failureKind !== null ||
      !(run.startedAt instanceof Date) ||
      !Number.isFinite(run.startedAt.getTime()) ||
      !(run.completedAt instanceof Date) ||
      !Number.isFinite(run.completedAt.getTime()) ||
      typeof run.inputManifestHash !== "string" ||
      !digestSchema.safeParse(run.inputManifestHash).success ||
      run.inputManifestHash !== input.sourceManifestDigest
    ) {
      return { status: "unavailable" };
    }

    return readMemoryDependenciesUsing(transaction, {
      fixtureNamespace: input.fixtureNamespace,
      ownerUserId: input.ownerUserId,
      operationId: input.operationId,
    });
  } catch {
    return { status: "unavailable" };
  }
}
