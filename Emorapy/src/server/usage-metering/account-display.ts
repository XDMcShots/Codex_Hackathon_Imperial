import {
  readUsageLedgerDisplayUsing,
  type UsageLedgerDisplayReadResult,
} from "./ledger-storage-repository";

type UsageDisplayRequest = Readonly<{
  actorId: string;
  fixtureNamespace: string;
  kind: "private" | "shared";
  at: string;
}>;

type UsageDisplayBinding = Parameters<
  typeof readUsageLedgerDisplayUsing
>[1]["binding"];

type ResolvedUsageEntitlement =
  | Readonly<{ status: "unsubscribed" }>
  | Readonly<{ status: "unavailable" }>
  | Readonly<{
      status: "available";
      readerGeneration: number;
      binding: UsageDisplayBinding;
    }>;

export type AccountUsageDisplayEntitlementResolver = (
  transaction: Parameters<typeof readUsageLedgerDisplayUsing>[0],
  request: UsageDisplayRequest,
) => Promise<ResolvedUsageEntitlement>;

export type AccountUsageDisplayReadResult =
  UsageLedgerDisplayReadResult | Readonly<{ status: "unsubscribed" }>;

export function createAccountUsageDisplayReader(
  resolveEntitlementWithin: AccountUsageDisplayEntitlementResolver,
) {
  return async function readAccountUsageDisplayWithin(
    transaction: Parameters<typeof readUsageLedgerDisplayUsing>[0],
    rawRequest: UsageDisplayRequest,
  ): Promise<AccountUsageDisplayReadResult> {
    const request = Object.freeze(structuredClone(rawRequest));
    const entitlement = await resolveEntitlementWithin(transaction, request);

    if (entitlement.status !== "available") {
      return { status: entitlement.status };
    }
    if (
      entitlement.binding.actorId !== request.actorId ||
      entitlement.binding.kind !== request.kind
    ) {
      return { status: "unavailable" };
    }

    return readUsageLedgerDisplayUsing(transaction, {
      readerGeneration: entitlement.readerGeneration,
      at: request.at,
      binding: entitlement.binding,
    });
  };
}
