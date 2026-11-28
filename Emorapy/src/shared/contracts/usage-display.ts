export type CapacityState = "available" | "held" | "exhausted" | "zero_grant";

export type UsageDisplay = {
  remainingPercent: string | null;
  resetAt: string;
  capacityState: CapacityState;
  notice:
    | "usage_updating"
    | "work_in_progress"
    | "usage_reconciliation_required"
    | null;
};

export function isLocalDemoUsageAvailable(environment: {
  appEnv: string | undefined;
  authProvider: string | undefined;
  databaseTarget: string | undefined;
}): boolean {
  return (
    (environment.appEnv === "local" || environment.appEnv === "test") &&
    environment.authProvider === "demo" &&
    environment.databaseTarget === undefined
  );
}
