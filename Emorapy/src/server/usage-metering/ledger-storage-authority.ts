import { eq, sql } from "drizzle-orm";

import type { ConversationRuntimeTransaction } from "@/server/runtime/conversation-runtime-authority-port";
import { usageLedgerStorageAuthority } from "@/server/data/schema/usage-ledger";

const authorityLockName = "emorapy.usage-ledger.authority";
const writerGenerationSetting = "emorapy.usage_ledger_writer_generation";

type TransactionModeRow = Readonly<{
  transaction_isolation: unknown;
  transaction_read_only: unknown;
}>;

type WriterSettingRow = Readonly<{ writer_generation: unknown }>;

function normalizeGeneration(value: unknown, name: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1) {
    throw new Error(`Invalid usage ledger ${name}`);
  }
  return value;
}

async function requireReadCommittedTransactionUsing(
  transaction: ConversationRuntimeTransaction,
): Promise<string> {
  const result = await transaction.execute<TransactionModeRow>(sql`
    select current_setting('transaction_isolation') as transaction_isolation,
           current_setting('transaction_read_only') as transaction_read_only
  `);
  const row = result.rows[0];
  if (
    row?.transaction_isolation !== "read committed" ||
    (row.transaction_read_only !== "on" && row.transaction_read_only !== "off")
  ) {
    throw new Error(
      "Usage ledger authority requires a READ COMMITTED transaction",
    );
  }
  return row.transaction_read_only;
}

async function acquireSharedAuthorityLockUsing(
  transaction: ConversationRuntimeTransaction,
): Promise<void> {
  await transaction.execute(sql`
    select pg_catalog.pg_advisory_xact_lock_shared(
      pg_catalog.hashtextextended(${authorityLockName}, 0)
    )
  `);
}

export async function readUsageLedgerStorageAuthorityUsing(
  transaction: Pick<ConversationRuntimeTransaction, "select">,
): Promise<
  Readonly<{
    paused: boolean;
    writerGeneration: number;
    minimumReaderGeneration: number;
  }>
> {
  const rows = await transaction
    .select({
      singleton: usageLedgerStorageAuthority.singleton,
      paused: usageLedgerStorageAuthority.paused,
      writerGeneration: usageLedgerStorageAuthority.writerGeneration,
      minimumReaderGeneration:
        usageLedgerStorageAuthority.minimumReaderGeneration,
    })
    .from(usageLedgerStorageAuthority)
    .where(eq(usageLedgerStorageAuthority.singleton, true))
    .limit(2);
  const row = rows[0];
  if (rows.length !== 1 || !row || row.singleton !== true) {
    throw new Error("Usage ledger storage authority is missing or ambiguous");
  }
  if (typeof row.paused !== "boolean") {
    throw new Error("Usage ledger storage authority state is invalid");
  }
  return {
    paused: row.paused,
    writerGeneration: normalizeGeneration(
      row.writerGeneration,
      "writer generation",
    ),
    minimumReaderGeneration: normalizeGeneration(
      row.minimumReaderGeneration,
      "minimum reader generation",
    ),
  };
}

export async function requireUsageLedgerReaderUsing(
  transaction: ConversationRuntimeTransaction,
  readerGeneration: number,
): Promise<void> {
  const requestedReaderGeneration = normalizeGeneration(
    readerGeneration,
    "reader generation",
  );
  await requireReadCommittedTransactionUsing(transaction);
  await acquireSharedAuthorityLockUsing(transaction);
  const authority = await readUsageLedgerStorageAuthorityUsing(transaction);
  if (requestedReaderGeneration < authority.minimumReaderGeneration) {
    throw new Error("Usage ledger reader generation is no longer allowed");
  }
}

export async function beginUsageLedgerWriteUsing(
  transaction: ConversationRuntimeTransaction,
  input: Readonly<{
    readerGeneration: number;
    writerGeneration: number;
  }>,
): Promise<void> {
  const readerGeneration = normalizeGeneration(
    input.readerGeneration,
    "reader generation",
  );
  const writerGeneration = normalizeGeneration(
    input.writerGeneration,
    "writer generation",
  );
  const transactionReadOnly =
    await requireReadCommittedTransactionUsing(transaction);
  if (transactionReadOnly !== "off") {
    throw new Error("Usage ledger writer requires a READ WRITE transaction");
  }
  await acquireSharedAuthorityLockUsing(transaction);
  const authority = await readUsageLedgerStorageAuthorityUsing(transaction);
  if (authority.paused) {
    throw new Error("Usage ledger writes are paused");
  }
  if (readerGeneration < authority.minimumReaderGeneration) {
    throw new Error("Usage ledger reader generation is no longer allowed");
  }
  if (writerGeneration !== authority.writerGeneration) {
    throw new Error("Usage ledger writer generation is not current");
  }

  const setting = await transaction.execute<WriterSettingRow>(sql`
    select pg_catalog.set_config(
      ${writerGenerationSetting},
      ${String(writerGeneration)},
      true
    ) as writer_generation
  `);
  if (setting.rows[0]?.writer_generation !== String(writerGeneration)) {
    throw new Error("Usage ledger writer generation could not be set");
  }
}
