import { createContentSafeLogger } from "@/server/observability/content-safe-logger";
import type { DatabaseConnection } from "@/server/data/database";
import type { ConversationRuntimeReplyUsageDispatchPort } from "@/server/runtime/conversation-runtime-reply-usage-reservation";
import type { ConversationRuntimeReplyUsageSettlementPageInput } from "@/server/runtime/conversation-runtime-reply-usage-settlement-page";
import { isLocalDemoUsageAvailable } from "@/shared/contracts/usage-display";

const logger = createContentSafeLogger();

export type ApprovedLocalReplyUsageSettlement = Readonly<{
  connection: DatabaseConnection;
  fixtureNamespace: string;
  resolveApprovedSettlementPlan: ConversationRuntimeReplyUsageSettlementPageInput["resolveApprovedSettlementPlan"];
  reserveReplyUsageWithin?: ConversationRuntimeReplyUsageDispatchPort;
}>;

export type InstrumentationRegisterOptions = Readonly<{
  approvedLocalReplyUsageSettlement?: ApprovedLocalReplyUsageSettlement;
}>;

function sameLocalDatabaseTarget(
  applicationUrl: string,
  workerUrl: string,
  workerOptions: DatabaseConnection["pool"]["options"],
): boolean {
  try {
    const application = new URL(applicationUrl);
    const worker = new URL(workerUrl);
    const workerUsername = decodeURIComponent(worker.username);
    return (
      worker.protocol === application.protocol &&
      worker.hostname === application.hostname &&
      (worker.port || "5432") === (application.port || "5432") &&
      worker.pathname === application.pathname &&
      workerUsername.length > 0 &&
      workerUsername !== decodeURIComponent(application.username) &&
      (workerOptions.host === undefined ||
        workerOptions.host === worker.hostname) &&
      (workerOptions.port === undefined ||
        workerOptions.port === Number(worker.port || "5432")) &&
      (workerOptions.database === undefined ||
        workerOptions.database === worker.pathname.slice(1)) &&
      (workerOptions.user === undefined ||
        workerOptions.user === workerUsername) &&
      worker.password.length > 0 &&
      worker.hash === ""
    );
  } catch {
    return false;
  }
}

async function startApprovedLocalReplyUsageSettlement(
  environment: Readonly<Record<string, string | undefined>>,
  approved: ApprovedLocalReplyUsageSettlement | undefined,
): Promise<void> {
  if (!approved) return;
  try {
    if (
      !isLocalDemoUsageAvailable({
        appEnv: environment.APP_ENV,
        authProvider: environment.AUTH_PROVIDER,
        databaseTarget: environment.DATABASE_TARGET,
      })
    ) {
      throw new Error("Local settlement worker environment is unavailable");
    }

    const { parseDatabaseEnvironment } =
      await import("@/server/config/database-environment");
    const databaseEnvironment = parseDatabaseEnvironment(environment);
    const workerConnectionString =
      approved.connection.pool.options.connectionString;
    const workerEnvironment =
      typeof workerConnectionString === "string"
        ? parseDatabaseEnvironment({
            ...environment,
            DATABASE_URL: workerConnectionString,
          })
        : null;

    if (
      databaseEnvironment.DEMO_FIXTURE_NAMESPACE !==
        approved.fixtureNamespace ||
      workerEnvironment === null ||
      workerEnvironment.DEMO_FIXTURE_NAMESPACE !== approved.fixtureNamespace ||
      !sameLocalDatabaseTarget(
        databaseEnvironment.DATABASE_URL,
        workerEnvironment.DATABASE_URL,
        approved.connection.pool.options,
      )
    ) {
      throw new Error("Local settlement worker scope is unavailable");
    }

    const { startConversationRuntimeReplyUsageSettlementApplicationWorker } =
      await import("@/server/runtime/conversation-runtime-reply-usage-settlement-application-worker");
    const {
      canInstallLocalConversationRuntimeReplyUsageDispatchPort,
      installLocalConversationRuntimeReplyUsageDispatchPort,
    } = await import("@/server/runtime/conversation-runtime-local-usage-port");
    const reserveReplyUsageWithin = approved.reserveReplyUsageWithin;
    if (
      reserveReplyUsageWithin !== undefined &&
      !canInstallLocalConversationRuntimeReplyUsageDispatchPort(
        approved.fixtureNamespace,
        reserveReplyUsageWithin,
      )
    ) {
      throw new Error("Local reply usage scope is unavailable");
    }
    const handle =
      startConversationRuntimeReplyUsageSettlementApplicationWorker({
        connection: approved.connection,
        fixtureNamespace: approved.fixtureNamespace,
        resolveApprovedSettlementPlan: approved.resolveApprovedSettlementPlan,
      });
    if (!handle) {
      throw new Error("Local settlement worker could not start");
    }
    if (
      reserveReplyUsageWithin !== undefined &&
      !installLocalConversationRuntimeReplyUsageDispatchPort(
        approved.fixtureNamespace,
        reserveReplyUsageWithin,
      )
    ) {
      await handle.stop();
      throw new Error("Local reply usage scope is unavailable");
    }
  } catch {
    logger.warn("readiness_check_failed", {
      operation: "readiness.check",
      status: "unavailable",
    });
  }
}

export async function register(
  options?: InstrumentationRegisterOptions,
): Promise<void> {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;

  const environment = Object.freeze({ ...process.env });

  if (environment.D7_USAGE_PILOT_APPROVAL_JSON !== undefined) {
    try {
      const { startApprovedReplyUsagePilot } =
        await import("@/server/runtime/conversation-runtime-approved-usage-pilot-startup");
      await startApprovedReplyUsagePilot(environment);
    } catch {
      logger.warn("readiness_check_failed", {
        operation: "readiness.check",
        status: "unavailable",
      });
    }
  } else {
    await startApprovedLocalReplyUsageSettlement(
      environment,
      options?.approvedLocalReplyUsageSettlement,
    );
  }

  try {
    const { parsePrivateConversationRuntimeEnvironment } =
      await import("@/server/config/private-conversation-runtime-environment");
    const privateConfiguration =
      parsePrivateConversationRuntimeEnvironment(environment);
    if (privateConfiguration.mode === "ecr_v1") {
      const { parseDatabaseEnvironment } =
        await import("@/server/config/database-environment");
      const databaseEnvironment = parseDatabaseEnvironment(environment);
      const { getDatabaseConnection } = await import("@/server/data/database");
      const { startPrivateRuntimeExpiredStopAttemptApplicationWorker } =
        await import("@/server/domain/private/private-runtime-expired-stop-attempt-application-worker");
      startPrivateRuntimeExpiredStopAttemptApplicationWorker({
        database: getDatabaseConnection().database,
        fixtureNamespace: databaseEnvironment.DEMO_FIXTURE_NAMESPACE,
      });
    }
  } catch {
    logger.warn("readiness_check_failed", {
      operation: "readiness.check",
      status: "unavailable",
    });
  }

  const { parseSharedConversationRuntimeEnvironment } =
    await import("@/server/config/shared-conversation-runtime-environment");
  const configuration = parseSharedConversationRuntimeEnvironment(environment);
  if (configuration.mode === "legacy") return;
  if (configuration.mode === "unavailable") {
    logger.warn("readiness_check_failed", {
      operation: "readiness.check",
      status: "unavailable",
    });
    return;
  }

  try {
    const { parseDatabaseEnvironment } =
      await import("@/server/config/database-environment");
    const databaseEnvironment = parseDatabaseEnvironment(environment);
    const { getDatabaseConnection } = await import("@/server/data/database");
    const { startSharedRuntimeApplicationWorker } =
      await import("@/server/domain/room/shared-runtime-application-worker");
    const { getConversationRuntimeReplyUsageDispatchPortUsing } =
      await import("@/server/runtime/conversation-runtime-local-usage-port");
    const reserveReplyUsageWithin =
      configuration.mode === "ecr_v1"
        ? getConversationRuntimeReplyUsageDispatchPortUsing(environment)
        : undefined;
    startSharedRuntimeApplicationWorker({
      configuration,
      database: getDatabaseConnection().database,
      fixtureNamespace: databaseEnvironment.DEMO_FIXTURE_NAMESPACE,
      environment,
      ...(reserveReplyUsageWithin === undefined
        ? {}
        : { reserveReplyUsageWithin }),
    });
  } catch {
    logger.warn("readiness_check_failed", {
      operation: "readiness.check",
      status: "unavailable",
    });
  }
}
