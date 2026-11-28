import { beforeEach, describe, expect, it, vi } from "vitest";

import type {
  ConversationRuntimeLedgerCurrentObservation,
  ConversationRuntimeReplyUsageSettlementObservationPlan,
  ConversationRuntimeReplyUsageSettlementReadinessResult,
} from "@/server/runtime/conversation-runtime-usage-settlement-readiness";
import { readConversationRuntimeReplyUsageSettlementReadinessForUpdateUsing } from "@/server/runtime/conversation-runtime-usage-settlement-readiness";
import {
  settleConversationRuntimeReplyUsageUsing,
  type ConversationRuntimeReplyUsageSettlementInput,
} from "@/server/runtime/conversation-runtime-reply-usage-settlement";
import {
  applyUsageLedgerCommandUsing,
  readUsageLedgerOperationObservationsForUpdateUsing,
  readUsageLedgerSettlementReplayUsing,
} from "@/server/usage-metering/ledger-storage-repository";
import type { ConversationRuntimeTransaction } from "@/server/runtime/conversation-runtime-authority-port";

const mocks = vi.hoisted(() => ({
  readiness: vi.fn(),
  apply: vi.fn(),
  readObservations: vi.fn(),
  replay: vi.fn(),
}));

vi.mock(
  "@/server/runtime/conversation-runtime-usage-settlement-readiness",
  () => ({
    readConversationRuntimeReplyUsageSettlementReadinessForUpdateUsing:
      mocks.readiness,
  }),
);

vi.mock("@/server/usage-metering/ledger-storage-repository", () => ({
  applyUsageLedgerCommandUsing: mocks.apply,
  readUsageLedgerOperationObservationsForUpdateUsing: mocks.readObservations,
  readUsageLedgerSettlementReplayUsing: mocks.replay,
}));

const operationId = "11111111-1111-4111-8111-111111111111";
const transaction = {} as ConversationRuntimeTransaction;
const scope = {
  fixtureNamespace: "scoped-settlement-observe-test",
  operationId,
};
const binding = {
  ledgerId: "ledger_scope_test",
  grantId: "grant_scope_test",
  accountId: "account_scope_test",
  cycleId: "cycle_scope_test",
  poolId: "pool_scope_test",
  kind: "private" as const,
  policyVersion: "policy_scope_test",
  actorId: "actor_scope_test",
};
const input = {
  readerGeneration: 2,
  writerGeneration: 2,
  binding,
  command: {
    type: "settle" as const,
    eventId: "settle_event_test",
    operationId,
    at: "2026-11-24T22:00:00.000Z",
    latePolicy: "pending" as const,
  },
  scope,
  bindings: [],
} satisfies ConversationRuntimeReplyUsageSettlementInput;

function observation(attemptId: string, inputTokens: number) {
  return {
    version: "1",
    provider: "openai",
    requestId: `request_${attemptId}`,
    attemptId,
    operationId: "operation_scope_test",
    model: "model_test",
    tier: null,
    sourceAt: "2026-11-24T21:00:00.000Z",
    sequence: 1,
    final: true,
    classification: "provider_usage",
    rateVersion: "rate_test",
    input: inputTokens,
    cachedRead: null,
    cacheWrites: null,
    output: 2,
    reasoning: null,
    total: null,
    tools: null,
  } as const;
}

const expectedObservations: readonly ConversationRuntimeLedgerCurrentObservation[] =
  [
    {
      eventId: "observe_event_one",
      observation: observation("attempt_one", 3),
    },
    {
      eventId: "observe_event_two",
      observation: observation("attempt_two", 5),
    },
  ];

let publicationKind: ConversationRuntimeReplyUsageSettlementObservationPlan["publicationKind"] =
  "personal_reply";
let readinessResult: ConversationRuntimeReplyUsageSettlementReadinessResult = {
  status: "unavailable",
};

function readyResult(
  kind: ConversationRuntimeReplyUsageSettlementObservationPlan["publicationKind"],
): ConversationRuntimeReplyUsageSettlementReadinessResult {
  return {
    status: "ready_for_policy_check",
    operationId,
    graphId: "graph_scope_test",
    publication: {
      kind,
      receiptId: "receipt_scope_test",
      resultEventDigest: "a".repeat(64),
      publishedAt: "2026-11-24T21:30:00.000Z",
    },
    observationEventIds: expectedObservations.map(({ eventId }) => eventId),
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  publicationKind = "personal_reply";
  readinessResult = { status: "unavailable" };

  vi.mocked(readUsageLedgerSettlementReplayUsing).mockResolvedValue({
    status: "absent",
  });
  vi.mocked(
    readUsageLedgerOperationObservationsForUpdateUsing,
  ).mockResolvedValue({ status: "available", revision: 7, observations: [] });
  vi.mocked(applyUsageLedgerCommandUsing).mockResolvedValue({
    status: "rejected",
    revision: 7,
    result: { reason: "unexpected_command" },
  });
  vi.mocked(
    readConversationRuntimeReplyUsageSettlementReadinessForUpdateUsing,
  ).mockImplementation(
    async (callbackTransaction, callbackScope, _bindings, ledgerReader) => {
      if (typeof ledgerReader !== "function") {
        return { status: "unavailable" };
      }
      const plan = {
        publicationKind,
        observations: expectedObservations,
      } satisfies ConversationRuntimeReplyUsageSettlementObservationPlan;
      let current: readonly ConversationRuntimeLedgerCurrentObservation[];
      try {
        current = await ledgerReader(callbackTransaction, callbackScope, plan);
      } catch {
        return { status: "unavailable" };
      }
      void current;
      return readinessResult;
    },
  );
});

describe("scoped usage settlement observation backfill", () => {
  it("keeps direct settlement read-only when an observation is missing", async () => {
    readinessResult = {
      status: "pending",
      reason: "ledger_observation_missing",
    };
    const result = await settleConversationRuntimeReplyUsageUsing(
      transaction,
      input,
    );

    expect(result).toEqual({
      status: "pending",
      reason: "ledger_observation_missing",
    });
    expect(applyUsageLedgerCommandUsing).not.toHaveBeenCalled();
  });

  it("writes missing observations one revision at a time, rereads, and settles at the new revision", async () => {
    readinessResult = readyResult("personal_reply");
    vi.mocked(readUsageLedgerOperationObservationsForUpdateUsing)
      .mockResolvedValueOnce({
        status: "available",
        revision: 7,
        observations: [],
      })
      .mockResolvedValueOnce({
        status: "available",
        revision: 9,
        observations: structuredClone(expectedObservations),
      });
    vi.mocked(applyUsageLedgerCommandUsing)
      .mockResolvedValueOnce({
        status: "applied",
        revision: 8,
        result: { eventId: expectedObservations[0]?.eventId },
      })
      .mockResolvedValueOnce({
        status: "applied",
        revision: 9,
        result: { eventId: expectedObservations[1]?.eventId },
      })
      .mockResolvedValueOnce({
        status: "applied",
        revision: 10,
        result: { settled: true },
      });

    const result = await settleConversationRuntimeReplyUsageUsing(
      transaction,
      input,
      { backfillMissingObservations: true },
    );

    expect(result).toEqual({
      status: "applied",
      revision: 10,
      result: { settled: true },
    });
    const applyInputs = vi
      .mocked(applyUsageLedgerCommandUsing)
      .mock.calls.map(([, commandInput]) => commandInput);
    expect(applyInputs.map(({ command }) => command)).toEqual([
      {
        type: "observe",
        eventId: "observe_event_one",
        observation: expectedObservations[0]?.observation,
      },
      {
        type: "observe",
        eventId: "observe_event_two",
        observation: expectedObservations[1]?.observation,
      },
      input.command,
    ]);
    expect(applyInputs.map(({ expectedRevision }) => expectedRevision)).toEqual(
      [7, 8, 9],
    );
    expect(
      readUsageLedgerOperationObservationsForUpdateUsing,
    ).toHaveBeenCalledTimes(2);
  });

  it("does not backfill when the publication kind differs from the ledger binding", async () => {
    publicationKind = "shared_reply";
    readinessResult = readyResult("shared_reply");
    vi.mocked(
      readUsageLedgerOperationObservationsForUpdateUsing,
    ).mockResolvedValueOnce({
      status: "available",
      revision: 9,
      observations: structuredClone(expectedObservations),
    });

    const result = await settleConversationRuntimeReplyUsageUsing(
      transaction,
      input,
      { backfillMissingObservations: true },
    );

    expect(applyUsageLedgerCommandUsing).not.toHaveBeenCalled();
    expect(result).toEqual({ status: "unavailable" });
  });

  it("does not backfill when an existing observation conflicts", async () => {
    readinessResult = {
      status: "pending",
      reason: "ledger_observation_mismatch",
    };
    vi.mocked(
      readUsageLedgerOperationObservationsForUpdateUsing,
    ).mockResolvedValueOnce({
      status: "available",
      revision: 7,
      observations: [
        {
          eventId: expectedObservations[0]!.eventId,
          observation: observation("attempt_one", 99),
        },
      ],
    });

    const result = await settleConversationRuntimeReplyUsageUsing(
      transaction,
      input,
      { backfillMissingObservations: true },
    );

    expect(result).toEqual({
      status: "pending",
      reason: "ledger_observation_mismatch",
    });
    expect(applyUsageLedgerCommandUsing).not.toHaveBeenCalled();
  });

  it("does not backfill when current observations contain duplicate identities", async () => {
    readinessResult = {
      status: "pending",
      reason: "ledger_observation_mismatch",
    };
    vi.mocked(
      readUsageLedgerOperationObservationsForUpdateUsing,
    ).mockResolvedValueOnce({
      status: "available",
      revision: 7,
      observations: [expectedObservations[0]!, expectedObservations[0]!],
    });

    const result = await settleConversationRuntimeReplyUsageUsing(
      transaction,
      input,
      { backfillMissingObservations: true },
    );

    expect(result).toEqual({
      status: "pending",
      reason: "ledger_observation_mismatch",
    });
    expect(applyUsageLedgerCommandUsing).not.toHaveBeenCalled();
  });

  it("rethrows a later rejected observe so the scoped transaction rolls back earlier writes", async () => {
    vi.mocked(
      readUsageLedgerOperationObservationsForUpdateUsing,
    ).mockResolvedValueOnce({
      status: "available",
      revision: 7,
      observations: [],
    });
    vi.mocked(applyUsageLedgerCommandUsing)
      .mockResolvedValueOnce({
        status: "applied",
        revision: 8,
        result: { eventId: expectedObservations[0]?.eventId },
      })
      .mockResolvedValueOnce({
        status: "rejected",
        revision: 8,
        result: { reason: "synthetic_rejection" },
      });

    await expect(
      settleConversationRuntimeReplyUsageUsing(transaction, input, {
        backfillMissingObservations: true,
      }),
    ).rejects.toThrow("Usage observation backfill was not applied");

    expect(applyUsageLedgerCommandUsing).toHaveBeenCalledTimes(2);
    expect(
      vi
        .mocked(applyUsageLedgerCommandUsing)
        .mock.calls.map(([, commandInput]) => commandInput.expectedRevision),
    ).toEqual([7, 8]);
  });

  it("keeps initial ledger read failures on the original unavailable path", async () => {
    vi.mocked(
      readUsageLedgerOperationObservationsForUpdateUsing,
    ).mockRejectedValueOnce(new Error("synthetic initial read failure"));

    await expect(
      settleConversationRuntimeReplyUsageUsing(transaction, input),
    ).resolves.toEqual({ status: "unavailable" });
    expect(applyUsageLedgerCommandUsing).not.toHaveBeenCalled();
  });
});
