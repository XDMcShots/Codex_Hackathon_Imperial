import { createHash, randomUUID } from "node:crypto";

import { and, eq } from "drizzle-orm";
import { z } from "zod";

import { deriveOpenAISafetyIdentifier } from "@/server/ai/openai/openai-model-adapter";
import type { EmorapyDatabase } from "@/server/data/database";
import { privateRuntimeOperations } from "@/server/data/schema/private-runtime";
import {
  privateMessages,
  privateModelRuns,
  privateThreadContextAuthorities,
  privateThreads,
} from "@/server/data/schema/private";
import type { createPrivateRuntimeTurnHost } from "@/server/domain/private/private-runtime-turn-host";
import { ApplicationError } from "@/shared/contracts/application-error";

const productExecutionInputSchema = z
  .object({
    ownerUserId: z.uuid(),
    threadId: z.uuid(),
    sourceMessageId: z.uuid(),
    idempotencyKey: z.string().regex(/^[A-Za-z0-9_-]{8,128}$/),
  })
  .strict();

type ProductExecutionInput = z.infer<typeof productExecutionInputSchema>;
type ProductHostRun = ReturnType<typeof createPrivateRuntimeTurnHost>["run"];

export type PrivateRuntimeProductExecution = Readonly<{
  operationId: string;
  idempotencyStatus: "created" | "replayed";
}>;

export type PrivateRuntimeProductExecutor = Readonly<{
  execute: (
    input: ProductExecutionInput,
  ) => Promise<PrivateRuntimeProductExecution>;
}>;

export type CreatePrivateRuntimeProductExecutorOptions = Readonly<{
  database: EmorapyDatabase;
  fixtureNamespace: string;
  run: ProductHostRun;
  runtimeRevision: string;
  policyRevision: string;
  safetyIdentifierSecret: string;
}>;

function requestDigest(
  fixtureNamespace: string,
  input: ProductExecutionInput,
  operationId: string,
) {
  return createHash("sha256")
    .update(
      JSON.stringify([
        "ecr_private_product_request/1",
        fixtureNamespace,
        input.ownerUserId,
        input.threadId,
        input.sourceMessageId,
        operationId,
        input.idempotencyKey,
      ]),
      "utf8",
    )
    .digest("hex");
}

function safeEpoch(value: number | bigint) {
  const epoch = Number(value);
  return Number.isSafeInteger(epoch) && epoch > 0 ? epoch : null;
}

function hasTerminalProductRun(run: {
  status: string;
  failureKind: string | null;
  completedAt: Date | null;
}) {
  return (
    run.completedAt !== null &&
    ((run.status === "validated" && run.failureKind === null) ||
      (run.status === "withheld" &&
        run.failureKind !== null &&
        run.failureKind !== "pending_execution"))
  );
}

export function createPrivateRuntimeProductExecutor(
  options: CreatePrivateRuntimeProductExecutorOptions,
): PrivateRuntimeProductExecutor {
  const optionsValid =
    options.fixtureNamespace.trim().length > 0 &&
    options.runtimeRevision.trim().length > 0 &&
    options.policyRevision.trim().length > 0 &&
    options.safetyIdentifierSecret.trim().length > 0 &&
    typeof options.run === "function";

  async function execute(
    untrustedInput: ProductExecutionInput,
  ): Promise<PrivateRuntimeProductExecution> {
    const parsed = productExecutionInputSchema.safeParse(untrustedInput);
    if (!optionsValid || !parsed.success) {
      throw new ApplicationError("invalid_request");
    }
    const input = parsed.data;

    const [thread] = await options.database
      .select({ id: privateThreads.id, status: privateThreads.status })
      .from(privateThreads)
      .where(
        and(
          eq(privateThreads.id, input.threadId),
          eq(privateThreads.ownerUserId, input.ownerUserId),
          eq(privateThreads.fixtureNamespace, options.fixtureNamespace),
        ),
      )
      .limit(1);
    if (!thread) throw new ApplicationError("not_found");
    if (thread.status !== "active") throw new ApplicationError("conflict");

    const [operationByKey] = await options.database
      .select()
      .from(privateRuntimeOperations)
      .where(
        and(
          eq(
            privateRuntimeOperations.fixtureNamespace,
            options.fixtureNamespace,
          ),
          eq(privateRuntimeOperations.ownerUserId, input.ownerUserId),
          eq(privateRuntimeOperations.threadId, input.threadId),
          eq(privateRuntimeOperations.operationKey, input.idempotencyKey),
        ),
      )
      .limit(1);
    if (
      operationByKey &&
      operationByKey.sourceMessageId !== input.sourceMessageId
    ) {
      throw new ApplicationError("conflict");
    }

    const [source] = await options.database
      .select({
        id: privateMessages.id,
        authorType: privateMessages.authorType,
        status: privateMessages.status,
        continuityEpoch: privateMessages.continuityEpoch,
      })
      .from(privateMessages)
      .where(
        and(
          eq(privateMessages.id, input.sourceMessageId),
          eq(privateMessages.threadId, input.threadId),
          eq(privateMessages.ownerUserId, input.ownerUserId),
          eq(privateMessages.fixtureNamespace, options.fixtureNamespace),
        ),
      )
      .limit(1);
    if (
      !source ||
      source.authorType !== "human" ||
      source.status !== "committed"
    ) {
      throw new ApplicationError("not_found");
    }

    const [operationBySource] = await options.database
      .select()
      .from(privateRuntimeOperations)
      .where(
        and(
          eq(
            privateRuntimeOperations.fixtureNamespace,
            options.fixtureNamespace,
          ),
          eq(privateRuntimeOperations.ownerUserId, input.ownerUserId),
          eq(privateRuntimeOperations.threadId, input.threadId),
          eq(privateRuntimeOperations.sourceMessageId, input.sourceMessageId),
        ),
      )
      .limit(1);
    const canonicalRuns = await options.database
      .select({
        id: privateModelRuns.id,
        idempotencyKey: privateModelRuns.idempotencyKey,
        status: privateModelRuns.status,
        failureKind: privateModelRuns.failureKind,
        startedAt: privateModelRuns.startedAt,
        completedAt: privateModelRuns.completedAt,
      })
      .from(privateModelRuns)
      .where(
        and(
          eq(privateModelRuns.fixtureNamespace, options.fixtureNamespace),
          eq(privateModelRuns.ownerUserId, input.ownerUserId),
          eq(privateModelRuns.threadId, input.threadId),
          eq(privateModelRuns.sourceMessageId, input.sourceMessageId),
          eq(privateModelRuns.taskId, "AI-PRI-CONVERSE-001"),
        ),
      );

    if (
      operationByKey &&
      (!operationBySource ||
        operationByKey.operationId !== operationBySource.operationId)
    ) {
      throw new ApplicationError("conflict");
    }

    const boundOperation = operationByKey ?? operationBySource;
    let canonicalRun = boundOperation
      ? canonicalRuns.find((run) => run.id === boundOperation.operationId)
      : undefined;
    if (boundOperation && !canonicalRun) {
      throw new ApplicationError("conflict");
    }

    if (!boundOperation) {
      const exactLegacyTerminalRuns = canonicalRuns.filter(
        (run) =>
          run.idempotencyKey === input.idempotencyKey &&
          hasTerminalProductRun(run),
      );
      if (exactLegacyTerminalRuns.length > 1) {
        throw new ApplicationError("conflict");
      }
      canonicalRun = exactLegacyTerminalRuns[0];

      if (!canonicalRun) {
        const validatedRuns = canonicalRuns.filter(
          (run) =>
            run.status === "validated" &&
            run.failureKind === null &&
            run.completedAt !== null,
        );
        if (validatedRuns.length > 1) {
          throw new ApplicationError("conflict");
        }
        canonicalRun = validatedRuns[0];
      }

      if (!canonicalRun) {
        if (canonicalRuns.length === 0) {
          throw new ApplicationError("not_found");
        }
        if (canonicalRuns.length !== 1) {
          throw new ApplicationError("conflict");
        }
        canonicalRun = canonicalRuns[0];
      }
    }

    if (!canonicalRun) throw new ApplicationError("not_found");

    if (operationByKey) {
      if (
        operationByKey.operationId !== canonicalRun.id ||
        operationByKey.requestDigest !==
          requestDigest(options.fixtureNamespace, input, canonicalRun.id)
      ) {
        throw new ApplicationError("conflict");
      }
      if (hasTerminalProductRun(canonicalRun)) {
        return {
          operationId: canonicalRun.id,
          idempotencyStatus: "replayed",
        };
      }
    } else if (operationBySource) {
      const persistedRequestDigest = requestDigest(
        options.fixtureNamespace,
        { ...input, idempotencyKey: operationBySource.operationKey },
        canonicalRun.id,
      );
      if (
        operationBySource.operationId !== canonicalRun.id ||
        operationBySource.requestDigest !== persistedRequestDigest
      ) {
        throw new ApplicationError("conflict");
      }
      if (
        canonicalRun.status === "validated" &&
        canonicalRun.failureKind === null &&
        canonicalRun.completedAt !== null
      ) {
        return {
          operationId: canonicalRun.id,
          idempotencyStatus: "replayed",
        };
      }
      throw new ApplicationError("conflict");
    } else if (hasTerminalProductRun(canonicalRun)) {
      if (
        canonicalRun.status === "validated" &&
        canonicalRun.failureKind === null
      ) {
        return {
          operationId: canonicalRun.id,
          idempotencyStatus: "replayed",
        };
      }
      if (canonicalRun.idempotencyKey === input.idempotencyKey) {
        return {
          operationId: canonicalRun.id,
          idempotencyStatus: "replayed",
        };
      }
      throw new ApplicationError("conflict");
    }

    if (
      canonicalRun.status !== "withheld" ||
      canonicalRun.failureKind !== "pending_execution" ||
      canonicalRun.completedAt !== null ||
      (!boundOperation && canonicalRun.startedAt !== null)
    ) {
      throw new ApplicationError("conflict");
    }

    const [authority] = await options.database
      .select({
        continuityEpoch: privateThreadContextAuthorities.continuityEpoch,
      })
      .from(privateThreadContextAuthorities)
      .where(
        and(
          eq(privateThreadContextAuthorities.threadId, input.threadId),
          eq(privateThreadContextAuthorities.ownerUserId, input.ownerUserId),
          eq(
            privateThreadContextAuthorities.fixtureNamespace,
            options.fixtureNamespace,
          ),
        ),
      )
      .limit(1);
    const expectedEpoch = authority
      ? safeEpoch(authority.continuityEpoch)
      : null;
    if (expectedEpoch === null) throw new ApplicationError("internal_failure");
    if (source.continuityEpoch !== expectedEpoch) {
      throw new ApplicationError("stale_version");
    }

    if (boundOperation) {
      const persistedEpoch = safeEpoch(boundOperation.epoch);
      if (persistedEpoch === null || persistedEpoch !== expectedEpoch) {
        throw new ApplicationError("stale_version");
      }
      if (
        boundOperation.runtimeRevision !== options.runtimeRevision ||
        boundOperation.policyRevision !== options.policyRevision
      ) {
        throw new ApplicationError("model_unavailable");
      }
    }

    const admission = {
      principalId: input.ownerUserId,
      threadId: input.threadId,
      operationId: canonicalRun.id,
      operationKey: input.idempotencyKey,
      requestDigest: requestDigest(
        options.fixtureNamespace,
        input,
        canonicalRun.id,
      ),
      runtimeRevision:
        boundOperation?.runtimeRevision ?? options.runtimeRevision,
      policyRevision: boundOperation?.policyRevision ?? options.policyRevision,
      expectedEpoch,
    };
    const hostResult = await options.run({
      admission,
      workerId: randomUUID(),
      safetyIdentifier: deriveOpenAISafetyIdentifier(
        `owner:${input.ownerUserId}`,
        options.safetyIdentifierSecret,
      ),
    });
    if (hostResult.operationId !== canonicalRun.id) {
      throw new ApplicationError("internal_failure");
    }
    if (
      hostResult.status === "not_completed" &&
      hostResult.stage === "admission" &&
      hostResult.reason === "authority_changed"
    ) {
      throw new ApplicationError("stale_version");
    }

    const [persistedRun] = await options.database
      .select({
        id: privateModelRuns.id,
        status: privateModelRuns.status,
        failureKind: privateModelRuns.failureKind,
        completedAt: privateModelRuns.completedAt,
      })
      .from(privateModelRuns)
      .where(
        and(
          eq(privateModelRuns.id, canonicalRun.id),
          eq(privateModelRuns.fixtureNamespace, options.fixtureNamespace),
          eq(privateModelRuns.ownerUserId, input.ownerUserId),
          eq(privateModelRuns.threadId, input.threadId),
          eq(privateModelRuns.sourceMessageId, input.sourceMessageId),
          eq(privateModelRuns.taskId, "AI-PRI-CONVERSE-001"),
        ),
      )
      .limit(1);
    if (!persistedRun) throw new ApplicationError("internal_failure");

    const durableSuccess =
      persistedRun.status === "validated" &&
      persistedRun.failureKind === null &&
      persistedRun.completedAt !== null;
    const durableWithheld =
      persistedRun.status === "withheld" &&
      persistedRun.failureKind !== null &&
      persistedRun.failureKind !== "pending_execution" &&
      persistedRun.completedAt !== null;
    if (
      (hostResult.status === "not_completed" && !durableWithheld) ||
      (hostResult.status !== "not_completed" && !durableSuccess)
    ) {
      throw new ApplicationError(
        persistedRun.failureKind === "pending_execution"
          ? "conflict"
          : "internal_failure",
      );
    }

    return {
      operationId: canonicalRun.id,
      idempotencyStatus:
        hostResult.status === "replayed" ? "replayed" : "created",
    };
  }

  return Object.freeze({ execute });
}
