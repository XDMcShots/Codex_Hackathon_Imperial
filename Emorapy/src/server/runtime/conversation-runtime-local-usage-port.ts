import { createHash } from "node:crypto";
import { parseDatabaseEnvironment } from "@/server/config/database-environment";
import type { ConversationRuntimeReplyUsageDispatchPort } from "@/server/runtime/conversation-runtime-reply-usage-reservation";
import type { AccountUsageDisplayEntitlementResolver } from "@/server/usage-metering/account-display";
import { isLocalDemoUsageAvailable } from "@/shared/contracts/usage-display";

type EnvironmentSource = Readonly<Record<string, string | undefined>>;

const localUsagePortsKey = Symbol.for(
  "emorapy.conversation-runtime.local-usage-ports.v1",
);
type GlobalWithUsagePortRegistry = typeof globalThis & {
  [key: symbol]: unknown;
};
const globalWithUsagePortRegistry = globalThis as GlobalWithUsagePortRegistry;
const existingPortRegistry = globalWithUsagePortRegistry[localUsagePortsKey];
const portsByNamespace =
  existingPortRegistry instanceof Map
    ? (existingPortRegistry as Map<
        string,
        ConversationRuntimeReplyUsageDispatchPort
      >)
    : new Map<string, ConversationRuntimeReplyUsageDispatchPort>();

if (existingPortRegistry === undefined) {
  Object.defineProperty(globalWithUsagePortRegistry, localUsagePortsKey, {
    value: portsByNamespace,
    configurable: false,
    enumerable: false,
    writable: false,
  });
} else if (!(existingPortRegistry instanceof Map)) {
  throw new Error("The local reply usage port registry is invalid.");
}

export function canInstallLocalConversationRuntimeReplyUsageDispatchPort(
  fixtureNamespace: string,
  reserveReplyUsageWithin: ConversationRuntimeReplyUsageDispatchPort,
): boolean {
  if (
    fixtureNamespace.trim() !== fixtureNamespace ||
    fixtureNamespace.length === 0 ||
    typeof reserveReplyUsageWithin !== "function"
  ) {
    return false;
  }

  const existing = portsByNamespace.get(fixtureNamespace);
  return existing === undefined || existing === reserveReplyUsageWithin;
}

export function installLocalConversationRuntimeReplyUsageDispatchPort(
  fixtureNamespace: string,
  reserveReplyUsageWithin: ConversationRuntimeReplyUsageDispatchPort,
): boolean {
  if (
    !canInstallLocalConversationRuntimeReplyUsageDispatchPort(
      fixtureNamespace,
      reserveReplyUsageWithin,
    )
  ) {
    return false;
  }

  if (!portsByNamespace.has(fixtureNamespace)) {
    portsByNamespace.set(fixtureNamespace, reserveReplyUsageWithin);
  }
  return true;
}

function getLocalConversationRuntimeReplyUsageDispatchPortUsing(
  environment: EnvironmentSource,
): ConversationRuntimeReplyUsageDispatchPort | undefined {
  if (
    !isLocalDemoUsageAvailable({
      appEnv: environment.APP_ENV,
      authProvider: environment.AUTH_PROVIDER,
      databaseTarget: environment.DATABASE_TARGET,
    })
  ) {
    return undefined;
  }

  try {
    const databaseEnvironment = parseDatabaseEnvironment(environment);
    return portsByNamespace.get(databaseEnvironment.DEMO_FIXTURE_NAMESPACE);
  } catch {
    return undefined;
  }
}

type RegisteredUsagePilot = Readonly<{
  reserveReplyUsageWithin: ConversationRuntimeReplyUsageDispatchPort;
  resolveDisplayEntitlementWithin: AccountUsageDisplayEntitlementResolver;
}>;

const approvedPilotKey = Symbol.for(
  "emorapy.conversation-runtime.approved-usage-pilot.v1",
);
const pilotEnvironmentKeys = [
  "APP_ENV",
  "AUTH_PROVIDER",
  "DATABASE_TARGET",
  "DEMO_FIXTURE_NAMESPACE",
  "DATABASE_URL",
  "DATABASE_CA_CERT",
  "USAGE_SETTLEMENT_DATABASE_URL",
  "USAGE_SETTLEMENT_WRITER_GENERATION",
  "D7_USAGE_PILOT_APPROVAL_JSON",
] as const;

type PilotRegistration = Readonly<{
  environmentDigest: string;
  ports: RegisteredUsagePilot;
}>;

function pilotEnvironmentDigest(environment: EnvironmentSource): string {
  return createHash("sha256")
    .update(JSON.stringify(pilotEnvironmentKeys.map((key) => environment[key])))
    .digest("hex");
}

export function installApprovedReplyUsagePilot(
  environment: EnvironmentSource,
  ports: RegisteredUsagePilot,
): boolean {
  if (
    !environment.D7_USAGE_PILOT_APPROVAL_JSON ||
    globalWithUsagePortRegistry[approvedPilotKey] !== undefined
  ) {
    return false;
  }
  const registration: PilotRegistration = Object.freeze({
    environmentDigest: pilotEnvironmentDigest(environment),
    ports: Object.freeze(ports),
  });
  globalWithUsagePortRegistry[approvedPilotKey] = registration;
  return true;
}

export function getRegisteredReplyUsagePilot(
  environment: EnvironmentSource,
): RegisteredUsagePilot | undefined {
  if (!environment.D7_USAGE_PILOT_APPROVAL_JSON) return undefined;
  const registration = globalWithUsagePortRegistry[approvedPilotKey] as
    PilotRegistration | undefined;
  if (registration?.environmentDigest === pilotEnvironmentDigest(environment)) {
    return registration.ports;
  }
  return undefined;
}

export function getConversationRuntimeReplyUsageDispatchPortUsing(
  environment: EnvironmentSource,
): ConversationRuntimeReplyUsageDispatchPort | undefined {
  if (environment.D7_USAGE_PILOT_APPROVAL_JSON !== undefined) {
    return getRegisteredReplyUsagePilot(environment)?.reserveReplyUsageWithin;
  }
  return getLocalConversationRuntimeReplyUsageDispatchPortUsing(environment);
}
