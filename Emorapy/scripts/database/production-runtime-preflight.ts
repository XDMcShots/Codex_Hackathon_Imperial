import { is } from "drizzle-orm";
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import { drizzle } from "drizzle-orm/node-postgres";
import type { PoolClient } from "pg";

import { parseAuthEnvironment } from "../../src/server/config/auth-environment";
import { parseDatabaseEnvironment } from "../../src/server/config/database-environment";
import { EnvironmentConfigurationError } from "../../src/server/config/environment";
import { parsePrivateConversationRuntimeEnvironment } from "../../src/server/config/private-conversation-runtime-environment";
import { parseRuntimeBudgetEnvironment } from "../../src/server/config/runtime-budget-environment";
import { parseSharedAiSourceTimeEnvironment } from "../../src/server/config/shared-ai-source-time-environment";
import { parseSharedConversationRuntimeEnvironment } from "../../src/server/config/shared-conversation-runtime-environment";
import type {
  SharedConversationRuntimeCaseMaintenanceConfiguration,
  SharedConversationRuntimeRoomSelection,
} from "../../src/server/config/shared-conversation-runtime-environment";
import { parseLivingMemoryEnvironment } from "../../src/server/config/living-memory-environment";
import { parsePrivateLivingMemoryConsumerEnvironment } from "../../src/server/config/private-living-memory-consumer-environment";
import { createPrivateConversationRuntime } from "../../src/server/domain/private/private-conversation-runtime";
import { createSharedConversationRuntime } from "../../src/server/domain/room/shared-conversation-runtime";
import { createSharedConversationRuntimeDeployment } from "../../src/server/domain/room/shared-conversation-runtime-deployment";
import type { SharedConversationRuntimeAllocationName } from "../../src/server/domain/room/shared-conversation-runtime-deployment";
import type { DatabaseEnvironment } from "../../src/server/config/database-environment";
import type { SharedAiSourceTimeEnvironment } from "../../src/server/config/shared-ai-source-time-environment";
import * as schema from "../../src/server/data/schema";

type EnvironmentSource = Readonly<Record<string, string | undefined>>;

const rejectProviderFetch: typeof globalThis.fetch = async () => {
  throw new Error("Provider network access is disabled during preflight.");
};

type PrivateRuntimeDescriptor = NonNullable<
  ReturnType<typeof createPrivateConversationRuntime>["ecrDescriptor"]
>;
type SharedRuntime = ReturnType<typeof createSharedConversationRuntime>;
type SharedRuntimeDescriptor = SharedRuntime["descriptor"];
type SharedMaintenanceQualification = Pick<
  NonNullable<SharedRuntime["caseMaintenance"]>,
  "profile" | "roomScopes" | "issueGroupProfile"
> &
  Pick<
    SharedConversationRuntimeCaseMaintenanceConfiguration,
    "maxInputTokens" | "operationDurationMs" | "publishedIntake"
  >;
type SharedAllocationMaintenanceQualification =
  SharedMaintenanceQualification;

export type ProductionRuntimeQualificationAllocation = Readonly<{
  name: SharedConversationRuntimeAllocationName;
  roomScopes: SharedConversationRuntimeRoomSelection;
  descriptor: SharedRuntimeDescriptor;
  caseMaintenance?: SharedAllocationMaintenanceQualification;
}>;

export type ProductionRuntimeQualificationSetup = Readonly<{
  databaseEnvironment: DatabaseEnvironment;
  fixtureNamespace: string;
  personal: Readonly<{
    mode: "legacy" | "ecr_v1";
    descriptor: PrivateRuntimeDescriptor | null;
  }>;
  shared: Readonly<
    | { mode: "legacy" | "drain"; descriptor: null; sourceTime: null }
    | {
        mode: "ecr_v1";
        admissionMode: "enabled" | "paused";
        roomSelection: SharedConversationRuntimeRoomSelection;
        descriptor: SharedRuntimeDescriptor;
        sourceTime: SharedAiSourceTimeEnvironment;
        caseMaintenance?: SharedMaintenanceQualification;
        runtimeAllocations?: readonly ProductionRuntimeQualificationAllocation[];
      }
  >;
}>;

function createNativeRuntimeQualificationSetup(
  source: EnvironmentSource,
): Pick<ProductionRuntimeQualificationSetup, "personal" | "shared"> {
  const database = drizzle.mock({ schema });
  const personal = parsePrivateConversationRuntimeEnvironment(source);
  let personalDescriptor: PrivateRuntimeDescriptor | null = null;
  if (personal.mode === "ecr_v1") {
    const runtime = createPrivateConversationRuntime({
      environment: source,
      database,
      fetch: rejectProviderFetch,
    });
    if (!runtime.ecrDescriptor) {
      throw new EnvironmentConfigurationError([
        "PRIVATE_CONVERSATION_RUNTIME_CONFIGURATION",
      ]);
    }
    personalDescriptor = runtime.ecrDescriptor;
  }

  const shared = parseSharedConversationRuntimeEnvironment(source);
  if (shared.mode === "unavailable") {
    throw new EnvironmentConfigurationError([
      "SHARED_CONVERSATION_RUNTIME_MODE",
    ]);
  }
  if (shared.mode === "ecr_v1_recovery") {
    throw new EnvironmentConfigurationError([
      "SHARED_CONVERSATION_RUNTIME_CONFIGURATION",
    ]);
  }
  if (shared.mode !== "ecr_v1") {
    return {
      personal: { mode: personal.mode, descriptor: personalDescriptor },
      shared: { mode: shared.mode, descriptor: null, sourceTime: null },
    };
  }

  const sourceTime = parseSharedAiSourceTimeEnvironment(source);
  if (sourceTime.mode !== "enforced") {
    throw new EnvironmentConfigurationError([
      "CTX_SHARED_AI_SOURCE_TIME_MODE",
    ]);
  }
  const deployment = createSharedConversationRuntimeDeployment({
    configuration: shared,
    database,
    environment: source,
    fetch: rejectProviderFetch,
  });
  const roomSelection = shared.roomScopes;
  const runtimeAllocations = deployment.allocations.map((allocation) => {
    const maintenance = allocation.runtime.caseMaintenance;
    return Object.freeze({
      name: allocation.name,
      roomScopes: allocation.roomScopes,
      descriptor: allocation.runtime.descriptor,
      ...(maintenance && allocation.caseMaintenanceConfiguration
        ? {
            caseMaintenance: Object.freeze({
              profile: maintenance.profile,
              roomScopes: maintenance.roomScopes,
              ...(maintenance.issueGroupProfile === undefined
                ? {}
                : { issueGroupProfile: maintenance.issueGroupProfile }),
              maxInputTokens:
                allocation.caseMaintenanceConfiguration.maxInputTokens,
              operationDurationMs:
                allocation.caseMaintenanceConfiguration.operationDurationMs,
              ...(allocation.caseMaintenanceConfiguration.publishedIntake ===
              undefined
                ? {}
                : {
                    publishedIntake:
                      allocation.caseMaintenanceConfiguration.publishedIntake,
                  }),
            }),
          }
        : {}),
    });
  });
  const compatibilityAllocation =
    runtimeAllocations.find(({ name }) => name === "original") ??
    runtimeAllocations[0];
  if (!compatibilityAllocation) {
    throw new Error("shared_runtime_allocation_missing");
  }
  const sharedCaseMaintenance =
    !deployment.split && compatibilityAllocation.caseMaintenance
      ? compatibilityAllocation.caseMaintenance
      : undefined;
  return {
    personal: { mode: personal.mode, descriptor: personalDescriptor },
    shared: {
      mode: "ecr_v1",
      admissionMode: shared.admissionMode,
      roomSelection,
      descriptor: compatibilityAllocation.descriptor,
      sourceTime,
      ...(sharedCaseMaintenance === undefined
        ? {}
        : { caseMaintenance: Object.freeze(sharedCaseMaintenance) }),
      ...(deployment.split ? { runtimeAllocations } : {}),
    },
  };
}

function validateProductionRuntimeSource(source: EnvironmentSource) {
  if (
    source.APP_ENV !== "production" ||
    source.DATABASE_TARGET !== "production"
  ) {
    throw new EnvironmentConfigurationError(["APP_ENV", "DATABASE_TARGET"]);
  }
  // Service-variable inventory must also exclude privileged credentials under
  // other names. This guard is not a general-purpose secret detector.
  const forbidden = [
    "MIGRATION_DATABASE_URL",
    "ADMIN_DATABASE_URL",
    "DATABASE_ADMIN_URL",
    "DATABASE_PUBLIC_URL",
    "POSTGRES_PASSWORD",
    "PGPASSWORD",
  ].filter((key) => source[key] !== undefined);
  if (forbidden.length) throw new EnvironmentConfigurationError(forbidden);
  parseAuthEnvironment(source);
  parseRuntimeBudgetEnvironment(source);
  const livingMemory = parseLivingMemoryEnvironment(source);
  parsePrivateLivingMemoryConsumerEnvironment(source, livingMemory.enabled);
  return parseDatabaseEnvironment(source);
}

export function createProductionRuntimeQualificationSetup(
  source: EnvironmentSource,
): ProductionRuntimeQualificationSetup {
  const databaseEnvironment = validateProductionRuntimeSource(source);
  const runtimes = createNativeRuntimeQualificationSetup(source);
  return Object.freeze({
    databaseEnvironment,
    fixtureNamespace: databaseEnvironment.DEMO_FIXTURE_NAMESPACE,
    personal: Object.freeze(runtimes.personal),
    shared: Object.freeze(runtimes.shared),
  });
}

export function parseProductionRuntimePreflight(source: EnvironmentSource) {
  return createProductionRuntimeQualificationSetup(source).databaseEnvironment;
}

export class ProductionRuntimePreflightError extends Error {
  constructor() {
    super("Production runtime database preflight failed");
    this.name = "ProductionRuntimePreflightError";
  }
}

// Derive minimum readable schema from the application rather than maintaining
// a second table/column inventory. This does not certify migration hashes,
// constraints, indexes, functions or semantic schema compatibility.
const requiredTables = Object.values(schema)
  .filter((value) => is(value, PgTable))
  .map((table) => getTableConfig(table))
  .filter((config) => config.schema === undefined || config.schema === "public")
  .map((config) => {
    return {
      name: config.name,
      columns: config.columns.map((column) => column.name),
    };
  });
const deferredAnalyticsPreferencesTableName = getTableConfig(
  schema.analyticsPreferences,
).name;

/** Caller supplies one dedicated connected runtime client, never an admin. */
export async function assertProductionRuntimeDatabase(
  client: Pick<PoolClient, "query">,
) {
  await client.query("BEGIN READ ONLY");
  try {
    const identity = await client.query(`SELECT
      current_database() = 'emorapy_production'
      AND current_user = 'emorapy_production_runtime'
      AND session_user = 'emorapy_production_runtime'
      AND current_setting('server_version_num')::int / 10000 = 18
      AND r.rolcanlogin AND NOT (r.rolsuper OR r.rolcreatedb OR r.rolcreaterole
        OR r.rolreplication OR r.rolbypassrls)
      AND NOT EXISTS (SELECT 1 FROM pg_auth_members WHERE member = r.oid)
      AND pg_get_userbyid(d.datdba) = 'emorapy_production_migrator'
      AND NOT has_database_privilege(current_user, d.oid, 'CREATE')
      AND NOT has_database_privilege(current_user, d.oid, 'TEMP')
      AND EXISTS (SELECT 1 FROM pg_stat_ssl WHERE pid = pg_backend_pid()
        AND ssl AND version IN ('TLSv1.2', 'TLSv1.3'))
      AND EXISTS (SELECT 1 FROM pg_namespace WHERE nspname = 'public'
        AND pg_get_userbyid(nspowner) = 'emorapy_production_migrator'
        AND has_schema_privilege(current_user, oid, 'USAGE'))
      AND NOT EXISTS (SELECT 1 FROM pg_namespace
        WHERE has_schema_privilege(current_user, oid, 'CREATE'))
      AND NOT EXISTS (SELECT 1 FROM pg_namespace WHERE nspname = 'drizzle'
        AND has_schema_privilege(current_user, oid, 'USAGE')) AS safe
      FROM pg_roles r JOIN pg_database d ON d.datname = current_database()
      WHERE r.rolname = current_user`);
    if (identity.rows.length !== 1 || identity.rows[0].safe !== true) {
      throw new ProductionRuntimePreflightError();
    }
    const tables = await client.query(`SELECT c.relname AS name,
      pg_get_userbyid(c.relowner) = 'emorapy_production_migrator'
      AND has_table_privilege(current_user, c.oid, 'SELECT')
      AND has_table_privilege(current_user, c.oid, 'INSERT')
      AND has_table_privilege(current_user, c.oid, 'UPDATE')
      AND has_table_privilege(current_user, c.oid, 'DELETE')
      AND NOT has_table_privilege(current_user, c.oid, 'TRUNCATE')
      AND NOT has_table_privilege(current_user, c.oid, 'REFERENCES')
      AND NOT has_table_privilege(current_user, c.oid, 'TRIGGER')
      AND NOT has_table_privilege(current_user, c.oid, 'MAINTAIN') AS safe,
      ARRAY(SELECT a.attname::text FROM pg_attribute a WHERE a.attrelid = c.oid
        AND a.attnum > 0 AND NOT a.attisdropped) AS columns
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')`);
    const byName = new Map(tables.rows.map((row) => [row.name, row]));
    if (
      !requiredTables.length ||
      tables.rows.some((row) => row.safe !== true) ||
      requiredTables.some((table) => {
        const actual = byName.get(table.name);
        if (!actual && table.name === deferredAnalyticsPreferencesTableName) {
          return false;
        }
        return (
          !actual ||
          table.columns.some((column) => !actual.columns.includes(column))
        );
      })
    ) {
      throw new ProductionRuntimePreflightError();
    }
    const sequences = await client.query(`SELECT count(*)::int AS unsafe
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relkind = 'S' AND (
        pg_get_userbyid(c.relowner) <> 'emorapy_production_migrator'
        OR NOT has_sequence_privilege(current_user, c.oid, 'USAGE')
        OR NOT has_sequence_privilege(current_user, c.oid, 'SELECT')
        OR has_sequence_privilege(current_user, c.oid, 'UPDATE'))`);
    if (sequences.rows[0]?.unsafe !== 0)
      throw new ProductionRuntimePreflightError();
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  }
}
