import { createHash } from "node:crypto";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { drizzle } from "drizzle-orm/node-postgres";
import type { PoolClient } from "pg";
import { z } from "zod";

import { parseTestDatabaseEnvironment } from "../../src/server/config/database-environment";
import { parseRuntimeBudgetEnvironment } from "../../src/server/config/runtime-budget-environment";
import { createDatabaseConnection } from "../../src/server/data/database";
import * as schema from "../../src/server/data/schema";
import {
  previewConversationRuntimeModelBudgetBatch,
  settleConversationRuntimeModelBudgetBatch,
} from "../../src/server/runtime/conversation-runtime-budget-settlement-batch";
import {
  parseConversationRuntimeRateCatalog,
} from "../../src/server/runtime/conversation-runtime-budget-settlement";
import { createModelBudgetRepository } from "../../src/server/runtime-budget/model-budget-repository";
import {
  openModelBudgetSettlementCheckpointUsing,
  releaseModelBudgetSettlementCheckpointUsing,
  saveModelBudgetSettlementCheckpointUsing,
  type ModelBudgetSettlementCheckpointHandle,
} from "../../src/server/runtime-budget/model-budget-settlement-checkpoint";
import { attestFictionalTestDatabase } from "./fictional-test-database-attestation";
import {
  assertProductionRuntimeDatabase,
  parseProductionRuntimePreflight,
} from "./production-runtime-preflight";

const digestSchema = z.string().regex(/^[a-f0-9]{64}$/);
const uuidSchema = z.uuid();
const maxCatalogBytes = 262_144;

const catalogEnvelopeSchema = z
  .object({
    schemaVersion: z.literal("ecr_native_rate_catalog/1"),
    fixtureNamespace: z
      .string()
      .min(1)
      .max(128)
      .refine((value) => value.trim() === value),
    profileVersion: z.string().min(1).max(64),
    environmentName: z
      .string()
      .min(1)
      .max(64)
      .regex(/^[a-z0-9][a-z0-9_-]*$/),
    entries: z.array(z.unknown()).max(256),
  })
  .strict();

type PageArguments = Readonly<{
  mode: "execute" | "preview";
  catalogSha256: string;
  limit: number;
  maxPages: number | null;
  afterAttemptId: string | null;
  resumeCheckpoint: boolean;
}>;

type CompletedReceiptFields = Readonly<{
  scope: Readonly<{
    fixtureNamespace: string;
    profileVersion: string;
    environmentName: string;
  }>;
  catalogDigest: string;
  statusCounts: Readonly<{
    settled: number;
    replayed: number;
    pending: number;
    conflict: number;
  }>;
  candidateCount: number;
  hasMore: boolean;
  nextCursor: string | null;
}>;

type CompletedReceipt =
  | (CompletedReceiptFields &
      Readonly<{ event: "conversation_runtime_budget_page_completed" }>)
  | (CompletedReceiptFields &
      Readonly<{
        event: "conversation_runtime_budget_sweep_completed";
        pagesProcessed: number;
      }>)
  | (CompletedReceiptFields &
      Readonly<{
        event: "conversation_runtime_budget_checkpoint_sweep_completed";
        pagesProcessed: number;
        unavailableAttemptCount: number;
      }>);

type CheckpointBusyReceipt = Readonly<{
  event: "conversation_runtime_budget_checkpoint_busy";
  scope: CompletedReceiptFields["scope"];
  catalogDigest: string;
}>;

type PreviewReceipt = Readonly<{
  event: "conversation_runtime_budget_page_previewed";
  scope: CompletedReceiptFields["scope"];
  catalogDigest: string;
  candidateCount: number;
  estimableCount: number;
  pendingCount: number;
  conflictCount: number;
  estimatedNanoUsd: string;
  hasMore: boolean;
}>;

function parseArguments(arguments_: readonly string[]): PageArguments | null {
  const mode =
    arguments_[0] === "--execute"
      ? "execute"
      : arguments_[0] === "--preview"
        ? "preview"
        : null;
  if (
    mode === null ||
    arguments_.length < 5 ||
    arguments_[1] !== "--catalog-sha256" ||
    arguments_[3] !== "--limit"
  ) {
    return null;
  }

  const catalogSha256 = arguments_[2] ?? "";
  const limitText = arguments_[4] ?? "";
  if (
    !digestSchema.safeParse(catalogSha256).success ||
    !/^(?:[1-9]|[1-4]\d|50)$/.test(limitText)
  ) {
    return null;
  }

  let index = 5;
  if (mode === "preview" && index !== arguments_.length) return null;
  let maxPages: number | null = null;
  if (arguments_[index] === "--max-pages") {
    const maxPagesText = arguments_[index + 1] ?? "";
    if (!/^(?:[2-9]|1\d|20)$/.test(maxPagesText)) return null;
    maxPages = Number(maxPagesText);
    index += 2;
  }

  let afterAttemptId: string | null = null;
  let resumeCheckpoint = false;
  if (arguments_[index] === "--resume-checkpoint") {
    resumeCheckpoint = true;
    index += 1;
  } else if (arguments_[index] === "--after") {
    afterAttemptId = arguments_[index + 1] ?? "";
    if (!uuidSchema.safeParse(afterAttemptId).success) return null;
    index += 2;
  }
  if (index !== arguments_.length) return null;

  return {
    mode,
    catalogSha256,
    limit: Number(limitText),
    maxPages,
    afterAttemptId,
    resumeCheckpoint,
  };
}

function fail(code: string) {
  process.stderr.write(
    `${JSON.stringify({ event: "conversation_runtime_budget_page_failed", code })}\n`,
  );
  process.exitCode = 1;
}

type PreviewRunResult =
  | Readonly<{ status: "completed"; receipt: PreviewReceipt }>
  | Readonly<{ status: "failed"; code: string }>;
type EnabledRuntimeBudgetEnvironment = Extract<
  ReturnType<typeof parseRuntimeBudgetEnvironment>,
  { environmentName: string }
>;

async function runPreviewPageUsing(input: Readonly<{
  connection: ReturnType<typeof createDatabaseConnection>;
  isProduction: boolean;
  fixtureNamespace: string;
  budgetEnvironment: EnabledRuntimeBudgetEnvironment;
  rateCatalog: NonNullable<ReturnType<typeof parseConversationRuntimeRateCatalog>>;
  catalogDigest: string;
  limit: number;
}>): Promise<PreviewRunResult> {
  let client: PoolClient | null = null;
  let discardClient = false;
  let failureCode: string | null = null;
  let clientErrorListener: (() => void) | undefined;
  let receipt: PreviewReceipt | undefined;

  try {
    client = await input.connection.pool.connect();
    clientErrorListener = () => {
      discardClient = true;
      failureCode ??= "database_connection_lost";
    };
    client.on("error", clientErrorListener);
    if (input.isProduction) await assertProductionRuntimeDatabase(client);

    const database = drizzle(client, { schema });
    const preview = await previewConversationRuntimeModelBudgetBatch({
      database,
      fixtureNamespace: input.fixtureNamespace,
      profileVersion: input.budgetEnvironment.profileId,
      environmentName: input.budgetEnvironment.environmentName,
      limit: input.limit,
      rateCatalog: input.rateCatalog,
    });
    if (preview.status !== "completed") {
      failureCode ??=
        preview.status === "invalid_input"
          ? "preview_input_invalid"
          : "preview_unavailable";
    } else {
      receipt = {
        event: "conversation_runtime_budget_page_previewed",
        scope: preview.scope,
        catalogDigest: input.catalogDigest,
        candidateCount: preview.candidateCount,
        estimableCount: preview.estimableCount,
        pendingCount: preview.pendingCount,
        conflictCount: preview.conflictCount,
        estimatedNanoUsd: preview.estimatedNanoUsd,
        hasMore: preview.hasMore,
      };
    }
  } catch {
    failureCode ??= input.isProduction
      ? "database_preflight_or_preview_failed"
      : "preview_unavailable";
  } finally {
    if (client) {
      client.release(discardClient);
      if (clientErrorListener) client.removeListener("error", clientErrorListener);
    }
    try {
      await input.connection.close();
    } catch {
      failureCode ??= "database_close_failed";
    }
  }

  return failureCode !== null || receipt === undefined
    ? { status: "failed", code: failureCode ?? "preview_unavailable" }
    : { status: "completed", receipt };
}

async function main() {
  const arguments_ = parseArguments(process.argv.slice(2));
  if (arguments_ === null) {
    fail("invalid_arguments");
    return;
  }

  const source = process.env;
  const isTest = source.APP_ENV === "test" && source.DATABASE_TARGET === undefined;
  const isProduction =
    source.APP_ENV === "production" && source.DATABASE_TARGET === "production";
  if (!isTest && !isProduction) {
    fail("invalid_configuration");
    return;
  }

  let databaseEnvironment: ReturnType<typeof parseTestDatabaseEnvironment>;
  let fixtureNamespace: string;
  let budgetEnvironment: ReturnType<typeof parseRuntimeBudgetEnvironment>;
  try {
    databaseEnvironment = isTest
      ? parseTestDatabaseEnvironment(source)
      : parseProductionRuntimePreflight(source);
    fixtureNamespace = databaseEnvironment.DEMO_FIXTURE_NAMESPACE;
    budgetEnvironment = parseRuntimeBudgetEnvironment(source);
  } catch {
    fail("invalid_configuration");
    return;
  }
  if (budgetEnvironment.profileId === "disabled") {
    fail("invalid_configuration");
    return;
  }

  const rawCatalog = source.ECR_MODEL_RATE_CATALOG_JSON;
  if (rawCatalog === undefined) {
    fail("catalog_invalid");
    return;
  }
  const catalogBytes = Buffer.from(rawCatalog, "utf8");
  if (catalogBytes.length === 0 || catalogBytes.length > maxCatalogBytes) {
    fail("catalog_invalid");
    return;
  }
  const catalogDigest = createHash("sha256").update(catalogBytes).digest("hex");
  if (catalogDigest !== arguments_.catalogSha256) {
    fail("catalog_digest_mismatch");
    return;
  }

  let rawEnvelope: unknown;
  try {
    rawEnvelope = JSON.parse(rawCatalog) as unknown;
  } catch {
    fail("catalog_invalid");
    return;
  }
  const envelope = catalogEnvelopeSchema.safeParse(rawEnvelope);
  if (!envelope.success) {
    fail("catalog_invalid");
    return;
  }
  const rateCatalog = parseConversationRuntimeRateCatalog(
    envelope.data.entries,
  );
  if (rateCatalog === null) {
    fail("catalog_invalid");
    return;
  }
  if (
    envelope.data.fixtureNamespace !== fixtureNamespace ||
    envelope.data.profileVersion !== budgetEnvironment.profileId ||
    envelope.data.environmentName !== budgetEnvironment.environmentName
  ) {
    fail("catalog_scope_mismatch");
    return;
  }

  if (isTest) {
    try {
      const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
      await attestFictionalTestDatabase(source, repositoryRoot);
    } catch {
      fail("database_attestation_failed");
      return;
    }
  }

  let connection: ReturnType<typeof createDatabaseConnection>;
  try {
    connection = createDatabaseConnection(databaseEnvironment);
  } catch {
    fail("database_unavailable");
    return;
  }

  if (arguments_.mode === "preview") {
    const preview = await runPreviewPageUsing({
      connection,
      isProduction,
      fixtureNamespace,
      budgetEnvironment,
      rateCatalog,
      catalogDigest,
      limit: arguments_.limit,
    });
    if (preview.status === "completed") {
      process.stdout.write(`${JSON.stringify(preview.receipt)}\n`);
    } else {
      fail(preview.code);
    }
    return;
  }

  let client: PoolClient | null = null;
  let failureCode: string | null = null;
  let receipt: CompletedReceipt | undefined;
  let checkpointBusyReceipt: CheckpointBusyReceipt | undefined;
  let checkpointHandle: ModelBudgetSettlementCheckpointHandle | undefined;
  let discardClient = false;
  let clientErrorListener: (() => void) | undefined;

  try {
    client = await connection.pool.connect();
    clientErrorListener = () => {
      discardClient = true;
      failureCode ??= "database_connection_lost";
    };
    client.on("error", clientErrorListener);
    if (isProduction) await assertProductionRuntimeDatabase(client);

    const database = drizzle(client, { schema });
    const modelBudgetRepository = createModelBudgetRepository({
      database,
      environment: budgetEnvironment,
    });
    const statusCounts = {
      settled: 0,
      replayed: 0,
      pending: 0,
      conflict: 0,
    };
    let candidateCount = 0;
    let pagesProcessed = 0;
    let hasMore = false;
    let nextCursor: string | null = null;
    let afterAttemptId = arguments_.afterAttemptId;
    let unavailableAttemptCount = 0;
    const scope = {
      fixtureNamespace,
      profileVersion: modelBudgetRepository.scope.profileVersion,
      environmentName: modelBudgetRepository.scope.environmentName,
    };

    if (arguments_.resumeCheckpoint) {
      const opened = await openModelBudgetSettlementCheckpointUsing(client, {
        ...scope,
        catalogDigest,
      });
      if (opened.status === "busy") {
        checkpointBusyReceipt = {
          event: "conversation_runtime_budget_checkpoint_busy",
          scope,
          catalogDigest,
        };
      } else if (opened.status === "acquired") {
        checkpointHandle = opened.handle;
        afterAttemptId = opened.afterAttemptId;
      } else {
        failureCode ??= "checkpoint_unavailable";
        if (opened.status === "unavailable" && opened.discardClient) {
          discardClient = true;
        }
      }
    }

    while (failureCode === null && checkpointBusyReceipt === undefined) {
      const page = await settleConversationRuntimeModelBudgetBatch({
        database,
        modelBudgetRepository,
        fixtureNamespace,
        limit: arguments_.limit,
        afterAttemptId,
        rateCatalog,
      });
      if (page.status !== "completed") {
        failureCode ??=
          page.status === "invalid_input"
            ? "settlement_input_invalid"
            : "settlement_page_unavailable";
        break;
      }

      pagesProcessed += 1;
      candidateCount += page.items.length;
      for (const { settlement } of page.items) {
        statusCounts[settlement.status] += 1;
        if (
          settlement.status === "pending" &&
          (settlement.reason === "settlement_unavailable" ||
            settlement.reason === "attempt_unavailable")
        ) {
          unavailableAttemptCount += 1;
        }
      }

      if (arguments_.resumeCheckpoint || arguments_.maxPages !== null) {
        if (page.hasMore) {
          if (
            page.nextCursor === null ||
            !uuidSchema.safeParse(page.nextCursor).success ||
            (afterAttemptId !== null &&
              page.nextCursor.toLowerCase() <= afterAttemptId.toLowerCase())
          ) {
            failureCode ??= "settlement_cursor_invalid";
            break;
          }
          hasMore = true;
          nextCursor = page.nextCursor;
        } else {
          if (page.nextCursor !== null) {
            failureCode ??= "settlement_cursor_invalid";
            break;
          }
          hasMore = false;
          nextCursor = null;
        }
      } else {
        hasMore = page.hasMore;
        nextCursor = page.nextCursor;
      }

      if (arguments_.resumeCheckpoint) {
        if (!checkpointHandle) {
          failureCode ??= "checkpoint_unavailable";
          break;
        }
        const saved = await saveModelBudgetSettlementCheckpointUsing(
          checkpointHandle,
          nextCursor,
        );
        if (saved.status !== "saved") {
          failureCode ??= "checkpoint_save_failed";
          break;
        }
      }

      if (
        arguments_.maxPages === null ||
        !hasMore ||
        pagesProcessed >= arguments_.maxPages
      ) {
        break;
      }
      afterAttemptId = nextCursor;
    }

    if (failureCode === null && checkpointBusyReceipt === undefined) {
      if (arguments_.resumeCheckpoint) {
        receipt = {
          event: "conversation_runtime_budget_checkpoint_sweep_completed",
          scope,
          catalogDigest,
          statusCounts,
          candidateCount,
          pagesProcessed,
          unavailableAttemptCount,
          hasMore,
          nextCursor,
        };
      } else if (arguments_.maxPages === null) {
        receipt = {
          event: "conversation_runtime_budget_page_completed",
          scope,
          catalogDigest,
          statusCounts,
          candidateCount,
          hasMore,
          nextCursor,
        };
      } else {
        receipt = {
          event: "conversation_runtime_budget_sweep_completed",
          scope,
          catalogDigest,
          statusCounts,
          candidateCount,
          pagesProcessed,
          hasMore,
          nextCursor,
        };
      }
    }
  } catch {
    failureCode ??= isProduction
      ? "database_preflight_or_settlement_failed"
      : "settlement_page_unavailable";
  } finally {
    if (checkpointHandle !== undefined) {
      try {
        const released =
          await releaseModelBudgetSettlementCheckpointUsing(checkpointHandle);
        if (released.status !== "released") {
          failureCode ??= "checkpoint_release_failed";
          discardClient = true;
        }
      } catch {
        failureCode ??= "checkpoint_release_failed";
        discardClient = true;
      }
    }
    if (client) {
      client.release(discardClient);
      if (clientErrorListener) {
        client.removeListener("error", clientErrorListener);
      }
    }
    try {
      await connection.close();
    } catch {
      failureCode ??= "database_close_failed";
    }
  }

  if (failureCode !== null || receipt === undefined) {
    if (failureCode === null && checkpointBusyReceipt !== undefined) {
      process.stdout.write(`${JSON.stringify(checkpointBusyReceipt)}\n`);
      return;
    }
    fail(failureCode ?? "settlement_page_unavailable");
    return;
  }
  process.stdout.write(`${JSON.stringify(receipt)}\n`);
}

void main().catch(() => {
  fail("settlement_page_failed");
});
