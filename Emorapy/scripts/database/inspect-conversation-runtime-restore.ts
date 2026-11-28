import { drizzle } from "drizzle-orm/node-postgres";
import { sql } from "drizzle-orm";
import { Client } from "pg";
import { z } from "zod";

import * as schema from "../../src/server/data/schema";
import {
  compareRestoredConversationRuntimePageUsing,
  type RestoredConversationRuntimeOperationEvidenceResult,
} from "./conversation-runtime-restore-evidence";

const argumentsSchema = z
  .object({
    fixtureNamespace: z.string().min(1).max(128).refine((value) => value.trim().length > 0),
    pageSize: z.number().int().min(1).max(100),
  })
  .strict();
const operationIdSchema = z.uuid().transform((value) => value.toLowerCase());

type RestoreArguments = z.infer<typeof argumentsSchema>;
type DatabaseIdentity = Readonly<{
  systemIdentifier: string;
  databaseName: string;
}>;

function writeFailure(code: string) {
  process.stderr.write(
    `${JSON.stringify({ event: "conversation_runtime_restore_failed", code })}\n`,
  );
  process.exitCode = 1;
}

function parseArguments(arguments_: readonly string[]): RestoreArguments | null {
  let fixtureNamespace: string | undefined;
  let pageSize = 100;
  let pageSizeSeen = false;

  for (let index = 0; index < arguments_.length; index += 1) {
    const argument = arguments_[index];
    const value = arguments_[index + 1];
    if (
      argument === "--namespace" &&
      fixtureNamespace === undefined &&
      value &&
      !value.startsWith("--")
    ) {
      fixtureNamespace = value;
      index += 1;
      continue;
    }
    if (argument === "--page-size" && !pageSizeSeen && value) {
      if (!/^[1-9][0-9]*$/.test(value)) return null;
      pageSize = Number(value);
      pageSizeSeen = true;
      index += 1;
      continue;
    }
    return null;
  }

  const parsed = argumentsSchema.safeParse({ fixtureNamespace, pageSize });
  return parsed.success ? parsed.data : null;
}

function parseLoopbackDatabaseUrl(value: string | undefined) {
  if (
    !value ||
    value.trim() !== value ||
    value.includes("?") ||
    value.includes("#")
  ) {
    return null;
  }
  try {
    const url = new URL(value);
    if (
      !["postgres:", "postgresql:"].includes(url.protocol) ||
      url.hostname !== "127.0.0.1" ||
      url.search !== "" ||
      url.hash !== "" ||
      url.pathname === "/"
    ) {
      return null;
    }
    const databaseName = decodeURIComponent(url.pathname.slice(1));
    if (!databaseName || databaseName.trim() !== databaseName) return null;
    return { connectionString: value, expectedDatabaseName: databaseName };
  } catch {
    return null;
  }
}

async function readDatabaseIdentityUsing(
  client: Client,
  expectedDatabaseName: string,
): Promise<DatabaseIdentity | null> {
  const { rows } = await client.query<{
    system_identifier: string;
    database_name: string;
  }>(`
    select system_identifier::text as system_identifier,
           current_database() as database_name
    from pg_catalog.pg_control_system()
  `);
  const identity = rows[0];
  if (
    !identity ||
    !/^\d+$/.test(identity.system_identifier) ||
    identity.database_name !== expectedDatabaseName
  ) {
    return null;
  }
  return {
    systemIdentifier: identity.system_identifier,
    databaseName: identity.database_name,
  };
}

function compareUuid(left: string, right: string) {
  return left < right ? -1 : left > right ? 1 : 0;
}

async function readCompleteInventoryUsing(
  trustedClient: Client,
  restoredClient: Client,
  fixtureNamespace: string,
  pageSize: number,
) {
  const trustedDatabase = drizzle(trustedClient, { schema });
  const restoredDatabase = drizzle(restoredClient, { schema });
  const holds: Array<{
    operationId: string;
    evidence: RestoredConversationRuntimeOperationEvidenceResult;
  }> = [];
  let cursor: string | null = null;
  let pages = 0;
  let comparedOperations = 0;
  let matchedOperations = 0;

  await trustedDatabase.transaction(async (trusted) => {
    await trusted.execute(
      sql`SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY`,
    );
    await restoredDatabase.transaction(async (restored) => {
      await restored.execute(
        sql`SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY`,
      );

      while (true) {
        const page = await compareRestoredConversationRuntimePageUsing(
          trusted,
          restored,
          { fixtureNamespace, afterOperationId: cursor, limit: pageSize },
        );
        if (page.status !== "page" || page.entries.length > pageSize) {
          throw new Error("restore_page_unavailable");
        }

        pages += 1;
        comparedOperations += page.entries.length;
        let previousOperationId = cursor;
        for (const entry of page.entries) {
          const parsedOperationId = operationIdSchema.safeParse(
            entry.operationId,
          );
          if (!parsedOperationId.success) {
            throw new Error("restore_page_cursor_invalid");
          }
          const operationId = parsedOperationId.data;
          if (
            previousOperationId !== null &&
            compareUuid(operationId, previousOperationId) <= 0
          ) {
            throw new Error("restore_page_cursor_invalid");
          }
          previousOperationId = operationId;
          if (entry.evidence.status === "match") {
            matchedOperations += 1;
          } else {
            holds.push({ operationId, evidence: entry.evidence });
          }
        }

        if (page.nextCursor === null) break;
        const parsedNextCursor = operationIdSchema.safeParse(page.nextCursor);
        const lastOperationId = page.entries.at(-1)?.operationId;
        if (
          !parsedNextCursor.success ||
          !lastOperationId ||
          parsedNextCursor.data !== lastOperationId.toLowerCase() ||
          page.entries.length !== pageSize ||
          (cursor !== null && compareUuid(parsedNextCursor.data, cursor) <= 0)
        ) {
          throw new Error("restore_page_cursor_invalid");
        }
        cursor = parsedNextCursor.data;
      }
    });
  });

  return { holds, pages, comparedOperations, matchedOperations };
}

async function main() {
  const arguments_ = parseArguments(process.argv.slice(2));
  if (!arguments_) {
    writeFailure("invalid_arguments");
    return;
  }

  const trustedTarget = parseLoopbackDatabaseUrl(
    process.env.ECR_RESTORE_TRUSTED_DATABASE_URL,
  );
  const restoredTarget = parseLoopbackDatabaseUrl(
    process.env.ECR_RESTORE_TARGET_DATABASE_URL,
  );
  if (!trustedTarget || !restoredTarget) {
    writeFailure("invalid_configuration");
    return;
  }

  const trustedClient = new Client({
    connectionString: trustedTarget.connectionString,
    connectionTimeoutMillis: 5_000,
  });
  const restoredClient = new Client({
    connectionString: restoredTarget.connectionString,
    connectionTimeoutMillis: 5_000,
  });
  let transportFailure = false;
  trustedClient.on("error", () => {
    transportFailure = true;
  });
  restoredClient.on("error", () => {
    transportFailure = true;
  });
  try {
    try {
      await trustedClient.connect();
      await restoredClient.connect();
    } catch {
      writeFailure("database_unavailable");
      return;
    }

    let trustedIdentity: DatabaseIdentity | null;
    let restoredIdentity: DatabaseIdentity | null;
    try {
      [trustedIdentity, restoredIdentity] = await Promise.all([
        readDatabaseIdentityUsing(
          trustedClient,
          trustedTarget.expectedDatabaseName,
        ),
        readDatabaseIdentityUsing(
          restoredClient,
          restoredTarget.expectedDatabaseName,
        ),
      ]);
    } catch {
      writeFailure("database_identity_unavailable");
      return;
    }
    if (!trustedIdentity || !restoredIdentity) {
      writeFailure("database_identity_mismatch");
      return;
    }
    if (
      trustedIdentity.systemIdentifier === restoredIdentity.systemIdentifier &&
      trustedIdentity.databaseName === restoredIdentity.databaseName
    ) {
      writeFailure("databases_not_distinct");
      return;
    }

    let inventory: Awaited<ReturnType<typeof readCompleteInventoryUsing>>;
    try {
      inventory = await readCompleteInventoryUsing(
        trustedClient,
        restoredClient,
        arguments_.fixtureNamespace,
        arguments_.pageSize,
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : "";
      writeFailure(
        message === "restore_page_cursor_invalid"
          ? "page_cursor_invalid"
          : "snapshot_read_failed",
      );
      return;
    }

    if (transportFailure) {
      writeFailure("snapshot_read_failed");
      return;
    }
    const { holds } = inventory;
    process.stdout.write(
      `${JSON.stringify({
        status: holds.length === 0 ? "compared" : "hold",
        pages: inventory.pages,
        comparedOperations: inventory.comparedOperations,
        matchedOperations: inventory.matchedOperations,
        holds,
      })}\n`,
    );
    if (holds.length > 0) process.exitCode = 2;
  } finally {
    await Promise.all([
      trustedClient.end().catch(() => {}),
      restoredClient.end().catch(() => {}),
    ]);
  }
}

void main().catch(() => {
  writeFailure("restore_inspection_failed");
});
