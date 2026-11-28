import { compare, fraction, nonnegative, type Fraction } from "./exact";
import type {
  CapacityState,
  UsageDisplay,
} from "@/shared/contracts/usage-display";

export type {
  CapacityState,
  UsageDisplay,
} from "@/shared/contracts/usage-display";

export type UsageState = "current" | "updating" | "reconciliation_required";
export type ProjectionClaims = { actorId: string; sharedPoolIds: string[] };
export type PoolProjection = {
  projectionVersion: "2";
  poolId: string;
  cycleId: string;
  kind: "private" | "shared";
  resetAt: string;
  grant: Fraction;
  settled: Fraction;
  reserved: Fraction;
  remaining: Fraction;
  available: Fraction;
  remainingPercent: string | null;
  status: "zero_grant" | "active";
  usageState: UsageState;
  capacityState: CapacityState;
};
export type EntitlementsProjection = {
  status: "subscribed" | "unsubscribed";
  pools: PoolProjection[];
};

export function capacityState(
  grant: Fraction,
  remaining: Fraction,
  available: Fraction,
): CapacityState {
  const zero = fraction(0);
  if (compare(grant, zero) === 0) return "zero_grant";
  if (compare(remaining, zero) === 0) return "exhausted";
  if (compare(available, zero) === 0) return "held";
  return "available";
}

export type AdmissionAssessment =
  | "within_available"
  | "reservation_blocked"
  | "insufficient_remaining"
  | "exhausted"
  | "zero_grant";
// A quote for this snapshot only; atomic reserve remains authoritative.
export function assessAdmission(
  pool: PoolProjection,
  requested: Fraction,
): AdmissionAssessment {
  const amount = nonnegative(requested);
  if (compare(amount, fraction(0)) === 0) return "within_available";
  if (pool.capacityState === "zero_grant") return "zero_grant";
  if (pool.capacityState === "exhausted") return "exhausted";
  if (compare(amount, pool.available) <= 0) return "within_available";
  if (compare(amount, pool.remaining) <= 0) return "reservation_blocked";
  return "insufficient_remaining";
}

export function usageDisplay(
  pool: PoolProjection,
  requested?: Fraction,
): UsageDisplay {
  const assessment =
    requested === undefined ? undefined : assessAdmission(pool, requested);
  const notice =
    pool.usageState === "reconciliation_required"
      ? "usage_reconciliation_required"
      : assessment === "reservation_blocked" || pool.capacityState === "held"
        ? "work_in_progress"
        : pool.usageState === "updating"
          ? "usage_updating"
          : null;
  return {
    remainingPercent: pool.remainingPercent,
    resetAt: pool.resetAt,
    capacityState: pool.capacityState,
    notice,
  };
}
