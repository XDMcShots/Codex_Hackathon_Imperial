import { randomUUID } from "node:crypto";

import { and, eq } from "drizzle-orm";
import { z } from "zod";

import { deriveOpenAISafetyIdentifier } from "@/server/ai/openai/openai-model-adapter";
import type { EmorapyDatabase } from "@/server/data/database";
import { sharedRuntimeOperations } from "@/server/data/schema/shared-runtime";
import type { SharedRuntimeTurnHost } from "@/server/domain/room/shared-runtime-turn-host";

const productExecutorInputSchema = z.object({ operationId: z.uuid() }).strict();
const uuidSchema = z.uuid();
const requestDigestPattern = /^[a-f0-9]{64}$/;

type SharedRuntimeProductHostResult = Awaited<
  ReturnType<SharedRuntimeTurnHost["run"]>
>;

export type SharedRuntimeProductExecutorResult =
  | Readonly<{ status: "invalid_input" }>
  | Readonly<{ status: "not_found" }>
  | Readonly<{ status: "revision_unavailable" }>
  | Readonly<{ status: "unavailable" }>
  | Readonly<{
      status: "host_result";
      result: SharedRuntimeProductHostResult;
    }>;

export type SharedRuntimeProductExecutor = Readonly<{
  execute: (input: unknown) => Promise<SharedRuntimeProductExecutorResult>;
}>;

export type CreateSharedRuntimeProductExecutorOptions = Readonly<{
  database: EmorapyDatabase;
  fixtureNamespace: string;
  runtimeRevision: string;
  policyRevision: string;
  safetyIdentifierSecret: string;
  run: SharedRuntimeTurnHost["run"];
}>;

type SharedRuntimeProductOperationIdentity = Readonly<{
  operationId: string;
  fixtureNamespace: string;
  roomId: string;
  actorUserId: string;
  sourceMessageId: string;
  executionKind: string;
  epoch: bigint;
  operationKey: string;
  requestDigest: string;
  runtimeRevision: string;
  policyRevision: string;
}>;

function nonblank(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function safeEpoch(value: unknown): number | null {
  if (
    typeof value !== "bigint" ||
    value <= 0n ||
    value > BigInt(Number.MAX_SAFE_INTEGER)
  ) {
    return null;
  }
  const epoch = Number(value);
  return Number.isSafeInteger(epoch) && epoch > 0 ? epoch : null;
}

function validOperationIdentity(
  row: SharedRuntimeProductOperationIdentity,
  fixtureNamespace: string,
  operationId: string,
): boolean {
  return (
    row.operationId === operationId &&
    row.fixtureNamespace === fixtureNamespace &&
    uuidSchema.safeParse(row.operationId).success &&
    uuidSchema.safeParse(row.roomId).success &&
    uuidSchema.safeParse(row.actorUserId).success &&
    uuidSchema.safeParse(row.sourceMessageId).success &&
    row.executionKind === "conversation_runtime" &&
    nonblank(row.operationKey) &&
    requestDigestPattern.test(row.requestDigest) &&
    nonblank(row.runtimeRevision) &&
    nonblank(row.policyRevision)
  );
}

export function createSharedRuntimeProductExecutor(
  options: CreateSharedRuntimeProductExecutorOptions,
): SharedRuntimeProductExecutor {
  const database = options.database;
  const fixtureNamespace = options.fixtureNamespace;
  const runtimeRevision = options.runtimeRevision;
  const policyRevision = options.policyRevision;
  const safetyIdentifierSecret = options.safetyIdentifierSecret;
  const run = options.run;
  const configurationValid =
    database !== null &&
    typeof database === "object" &&
    nonblank(fixtureNamespace) &&
    fixtureNamespace.length <= 128 &&
    nonblank(runtimeRevision) &&
    nonblank(policyRevision) &&
    nonblank(safetyIdentifierSecret) &&
    typeof run === "function";

  async function execute(
    input: unknown,
  ): Promise<SharedRuntimeProductExecutorResult> {
    if (!configurationValid) return { status: "invalid_input" };

    let parsedInput: ReturnType<typeof productExecutorInputSchema.safeParse>;
    try {
      parsedInput = productExecutorInputSchema.safeParse(input);
    } catch {
      return { status: "invalid_input" };
    }
    if (!parsedInput.success) return { status: "invalid_input" };
    const operationId = parsedInput.data.operationId.toLowerCase();

    try {
      const [row] = await database
        .select({
          operationId: sharedRuntimeOperations.operationId,
          fixtureNamespace: sharedRuntimeOperations.fixtureNamespace,
          roomId: sharedRuntimeOperations.roomId,
          actorUserId: sharedRuntimeOperations.actorUserId,
          sourceMessageId: sharedRuntimeOperations.sourceMessageId,
          executionKind: sharedRuntimeOperations.executionKind,
          epoch: sharedRuntimeOperations.epoch,
          operationKey: sharedRuntimeOperations.operationKey,
          requestDigest: sharedRuntimeOperations.requestDigest,
          runtimeRevision: sharedRuntimeOperations.runtimeRevision,
          policyRevision: sharedRuntimeOperations.policyRevision,
        })
        .from(sharedRuntimeOperations)
        .where(
          and(
            eq(sharedRuntimeOperations.fixtureNamespace, fixtureNamespace),
            eq(sharedRuntimeOperations.operationId, operationId),
          ),
        )
        .limit(1);
      if (!row) return { status: "not_found" };

      const expectedEpoch = safeEpoch(row.epoch);
      if (expectedEpoch === null) return { status: "unavailable" };
      if (!validOperationIdentity(row, fixtureNamespace, operationId)) {
        return { status: "unavailable" };
      }
      if (
        row.runtimeRevision !== runtimeRevision ||
        row.policyRevision !== policyRevision
      ) {
        return { status: "revision_unavailable" };
      }

      const result = await run({
        admission: {
          principalId: row.actorUserId,
          threadId: row.roomId,
          operationId: row.operationId,
          operationKey: row.operationKey,
          requestDigest: row.requestDigest,
          runtimeRevision: row.runtimeRevision,
          policyRevision: row.policyRevision,
          expectedEpoch,
        },
        workerId: randomUUID(),
        safetyIdentifier: deriveOpenAISafetyIdentifier(
          `owner:${row.actorUserId}`,
          safetyIdentifierSecret,
        ),
      });
      if (result.operationId !== row.operationId) {
        return { status: "unavailable" };
      }
      return { status: "host_result", result };
    } catch {
      return { status: "unavailable" };
    }
  }

  return { execute };
}
