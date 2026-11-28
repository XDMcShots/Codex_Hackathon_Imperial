import { sql } from "drizzle-orm";

import type { ConversationRuntimeTransaction } from "../runtime/conversation-runtime-authority-port";
import { id } from "./observation";
import { MemoryRepository, Meter, type Repository, type State } from "./ledger";
import { replayJournal } from "./replay";
import {
  decodePortableOrLegacyUsageJournalEntry,
  eventIdentitySchema,
  type JournalEntry,
} from "./ledger-storage-codec";
import { requireUsageLedgerReaderUsing } from "./ledger-storage-authority";

type JoinedJournalRow = Readonly<{
  scope_ledger_id: unknown;
  revision: unknown;
  receipt_ledger_id: unknown;
  ordinal: unknown;
  event_id: unknown;
  entry: unknown;
}>;

type CapturedTransactionResult =
  Readonly<{ captured: false }> | Readonly<{ captured: true; value: unknown }>;

class TransactionResultRepository implements Repository {
  #captured: CapturedTransactionResult = { captured: false };

  constructor(private readonly memory: MemoryRepository) {}

  read(): State {
    return this.memory.read();
  }

  transact<T>(work: (draft: State) => T): T {
    this.#captured = { captured: false };
    return this.memory.transact((draft) => {
      const result = work(draft);
      this.#captured = { captured: true, value: structuredClone(result) };
      return result;
    });
  }

  takeCapturedResult(): CapturedTransactionResult {
    const captured = this.#captured;
    this.#captured = { captured: false };
    return captured;
  }
}

export function createTransactionCapturedMeter(state: State): Readonly<{
  meter: Meter;
  repository: TransactionResultRepository;
}> {
  const memory = new MemoryRepository();
  const clonedState = structuredClone(state);
  memory.transact((draft) => Object.assign(draft, clonedState));
  const repository = new TransactionResultRepository(memory);
  return { meter: new Meter(repository), repository };
}

export function readRevision(value: unknown, label: string): number {
  let revision: bigint;
  if (typeof value === "number") {
    if (!Number.isSafeInteger(value) || value < 0) {
      throw new Error(`Invalid ${label}`);
    }
    revision = BigInt(value);
  } else if (typeof value === "string" && /^(0|[1-9][0-9]*)$/.test(value)) {
    revision = BigInt(value);
  } else {
    throw new Error(`Invalid ${label}`);
  }
  if (revision > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new Error(`Invalid ${label}`);
  }
  return Number(revision);
}

export function readEventId(raw: unknown): string | null {
  const parsed = eventIdentitySchema.safeParse(raw);
  return parsed.success ? parsed.data.eventId : null;
}

async function readUsageLedgerJournalWithinUsing(
  transaction: ConversationRuntimeTransaction,
  rawLedgerId: unknown,
): Promise<Readonly<{ revision: number; meter: Meter }>> {
  const ledgerId = id.parse(rawLedgerId);
  const result = await transaction.execute<JoinedJournalRow>(sql`
    select scope.ledger_id as scope_ledger_id,
           scope.revision::text as revision,
           receipt.ledger_id as receipt_ledger_id,
           receipt.ordinal::text as ordinal,
           receipt.event_id,
           receipt.entry
    from usage_ledger.scopes as scope
    left join usage_ledger.receipts as receipt
      on receipt.ledger_id = scope.ledger_id
    where scope.ledger_id = ${ledgerId}
    order by receipt.ordinal asc
  `);
  if (result.rows.length === 0) throw new Error("Usage ledger not found");

  const firstRow = result.rows[0];
  if (!firstRow || firstRow.scope_ledger_id !== ledgerId) {
    throw new Error("Usage ledger scope identity mismatch");
  }
  const revision = readRevision(firstRow.revision, "ledger revision");
  const journal: JournalEntry[] = [];
  const seenEventIds = new Set<string>();
  for (const row of result.rows) {
    if (
      row.scope_ledger_id !== ledgerId ||
      readRevision(row.revision, "ledger revision") !== revision
    ) {
      throw new Error("Usage ledger scope snapshot mismatch");
    }
    if (row.receipt_ledger_id === null) {
      if (
        row.ordinal !== null ||
        row.event_id !== null ||
        row.entry !== null ||
        result.rows.length !== 1 ||
        revision !== 0
      ) {
        throw new Error("Usage ledger journal is incomplete");
      }
      continue;
    }
    const ordinal = readRevision(row.ordinal, "journal ordinal");
    if (
      row.receipt_ledger_id !== ledgerId ||
      ordinal !== journal.length + 1 ||
      typeof row.event_id !== "string"
    ) {
      throw new Error("Usage ledger journal identity mismatch");
    }
    const eventId = id.parse(row.event_id);
    const entry = decodePortableOrLegacyUsageJournalEntry(
      structuredClone(row.entry),
    );
    const commandIdentity = eventIdentitySchema.parse(entry.command);
    if (commandIdentity.eventId !== eventId || seenEventIds.has(eventId)) {
      throw new Error("Usage ledger journal event mismatch");
    }
    seenEventIds.add(eventId);
    journal.push(entry);
  }
  if (journal.length !== revision) {
    throw new Error("Usage ledger journal count mismatch");
  }
  const meter = replayJournal(journal);
  if (meter.snapshot().revision !== revision) {
    throw new Error("Usage ledger replay revision mismatch");
  }
  return { revision, meter };
}

export async function readUsageLedgerJournalUsing(
  transaction: ConversationRuntimeTransaction,
  input: Readonly<{ ledgerId: string; readerGeneration: number }>,
): Promise<Readonly<{ revision: number; meter: Meter }>> {
  const ledgerId = id.parse(input.ledgerId);
  if (
    !Number.isSafeInteger(input.readerGeneration) ||
    input.readerGeneration < 1
  ) {
    throw new Error("Invalid usage ledger reader generation");
  }
  await requireUsageLedgerReaderUsing(transaction, input.readerGeneration);
  return readUsageLedgerJournalWithinUsing(transaction, ledgerId);
}
