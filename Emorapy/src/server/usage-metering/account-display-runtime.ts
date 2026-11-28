import { getDatabaseEnvironment } from "@/server/config/database-environment";
import {
  getDatabaseConnection,
  type EmorapyDatabase,
} from "@/server/data/database";
import { getRegisteredReplyUsagePilot } from "@/server/runtime/conversation-runtime-local-usage-port";
import { createApprovedUsageEntitlementResolver } from "./approved-entitlement";
import { isLocalDemoUsageAvailable } from "@/shared/contracts/usage-display";
import {
  createAccountUsageDisplayReader,
  type AccountUsageDisplayEntitlementResolver,
  type AccountUsageDisplayReadResult,
} from "./account-display";

type UsagePoolKind = "private" | "shared";

export type AccountUsageDisplayRuntime = Readonly<{
  read(
    actorId: string,
    kind: UsagePoolKind,
  ): Promise<AccountUsageDisplayReadResult>;
}>;

type AccountUsageDisplayRuntimeOptions = Readonly<{
  database: Pick<EmorapyDatabase, "transaction">;
  fixtureNamespace: string;
  resolveEntitlementWithin: AccountUsageDisplayEntitlementResolver;
  now?: () => Date;
}>;

export function createAccountUsageDisplayRuntime({
  database,
  fixtureNamespace,
  resolveEntitlementWithin,
  now = () => new Date(),
}: AccountUsageDisplayRuntimeOptions): AccountUsageDisplayRuntime {
  const readDisplayWithin = createAccountUsageDisplayReader(
    resolveEntitlementWithin,
  );

  return {
    read(actorId, kind) {
      return database.transaction(
        (transaction) =>
          readDisplayWithin(transaction, {
            actorId,
            fixtureNamespace,
            kind,
            at: now().toISOString(),
          }),
        { isolationLevel: "read committed", accessMode: "read only" },
      );
    },
  };
}

const unavailableRuntime: AccountUsageDisplayRuntime = {
  async read() {
    return { status: "unavailable" };
  },
};

export function getAccountUsageDisplayRuntime(): AccountUsageDisplayRuntime {
  const pilot = getRegisteredReplyUsagePilot(process.env);
  const localDemo =
    process.env.D7_USAGE_PILOT_APPROVAL_JSON === undefined &&
    isLocalDemoUsageAvailable({
      appEnv: process.env.APP_ENV,
      authProvider: process.env.AUTH_PROVIDER,
      databaseTarget: process.env.DATABASE_TARGET,
    });
  if (!localDemo && !pilot) return unavailableRuntime;

  try {
    const environment = getDatabaseEnvironment();
    const runtime = createAccountUsageDisplayRuntime({
      database: getDatabaseConnection().database,
      fixtureNamespace: environment.DEMO_FIXTURE_NAMESPACE,
      resolveEntitlementWithin:
        pilot?.resolveDisplayEntitlementWithin ??
        createApprovedUsageEntitlementResolver({
          fixtureNamespace: environment.DEMO_FIXTURE_NAMESPACE,
          readerGeneration: 2,
        }),
    });
    if (localDemo) return runtime;
    return {
      async read(actorId, kind) {
        try {
          return await runtime.read(actorId, kind);
        } catch {
          return { status: "unavailable" };
        }
      },
    };
  } catch {
    return unavailableRuntime;
  }
}
