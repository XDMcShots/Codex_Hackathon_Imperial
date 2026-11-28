import { and, eq } from "drizzle-orm";
import { z } from "zod";

import { sha256Utf8 } from "@/server/ai/contracts/model-input-vnext-primitives";
import {
  privateMemoryProjectionSchema,
  type PrivateMemoryProjection,
} from "@/server/ai/conversation-runtime/contracts/context";
import type { EmorapyDatabase } from "@/server/data/database";
import { privateThreadContextAuthorities } from "@/server/data/schema/private";
import { users } from "@/server/data/schema/identity";
import {
  reauthorizePrivateConversationMemoryUsing,
  type PrivateConversationMemoryDependency,
} from "@/server/domain/memory/private-conversation-memory-compiler";
import { lockPrivateReflectionMemorySources } from "@/server/domain/private/private-reflection-memory-lock";
import {
  readPrivateRuntimeMemorySnapshotUsing,
  type ReadPrivateRuntimeMemorySnapshotInput,
} from "@/server/domain/private/private-runtime-memory-projection";

type Transaction = Parameters<Parameters<EmorapyDatabase["transaction"]>[0]>[0];

const commonInputSchema = z
  .object({
    fixtureNamespace: z.string().min(1),
    ownerUserId: z.string().min(1),
    threadId: z.string().min(1),
    expectedContinuityEpoch: z.string().regex(/^(0|[1-9][0-9]*)$/),
  })
  .strict();

const memoryProjectionsSchema = z
  .array(privateMemoryProjectionSchema)
  .superRefine((projections, context) => {
    const ids = projections.map(({ id }) => id);
    if (new Set(ids).size !== ids.length) {
      context.addIssue({
        code: "custom",
        path: [],
        message: "Memory projection ids must be unique.",
      });
    }
  });

const loadInputSchema = commonInputSchema.extend({
  maxSourceRows: z
    .number()
    .int()
    .positive()
    .refine(Number.isSafeInteger)
    .refine((value) => Number.isSafeInteger(value + 1)),
});

const checkInputSchema = commonInputSchema
  .extend({
    memoryProjections: memoryProjectionsSchema,
    lockSources: z.boolean(),
  })
  .strict();

type CommonInput = z.infer<typeof commonInputSchema>;
type LoadInput = z.infer<typeof loadInputSchema>;
type CheckInput = Readonly<{
  common: CommonInput;
  memoryProjections: readonly PrivateMemoryProjection[];
  lockSources: boolean;
}>;

export type PrivateRuntimeEffectiveMemoryProjectionResult =
  | Readonly<{
      status: "allowed";
      memoryProjections: readonly PrivateMemoryProjection[];
    }>
  | Readonly<{
      status:
        "authority_changed" | "not_found" | "capacity_exceeded" | "unavailable";
    }>;

export type LoadPrivateRuntimeEffectiveMemoryProjectionInput = LoadInput;

export type CheckPrivateRuntimeMemoryProjectionInput = Readonly<
  CommonInput & {
    memoryProjections: readonly PrivateMemoryProjection[];
    lockSources: boolean;
  }
>;

export type PrivateRuntimeMemoryProjectionCheckResult = Readonly<{
  status: "current" | "changed" | "unavailable";
}>;

type AuthorityRead =
  | Readonly<{ status: "ordinary" }>
  | Readonly<{ status: "current_segment_only" }>
  | Readonly<{ status: "authority_changed" | "unavailable" }>;

type CapturedLoadInput = Readonly<{
  common: CommonInput;
  maxSourceRows: number;
}>;

function captureLoadInput(input: unknown): CapturedLoadInput | null {
  try {
    const parsed = loadInputSchema.safeParse(input);
    if (!parsed.success) return null;
    return {
      common: {
        fixtureNamespace: parsed.data.fixtureNamespace,
        ownerUserId: parsed.data.ownerUserId,
        threadId: parsed.data.threadId,
        expectedContinuityEpoch: parsed.data.expectedContinuityEpoch,
      },
      maxSourceRows: parsed.data.maxSourceRows,
    };
  } catch {
    return null;
  }
}

function captureCheckInput(input: unknown): CheckInput | null {
  try {
    const parsed = checkInputSchema.safeParse(input);
    if (!parsed.success) return null;

    const common = {
      fixtureNamespace: parsed.data.fixtureNamespace,
      ownerUserId: parsed.data.ownerUserId,
      threadId: parsed.data.threadId,
      expectedContinuityEpoch: parsed.data.expectedContinuityEpoch,
    };
    const memoryProjections = parsed.data.memoryProjections;
    if (
      memoryProjections.some(
        (projection) =>
          sha256Utf8(projection.exactText) !== projection.contentHash,
      )
    ) {
      return null;
    }
    return {
      common,
      memoryProjections,
      lockSources: parsed.data.lockSources,
    };
  } catch {
    return null;
  }
}

async function readAuthorityUsing(
  transaction: Transaction,
  input: CommonInput,
): Promise<AuthorityRead> {
  const [authority] = await transaction
    .select({
      ownerUserId: privateThreadContextAuthorities.ownerUserId,
      threadId: privateThreadContextAuthorities.threadId,
      fixtureNamespace: privateThreadContextAuthorities.fixtureNamespace,
      continuityEpoch: privateThreadContextAuthorities.continuityEpoch,
      contextMode: privateThreadContextAuthorities.contextMode,
    })
    .from(privateThreadContextAuthorities)
    .where(
      and(
        eq(
          privateThreadContextAuthorities.fixtureNamespace,
          input.fixtureNamespace,
        ),
        eq(privateThreadContextAuthorities.ownerUserId, input.ownerUserId),
        eq(privateThreadContextAuthorities.threadId, input.threadId),
      ),
    )
    .for("share")
    .limit(1);

  if (!authority) return { status: "authority_changed" };
  if (
    authority.fixtureNamespace !== input.fixtureNamespace ||
    authority.ownerUserId !== input.ownerUserId ||
    authority.threadId !== input.threadId
  ) {
    return { status: "authority_changed" };
  }
  if (
    !Number.isSafeInteger(authority.continuityEpoch) ||
    authority.continuityEpoch < 1
  ) {
    return { status: "unavailable" };
  }
  if (authority.continuityEpoch.toString() !== input.expectedContinuityEpoch) {
    return { status: "authority_changed" };
  }
  if (authority.contextMode === "ordinary") return { status: "ordinary" };
  if (authority.contextMode === "current_segment_only") {
    return { status: "current_segment_only" };
  }
  return { status: "unavailable" };
}

function unavailableLoad(): PrivateRuntimeEffectiveMemoryProjectionResult {
  return { status: "unavailable" };
}

async function loadUsingCapturedInput(
  transaction: Transaction,
  input: CapturedLoadInput,
): Promise<PrivateRuntimeEffectiveMemoryProjectionResult> {
  try {
    const authority = await readAuthorityUsing(transaction, input.common);
    if (
      authority.status === "authority_changed" ||
      authority.status === "unavailable"
    ) {
      return authority;
    }

    if (authority.status === "current_segment_only") {
      const [owner] = await transaction
        .select({ id: users.id })
        .from(users)
        .where(
          and(
            eq(users.fixtureNamespace, input.common.fixtureNamespace),
            eq(users.id, input.common.ownerUserId),
          ),
        )
        .for("share")
        .limit(1);
      if (!owner) return { status: "not_found" };
      return { status: "allowed", memoryProjections: [] };
    }

    const snapshotInput: ReadPrivateRuntimeMemorySnapshotInput = {
      fixtureNamespace: input.common.fixtureNamespace,
      ownerUserId: input.common.ownerUserId,
      maxSourceRows: input.maxSourceRows,
    };
    const snapshot = await readPrivateRuntimeMemorySnapshotUsing(
      transaction,
      snapshotInput,
    );
    if (snapshot.status !== "complete") return snapshot;

    const memoryProjections = snapshot.items.map((item) => ({
      schemaVersion: "private_memory/1" as const,
      id: item.id,
      version: item.version,
      ownerId: item.ownerUserId,
      purpose: item.purpose,
      claimType: item.claimType,
      exactText: item.exactText,
      contentHash: item.contentHash,
      sharingPolicyRef: "private_memory_owner_only_v1" as const,
      status: "owner_approved" as const,
    }));
    const parsedProjections =
      memoryProjectionsSchema.safeParse(memoryProjections);
    if (
      !parsedProjections.success ||
      parsedProjections.data.some(
        (projection) =>
          projection.ownerId !== input.common.ownerUserId ||
          sha256Utf8(projection.exactText) !== projection.contentHash,
      )
    ) {
      return unavailableLoad();
    }
    return {
      status: "allowed",
      memoryProjections: parsedProjections.data,
    };
  } catch {
    return unavailableLoad();
  }
}

export async function loadPrivateRuntimeEffectiveMemoryProjectionUsing(
  transaction: Transaction,
  untrustedInput: LoadPrivateRuntimeEffectiveMemoryProjectionInput,
): Promise<PrivateRuntimeEffectiveMemoryProjectionResult> {
  const capturedInput = captureLoadInput(untrustedInput);
  if (!capturedInput) return unavailableLoad();
  return loadUsingCapturedInput(transaction, capturedInput);
}

export async function loadPrivateRuntimeEffectiveMemoryProjection(
  database: EmorapyDatabase,
  untrustedInput: LoadPrivateRuntimeEffectiveMemoryProjectionInput,
): Promise<PrivateRuntimeEffectiveMemoryProjectionResult> {
  const capturedInput = captureLoadInput(untrustedInput);
  if (!capturedInput) return unavailableLoad();
  try {
    return await database.transaction((transaction) =>
      loadUsingCapturedInput(transaction, capturedInput),
    );
  } catch {
    return unavailableLoad();
  }
}

function memoryDependencies(
  projections: readonly PrivateMemoryProjection[],
): readonly PrivateConversationMemoryDependency[] {
  return projections.map((projection, ordinal) => ({
    id: projection.id,
    version: projection.version,
    exactText: projection.exactText,
    claimType: projection.claimType,
    purpose: projection.purpose,
    ordinal,
    contentHash: projection.contentHash,
  }));
}

async function checkUsingCapturedInput(
  transaction: Transaction,
  input: CheckInput,
): Promise<PrivateRuntimeMemoryProjectionCheckResult> {
  if (
    input.memoryProjections.some(
      (projection) => projection.ownerId !== input.common.ownerUserId,
    )
  ) {
    return { status: "changed" };
  }

  try {
    const authority = await readAuthorityUsing(transaction, input.common);
    if (
      authority.status === "authority_changed" ||
      authority.status === "unavailable"
    ) {
      return {
        status:
          authority.status === "authority_changed" ? "changed" : "unavailable",
      };
    }

    if (authority.status === "current_segment_only") {
      return {
        status: input.memoryProjections.length === 0 ? "current" : "changed",
      };
    }

    const dependencies = memoryDependencies(input.memoryProjections);
    if (
      input.lockSources &&
      !(await lockPrivateReflectionMemorySources(
        transaction,
        input.common.fixtureNamespace,
        input.common.ownerUserId,
        dependencies,
      ))
    ) {
      return { status: "changed" };
    }
    const remainsEligible = await reauthorizePrivateConversationMemoryUsing(
      transaction,
      input.common.fixtureNamespace,
      input.common.ownerUserId,
      dependencies,
    );
    return { status: remainsEligible ? "current" : "changed" };
  } catch {
    return { status: "unavailable" };
  }
}

export async function checkPrivateRuntimeMemoryProjectionUsing(
  transaction: Transaction,
  untrustedInput: CheckPrivateRuntimeMemoryProjectionInput,
): Promise<PrivateRuntimeMemoryProjectionCheckResult> {
  const capturedInput = captureCheckInput(untrustedInput);
  if (!capturedInput) return { status: "unavailable" };
  return checkUsingCapturedInput(transaction, capturedInput);
}

export async function checkPrivateRuntimeMemoryProjection(
  database: EmorapyDatabase,
  untrustedInput: CheckPrivateRuntimeMemoryProjectionInput,
): Promise<PrivateRuntimeMemoryProjectionCheckResult> {
  const capturedInput = captureCheckInput(untrustedInput);
  if (!capturedInput) return { status: "unavailable" };
  try {
    return await database.transaction((transaction) =>
      checkUsingCapturedInput(transaction, capturedInput),
    );
  } catch {
    return { status: "unavailable" };
  }
}
