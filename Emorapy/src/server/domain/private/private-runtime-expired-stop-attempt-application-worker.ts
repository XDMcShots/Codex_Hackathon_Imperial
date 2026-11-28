import { and, asc, eq, gt, isNotNull, lte, notExists, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";

import { privateConversationOperationAuthorityContract } from "@/server/ai/contracts/private-conversation-operation-authority";
import {
  conversationRuntimeInputProfileId,
  conversationRuntimeTaskId,
} from "@/server/ai/conversation-runtime/contracts/operation-registration";
import type { EmorapyDatabase } from "@/server/data/database";
import { privateModelRuns } from "@/server/data/schema/private";
import {
  privateRuntimeOperations,
  privateRuntimePublications,
} from "@/server/data/schema/private-runtime";
import {
  providerExposureAttempts,
  providerOperationGraphs,
} from "@/server/data/schema/provider-operation";
import {
  providerRuntimeAttemptEvents,
  providerRuntimeNodeBindings,
} from "@/server/data/schema/provider-runtime";
import { createContentSafeLogger } from "@/server/observability/content-safe-logger";

import { recoverExpiredStoppedPrivateAttemptUsing } from "./private-runtime-expired-stop-attempt-recovery";

const PAGE_SIZE = 8;
const SWEEP_INTERVAL_MS = 1_000;

export type PrivateRuntimeExpiredStopApplicationWorkerHandle = Readonly<{
  namespace: string;
  stop: () => Promise<void>;
}>;

type StartPrivateRuntimeExpiredStopApplicationWorkerOptions = Readonly<{
  database: EmorapyDatabase;
  fixtureNamespace: string;
}>;

type SweepPage = Readonly<{
  operationIds: readonly string[];
  nextCursor: string | null;
}>;

type RegisteredWorker = Readonly<{
  database: EmorapyDatabase;
  handle: PrivateRuntimeExpiredStopApplicationWorkerHandle;
}>;

const workersByNamespace = new Map<string, RegisteredWorker>();

function reportUnavailable(): void {
  createContentSafeLogger().warn("readiness_check_failed", {
    operation: "readiness.check",
    status: "unavailable",
  });
}

async function readExpiredStoppedAttemptPageUsing(
  database: EmorapyDatabase,
  fixtureNamespace: string,
  cursor: string | null,
): Promise<SweepPage> {
  const laterNodeBinding = alias(
    providerRuntimeNodeBindings,
    "later_private_runtime_node_binding",
  );
  const laterPhysicalAttempt = alias(
    providerExposureAttempts,
    "later_private_physical_attempt",
  );

  const laterNodes = database
    .select({ nodeId: laterNodeBinding.nodeId })
    .from(laterNodeBinding)
    .innerJoin(
      laterPhysicalAttempt,
      and(
        eq(laterPhysicalAttempt.fixtureNamespace, fixtureNamespace),
        eq(laterPhysicalAttempt.graphId, laterNodeBinding.graphId),
        eq(laterPhysicalAttempt.nodeId, laterNodeBinding.nodeId),
      ),
    )
    .where(
      and(
        eq(laterNodeBinding.fixtureNamespace, fixtureNamespace),
        eq(laterNodeBinding.graphId, providerOperationGraphs.graphId),
        gt(laterNodeBinding.ordinal, providerRuntimeNodeBindings.ordinal),
      ),
    );

  const firstResult = database
    .select({ attemptId: providerRuntimeAttemptEvents.attemptId })
    .from(providerRuntimeAttemptEvents)
    .where(
      and(
        eq(providerRuntimeAttemptEvents.fixtureNamespace, fixtureNamespace),
        eq(
          providerRuntimeAttemptEvents.attemptId,
          providerExposureAttempts.attemptId,
        ),
        eq(providerRuntimeAttemptEvents.sequence, 1),
        eq(providerRuntimeAttemptEvents.kind, "result"),
      ),
    );

  const existingPublication = database
    .select({ receiptId: privateRuntimePublications.receiptId })
    .from(privateRuntimePublications)
    .where(
      and(
        eq(privateRuntimePublications.fixtureNamespace, fixtureNamespace),
        eq(
          privateRuntimePublications.ownerUserId,
          privateRuntimeOperations.ownerUserId,
        ),
        eq(
          privateRuntimePublications.threadId,
          privateRuntimeOperations.threadId,
        ),
        eq(
          privateRuntimePublications.runId,
          privateRuntimeOperations.operationId,
        ),
      ),
    );

  const rows = await database
    .select({ operationId: privateRuntimeOperations.operationId })
    .from(privateRuntimeOperations)
    .innerJoin(
      privateModelRuns,
      and(
        eq(privateModelRuns.fixtureNamespace, fixtureNamespace),
        eq(privateModelRuns.id, privateRuntimeOperations.operationId),
        eq(privateModelRuns.ownerUserId, privateRuntimeOperations.ownerUserId),
        eq(privateModelRuns.threadId, privateRuntimeOperations.threadId),
        eq(
          privateModelRuns.sourceMessageId,
          privateRuntimeOperations.sourceMessageId,
        ),
        eq(
          privateModelRuns.taskId,
          privateConversationOperationAuthorityContract.taskId,
        ),
        eq(privateModelRuns.status, "withheld"),
        eq(privateModelRuns.failureKind, "user_stopped"),
      ),
    )
    .innerJoin(
      providerOperationGraphs,
      and(
        eq(providerOperationGraphs.fixtureNamespace, fixtureNamespace),
        eq(
          providerOperationGraphs.operationId,
          privateRuntimeOperations.operationId,
        ),
        eq(providerOperationGraphs.taskId, conversationRuntimeTaskId),
        eq(
          providerOperationGraphs.inputProfileId,
          conversationRuntimeInputProfileId,
        ),
      ),
    )
    .innerJoin(
      providerRuntimeNodeBindings,
      and(
        eq(providerRuntimeNodeBindings.fixtureNamespace, fixtureNamespace),
        eq(
          providerRuntimeNodeBindings.graphId,
          providerOperationGraphs.graphId,
        ),
      ),
    )
    .innerJoin(
      providerExposureAttempts,
      and(
        eq(providerExposureAttempts.fixtureNamespace, fixtureNamespace),
        eq(providerExposureAttempts.graphId, providerOperationGraphs.graphId),
        eq(providerExposureAttempts.nodeId, providerRuntimeNodeBindings.nodeId),
        eq(providerExposureAttempts.providerOutcome, "dispatched"),
        eq(providerExposureAttempts.validationOutcome, "pending"),
        eq(providerExposureAttempts.publicationOutcome, "withheld"),
      ),
    )
    .where(
      and(
        eq(privateRuntimeOperations.fixtureNamespace, fixtureNamespace),
        eq(privateRuntimeOperations.state, "cancelled"),
        isNotNull(privateRuntimeOperations.leaseExpiresAt),
        lte(privateRuntimeOperations.leaseExpiresAt, sql`clock_timestamp()`),
        cursor === null
          ? undefined
          : gt(privateRuntimeOperations.operationId, cursor),
        notExists(laterNodes),
        notExists(firstResult),
        notExists(existingPublication),
      ),
    )
    .orderBy(asc(privateRuntimeOperations.operationId))
    .limit(PAGE_SIZE);

  const operationIds = rows.map(({ operationId }) => operationId);
  return {
    operationIds,
    nextCursor:
      operationIds.length === PAGE_SIZE ? (operationIds.at(-1) ?? null) : null,
  };
}

export function startPrivateRuntimeExpiredStopAttemptApplicationWorker(
  options: StartPrivateRuntimeExpiredStopApplicationWorkerOptions,
): PrivateRuntimeExpiredStopApplicationWorkerHandle | null {
  const { database, fixtureNamespace } = options;
  if (
    typeof fixtureNamespace !== "string" ||
    fixtureNamespace.trim() === "" ||
    fixtureNamespace.length > 128 ||
    typeof database?.select !== "function"
  ) {
    reportUnavailable();
    return null;
  }

  const existing = workersByNamespace.get(fixtureNamespace);
  if (existing !== undefined) {
    if (existing.database === database) return existing.handle;
    reportUnavailable();
    return null;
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

  async function runPage(): Promise<void> {
    const page = await readExpiredStoppedAttemptPageUsing(
      database,
      fixtureNamespace,
      cursor,
    );
    cursor = page.nextCursor;
    for (const operationId of page.operationIds) {
      if (stopped) return;
      try {
        await recoverExpiredStoppedPrivateAttemptUsing({
          database,
          fixtureNamespace,
          operationId,
        });
      } catch {
        // Another process or a transient database failure may own the proof.
      }
    }
  }

  async function tick(): Promise<void> {
    if (stopped || inFlight !== null) return;
    const currentRun = (async () => {
      try {
        await runPage();
      } catch {
        // Preserve the cursor after a failed page and try again next tick.
      }
    })();
    inFlight = currentRun;
    try {
      await currentRun;
    } finally {
      if (inFlight === currentRun) inFlight = null;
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
      await inFlight;
      if (workersByNamespace.get(fixtureNamespace)?.handle === handle) {
        workersByNamespace.delete(fixtureNamespace);
      }
      process.removeListener("SIGINT", onShutdownSignal);
      process.removeListener("SIGTERM", onShutdownSignal);
    })();
    return stopPromise;
  }

  function onShutdownSignal(): void {
    void stop();
  }

  const handle = Object.freeze({ namespace: fixtureNamespace, stop });
  workersByNamespace.set(fixtureNamespace, Object.freeze({ database, handle }));
  process.once("SIGINT", onShutdownSignal);
  process.once("SIGTERM", onShutdownSignal);
  schedule();
  return handle;
}
