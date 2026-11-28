import type { DatabaseConnection } from "@/server/data/database";
import { readUsageLedgerStorageAuthorityUsing } from "@/server/usage-metering/ledger-storage-authority";

import {
  runConversationRuntimeReplyUsageSettlementPage,
  type ConversationRuntimeReplyUsageSettlementPageInput,
} from "./conversation-runtime-reply-usage-settlement-page";

const PAGE_SIZE = 8;
const SWEEP_INTERVAL_MS = 1_000;

type WorkerConnection = Pick<DatabaseConnection, "database" | "close">;
type SettlementPlanResolver =
  ConversationRuntimeReplyUsageSettlementPageInput["resolveApprovedSettlementPlan"];

export type ConversationRuntimeReplyUsageSettlementApplicationWorkerHandle =
  Readonly<{
    namespace: string;
    stop: () => Promise<void>;
  }>;

type StartWorkerOptions = Readonly<{
  connection: WorkerConnection;
  fixtureNamespace: string;
  resolveApprovedSettlementPlan: SettlementPlanResolver;
}>;

type RegisteredWorker = Readonly<{
  connection: WorkerConnection;
  resolveApprovedSettlementPlan: SettlementPlanResolver;
  handle: ConversationRuntimeReplyUsageSettlementApplicationWorkerHandle;
}>;

const workersByNamespace = new Map<string, RegisteredWorker>();

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isWorkerConnection(value: unknown): value is WorkerConnection {
  if (!isRecord(value) || typeof value.close !== "function") return false;
  const database = value.database;
  return (
    isRecord(database) &&
    typeof database.execute === "function" &&
    typeof database.transaction === "function"
  );
}

export function startConversationRuntimeReplyUsageSettlementApplicationWorker(
  input: StartWorkerOptions,
): ConversationRuntimeReplyUsageSettlementApplicationWorkerHandle | null {
  if (!isRecord(input)) return null;

  const connectionCandidate = input.connection;
  const resolver = input.resolveApprovedSettlementPlan;
  const fixtureNamespace = input.fixtureNamespace;
  if (
    !isWorkerConnection(connectionCandidate) ||
    typeof resolver !== "function" ||
    typeof fixtureNamespace !== "string" ||
    fixtureNamespace.trim() === "" ||
    fixtureNamespace.length > 128
  ) {
    return null;
  }

  const connection = connectionCandidate;
  const existing = workersByNamespace.get(fixtureNamespace);
  if (existing !== undefined) {
    return existing.connection === connection &&
      existing.resolveApprovedSettlementPlan === resolver
      ? existing.handle
      : null;
  }

  for (const [registeredNamespace, worker] of workersByNamespace) {
    if (
      registeredNamespace !== fixtureNamespace &&
      worker.connection === connection
    ) {
      return null;
    }
  }

  let cursor: string | null = null;
  let stopped = false;
  let inFlight: Promise<void> | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let stopPromise: Promise<void> | null = null;

  function schedule(): void {
    if (stopped || timer !== null) return;
    timer = setTimeout(() => {
      timer = null;
      void tick();
    }, SWEEP_INTERVAL_MS);
    timer.unref?.();
  }

  async function runTick(): Promise<void> {
    const authority = await connection.database.transaction(
      (transaction) => readUsageLedgerStorageAuthorityUsing(transaction),
      { isolationLevel: "read committed", accessMode: "read only" },
    );
    if (stopped || authority.paused) return;

    const page = await runConversationRuntimeReplyUsageSettlementPage({
      database: connection.database,
      fixtureNamespace,
      afterOperationId: cursor,
      limit: PAGE_SIZE,
      resolveApprovedSettlementPlan: resolver,
    });
    if (page.status === "completed") cursor = page.nextCursor;
  }

  async function tick(): Promise<void> {
    if (stopped || inFlight !== null) return;
    const current = (async () => {
      try {
        await runTick();
      } catch {
        // Keep the cursor so transient failures can be retried on the next tick.
      }
    })();
    inFlight = current;
    try {
      await current;
    } finally {
      if (inFlight === current) inFlight = null;
      schedule();
    }
  }

  function stop(): Promise<void> {
    if (stopPromise !== null) return stopPromise;
    stopped = true;
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }

    stopPromise = (async () => {
      try {
        await inFlight;
      } finally {
        try {
          await connection.close();
        } catch {
          throw new Error("Settlement worker connection could not be closed");
        } finally {
          if (workersByNamespace.get(fixtureNamespace)?.handle === handle) {
            workersByNamespace.delete(fixtureNamespace);
          }
          process.removeListener("SIGINT", onShutdownSignal);
          process.removeListener("SIGTERM", onShutdownSignal);
        }
      }
    })();
    return stopPromise;
  }

  function onShutdownSignal(): void {
    void stop().catch(() => undefined);
  }

  const handle = Object.freeze({ namespace: fixtureNamespace, stop });
  workersByNamespace.set(
    fixtureNamespace,
    Object.freeze({
      connection,
      resolveApprovedSettlementPlan: resolver,
      handle,
    }),
  );
  process.once("SIGINT", onShutdownSignal);
  process.once("SIGTERM", onShutdownSignal);
  schedule();
  return handle;
}
