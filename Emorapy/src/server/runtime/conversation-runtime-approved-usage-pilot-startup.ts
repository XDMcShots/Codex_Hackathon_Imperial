import { sql } from "drizzle-orm";
import { z } from "zod";

import {
  parseDatabaseEnvironment,
  parseUsageSettlementDatabaseEnvironment,
} from "@/server/config/database-environment";
import {
  createDatabaseConnection,
  getDatabaseConnection,
  type DatabaseConnection,
} from "@/server/data/database";
import { readUsageLedgerStorageAuthorityUsing } from "@/server/usage-metering/ledger-storage-authority";
import { id } from "@/server/usage-metering/observation";
import { isLocalDemoUsageAvailable } from "@/shared/contracts/usage-display";
import {
  approvedReplyUsagePilotApprovalSchema,
  createApprovedReplyUsagePilot,
} from "./conversation-runtime-approved-usage-pilot";
import {
  getRegisteredReplyUsagePilot,
  installApprovedReplyUsagePilot,
} from "./conversation-runtime-local-usage-port";
import { startConversationRuntimeReplyUsageSettlementApplicationWorker } from "./conversation-runtime-reply-usage-settlement-application-worker";

type Environment = Readonly<Record<string, string | undefined>>;
const readerGeneration = 2;
const configurationSchema = z
  .object({
    approval: approvedReplyUsagePilotApprovalSchema,
    rateVersion: id,
    publishedClassification: id,
    otherClassification: id,
  })
  .strict()
  .refine(
    (value) => value.publishedClassification !== value.otherClassification,
  );

export function parseApprovedReplyUsagePilotStartup(environment: Environment) {
  const production =
    environment.APP_ENV === "production" &&
    environment.AUTH_PROVIDER === "clerk" &&
    environment.DATABASE_TARGET === "production";
  const demo = isLocalDemoUsageAvailable({
    appEnv: environment.APP_ENV,
    authProvider: environment.AUTH_PROVIDER,
    databaseTarget: environment.DATABASE_TARGET,
  });
  if ((!production && !demo) || !environment.D7_USAGE_PILOT_APPROVAL_JSON) {
    throw new Error("Usage pilot startup environment is unavailable");
  }

  const configuration = configurationSchema.parse(
    JSON.parse(environment.D7_USAGE_PILOT_APPROVAL_JSON),
  );
  const application = parseDatabaseEnvironment(environment);
  const workerEnvironment = production
    ? parseUsageSettlementDatabaseEnvironment(environment)
    : parseDatabaseEnvironment({
        ...environment,
        DATABASE_URL: environment.USAGE_SETTLEMENT_DATABASE_URL,
      });

  const applicationUrl = new URL(application.DATABASE_URL);
  const workerUrl = new URL(workerEnvironment.DATABASE_URL);
  const applicationRole = decodeURIComponent(applicationUrl.username);
  const workerRole = decodeURIComponent(workerUrl.username);
  const writerGeneration = Number(
    environment.USAGE_SETTLEMENT_WRITER_GENERATION,
  );
  if (
    application.DEMO_FIXTURE_NAMESPACE !==
      configuration.approval.fixtureNamespace ||
    applicationUrl.hostname !== workerUrl.hostname ||
    (applicationUrl.port || "5432") !== (workerUrl.port || "5432") ||
    applicationUrl.pathname !== workerUrl.pathname ||
    applicationRole === workerRole ||
    !/^[1-9][0-9]*$/.test(
      environment.USAGE_SETTLEMENT_WRITER_GENERATION ?? "",
    ) ||
    !Number.isSafeInteger(writerGeneration)
  ) {
    throw new Error("Usage pilot startup scope is unavailable");
  }

  return {
    ...configuration,
    applicationRole,
    workerEnvironment,
    workerRole,
    writerGeneration,
    databaseName: applicationUrl.pathname.slice(1),
  };
}

async function assertPilotRole(
  connection: DatabaseConnection,
  databaseName: string,
  role: string,
  worker: boolean,
  writerGeneration: number,
) {
  await connection.database.transaction(
    async (transaction) => {
      const {
        rows: [identity],
      } = await transaction.execute<{ safe: boolean }>(sql`
      select session_user = ${role} and current_user = ${role}
        and current_database() = ${databaseName}
        and not (rolsuper or rolcreatedb or rolcreaterole or rolreplication or rolbypassrls)
        and not exists (
          select 1 from pg_catalog.pg_auth_members where member = roles.oid
        )
        and pg_catalog.row_security_active('usage_ledger.scopes')
        and pg_catalog.row_security_active('usage_ledger.facts')
        and pg_catalog.row_security_active('usage_ledger.receipts')
        and pg_catalog.row_security_active('usage_ledger.projection_heads')
        and not pg_catalog.has_table_privilege('usage_product_v1.approved_operations', 'SELECT,INSERT,UPDATE,DELETE')
        and exists (
          select 1 from pg_catalog.pg_class as relation
          join pg_catalog.pg_namespace as namespace on namespace.oid = relation.relnamespace
          where namespace.nspname = 'usage_entitlements' and relation.relname = 'approved_periods'
            and not pg_catalog.has_table_privilege(relation.oid, 'INSERT,UPDATE,DELETE')
            and pg_catalog.has_table_privilege(relation.oid, 'SELECT') = (not ${worker})
        )
        and case when ${worker}
          then not pg_catalog.has_schema_privilege('public', 'USAGE')
            and not pg_catalog.has_table_privilege('usage_product_v1.settlement_funding', 'SELECT,INSERT,UPDATE,DELETE')
            and pg_catalog.has_function_privilege('usage_product_v1.list_reply_settlement_work(text,uuid,integer)', 'EXECUTE')
          else pg_catalog.row_security_active('usage_entitlements.approved_periods')
            and pg_catalog.row_security_active('usage_product_v1.settlement_funding')
        end as safe
      from pg_catalog.pg_roles as roles where rolname = current_user
    `);
      const authority = await readUsageLedgerStorageAuthorityUsing(transaction);
      if (
        identity?.safe !== true ||
        authority.paused ||
        authority.minimumReaderGeneration > readerGeneration ||
        authority.writerGeneration !== writerGeneration
      ) {
        throw new Error("Usage pilot startup authority is unavailable");
      }
    },
    { isolationLevel: "read committed", accessMode: "read only" },
  );
}

export async function startApprovedReplyUsagePilot(environment: Environment) {
  if (getRegisteredReplyUsagePilot(environment)) return;
  const configuration = parseApprovedReplyUsagePilotStartup(environment);
  const application = getDatabaseConnection();
  const worker = createDatabaseConnection({
    ...configuration.workerEnvironment,
    DEMO_FIXTURE_NAMESPACE: configuration.approval.fixtureNamespace,
  });
  let handle: ReturnType<
    typeof startConversationRuntimeReplyUsageSettlementApplicationWorker
  > = null;
  try {
    await Promise.all([
      assertPilotRole(
        application,
        configuration.databaseName,
        configuration.applicationRole,
        false,
        configuration.writerGeneration,
      ),
      assertPilotRole(
        worker,
        configuration.databaseName,
        configuration.workerRole,
        true,
        configuration.writerGeneration,
      ),
    ]);
    const pilot = createApprovedReplyUsagePilot({
      approval: configuration.approval,
      database: application.database,
      readerGeneration,
      writerGeneration: configuration.writerGeneration,
      workerRole: configuration.workerRole,
      resolveAttemptTerms: (_work, _attempt, { isPublishedAttempt }) => ({
        classification: isPublishedAttempt
          ? configuration.publishedClassification
          : configuration.otherClassification,
        rateVersion: configuration.rateVersion,
        toolCounts: {},
      }),
    });

    handle = startConversationRuntimeReplyUsageSettlementApplicationWorker({
      connection: worker,
      fixtureNamespace: configuration.approval.fixtureNamespace,
      resolveApprovedSettlementPlan: pilot.resolveApprovedSettlementPlan,
    });
    if (
      !handle ||
      !installApprovedReplyUsagePilot(environment, {
        reserveReplyUsageWithin: pilot.reserveReplyUsageWithin,
        resolveDisplayEntitlementWithin: pilot.resolveDisplayEntitlementWithin,
      })
    ) {
      throw new Error("Usage pilot startup could not register");
    }
  } catch (error) {
    if (handle) await handle.stop();
    else await worker.close();
    throw error;
  }
}
