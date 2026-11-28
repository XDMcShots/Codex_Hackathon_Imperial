import { is } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import type { PoolClient } from "pg";
import { describe, expect, it, vi } from "vitest";

import * as schema from "../../../src/server/data/schema";
import {
  conversationRuntimeModelMappingDigest,
  type FrozenConversationRuntimeProviderProfile,
} from "../../../src/server/ai/conversation-runtime/provider-request-binding";
import type { EmorapyDatabase } from "../../../src/server/data/database";
import { createPrivateConversationRuntime } from "../../../src/server/domain/private/private-conversation-runtime";
import { createSharedConversationRuntime } from "../../../src/server/domain/room/shared-conversation-runtime";
import {
  sharedCaseBriefMemoryRuntimeRevision,
  sharedCaseBriefRuntimeRevision,
  sharedCaseMemoryRuntimeRevision,
} from "../../../src/server/domain/room/shared-runtime-revisions";
import {
  assertProductionRuntimeDatabase,
  createProductionRuntimeQualificationSetup,
  ProductionRuntimePreflightError,
  parseProductionRuntimePreflight,
} from "../../../scripts/database/production-runtime-preflight";
import {
  assertProductionRuntimeQualificationReadyUsing,
  deriveProductionRuntimeQualificationRegistrationPlan,
  parseProductionRuntimeQualificationSourceSha,
  readProductionRuntimeQualificationInventoryUsing,
  readProductionRuntimeQualificationSnapshotUsing,
} from "../../../scripts/database/production-runtime-qualification-inventory";
import { applyProductionRuntimeQualificationUsing } from "../../../scripts/database/production-runtime-qualification-apply";
import { ProviderOperationInvariantError } from "../../../src/server/runtime/provider-operation-service";

type QualificationApplyInput = Parameters<
  typeof applyProductionRuntimeQualificationUsing
>[0];

const source = {
  APP_ENV: "production",
  APP_BASE_URL: "https://emorapy.com",
  LOG_LEVEL: "warn",
  AUTH_PROVIDER: "disabled",
  DATABASE_TARGET: "production",
  DATABASE_URL:
    "postgresql://emorapy_production_runtime:synthetic@production.railway.internal:5432/emorapy_production",
  DATABASE_CA_CERT:
    "-----BEGIN CERTIFICATE-----\nsynthetic\n-----END CERTIFICATE-----",
  DEMO_FIXTURE_NAMESPACE: "env002-preflight",
  RUNTIME_BUDGET_PROFILE: "standalone_alpha_v1",
  RUNTIME_BUDGET_ENVIRONMENT: "production",
  RUNTIME_BUDGET_HASH_SECRET: "synthetic-budget-secret-at-least-32",
};

type EnvironmentOverrides = Readonly<Record<string, string | undefined>>;

function nativeEnvironment(): Record<string, string | undefined> {
  return {
    ...source,
    APP_BASE_URL: "https://emorapy.com",
    AUTH_PROVIDER: "clerk",
    NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: "pk_live_synthetic",
    CLERK_SECRET_KEY: "sk_live_synthetic",
    SESSION_SIGNING_SECRET:
      "synthetic-session-signing-secret-that-is-long-enough",
    MODEL_PROVIDER: "openai",
    OPENAI_API_KEY: "synthetic-openai-key",
    OPENAI_CREDENTIAL_PROFILE_KEY: "openai_primary_v1",
    OPENAI_ATTESTED_ORGANIZATION: "synthetic-organization",
    OPENAI_ATTESTED_PROJECT: "synthetic-project",
    OPENAI_SAFETY_IDENTIFIER_SECRET:
      "synthetic-openai-safety-secret-that-is-long-enough",
    OPENAI_MODEL_PRIVATE: "gpt-5.6-luna",
    OPENAI_MODEL_SHARED: "gpt-5.6-sol",
    OPENAI_REASONING_EFFORT: "low",
    OPENAI_STORE: "false",
    MODEL_TIMEOUT_MS: "5000",
    RUNTIME_BUDGET_PROFILE: "standalone_alpha_v1",
    RUNTIME_BUDGET_ENVIRONMENT: "r6-native-preflight",
    RUNTIME_BUDGET_HASH_SECRET:
      "synthetic-runtime-budget-hash-secret-long-enough",
    EMORAPY_LIVING_MEMORY_V1_ENABLED: "false",
    EMORAPY_PRIVATE_LIVING_MEMORY_CONSUMER_MODE: "legacy_only",
    CTX_PRIVATE_LIFECYCLE_V1_ENABLED: "false",
    CTX_PRIVATE_CONTINUITY_DECISIONS_V1_ENABLED: "false",
    CTX_MODEL_INPUT_VNEXT_MODE: "disabled",
  };
}

function personalPolicy(expectedPrivateModel = "gpt-5.6-luna") {
  return {
    schemaVersion: "ecr_personal_deployment/3",
    revision: "r6-native-preflight-personal-v1",
    expectedPrivateModel,
    allowedReturnedModels: [expectedPrivateModel],
    reply: {
      maxOutputTokens: 800,
      capacity: {
        window: 32_768,
        maxInputTokens: 12_000,
        compactionTriggerTokens: 12_000,
        safetyMargin: 512,
      },
    },
    summary: {
      maxOutputTokens: 128,
      capacity: {
        window: 32_768,
        maxInputTokens: 12_000,
        compactionTriggerTokens: 12_000,
        safetyMargin: 512,
      },
    },
    retention: { reserveTokens: 128, keepRecentTokens: 96 },
    maxCompactionPasses: 1,
    maxProviderAttempts: 3,
    leaseDurationMs: 60_000,
    sourceContentReadBatchSize: 8,
    maxMemorySourceRows: 20,
    tools: {
      limits: {
        scanPageSources: 10,
        maxSearchResults: 2,
        excerptCodePoints: 100,
        readPageCodePoints: 1_000,
        maxQueryCodePoints: 128,
        maxCursorBytes: 2_048,
      },
      maxToolCalls: 1,
    },
    costExposure: {
      revision: "r6-native-preflight-personal-cost-v1",
      inputNanoUsdCeilingPerToken: 1,
      outputNanoUsdCeilingPerToken: 2,
    },
  };
}

function sharedPolicy() {
  return {
    schemaVersion: "ecr_shared_deployment/1",
    revision: "r6-native-preflight-shared-v1",
    expectedSharedModel: "gpt-5.6-sol",
    allowedReturnedModels: ["gpt-5.6-sol"],
    reply: {
      maxOutputTokens: 800,
      capacity: {
        window: 32_768,
        maxInputTokens: 12_000,
        compactionTriggerTokens: 12_000,
        safetyMargin: 512,
      },
    },
    summary: {
      maxOutputTokens: 128,
      capacity: {
        window: 32_768,
        maxInputTokens: 12_000,
        compactionTriggerTokens: 12_000,
        safetyMargin: 512,
      },
    },
    retention: { reserveTokens: 128, keepRecentTokens: 96 },
    maxCompactionPasses: 1,
    maxProviderAttempts: 3,
    leaseDurationMs: 60_000,
    sourceContentReadBatchSize: 8,
    tools: {
      limits: {
        scanPageSources: 10,
        maxSearchResults: 2,
        excerptCodePoints: 100,
        readPageCodePoints: 1_000,
        maxQueryCodePoints: 128,
        maxCursorBytes: 2_048,
      },
      maxToolCalls: 1,
    },
    costExposure: {
      revision: "r6-native-preflight-shared-cost-v1",
      inputNanoUsdCeilingPerToken: 1,
      outputNanoUsdCeilingPerToken: 2,
    },
  };
}

function personalNativeEnvironment(overrides: EnvironmentOverrides = {}) {
  return {
    ...nativeEnvironment(),
    PRIVATE_CONVERSATION_RUNTIME_MODE: "ecr_v1",
    PRIVATE_CONVERSATION_RUNTIME_POLICY_JSON: JSON.stringify(personalPolicy()),
    ...overrides,
  };
}

function sharedNativeEnvironment(overrides: EnvironmentOverrides = {}) {
  return {
    ...nativeEnvironment(),
    CTX_SHARED_AI_SOURCE_TIME_MODE: "enforced",
    SHARED_CONVERSATION_RUNTIME_MODE: "ecr_v1",
    SHARED_CONVERSATION_RUNTIME_POLICY_JSON: JSON.stringify(sharedPolicy()),
    SHARED_CONVERSATION_RUNTIME_ROOMS_JSON: JSON.stringify([
      {
        roomId: "10000000-0000-4000-8000-000000000001",
        caseId: "20000000-0000-4000-8000-000000000001",
      },
    ]),
    ...overrides,
  };
}

describe("Production deployment preflight configuration", () => {
  it("admits the held runtime profile", () => {
    expect(parseProductionRuntimePreflight(source)).toMatchObject({
      DATABASE_ACCESS: "runtime",
      DATABASE_TARGET: "production",
    });
  });

  it("admits explicit live Clerk while retaining the Production DB boundary", () => {
    expect(
      parseProductionRuntimePreflight({
        ...source,
        AUTH_PROVIDER: "clerk",
        NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: "pk_live_synthetic",
        CLERK_SECRET_KEY: "sk_live_synthetic",
        EMORAPY_LIVING_MEMORY_V1_ENABLED: "true",
        EMORAPY_PRIVATE_LIVING_MEMORY_CONSUMER_MODE: "legacy_only",
      }),
    ).toMatchObject({
      DATABASE_ACCESS: "runtime",
      DATABASE_TARGET: "production",
    });
  });

  it.each([
    { APP_ENV: "local" },
    { APP_ENV: "hosted_demo" },
    { DATABASE_TARGET: "development" },
    { AUTH_PROVIDER: "demo" },
    { AUTH_PROVIDER: "clerk" },
    { APP_BASE_URL: "http://emorapy.com" },
    { RUNTIME_BUDGET_PROFILE: "disabled" },
    { RUNTIME_BUDGET_HASH_SECRET: undefined },
    { EMORAPY_PRIVATE_LIVING_MEMORY_CONSUMER_MODE: "ready_owner_projection" },
    {
      EMORAPY_PRIVATE_LIVING_MEMORY_CONSUMER_MODE: "projection_candidate",
      EMORAPY_LIVING_MEMORY_V1_ENABLED: "false",
    },
    { DATABASE_CA_CERT: undefined },
    { MIGRATION_DATABASE_URL: "secret" },
    { MIGRATION_DATABASE_URL: "" },
    { ADMIN_DATABASE_URL: "secret" },
    { DATABASE_ADMIN_URL: "secret" },
    { DATABASE_PUBLIC_URL: "secret" },
    { POSTGRES_PASSWORD: "secret" },
    { PGPASSWORD: "secret" },
  ])("rejects unsafe service configuration %#", (override) => {
    expect(() =>
      parseProductionRuntimePreflight({ ...source, ...override }),
    ).toThrow();
  });
});

describe("Production native runtime construction preflight", () => {
  it("constructs the real Personal ECR factory without provider or database I/O", () => {
    const globalFetch = vi
      .spyOn(globalThis, "fetch")
      .mockRejectedValue(new Error("Unexpected external fetch"));
    try {
      expect(
        parseProductionRuntimePreflight(personalNativeEnvironment()),
      ).toMatchObject({
        APP_ENV: "production",
        DATABASE_ACCESS: "runtime",
        DATABASE_TARGET: "production",
        DEMO_FIXTURE_NAMESPACE: "env002-preflight",
      });
      expect(globalFetch).not.toHaveBeenCalled();
    } finally {
      globalFetch.mockRestore();
    }
  });

  it.each([
    ["enabled", {}],
    ["paused", { SHARED_CONVERSATION_RUNTIME_ADMISSION_MODE: "paused" }],
  ])(
    "constructs the real Shared %s factory without provider I/O",
    (_mode, overrides) => {
      const globalFetch = vi
        .spyOn(globalThis, "fetch")
        .mockRejectedValue(new Error("Unexpected external fetch"));
      try {
        expect(
          parseProductionRuntimePreflight(sharedNativeEnvironment(overrides)),
        ).toMatchObject({
          APP_ENV: "production",
          DATABASE_ACCESS: "runtime",
          DATABASE_TARGET: "production",
          DEMO_FIXTURE_NAMESPACE: "env002-preflight",
        });
        expect(globalFetch).not.toHaveBeenCalled();
      } finally {
        globalFetch.mockRestore();
      }
    },
  );

  it("derives all native conversation profiles from independent effort settings", () => {
    const environment = {
      ...sharedNativeEnvironment({
        OPENAI_REASONING_EFFORT: "low",
        OPENAI_REASONING_EFFORT_PRIVATE_CONVERSATION: "high",
        OPENAI_REASONING_EFFORT_SHARED_CONVERSATION: "medium",
      }),
      PRIVATE_CONVERSATION_RUNTIME_MODE: "ecr_v1",
      PRIVATE_CONVERSATION_RUNTIME_POLICY_JSON:
        JSON.stringify(personalPolicy()),
    };
    const fetch = vi.fn<typeof globalThis.fetch>();
    const database = drizzle.mock({ schema });
    const personal = createPrivateConversationRuntime({
      environment,
      database,
      fetch,
    });
    const shared = createSharedConversationRuntime({
      database,
      environment,
      deploymentPolicy: sharedPolicy(),
      fetch,
    });

    expect(
      personal.ecrDescriptor?.providerProfiles.reply.profile,
    ).toMatchObject({
      modelProfile: {
        requestedModel: "gpt-5.6-luna",
        reasoningEffort: "high",
      },
    });
    expect(
      personal.ecrDescriptor?.providerProfiles.summary.profile,
    ).toMatchObject({
      modelProfile: {
        requestedModel: "gpt-5.6-luna",
        reasoningEffort: "high",
      },
    });
    expect(shared.descriptor.providerProfiles.reply.profile).toMatchObject({
      modelProfile: {
        requestedModel: "gpt-5.6-sol",
        reasoningEffort: "medium",
      },
    });
    expect(shared.descriptor.providerProfiles.summary.profile).toMatchObject({
      modelProfile: {
        requestedModel: "gpt-5.6-sol",
        reasoningEffort: "medium",
      },
    });
    expect(fetch).not.toHaveBeenCalled();

    const inheritedEnvironment = {
      ...environment,
      OPENAI_REASONING_EFFORT_PRIVATE_CONVERSATION: undefined,
      OPENAI_REASONING_EFFORT_SHARED_CONVERSATION: undefined,
    };
    const inheritedPersonal = createPrivateConversationRuntime({
      environment: inheritedEnvironment,
      database: drizzle.mock({ schema }),
      fetch,
    });
    const inheritedShared = createSharedConversationRuntime({
      database: drizzle.mock({ schema }),
      environment: inheritedEnvironment,
      deploymentPolicy: sharedPolicy(),
      fetch,
    });
    expect(
      inheritedPersonal.ecrDescriptor?.providerProfiles.reply.profile
        .modelProfile.reasoningEffort,
    ).toBe("low");
    expect(
      inheritedPersonal.ecrDescriptor?.providerProfiles.summary.profile
        .modelProfile.reasoningEffort,
    ).toBe("low");
    expect(
      inheritedShared.descriptor.providerProfiles.reply.profile.modelProfile
        .reasoningEffort,
    ).toBe("low");
    expect(
      inheritedShared.descriptor.providerProfiles.summary.profile.modelProfile
        .reasoningEffort,
    ).toBe("low");
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each([
    [
      "Personal ECR requires a live auth adapter",
      { AUTH_PROVIDER: "disabled" },
    ],
    [
      "Personal ECR requires a cursor signer",
      { SESSION_SIGNING_SECRET: "short" },
    ],
    [
      "Personal ECR requires the OpenAI model provider",
      { MODEL_PROVIDER: "fake" },
    ],
    [
      "Personal ECR rejects malformed policy JSON",
      { PRIVATE_CONVERSATION_RUNTIME_POLICY_JSON: "{" },
    ],
    [
      "Personal ECR rejects model and policy mismatch",
      {
        OPENAI_MODEL_PRIVATE: "gpt-5.6-sol",
        PRIVATE_CONVERSATION_RUNTIME_POLICY_JSON:
          JSON.stringify(personalPolicy()),
      },
    ],
    [
      "Personal ECR rejects invalid lifecycle configuration",
      { CTX_PRIVATE_LIFECYCLE_V1_ENABLED: "enabled" },
    ],
    [
      "Personal ECR rejects invalid model-input configuration",
      { CTX_MODEL_INPUT_VNEXT_MODE: "invalid" },
    ],
    [
      "Personal ECR rejects ambient OpenAI endpoint overrides",
      { OPENAI_BASE_URL: "https://attacker.invalid/v1" },
    ],
    [
      "Personal ECR rejects an overlong OpenAI key",
      { OPENAI_API_KEY: "x".repeat(513) },
    ],
  ])("%s", (_name, overrides) => {
    expect(() =>
      parseProductionRuntimePreflight(personalNativeEnvironment(overrides)),
    ).toThrow();
  });

  it.each([
    [
      "Shared ECR rejects invalid Room selection recovery",
      { SHARED_CONVERSATION_RUNTIME_ROOMS_JSON: "{" },
    ],
    [
      "Shared ECR rejects an invalid deployment policy",
      { SHARED_CONVERSATION_RUNTIME_POLICY_JSON: JSON.stringify({}) },
    ],
    [
      "Shared ECR rejects invalid admission recovery",
      { SHARED_CONVERSATION_RUNTIME_ADMISSION_MODE: "unknown" },
    ],
    [
      "Shared ECR requires enforced source-time selection",
      { CTX_SHARED_AI_SOURCE_TIME_MODE: "shadow" },
    ],
    [
      "Shared ECR rejects unavailable startup mode",
      { SHARED_CONVERSATION_RUNTIME_MODE: "unknown" },
    ],
    ["Shared ECR requires a live auth adapter", { AUTH_PROVIDER: "disabled" }],
    [
      "Shared ECR requires a cursor signer",
      { SESSION_SIGNING_SECRET: "short" },
    ],
    [
      "Shared ECR rejects ambient OpenAI endpoint overrides",
      { OPENAI_BASE_URL: "https://attacker.invalid/v1" },
    ],
  ])("%s", (_name, overrides) => {
    expect(() =>
      parseProductionRuntimePreflight(sharedNativeEnvironment(overrides)),
    ).toThrow();
  });

  it("keeps Shared drain recovery-only and preserves the held legacy preflight", () => {
    expect(
      parseProductionRuntimePreflight({
        ...source,
        SHARED_CONVERSATION_RUNTIME_MODE: "drain",
        SHARED_CONVERSATION_RUNTIME_ROOMS_JSON: "{",
        SHARED_CONVERSATION_RUNTIME_POLICY_JSON: "{",
      }),
    ).toMatchObject({ DATABASE_ACCESS: "runtime" });
    expect(parseProductionRuntimePreflight(source)).toMatchObject({
      DATABASE_ACCESS: "runtime",
      DATABASE_TARGET: "production",
    });
  });
});

const declaredTables = Object.values(schema)
  .filter((value) => is(value, PgTable))
  .map((table) => {
    const config = getTableConfig(table);
    return {
      name: config.name,
      columns: config.columns.map((column) => column.name),
    };
  });

const deferredAnalyticsTableName = getTableConfig(
  schema.analyticsPreferences,
).name;

type RuntimeTableRow = {
  name: string;
  safe: boolean;
  columns: string[];
};

function runtimeTableRows(omittedNames: string[] = []): RuntimeTableRow[] {
  return declaredTables
    .filter((table) => !omittedNames.includes(table.name))
    .map((table) => ({ ...table, safe: true }));
}

function activePreflightProfiles(
  setup: ReturnType<typeof createProductionRuntimeQualificationSetup>,
): FrozenConversationRuntimeProviderProfile[] {
  const profiles: FrozenConversationRuntimeProviderProfile[] = [];
  if (setup.personal.mode === "ecr_v1" && setup.personal.descriptor) {
    profiles.push(
      setup.personal.descriptor.providerProfiles.reply,
      setup.personal.descriptor.providerProfiles.summary,
    );
  }
  if (setup.shared.mode === "ecr_v1") {
    profiles.push(
      setup.shared.descriptor.providerProfiles.reply,
      setup.shared.descriptor.providerProfiles.summary,
    );
  }
  return profiles;
}

function qualificationRows(
  setup: ReturnType<typeof createProductionRuntimeQualificationSetup>,
  profiles: readonly FrozenConversationRuntimeProviderProfile[],
  options: Readonly<{
    availabilityState?: "available" | "blocked";
    semanticState?: "closed" | "open";
  }> = {},
) {
  const firstProfile = profiles[0];
  if (!firstProfile) throw new Error("Expected native profile fixture");
  const availabilityRows = [
    {
      gateId: "30000000-0000-4000-8000-000000000001",
      fixtureNamespace: setup.fixtureNamespace,
      credentialProfileKey: firstProfile.profile.credentialProfileKey,
      projectKeyDigest: firstProfile.profile.projectKeyDigest,
      endpointClass: "responses",
      state: options.availabilityState ?? "available",
      revision: 1,
      notBefore: null,
    },
  ];
  const semanticRows = profiles.map((profile, index) => ({
    breakerId: `40000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`,
    fixtureNamespace: setup.fixtureNamespace,
    credentialProfileKey: profile.profile.credentialProfileKey,
    projectKeyDigest: profile.profile.projectKeyDigest,
    endpointClass: "responses",
    approvedModelMappingDigest: conversationRuntimeModelMappingDigest(profile),
    configFamilyKey: profile.digest,
    providerExecutionProfileDigest: profile.digest,
    breakerClass: "base_transport",
    continuityProfileDigest: null,
    qualificationEpochId: null,
    publicQualificationId: null,
    state: options.semanticState ?? "closed",
    revision: 1,
  }));
  return { availabilityRows, semanticRows };
}

function qualificationDatabase(
  options: {
    snapshotMilliseconds?: string;
    availabilityRows?: readonly unknown[];
    semanticRows?: readonly unknown[];
    sourceTimeRows?: readonly unknown[];
  } = {},
) {
  let semanticIndex = 0;
  const selectedTables: unknown[] = [];
  const transaction = {
    execute: vi.fn(async () => ({
      rows: [
        {
          milliseconds: options.snapshotMilliseconds ?? "1794019200000",
          cluster_identifier: "998877665544332211",
          database_name: "emorapy_production",
          current_role: "emorapy_production_runtime",
          session_role: "emorapy_production_runtime",
          server_version_number: "180000",
          tls_verified: true,
        },
      ],
    })),
    select: vi.fn(() => {
      let selectedTable: unknown;
      const query = {
        from(table: unknown) {
          selectedTable = table;
          selectedTables.push(table);
          return query;
        },
        where() {
          return query;
        },
        limit() {
          if (selectedTable === schema.providerAvailabilityGates) {
            return Promise.resolve(options.availabilityRows ?? []);
          }
          if (selectedTable === schema.providerSemanticBreakers) {
            const rows = options.semanticRows ?? [];
            const next = rows[semanticIndex] ?? [];
            semanticIndex += 1;
            return Promise.resolve(next);
          }
          if (selectedTable === schema.sharedAiSourceTimeControls) {
            return Promise.resolve(options.sourceTimeRows ?? []);
          }
          throw new Error("Unexpected qualification inventory table");
        },
      };
      return query;
    }),
  };
  const transactionOptions: unknown[] = [];
  const database = {
    transaction: vi.fn(async (callback, transactionConfig) => {
      transactionOptions.push(transactionConfig);
      return callback(transaction as never);
    }),
  } as unknown as EmorapyDatabase;
  return { database, transaction, transactionOptions, selectedTables };
}

function enforcedSourceTimeRows() {
  return [
    {
      compatibilityRevision: 1,
      selectorRevision: "ctx004a.v1",
      executionState: "enforced",
    },
  ];
}

function profileFromQualificationRegistration(
  input: unknown,
): FrozenConversationRuntimeProviderProfile {
  if (typeof input !== "object" || input === null || !("profile" in input)) {
    throw new Error("Expected semantic profile registration input");
  }
  return input.profile as FrozenConversationRuntimeProviderProfile;
}

function createPreflightClient(
  options: {
    tables?: RuntimeTableRow[];
    identitySafe?: boolean;
    unsafeSequences?: number;
    commitError?: Error;
    rollbackError?: Error;
  } = {},
) {
  const statements: string[] = [];
  const query = vi.fn(async (sql: string) => {
    statements.push(sql);
    if (sql === "BEGIN READ ONLY") return { rows: [] };
    if (sql === "COMMIT") {
      if (options.commitError) throw options.commitError;
      return { rows: [] };
    }
    if (sql === "ROLLBACK") {
      if (options.rollbackError) throw options.rollbackError;
      return { rows: [] };
    }
    if (sql.includes("FROM pg_roles r JOIN pg_database d")) {
      return { rows: [{ safe: options.identitySafe ?? true }] };
    }
    if (sql.includes("c.relname AS name")) {
      return { rows: options.tables ?? runtimeTableRows() };
    }
    if (sql.includes("count(*)::int AS unsafe")) {
      return { rows: [{ unsafe: options.unsafeSequences ?? 0 }] };
    }
    throw new Error(`Unexpected preflight query: ${sql}`);
  });

  return {
    client: { query } as unknown as Pick<PoolClient, "query">,
    query,
    statements,
  };
}

describe("Production runtime database preflight schema contract", () => {
  it("admits absence of only the deferred analytics preferences table", async () => {
    const { client, statements } = createPreflightClient({
      tables: runtimeTableRows([deferredAnalyticsTableName]),
    });

    await expect(
      assertProductionRuntimeDatabase(client),
    ).resolves.toBeUndefined();

    expect(statements).toContain("COMMIT");
    expect(statements).not.toContain("ROLLBACK");
  });

  it("accepts the deferred table when its declared columns and safety checks pass", async () => {
    const { client } = createPreflightClient();

    await expect(
      assertProductionRuntimeDatabase(client),
    ).resolves.toBeUndefined();
  });

  it("rejects the deferred table when a declared column is missing", async () => {
    const tables = runtimeTableRows();
    const deferredTable = tables.find(
      (table) => table.name === deferredAnalyticsTableName,
    );
    if (!deferredTable)
      throw new Error("Deferred analytics table fixture is missing");
    deferredTable.columns = deferredTable.columns.slice(1);
    const { client, statements } = createPreflightClient({ tables });

    await expect(
      assertProductionRuntimeDatabase(client),
    ).rejects.toBeInstanceOf(ProductionRuntimePreflightError);

    expect(statements).toContain("ROLLBACK");
  });

  it("rejects the deferred table when its ownership or ACL safety check fails", async () => {
    const tables = runtimeTableRows();
    const deferredTable = tables.find(
      (table) => table.name === deferredAnalyticsTableName,
    );
    if (!deferredTable)
      throw new Error("Deferred analytics table fixture is missing");
    deferredTable.safe = false;
    const { client } = createPreflightClient({ tables });

    await expect(
      assertProductionRuntimeDatabase(client),
    ).rejects.toBeInstanceOf(ProductionRuntimePreflightError);
  });

  it("still rejects an absent core table", async () => {
    const coreTable = declaredTables.find(
      (table) => table.name !== deferredAnalyticsTableName,
    );
    if (!coreTable) throw new Error("Core table fixture is missing");
    const { client } = createPreflightClient({
      tables: runtimeTableRows([coreTable.name]),
    });

    await expect(
      assertProductionRuntimeDatabase(client),
    ).rejects.toBeInstanceOf(ProductionRuntimePreflightError);
  });

  it("preserves the preflight failure when rollback also fails", async () => {
    const { client } = createPreflightClient({
      identitySafe: false,
      rollbackError: new Error("rollback failed"),
    });

    await expect(
      assertProductionRuntimeDatabase(client),
    ).rejects.toBeInstanceOf(ProductionRuntimePreflightError);
  });

  it("rolls back and propagates a commit failure", async () => {
    const commitError = new Error("commit failed");
    const { client, statements } = createPreflightClient({ commitError });

    await expect(assertProductionRuntimeDatabase(client)).rejects.toBe(
      commitError,
    );

    expect(statements.at(-1)).toBe("ROLLBACK");
  });
});

describe("Production runtime qualification inventory", () => {
  const sourceSha = "a".repeat(40);

  function enabledQualificationSetup(overrides: EnvironmentOverrides = {}) {
    return createProductionRuntimeQualificationSetup({
      ...personalNativeEnvironment(),
      ...sharedNativeEnvironment(),
      ...overrides,
    });
  }

  function createMutableQualificationInventory() {
    const setup = enabledQualificationSetup();
    const profiles = activePreflightProfiles(setup);
    const seededRows = qualificationRows(setup, profiles);
    const availabilityRows: unknown[] = [];
    const semanticRows = new Map<
      string,
      (typeof seededRows.semanticRows)[number]
    >();
    const semanticRowsByDigest = new Map(
      seededRows.semanticRows.map((row) => [row.configFamilyKey, row]),
    );

    return {
      setup,
      profiles,
      availabilityRows,
      semanticRows,
      async readInventory(candidateSourceSha = sourceSha) {
        const mock = qualificationDatabase({
          availabilityRows,
          semanticRows: profiles.map((profile) => {
            const row = semanticRows.get(profile.digest);
            return row ? [row] : [];
          }),
          sourceTimeRows: enforcedSourceTimeRows(),
        });
        return readProductionRuntimeQualificationInventoryUsing({
          database: mock.database,
          setup,
          sourceSha: candidateSourceSha,
        });
      },
      addAvailability(
        input: Parameters<
          QualificationApplyInput["registerAvailabilityGate"]
        >[0],
      ) {
        availabilityRows.push({
          ...input,
          fixtureNamespace: setup.fixtureNamespace,
        });
      },
      addSemantic(profileDigest: string) {
        const row = semanticRowsByDigest.get(profileDigest);
        if (!row) throw new Error("Expected semantic profile fixture");
        semanticRows.set(profileDigest, row);
        return row;
      },
    };
  }

  it("builds the four native profiles once without provider I/O", () => {
    const fetch = vi
      .spyOn(globalThis, "fetch")
      .mockRejectedValue(new Error("Unexpected external fetch"));
    try {
      const setup = enabledQualificationSetup();
      expect(setup.personal.mode).toBe("ecr_v1");
      expect(setup.shared.mode).toBe("ecr_v1");
      expect(activePreflightProfiles(setup)).toHaveLength(4);
      expect(fetch).not.toHaveBeenCalled();
      expect(
        parseProductionRuntimePreflight(sharedNativeEnvironment()),
      ).toEqual(setup.databaseEnvironment);
    } finally {
      fetch.mockRestore();
    }
  });

  it("requires CaseBrief qualification only for effective native Room and Case pairs", async () => {
    const firstRoom = {
      roomId: "10000000-0000-4000-8000-000000000001",
      caseId: "20000000-0000-4000-8000-000000000001",
    };
    const secondRoom = {
      roomId: "10000000-0000-4000-8000-000000000002",
      caseId: "20000000-0000-4000-8000-000000000002",
    };
    const wrongCase = {
      roomId: firstRoom.roomId,
      caseId: secondRoom.caseId,
    };
    function setupFor(room?: typeof firstRoom) {
      return createProductionRuntimeQualificationSetup(
        sharedNativeEnvironment({
          SHARED_CONVERSATION_RUNTIME_ROOMS_JSON: JSON.stringify([
            firstRoom,
            secondRoom,
          ]),
          SHARED_CONVERSATION_RUNTIME_CASE_MAINTENANCE_JSON: room
            ? JSON.stringify({
                roomScopes: [room],
                operationDurationMs: 60_000,
                maxInputTokens: 1_500,
              })
            : undefined,
        }),
      );
    }
    const firstSetup = setupFor(firstRoom);
    const plan =
      deriveProductionRuntimeQualificationRegistrationPlan(firstSetup);
    expect(plan.profiles.map(({ purpose }) => purpose)).toEqual([
      "reply",
      "summary",
      "case_maintenance",
    ]);
    expect(plan.availabilityScopes).toHaveLength(1);
    const rows = qualificationRows(
      firstSetup,
      plan.profiles.map(({ providerProfile }) => providerProfile),
    );
    function snapshotDatabase(maintenanceQualified: boolean) {
      return qualificationDatabase({
        availabilityRows: rows.availabilityRows,
        semanticRows: (maintenanceQualified
          ? rows.semanticRows
          : rows.semanticRows.slice(0, 2)
        ).map((row) => [row]),
        sourceTimeRows: enforcedSourceTimeRows(),
      }).database;
    }
    await expect(
      assertProductionRuntimeQualificationReadyUsing({
        database: snapshotDatabase(false),
        setup: firstSetup,
      }),
    ).rejects.toThrow("production_runtime_qualification_not_ready");
    const first = await readProductionRuntimeQualificationSnapshotUsing({
      database: snapshotDatabase(true),
      setup: firstSetup,
    });
    expect(first.state).toBe("qualified");
    const second = await readProductionRuntimeQualificationSnapshotUsing({
      database: snapshotDatabase(true),
      setup: setupFor(secondRoom),
    });
    expect(second.state).toBe("qualified");
    expect(second.shared.scopeDigest).not.toBe(first.shared.scopeDigest);

    const unmatched = await readProductionRuntimeQualificationSnapshotUsing({
      database: snapshotDatabase(false),
      setup: setupFor(wrongCase),
    });
    const disabled = await readProductionRuntimeQualificationSnapshotUsing({
      database: snapshotDatabase(false),
      setup: setupFor(),
    });
    expect(unmatched).toEqual(disabled);
    expect(disabled.state).toBe("qualified");
    expect(disabled.profiles.map(({ purpose }) => purpose)).toEqual([
      "reply",
      "summary",
    ]);
  });

  it("constructs and qualifies exact CaseBrief Room runtime allocations", async () => {
    const firstRoom = {
      roomId: "10000000-0000-4000-8000-000000000001",
      caseId: "20000000-0000-4000-8000-000000000001",
    };
    const secondRoom = {
      roomId: "10000000-0000-4000-8000-000000000002",
      caseId: "20000000-0000-4000-8000-000000000002",
    };
    const firstIntake = {
      ...firstRoom,
      epoch: "7",
      afterOutputSeq: "11",
    };
    const secondIntake = {
      ...secondRoom,
      epoch: "8",
      afterOutputSeq: "12",
    };
    function setupFor(projectionScopes?: readonly (typeof firstRoom)[]) {
      return createProductionRuntimeQualificationSetup(
        sharedNativeEnvironment({
          SHARED_CONVERSATION_RUNTIME_ROOMS_JSON: JSON.stringify([
            firstRoom,
            secondRoom,
          ]),
          SHARED_CONVERSATION_RUNTIME_CASE_BRIEF_ROOMS_JSON:
            projectionScopes === undefined
              ? undefined
              : JSON.stringify(projectionScopes),
          SHARED_CONVERSATION_RUNTIME_CASE_MAINTENANCE_JSON: JSON.stringify({
            roomScopes: [firstRoom, secondRoom],
            operationDurationMs: 60_000,
            maxInputTokens: 1_500,
            publishedIntake: [firstIntake, secondIntake],
          }),
        }),
      );
    }

    const first = setupFor([firstRoom]);
    const second = setupFor([secondRoom]);
    const baseline = setupFor();
    const allProjected = setupFor([firstRoom, secondRoom]);
    expect(first.shared.mode).toBe("ecr_v1");
    expect(second.shared.mode).toBe("ecr_v1");
    expect(baseline.shared.mode).toBe("ecr_v1");
    expect(allProjected.shared.mode).toBe("ecr_v1");
    if (
      first.shared.mode !== "ecr_v1" ||
      second.shared.mode !== "ecr_v1" ||
      baseline.shared.mode !== "ecr_v1" ||
      allProjected.shared.mode !== "ecr_v1"
    ) {
      return;
    }

    expect(baseline.shared.runtimeAllocations).toBeUndefined();
    const firstAllocations = first.shared.runtimeAllocations;
    const secondAllocations = second.shared.runtimeAllocations;
    const allProjectedAllocations = allProjected.shared.runtimeAllocations;
    if (!firstAllocations || !secondAllocations || !allProjectedAllocations) {
      throw new Error("Expected split Shared runtime allocations.");
    }
    expect(allProjectedAllocations.map(({ name }) => name)).toEqual([
      "caseBrief",
    ]);
    const firstOriginal = firstAllocations.find(
      ({ name }) => name === "original",
    );
    const firstCaseBrief = firstAllocations.find(
      ({ name }) => name === "caseBrief",
    );
    const secondOriginal = secondAllocations.find(
      ({ name }) => name === "original",
    );
    const secondCaseBrief = secondAllocations.find(
      ({ name }) => name === "caseBrief",
    );
    if (
      !firstOriginal ||
      !firstCaseBrief ||
      !secondOriginal ||
      !secondCaseBrief
    ) {
      throw new Error("Expected original and CaseBrief runtime allocations.");
    }

    expect(
      firstAllocations.map(({ name, roomScopes, descriptor }) => ({
        name,
        roomScopes,
        runtimeRevision: descriptor.runtimeRevision,
      })),
    ).toEqual([
      {
        name: "original",
        roomScopes: [secondRoom],
        runtimeRevision: "ecr_shared_runtime_v1",
      },
      {
        name: "caseBrief",
        roomScopes: [firstRoom],
        runtimeRevision: sharedCaseBriefRuntimeRevision,
      },
    ]);
    expect(firstOriginal.descriptor.providerProfiles.reply.digest).toBe(
      baseline.shared.descriptor.providerProfiles.reply.digest,
    );
    expect(firstOriginal.descriptor.providerProfiles.summary.digest).toBe(
      baseline.shared.descriptor.providerProfiles.summary.digest,
    );
    expect(firstCaseBrief.caseMaintenance?.roomScopes).toEqual([firstRoom]);
    expect(firstCaseBrief.caseMaintenance?.publishedIntake).toEqual([
      firstIntake,
    ]);
    expect(firstCaseBrief.caseMaintenance?.maxInputTokens).toBe(1_500);
    expect(firstCaseBrief.caseMaintenance?.operationDurationMs).toBe(60_000);
    expect(firstOriginal.caseMaintenance?.roomScopes).toEqual([secondRoom]);
    expect(firstOriginal.caseMaintenance?.publishedIntake).toEqual([
      secondIntake,
    ]);
    expect(firstOriginal.caseMaintenance?.maxInputTokens).toBe(1_500);
    expect(firstOriginal.caseMaintenance?.operationDurationMs).toBe(60_000);

    const firstPlan =
      deriveProductionRuntimeQualificationRegistrationPlan(first);
    expect(
      firstPlan.profiles.map(({ purpose, runtimeRevision }) => ({
        purpose,
        runtimeRevision,
      })),
    ).toEqual([
      { purpose: "reply", runtimeRevision: "ecr_shared_runtime_v1" },
      { purpose: "summary", runtimeRevision: "ecr_shared_runtime_v1" },
      {
        purpose: "case_maintenance",
        runtimeRevision: "ecr_shared_runtime_v1",
      },
      { purpose: "reply", runtimeRevision: sharedCaseBriefRuntimeRevision },
      { purpose: "summary", runtimeRevision: sharedCaseBriefRuntimeRevision },
      {
        purpose: "case_maintenance",
        runtimeRevision: sharedCaseBriefRuntimeRevision,
      },
    ]);
    const firstOriginalProfiles = [
      firstOriginal.descriptor.providerProfiles.reply,
      firstOriginal.descriptor.providerProfiles.summary,
      ...(firstOriginal.caseMaintenance
        ? [firstOriginal.caseMaintenance.profile]
        : []),
    ];
    const missingCaseBriefRows = qualificationRows(
      first,
      firstOriginalProfiles,
    );
    const missingCaseBriefDatabase = qualificationDatabase({
      availabilityRows: missingCaseBriefRows.availabilityRows,
      semanticRows: missingCaseBriefRows.semanticRows.map((row) => [row]),
      sourceTimeRows: enforcedSourceTimeRows(),
    });
    await expect(
      assertProductionRuntimeQualificationReadyUsing({
        database: missingCaseBriefDatabase.database,
        setup: first,
      }),
    ).rejects.toThrow("production_runtime_qualification_not_ready");

    const fullRows = qualificationRows(
      first,
      firstPlan.profiles.map(({ providerProfile }) => providerProfile),
    );
    const firstInventory =
      await readProductionRuntimeQualificationInventoryUsing({
        database: qualificationDatabase({
          availabilityRows: fullRows.availabilityRows,
          semanticRows: fullRows.semanticRows.map((row) => [row]),
          sourceTimeRows: enforcedSourceTimeRows(),
        }).database,
        setup: first,
        sourceSha,
      });
    const secondPlan =
      deriveProductionRuntimeQualificationRegistrationPlan(second);
    const secondRows = qualificationRows(
      second,
      secondPlan.profiles.map(({ providerProfile }) => providerProfile),
    );
    const secondInventory =
      await readProductionRuntimeQualificationInventoryUsing({
        database: qualificationDatabase({
          availabilityRows: secondRows.availabilityRows,
          semanticRows: secondRows.semanticRows.map((row) => [row]),
          sourceTimeRows: enforcedSourceTimeRows(),
        }).database,
        setup: second,
        sourceSha,
      });
    expect(firstInventory.state).toBe("qualified");
    expect(secondInventory.state).toBe("qualified");
    expect(firstInventory.shared.scopeDigest).not.toBe(
      secondInventory.shared.scopeDigest,
    );
    expect(firstInventory.fingerprint).not.toBe(secondInventory.fingerprint);
    expect(
      firstInventory.profiles.map(({ purpose, profileDigest }) => ({
        purpose,
        profileDigest,
      })),
    ).toEqual(
      secondInventory.profiles.map(({ purpose, profileDigest }) => ({
        purpose,
        profileDigest,
      })),
    );
    expect(secondOriginal.roomScopes).toEqual([firstRoom]);
    expect(secondCaseBrief.roomScopes).toEqual([secondRoom]);
  });

  it.each(["ordinary", "grouped"] as const)(
    "binds compatibility rebuild approval to the active %s intake scope",
    async (preparation) => {
      const room = {
        roomId: "10000000-0000-4000-8000-000000000001",
        caseId: "20000000-0000-4000-8000-000000000001",
      };
      const intake = {
        ...room,
        epoch: "7",
        afterOutputSeq: "11",
        ...(preparation === "grouped"
          ? { preparationVersion: "ecr_case_maintenance_issue_group_v3" }
          : {}),
      };
      const enabled = { ...intake, rebuildAfterAuthorWithdrawal: true };

      function inventoryFor(publishedIntake: unknown, maxInputTokens = 1_500) {
        const setup = createProductionRuntimeQualificationSetup(
          sharedNativeEnvironment({
            SHARED_CONVERSATION_RUNTIME_ROOMS_JSON: JSON.stringify([room]),
            SHARED_CONVERSATION_RUNTIME_CASE_MAINTENANCE_JSON: JSON.stringify({
              roomScopes: [room],
              operationDurationMs: 60_000,
              maxInputTokens,
              publishedIntake: [publishedIntake],
            }),
          }),
        );
        const plan =
          deriveProductionRuntimeQualificationRegistrationPlan(setup);
        const rows = qualificationRows(
          setup,
          plan.profiles.map(({ providerProfile }) => providerProfile),
        );
        return readProductionRuntimeQualificationInventoryUsing({
          database: qualificationDatabase({
            availabilityRows: rows.availabilityRows,
            semanticRows: rows.semanticRows.map((row) => [row]),
            sourceTimeRows: enforcedSourceTimeRows(),
          }).database,
          setup,
          sourceSha,
        });
      }

      const original = await inventoryFor(intake);
      const disabled = await inventoryFor({
        ...intake,
        rebuildAfterAuthorWithdrawal: false,
      });
      const active = await inventoryFor(enabled);
      const later = await inventoryFor({ ...enabled, afterOutputSeq: "12" });
      const resized = await inventoryFor(enabled, 1_600);

      expect(disabled.fingerprint).toBe(original.fingerprint);
      expect(active.fingerprint).not.toBe(original.fingerprint);
      expect(later.fingerprint).not.toBe(active.fingerprint);
      expect(resized.fingerprint).not.toBe(active.fingerprint);
      expect(active.profiles).toEqual(original.profiles);
    },
  );

  it("qualifies the v3 issue-group profile separately from legacy maintenance", async () => {
    const fetch = vi
      .spyOn(globalThis, "fetch")
      .mockRejectedValue(new Error("Unexpected external fetch"));
    try {
      const rooms = [
        {
          roomId: "10000000-0000-4000-8000-000000000001",
          caseId: "20000000-0000-4000-8000-000000000001",
        },
        {
          roomId: "10000000-0000-4000-8000-000000000002",
          caseId: "20000000-0000-4000-8000-000000000002",
        },
        {
          roomId: "10000000-0000-4000-8000-000000000003",
          caseId: "20000000-0000-4000-8000-000000000003",
        },
      ];
      const [firstRoom, secondRoom, thirdRoom] = rooms;
      if (!firstRoom || !secondRoom || !thirdRoom) {
        throw new Error("Expected three synthetic Rooms.");
      }
      const firstV2Intake = {
        ...firstRoom,
        epoch: "7",
        afterOutputSeq: "11",
      };
      const firstV3Intake = {
        ...firstV2Intake,
        preparationVersion: "ecr_case_maintenance_issue_group_v3" as const,
      };
      const secondV2Intake = {
        ...secondRoom,
        epoch: "8",
        afterOutputSeq: "12",
      };
      const secondV3Intake = {
        ...secondV2Intake,
        preparationVersion: "ecr_case_maintenance_issue_group_v3" as const,
      };
      const thirdV2Intake = {
        ...thirdRoom,
        epoch: "9",
        afterOutputSeq: "13",
      };

      function setupFor(
        publishedIntake: readonly unknown[],
        projectedRooms?: readonly (typeof firstRoom)[],
      ) {
        return createProductionRuntimeQualificationSetup(
          sharedNativeEnvironment({
            SHARED_CONVERSATION_RUNTIME_ROOMS_JSON: JSON.stringify(rooms),
            SHARED_CONVERSATION_RUNTIME_CASE_BRIEF_ROOMS_JSON:
              projectedRooms === undefined
                ? undefined
                : JSON.stringify(projectedRooms),
            SHARED_CONVERSATION_RUNTIME_CASE_MAINTENANCE_JSON: JSON.stringify({
              roomScopes: rooms,
              operationDurationMs: 60_000,
              maxInputTokens: 1_500,
              publishedIntake,
            }),
          }),
        );
      }

      async function inventoryFor(
        setup: ReturnType<typeof createProductionRuntimeQualificationSetup>,
      ) {
        const plan =
          deriveProductionRuntimeQualificationRegistrationPlan(setup);
        const rows = qualificationRows(
          setup,
          plan.profiles.map(({ providerProfile }) => providerProfile),
        );
        return readProductionRuntimeQualificationInventoryUsing({
          database: qualificationDatabase({
            availabilityRows: rows.availabilityRows,
            semanticRows: rows.semanticRows.map((row) => [row]),
            sourceTimeRows: enforcedSourceTimeRows(),
          }).database,
          setup,
          sourceSha,
        });
      }

      const singleV2 = setupFor([firstV2Intake, secondV2Intake, thirdV2Intake]);
      const singleV3 = setupFor([firstV3Intake, secondV2Intake, thirdV2Intake]);
      const changedV3Scope = setupFor([
        { ...firstV3Intake, afterOutputSeq: "14" },
        secondV2Intake,
        thirdV2Intake,
      ]);
      const singleV2Plan =
        deriveProductionRuntimeQualificationRegistrationPlan(singleV2);
      const singleV3Plan =
        deriveProductionRuntimeQualificationRegistrationPlan(singleV3);
      expect(singleV2Plan.profiles.map(({ purpose }) => purpose)).toEqual([
        "reply",
        "summary",
        "case_maintenance",
      ]);
      expect(singleV3Plan.profiles.map(({ purpose }) => purpose)).toEqual([
        "reply",
        "summary",
        "case_maintenance",
        "case_maintenance_issue_group",
      ]);
      const summarize = (
        plan: ReturnType<
          typeof deriveProductionRuntimeQualificationRegistrationPlan
        >,
      ) =>
        plan.profiles
          .filter(({ purpose }) => purpose !== "case_maintenance_issue_group")
          .map(
            ({
              purpose,
              runtimeRevision,
              policyRevision,
              configDigest,
              profileDigest,
              availabilityScopeDigest,
            }) => ({
              purpose,
              runtimeRevision,
              policyRevision,
              configDigest,
              profileDigest,
              availabilityScopeDigest,
            }),
          );
      expect(summarize(singleV3Plan)).toEqual(summarize(singleV2Plan));
      expect(singleV3Plan.availabilityScopes).toHaveLength(1);
      const oldMaintenanceTarget = singleV3Plan.profiles.find(
        ({ purpose }) => purpose === "case_maintenance",
      );
      const issueGroupTarget = singleV3Plan.profiles.find(
        ({ purpose }) => purpose === "case_maintenance_issue_group",
      );
      expect(issueGroupTarget?.profileDigest).not.toBe(
        oldMaintenanceTarget?.profileDigest,
      );
      expect(issueGroupTarget?.availabilityScopeDigest).toBe(
        oldMaintenanceTarget?.availabilityScopeDigest,
      );

      const singleV3Rows = qualificationRows(
        singleV3,
        singleV3Plan.profiles.map(({ providerProfile }) => providerProfile),
      );
      await expect(
        assertProductionRuntimeQualificationReadyUsing({
          database: qualificationDatabase({
            availabilityRows: singleV3Rows.availabilityRows,
            semanticRows: singleV3Rows.semanticRows
              .slice(0, -1)
              .map((row) => [row]),
            sourceTimeRows: enforcedSourceTimeRows(),
          }).database,
          setup: singleV3,
        }),
      ).rejects.toThrow("production_runtime_qualification_not_ready");
      const v2Inventory = await inventoryFor(singleV2);
      const v3Inventory = await inventoryFor(singleV3);
      const changedScopeInventory = await inventoryFor(changedV3Scope);
      expect(v2Inventory.state).toBe("qualified");
      expect(v2Inventory.profiles.map(({ purpose }) => purpose)).toEqual([
        "reply",
        "summary",
        "case_maintenance",
      ]);
      expect(v3Inventory.state).toBe("qualified");
      expect(
        v3Inventory.profiles.find(
          ({ purpose }) => purpose === "case_maintenance_issue_group",
        ),
      ).toMatchObject({
        profileDigest: issueGroupTarget?.profileDigest,
        availabilityScopeDigest: oldMaintenanceTarget?.availabilityScopeDigest,
        semantic: { status: "closed" },
      });
      expect(changedScopeInventory.shared.scopeDigest).not.toBe(
        v3Inventory.shared.scopeDigest,
      );

      const splitV3 = setupFor(
        [firstV3Intake, secondV2Intake, thirdV2Intake],
        [firstRoom],
      );
      const splitV3Reordered = setupFor(
        [thirdV2Intake, firstV3Intake, secondV2Intake],
        [firstRoom],
      );
      const splitV3Moved = setupFor(
        [firstV2Intake, secondV3Intake, thirdV2Intake],
        [firstRoom],
      );
      if (
        splitV3.shared.mode !== "ecr_v1" ||
        splitV3Reordered.shared.mode !== "ecr_v1" ||
        splitV3Moved.shared.mode !== "ecr_v1"
      ) {
        throw new Error("Expected split native Shared setups.");
      }
      const allocations = splitV3.shared.runtimeAllocations;
      const movedAllocations = splitV3Moved.shared.runtimeAllocations;
      if (!allocations || !movedAllocations) {
        throw new Error("Expected split Shared runtime allocations.");
      }
      const original = allocations.find(({ name }) => name === "original");
      const caseBrief = allocations.find(({ name }) => name === "caseBrief");
      const movedOriginal = movedAllocations.find(
        ({ name }) => name === "original",
      );
      const movedCaseBrief = movedAllocations.find(
        ({ name }) => name === "caseBrief",
      );
      if (!original || !caseBrief || !movedOriginal || !movedCaseBrief) {
        throw new Error("Expected original and CaseBrief allocations.");
      }
      expect(original.caseMaintenance?.issueGroupProfile).toBeUndefined();
      expect(caseBrief.caseMaintenance?.publishedIntake).toEqual([
        firstV3Intake,
      ]);
      expect(caseBrief.caseMaintenance?.issueGroupProfile).toBeDefined();
      expect(movedOriginal.caseMaintenance?.publishedIntake).toEqual([
        secondV3Intake,
        thirdV2Intake,
      ]);
      expect(movedOriginal.caseMaintenance?.issueGroupProfile).toBeDefined();
      expect(movedCaseBrief.caseMaintenance?.issueGroupProfile).toBeUndefined();

      const splitPlan =
        deriveProductionRuntimeQualificationRegistrationPlan(splitV3);
      const movedPlan =
        deriveProductionRuntimeQualificationRegistrationPlan(splitV3Moved);
      expect(
        splitPlan.profiles.filter(
          ({ purpose }) => purpose === "case_maintenance_issue_group",
        ),
      ).toMatchObject([
        {
          runtimeRevision: sharedCaseBriefRuntimeRevision,
          profileDigest: caseBrief.caseMaintenance?.issueGroupProfile?.digest,
        },
      ]);
      expect(
        movedPlan.profiles.filter(
          ({ purpose }) => purpose === "case_maintenance_issue_group",
        ),
      ).toMatchObject([
        {
          runtimeRevision: "ecr_shared_runtime_v1",
          profileDigest:
            movedOriginal.caseMaintenance?.issueGroupProfile?.digest,
        },
      ]);
      const splitInventory = await inventoryFor(splitV3);
      const reorderedInventory = await inventoryFor(splitV3Reordered);
      const movedInventory = await inventoryFor(splitV3Moved);
      expect(reorderedInventory.shared.scopeDigest).toBe(
        splitInventory.shared.scopeDigest,
      );
      expect(movedInventory.shared.scopeDigest).not.toBe(
        splitInventory.shared.scopeDigest,
      );
      expect(fetch).not.toHaveBeenCalled();
    } finally {
      fetch.mockRestore();
    }
  });

  it("builds all Shared projection combinations with distinct stable profiles", () => {
    const fetch = vi
      .spyOn(globalThis, "fetch")
      .mockRejectedValue(new Error("Unexpected external fetch"));
    try {
      const environment = sharedNativeEnvironment();
      const build = (deploymentPolicy: unknown) =>
        createSharedConversationRuntime({
          database: drizzle.mock({ schema }),
          environment,
          deploymentPolicy,
          fetch,
        });
      const configurations = [
        {
          deploymentPolicy: sharedPolicy(),
          runtimeRevision: "ecr_shared_runtime_v1",
        },
        {
          deploymentPolicy: {
            ...sharedPolicy(),
            sharedSpeakerProjection: "room_participant_v1",
          },
          runtimeRevision: "ecr_shared_runtime_v1",
        },
        {
          deploymentPolicy: {
            ...sharedPolicy(),
            sharedSpeakerProjection: "room_participant_v1",
            sharedCaseMemoryProjection: "case_approved_perspectives_v1",
          },
          runtimeRevision: sharedCaseMemoryRuntimeRevision,
        },
        {
          deploymentPolicy: {
            ...sharedPolicy(),
            sharedSpeakerProjection: "room_participant_v1",
            sharedCaseBriefProjection: "case_brief_room_participants_v1",
          },
          runtimeRevision: sharedCaseBriefRuntimeRevision,
        },
        {
          deploymentPolicy: {
            ...sharedPolicy(),
            sharedSpeakerProjection: "room_participant_v1",
            sharedCaseBriefProjection: "case_brief_room_participants_v1",
            sharedCaseMemoryProjection: "case_approved_perspectives_v1",
          },
          runtimeRevision: sharedCaseBriefMemoryRuntimeRevision,
        },
      ] as const;
      const runtimes = configurations.map(({ deploymentPolicy }) =>
        build(deploymentPolicy),
      );

      expect(
        runtimes.map(({ admission, descriptor }) => {
          expect(admission.runtimeRevision).toBe(descriptor.runtimeRevision);
          expect(admission.policyRevision).toBe(descriptor.policyRevision);
          return admission.runtimeRevision;
        }),
      ).toEqual(configurations.map(({ runtimeRevision }) => runtimeRevision));
      expect(runtimes[0]?.descriptor).not.toEqual(runtimes[1]?.descriptor);

      const configDigests = runtimes.map(
        ({ descriptor }) => descriptor.configDigest,
      );
      expect(new Set(configDigests).size).toBe(5);
      const profileDigests = runtimes.flatMap(({ descriptor }) => [
        descriptor.providerProfiles.reply.digest,
        descriptor.providerProfiles.summary.digest,
      ]);
      expect(new Set(profileDigests).size).toBe(10);

      const v4 = runtimes[4];
      const v4Configuration = configurations[4];
      if (!v4 || !v4Configuration) {
        throw new Error("Expected the combined CaseBrief and Memory runtime.");
      }
      const rebuiltV4 = build(v4Configuration.deploymentPolicy);
      expect(rebuiltV4.admission).toEqual(v4.admission);
      expect(rebuiltV4.descriptor).toEqual(v4.descriptor);

      for (const invalidPolicy of [
        {
          ...sharedPolicy(),
          sharedCaseBriefProjection: "case_brief_room_participants_v1",
        },
        {
          ...sharedPolicy(),
          sharedCaseMemoryProjection: "case_approved_perspectives_v1",
        },
        {
          ...sharedPolicy(),
          sharedCaseBriefProjection: "case_brief_room_participants_v1",
          sharedCaseMemoryProjection: "case_approved_perspectives_v1",
        },
        {
          ...sharedPolicy(),
          sharedSpeakerProjection: "room_participant_v1",
          sharedCaseBriefProjection: "case_brief_unknown_v1",
        },
      ]) {
        expect(() => build(invalidPolicy)).toThrow();
      }
      expect(fetch).not.toHaveBeenCalled();
    } finally {
      fetch.mockRestore();
    }
  });

  it("reads a qualified four-profile inventory from one read-only snapshot", async () => {
    const setup = enabledQualificationSetup();
    const profiles = activePreflightProfiles(setup);
    const rows = qualificationRows(setup, profiles);
    const sourceTimeRows = enforcedSourceTimeRows();
    const mock = qualificationDatabase({
      availabilityRows: rows.availabilityRows,
      semanticRows: rows.semanticRows.map((row) => [row]),
      sourceTimeRows,
    });

    const inventory = await readProductionRuntimeQualificationInventoryUsing({
      database: mock.database,
      setup,
      sourceSha,
    });

    expect(inventory).toMatchObject({
      schemaVersion: "ecr_r6_qualification_inventory/1",
      sourceSha,
      fixtureNamespace: setup.fixtureNamespace,
      personal: { mode: "ecr_v1" },
      shared: {
        mode: "ecr_v1",
        admissionMode: "enabled",
        sourceTime: {
          status: "enforced",
          observedCompatibilityRevision: 1,
          observedSelectorRevision: "ctx004a.v1",
        },
      },
      state: "qualified",
      profiles: profiles.map((profile) => ({
        profileDigest: profile.digest,
        availability: { status: "available" },
        semantic: { status: "closed" },
      })),
    });
    expect(inventory.availabilityScopes).toHaveLength(1);
    expect(inventory.availabilityScopes[0]).toMatchObject({
      status: "available",
      gateId: rows.availabilityRows[0]?.gateId,
      revision: 1,
    });
    expect(mock.transactionOptions).toEqual([
      { isolationLevel: "repeatable read", accessMode: "read only" },
    ]);
    expect(mock.transaction.execute).toHaveBeenCalledTimes(1);
    expect(
      mock.selectedTables.filter(
        (table) => table === schema.providerAvailabilityGates,
      ),
    ).toHaveLength(4);
    expect(
      mock.selectedTables.filter(
        (table) => table === schema.providerSemanticBreakers,
      ),
    ).toHaveLength(4);
    expect(
      mock.selectedTables.filter(
        (table) => table === schema.sharedAiSourceTimeControls,
      ),
    ).toHaveLength(1);
    const serialized = JSON.stringify(inventory);
    expect(serialized).not.toContain("998877665544332211");
    expect(serialized).not.toContain("production.railway.internal");
    expect(serialized).not.toContain("emorapy_production_runtime");
    expect(serialized).not.toContain("emorapy_production");
  });

  it("reports missing registrations without treating a read failure as absence", async () => {
    const setup = enabledQualificationSetup();
    const profiles = activePreflightProfiles(setup);
    const mock = qualificationDatabase({
      availabilityRows: [],
      semanticRows: profiles.map(() => []),
      sourceTimeRows: enforcedSourceTimeRows(),
    });

    const inventory = await readProductionRuntimeQualificationInventoryUsing({
      database: mock.database,
      setup,
      sourceSha,
    });

    expect(inventory.state).toBe("registrations_needed");
    expect(inventory.availabilityScopes).toEqual([
      {
        scopeDigest: profiles.length
          ? inventory.profiles[0]?.availabilityScopeDigest
          : undefined,
        status: "absent",
      },
    ]);
    expect(inventory.profiles).toHaveLength(4);
    expect(
      inventory.profiles.every(
        (profile) =>
          profile.availability.status === "absent" &&
          profile.semantic.status === "absent",
      ),
    ).toBe(true);

    const failedRead = qualificationDatabase({
      availabilityRows: [],
      semanticRows: profiles.map(() => []),
      sourceTimeRows: enforcedSourceTimeRows(),
    });
    failedRead.transaction.select.mockImplementation(() => {
      throw new Error("read failed");
    });
    await expect(
      readProductionRuntimeQualificationInventoryUsing({
        database: failedRead.database,
        setup,
        sourceSha,
      }),
    ).rejects.toThrow("read failed");
  });

  it("blocks future or blocked gates and source-time mismatch", async () => {
    const setup = enabledQualificationSetup();
    const profiles = activePreflightProfiles(setup);
    const rows = qualificationRows(setup, profiles);

    const blockedGate = qualificationDatabase({
      availabilityRows: [{ ...rows.availabilityRows[0], state: "blocked" }],
      semanticRows: rows.semanticRows.map((row) => [row]),
      sourceTimeRows: enforcedSourceTimeRows(),
    });
    await expect(
      readProductionRuntimeQualificationInventoryUsing({
        database: blockedGate.database,
        setup,
        sourceSha,
      }),
    ).resolves.toMatchObject({ state: "blocked" });

    const futureGate = qualificationDatabase({
      availabilityRows: [
        {
          ...rows.availabilityRows[0],
          notBefore: new Date("2026-11-15T00:00:00.000Z"),
        },
      ],
      semanticRows: rows.semanticRows.map((row) => [row]),
      sourceTimeRows: enforcedSourceTimeRows(),
    });
    const futureInventory =
      await readProductionRuntimeQualificationInventoryUsing({
        database: futureGate.database,
        setup,
        sourceSha,
      });
    expect(futureInventory.state).toBe("blocked");
    expect(futureInventory.profiles[0]?.availability.status).toBe(
      "not-yet-available",
    );

    const mismatchSourceTime = qualificationDatabase({
      availabilityRows: rows.availabilityRows,
      semanticRows: rows.semanticRows.map((row) => [row]),
      sourceTimeRows: [
        {
          compatibilityRevision: 2,
          selectorRevision: "ctx004a.v1",
          executionState: "enforced",
        },
      ],
    });
    const mismatchInventory =
      await readProductionRuntimeQualificationInventoryUsing({
        database: mismatchSourceTime.database,
        setup,
        sourceSha,
      });
    expect(mismatchInventory.state).toBe("blocked");
    expect(mismatchInventory.shared.sourceTime?.status).toBe("mismatch");

    const disabledSourceTime = qualificationDatabase({
      availabilityRows: rows.availabilityRows,
      semanticRows: rows.semanticRows.map((row) => [row]),
      sourceTimeRows: [
        {
          compatibilityRevision: 1,
          selectorRevision: "ctx004a.v1",
          executionState: "disabled",
        },
      ],
    });
    const unavailableInventory =
      await readProductionRuntimeQualificationInventoryUsing({
        database: disabledSourceTime.database,
        setup,
        sourceSha,
      });
    expect(unavailableInventory.state).toBe("blocked");
    expect(unavailableInventory.shared.sourceTime?.status).toBe("unavailable");
  });

  it("keeps fingerprints stable across observations and binds source and target", async () => {
    const setup = enabledQualificationSetup();
    const profiles = activePreflightProfiles(setup);
    const rows = qualificationRows(setup, profiles);
    const inventoryFor = (options: {
      snapshotMilliseconds?: string;
      candidateSetup?: ReturnType<
        typeof createProductionRuntimeQualificationSetup
      >;
      candidateSourceSha?: string;
    }) => {
      const mock = qualificationDatabase({
        ...(options.snapshotMilliseconds === undefined
          ? {}
          : { snapshotMilliseconds: options.snapshotMilliseconds }),
        availabilityRows: rows.availabilityRows,
        semanticRows: rows.semanticRows.map((row) => [row]),
        sourceTimeRows: enforcedSourceTimeRows(),
      });
      return readProductionRuntimeQualificationInventoryUsing({
        database: mock.database,
        setup: options.candidateSetup ?? setup,
        sourceSha: options.candidateSourceSha ?? sourceSha,
      });
    };

    const first = await inventoryFor({ snapshotMilliseconds: "1794019200000" });
    const later = await inventoryFor({ snapshotMilliseconds: "1794105600000" });
    expect(first.observedAt).not.toBe(later.observedAt);
    expect(first.fingerprint).toBe(later.fingerprint);

    const otherSource = await inventoryFor({
      candidateSourceSha: "b".repeat(40),
    });
    expect(otherSource.fingerprint).not.toBe(first.fingerprint);

    const otherTargetSetup = enabledQualificationSetup({
      DATABASE_URL:
        "postgresql://emorapy_production_runtime:synthetic@other.railway.internal:5432/emorapy_production",
    });
    const otherTarget = await inventoryFor({
      candidateSetup: otherTargetSetup,
    });
    expect(otherTarget.targetDigest).not.toBe(first.targetDigest);
    expect(otherTarget.fingerprint).not.toBe(first.fingerprint);
  });

  it("returns no-native-lanes without reading provider qualification tables", async () => {
    const setup = createProductionRuntimeQualificationSetup(source);
    expect(setup.personal.mode).toBe("legacy");
    expect(setup.shared.mode).toBe("legacy");
    const mock = qualificationDatabase();

    const inventory = await readProductionRuntimeQualificationInventoryUsing({
      database: mock.database,
      setup,
      sourceSha,
    });

    expect(inventory.state).toBe("no_native_lanes");
    expect(inventory.profiles).toEqual([]);
    expect(inventory.availabilityScopes).toEqual([]);
    expect(inventory.shared).toEqual({ mode: "legacy" });
    expect(mock.selectedTables).toEqual([]);
    expect(mock.transaction.execute).toHaveBeenCalledTimes(1);
  });

  it("keeps legacy and drain preflight gate-free and blocks missing native qualification", async () => {
    const legacySetup = createProductionRuntimeQualificationSetup(source);
    const legacyMock = qualificationDatabase();
    await expect(
      assertProductionRuntimeQualificationReadyUsing({
        database: legacyMock.database,
        setup: legacySetup,
      }),
    ).resolves.toBeUndefined();
    expect(legacyMock.database.transaction).not.toHaveBeenCalled();
    expect(legacyMock.selectedTables).toEqual([]);

    const drainSetup = createProductionRuntimeQualificationSetup({
      ...source,
      SHARED_CONVERSATION_RUNTIME_MODE: "drain",
    });
    const drainMock = qualificationDatabase();
    await expect(
      assertProductionRuntimeQualificationReadyUsing({
        database: drainMock.database,
        setup: drainSetup,
      }),
    ).resolves.toBeUndefined();
    expect(drainMock.database.transaction).not.toHaveBeenCalled();
    expect(drainMock.selectedTables).toEqual([]);

    for (const setup of [
      createProductionRuntimeQualificationSetup(personalNativeEnvironment()),
      createProductionRuntimeQualificationSetup(sharedNativeEnvironment()),
    ]) {
      const profiles = activePreflightProfiles(setup);
      const missing = qualificationDatabase({
        availabilityRows: [],
        semanticRows: profiles.map(() => []),
        sourceTimeRows:
          setup.shared.mode === "ecr_v1" ? enforcedSourceTimeRows() : [],
      });
      await expect(
        assertProductionRuntimeQualificationReadyUsing({
          database: missing.database,
          setup,
        }),
      ).rejects.toThrow("production_runtime_qualification_not_ready");
      expect(missing.selectedTables).toContain(
        schema.providerAvailabilityGates,
      );
      expect(missing.selectedTables).toContain(schema.providerSemanticBreakers);
    }
  });

  it("accepts a qualified Shared paused snapshot and rejects source-time mismatch", async () => {
    const setup = enabledQualificationSetup({
      SHARED_CONVERSATION_RUNTIME_ADMISSION_MODE: "paused",
    });
    const profiles = activePreflightProfiles(setup);
    const rows = qualificationRows(setup, profiles);
    const qualified = qualificationDatabase({
      availabilityRows: rows.availabilityRows,
      semanticRows: rows.semanticRows.map((row) => [row]),
      sourceTimeRows: enforcedSourceTimeRows(),
    });
    const snapshot = await readProductionRuntimeQualificationSnapshotUsing({
      database: qualified.database,
      setup,
    });
    expect(snapshot).toMatchObject({
      state: "qualified",
      shared: { mode: "ecr_v1", admissionMode: "paused" },
    });
    expect(snapshot).not.toHaveProperty("sourceSha");
    expect(snapshot).not.toHaveProperty("fingerprint");

    const pausedReadiness = qualificationDatabase({
      availabilityRows: rows.availabilityRows,
      semanticRows: rows.semanticRows.map((row) => [row]),
      sourceTimeRows: enforcedSourceTimeRows(),
    });
    await expect(
      assertProductionRuntimeQualificationReadyUsing({
        database: pausedReadiness.database,
        setup,
      }),
    ).resolves.toBeUndefined();

    const mismatch = qualificationDatabase({
      availabilityRows: rows.availabilityRows,
      semanticRows: rows.semanticRows.map((row) => [row]),
      sourceTimeRows: [
        {
          compatibilityRevision: 2,
          selectorRevision: "ctx004a.v1",
          executionState: "enforced",
        },
      ],
    });
    await expect(
      assertProductionRuntimeQualificationReadyUsing({
        database: mismatch.database,
        setup,
      }),
    ).rejects.toThrow("production_runtime_qualification_not_ready");
  });

  it("rejects a malformed source reference before opening a snapshot", async () => {
    expect(() =>
      parseProductionRuntimeQualificationSourceSha("a".repeat(39)),
    ).toThrow("qualification_source_reference_invalid");
    const setup = enabledQualificationSetup();
    const mock = qualificationDatabase();
    await expect(
      readProductionRuntimeQualificationInventoryUsing({
        database: mock.database,
        setup,
        sourceSha: "f".repeat(40).toUpperCase(),
      }),
    ).rejects.toThrow("qualification_source_reference_invalid");
    expect(mock.database.transaction).not.toHaveBeenCalled();
  });

  it("registers missing items in order and replays a qualified snapshot without writes", async () => {
    const state = createMutableQualificationInventory();
    const initial = await state.readInventory();
    const plan = deriveProductionRuntimeQualificationRegistrationPlan(
      state.setup,
    );
    const events: string[] = [];
    const registerAvailabilityGate: QualificationApplyInput["registerAvailabilityGate"] =
      vi.fn(async (input) => {
        events.push("availability");
        state.addAvailability(input);
        return {
          ...input,
          fixtureNamespace: state.setup.fixtureNamespace,
        };
      });
    const registerProfileGate: QualificationApplyInput["registerProfileGate"] =
      vi.fn(async (rawInput: unknown) => {
        const profile = profileFromQualificationRegistration(rawInput);
        events.push(profile.digest);
        const row = state.addSemantic(profile.digest);
        const status =
          events.length === 2 ? ("existing" as const) : ("registered" as const);
        return {
          status,
          breakerId: row.breakerId,
          profileDigest: profile.digest,
          state: "closed" as const,
          revision: 1,
        };
      });

    const result = await applyProductionRuntimeQualificationUsing({
      setup: state.setup,
      sourceSha,
      targetDigest: initial.targetDigest,
      inventoryFingerprint: initial.fingerprint,
      readInventory: state.readInventory,
      registerAvailabilityGate,
      registerProfileGate,
      createId: () => "50000000-0000-4000-8000-000000000001",
    });

    expect(result).toMatchObject({
      schemaVersion: "ecr_r6_qualification_apply/1",
      status: "ready",
      items: [
        { kind: "availability", outcome: "registered", readback: "verified" },
        ...plan.profiles.map((_, index) => ({
          kind: "semantic",
          outcome: index === 0 ? "existing" : "registered",
          readback: "verified",
        })),
      ],
    });
    expect(events).toEqual([
      "availability",
      ...plan.profiles.map((profile) => profile.profileDigest),
    ]);
    expect(registerAvailabilityGate).toHaveBeenCalledTimes(1);
    expect(registerProfileGate).toHaveBeenCalledTimes(4);
    expect(registerAvailabilityGate).toHaveBeenCalledWith(
      expect.objectContaining({
        gateId: "50000000-0000-4000-8000-000000000001",
        state: "available",
        revision: 1,
        notBefore: null,
        reasonCode: "r6_approved_registration",
        decisionDigest: expect.stringMatching(/^[a-f0-9]{64}$/),
      }),
    );

    const qualified = await state.readInventory();
    const noOp = await applyProductionRuntimeQualificationUsing({
      setup: state.setup,
      sourceSha,
      targetDigest: qualified.targetDigest,
      inventoryFingerprint: qualified.fingerprint,
      readInventory: state.readInventory,
      registerAvailabilityGate,
      registerProfileGate,
    });
    expect(noOp).toMatchObject({ status: "ready", items: [] });
    expect(registerAvailabilityGate).toHaveBeenCalledTimes(1);
    expect(registerProfileGate).toHaveBeenCalledTimes(4);
  });

  it("stops on semantic conflict even when a fresh read shows a closed row", async () => {
    const state = createMutableQualificationInventory();
    const initial = await state.readInventory();
    const registerAvailabilityGate: QualificationApplyInput["registerAvailabilityGate"] =
      vi.fn(async (input) => {
        state.addAvailability(input);
        return {
          ...input,
          fixtureNamespace: state.setup.fixtureNamespace,
        };
      });
    const registerProfileGate: QualificationApplyInput["registerProfileGate"] =
      vi.fn(async (rawInput: unknown) => {
        const profile = profileFromQualificationRegistration(rawInput);
        state.addSemantic(profile.digest);
        return { status: "conflict" as const };
      });

    const result = await applyProductionRuntimeQualificationUsing({
      setup: state.setup,
      sourceSha,
      targetDigest: initial.targetDigest,
      inventoryFingerprint: initial.fingerprint,
      readInventory: state.readInventory,
      registerAvailabilityGate,
      registerProfileGate,
      createId: () => "50000000-0000-4000-8000-000000000002",
    });

    expect(result).toMatchObject({
      status: "stopped",
      stopReason: "registration_conflict",
      items: [
        { kind: "availability", readback: "verified" },
        {
          kind: "semantic",
          outcome: "conflict",
          readback: "not_accepted",
        },
      ],
    });
    expect(registerAvailabilityGate).toHaveBeenCalledTimes(1);
    expect(registerProfileGate).toHaveBeenCalledTimes(1);
    const afterConflict = await state.readInventory();
    expect(afterConflict.profiles[0]?.semantic.status).toBe("closed");
  });

  it("keeps partial progress on an unavailable semantic write and requires a fresh fingerprint to continue", async () => {
    const state = createMutableQualificationInventory();
    const initial = await state.readInventory();
    const plan = deriveProductionRuntimeQualificationRegistrationPlan(
      state.setup,
    );
    const registerAvailabilityGate: QualificationApplyInput["registerAvailabilityGate"] =
      vi.fn(async (input) => {
        state.addAvailability(input);
        return {
          ...input,
          fixtureNamespace: state.setup.fixtureNamespace,
        };
      });
    let semanticAttempt = 0;
    const firstRegisterProfileGate: QualificationApplyInput["registerProfileGate"] =
      vi.fn(async (rawInput: unknown) => {
        semanticAttempt += 1;
        if (semanticAttempt === 3) return { status: "unavailable" as const };
        const profile = profileFromQualificationRegistration(rawInput);
        const row = state.addSemantic(profile.digest);
        return {
          status: "registered" as const,
          breakerId: row.breakerId,
          profileDigest: profile.digest,
          state: "closed" as const,
          revision: 1,
        };
      });

    const stopped = await applyProductionRuntimeQualificationUsing({
      setup: state.setup,
      sourceSha,
      targetDigest: initial.targetDigest,
      inventoryFingerprint: initial.fingerprint,
      readInventory: state.readInventory,
      registerAvailabilityGate,
      registerProfileGate: firstRegisterProfileGate,
      createId: () => "50000000-0000-4000-8000-000000000003",
    });

    expect(stopped).toMatchObject({
      status: "stopped",
      stopReason: "registration_unknown",
      items: [
        { kind: "availability", outcome: "registered", readback: "verified" },
        { kind: "semantic", outcome: "registered", readback: "verified" },
        { kind: "semantic", outcome: "registered", readback: "verified" },
        { kind: "semantic", outcome: "unknown", readback: "not_accepted" },
      ],
    });
    expect(firstRegisterProfileGate).toHaveBeenCalledTimes(3);

    const afterUnknown = await state.readInventory();
    expect(afterUnknown.state).toBe("registrations_needed");
    expect(
      afterUnknown.profiles.map((profile) => profile.semantic.status),
    ).toEqual(["closed", "closed", "absent", "absent"]);

    const refusedReplay = await applyProductionRuntimeQualificationUsing({
      setup: state.setup,
      sourceSha,
      targetDigest: initial.targetDigest,
      inventoryFingerprint: initial.fingerprint,
      readInventory: state.readInventory,
      registerAvailabilityGate,
      registerProfileGate: firstRegisterProfileGate,
    });
    expect(refusedReplay).toMatchObject({
      status: "stopped",
      stopReason: "inventory_fingerprint_mismatch",
      items: [],
    });
    expect(registerAvailabilityGate).toHaveBeenCalledTimes(1);
    expect(firstRegisterProfileGate).toHaveBeenCalledTimes(3);

    const continuationInventory = await state.readInventory();
    const continuationRegisterProfileGate: QualificationApplyInput["registerProfileGate"] =
      vi.fn(async (rawInput: unknown) => {
        const profile = profileFromQualificationRegistration(rawInput);
        const row = state.addSemantic(profile.digest);
        return {
          status: "registered" as const,
          breakerId: row.breakerId,
          profileDigest: profile.digest,
          state: "closed" as const,
          revision: 1,
        };
      });
    const continued = await applyProductionRuntimeQualificationUsing({
      setup: state.setup,
      sourceSha,
      targetDigest: continuationInventory.targetDigest,
      inventoryFingerprint: continuationInventory.fingerprint,
      readInventory: state.readInventory,
      registerAvailabilityGate,
      registerProfileGate: continuationRegisterProfileGate,
    });
    expect(continued).toMatchObject({ status: "ready" });
    expect(continued.items).toHaveLength(2);
    expect(continued.items.map((item) => item.itemDigest)).toEqual(
      plan.profiles.slice(2).map((profile) => profile.profileDigest),
    );
    expect(registerAvailabilityGate).toHaveBeenCalledTimes(1);
    expect(continuationRegisterProfileGate).toHaveBeenCalledTimes(2);
  });

  it("accepts an availability conflict only after the exact scope becomes available", async () => {
    const state = createMutableQualificationInventory();
    const initial = await state.readInventory();
    const registerAvailabilityGate: QualificationApplyInput["registerAvailabilityGate"] =
      vi.fn(async (input) => {
        state.addAvailability(input);
        throw new ProviderOperationInvariantError(
          "availability_gate_registration_conflict",
        );
      });
    const registerProfileGate: QualificationApplyInput["registerProfileGate"] =
      vi.fn(async (rawInput: unknown) => {
        const profile = profileFromQualificationRegistration(rawInput);
        const row = state.addSemantic(profile.digest);
        return {
          status: "registered" as const,
          breakerId: row.breakerId,
          profileDigest: profile.digest,
          state: "closed" as const,
          revision: 1,
        };
      });

    const result = await applyProductionRuntimeQualificationUsing({
      setup: state.setup,
      sourceSha,
      targetDigest: initial.targetDigest,
      inventoryFingerprint: initial.fingerprint,
      readInventory: state.readInventory,
      registerAvailabilityGate,
      registerProfileGate,
      createId: () => "50000000-0000-4000-8000-000000000004",
    });

    expect(result.status).toBe("ready");
    expect(result.items[0]).toMatchObject({
      kind: "availability",
      outcome: "existing",
      readback: "verified",
      gateId: "50000000-0000-4000-8000-000000000004",
      revision: 1,
    });
    expect(result.items).toHaveLength(5);
    expect(registerAvailabilityGate).toHaveBeenCalledTimes(1);
    expect(registerProfileGate).toHaveBeenCalledTimes(4);
  });
});
