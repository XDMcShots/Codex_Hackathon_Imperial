import { beforeEach, describe, expect, it, vi } from "vitest";

import { readUsageLedgerDisplayUsing } from "@/server/usage-metering/ledger-storage-repository";
import { createAccountUsageDisplayReader } from "@/server/usage-metering/account-display";

vi.mock("@/server/usage-metering/ledger-storage-repository", () => ({
  readUsageLedgerDisplayUsing: vi.fn(),
}));

type Transaction = Parameters<typeof readUsageLedgerDisplayUsing>[0];
type Binding = Parameters<typeof readUsageLedgerDisplayUsing>[1]["binding"];
type Request = Parameters<
  ReturnType<typeof createAccountUsageDisplayReader>
>[1];

const transaction = {} as Transaction;
const request: Request = {
  actorId: "actor-current",
  fixtureNamespace: "usage-display-test",
  kind: "private",
  at: "2026-11-24T12:00:00.000Z",
};

const binding: Binding = {
  ledgerId: "ledger-current",
  grantId: "grant-current",
  accountId: "account-current",
  cycleId: "cycle-current",
  poolId: "pool-current",
  kind: "private",
  policyVersion: "policy-current",
  actorId: "actor-current",
};

describe("createAccountUsageDisplayReader", () => {
  beforeEach(() => vi.clearAllMocks());

  it("passes verified identity and time to the resolver and skips ledger reads when unsubscribed", async () => {
    const resolveEntitlementWithin = vi.fn(async () => ({
      status: "unsubscribed" as const,
    }));
    const read = createAccountUsageDisplayReader(resolveEntitlementWithin);

    await expect(read(transaction, request)).resolves.toEqual({
      status: "unsubscribed",
    });
    expect(resolveEntitlementWithin).toHaveBeenCalledWith(transaction, request);
    expect(readUsageLedgerDisplayUsing).not.toHaveBeenCalled();
  });

  it("preserves temporary unavailability without reading the ledger", async () => {
    const read = createAccountUsageDisplayReader(async () => ({
      status: "unavailable" as const,
    }));

    await expect(read(transaction, request)).resolves.toEqual({
      status: "unavailable",
    });
    expect(readUsageLedgerDisplayUsing).not.toHaveBeenCalled();
  });

  it.each([
    ["actor", { ...binding, actorId: "actor-other" }],
    ["pool kind", { ...binding, kind: "shared" as const }],
  ])(
    "rejects an entitlement with a mismatched %s",
    async (_field, resolvedBinding) => {
      const read = createAccountUsageDisplayReader(async () => ({
        status: "available" as const,
        readerGeneration: 2,
        binding: resolvedBinding,
      }));

      await expect(read(transaction, request)).resolves.toEqual({
        status: "unavailable",
      });
      expect(readUsageLedgerDisplayUsing).not.toHaveBeenCalled();
    },
  );

  it("passes the resolver binding to the existing ledger reader and returns its visible result", async () => {
    const display = {
      remainingPercent: "77.00",
      resetAt: "2026-12-01T00:00:00.000Z",
      capacityState: "available",
      notice: null,
    } as const;
    const ledgerResult = {
      status: "available" as const,
      displayRevision: "visible-revision",
      display,
    };
    vi.mocked(readUsageLedgerDisplayUsing).mockResolvedValue(ledgerResult);
    const read = createAccountUsageDisplayReader(async () => ({
      status: "available" as const,
      readerGeneration: 2,
      binding,
    }));

    await expect(read(transaction, request)).resolves.toEqual(ledgerResult);
    expect(readUsageLedgerDisplayUsing).toHaveBeenCalledWith(transaction, {
      readerGeneration: 2,
      at: request.at,
      binding,
    });
  });
});
