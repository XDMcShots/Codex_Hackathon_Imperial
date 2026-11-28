import { createHash, randomBytes, randomUUID } from "node:crypto";

import { attestTestDatabaseTarget } from "../../../scripts/database/postgresql-major-attestation";
import { parseTestDatabaseEnvironment } from "@/server/config/database-environment";
import {
  createDatabaseConnection,
  type DatabaseConnection,
} from "@/server/data/database";
import { seedFictionalPrincipals } from "@/server/data/fixtures/fictional-principals";
import { createActive107MemoryFixture } from "../../integration/support/active107-private-memory-fixture";
import { createPersonalContextService } from "@/server/domain/personal-context/personal-context-service";
import { createPrivateConversationRuntime } from "@/server/domain/private/private-conversation-runtime";
import { createConversationRuntimeAttemptService } from "@/server/runtime/conversation-runtime-attempt-service";
import { createProviderOperationService } from "@/server/runtime/provider-operation-service";

const privateModel = "gpt-5.6-luna" as const;

function secret(): string {
  return randomBytes(32).toString("base64url");
}

function digest(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function scopedNamespace(base: string, suffix: string): string {
  const prefix = base.slice(0, 22).replace(/-+$/u, "") || "ecr-personal";
  return `${prefix}-personal-${suffix}`;
}

function personalDeploymentPolicy(suffix: string, liveOpenAI: boolean) {
  const capacity = {
    window: 4_096,
    maxInputTokens: liveOpenAI ? 3_500 : 2_048,
    compactionTriggerTokens: liveOpenAI ? 3_072 : 1_700,
    safetyMargin: 128,
  };
  return {
    schemaVersion: "ecr_personal_deployment/3" as const,
    revision: `personal-${liveOpenAI ? "local-openai" : "browser"}-deployment-${suffix}`,
    expectedPrivateModel: privateModel,
    allowedReturnedModels: [privateModel],
    reply: {
      maxOutputTokens: liveOpenAI ? 256 : 128,
      capacity,
    },
    summary: {
      maxOutputTokens: 256,
      capacity,
    },
    retention: { reserveTokens: 128, keepRecentTokens: 64 },
    maxCompactionPasses: 1,
    maxProviderAttempts: 3,
    leaseDurationMs: 60_000,
    sourceContentReadBatchSize: 10,
    maxMemorySourceRows: 20,
    tools: {
      limits: {
        scanPageSources: 10,
        maxSearchResults: 4,
        excerptCodePoints: 500,
        readPageCodePoints: 1_000,
        maxQueryCodePoints: 128,
        maxCursorBytes: 2_048,
      },
      maxToolCalls: 2,
    },
    costExposure: {
      revision: `personal-browser-cost-${suffix}`,
      inputNanoUsdCeilingPerToken: 1,
      outputNanoUsdCeilingPerToken: 2,
    },
  } as const;
}

export type PrivateRuntimeApplicationFixture = Readonly<{
  appEnvironment: Readonly<Record<string, string>>;
  connection: DatabaseConnection;
  databaseMajor: 18;
  descriptor: NonNullable<
    ReturnType<typeof createPrivateConversationRuntime>["ecrDescriptor"]
  >;
  fixtureNamespace: string;
  memory: Awaited<ReturnType<typeof createActive107MemoryFixture>>["memory"];
  owner: Awaited<ReturnType<typeof seedFictionalPrincipals>>[number];
  preference: Awaited<
    ReturnType<ReturnType<typeof createPersonalContextService>["create"]>
  >["item"];
  nonOwner: Awaited<ReturnType<typeof seedFictionalPrincipals>>[number];
  suffix: string;
  close: () => Promise<void>;
}>;

export async function createPrivateRuntimeApplicationFixture(input: {
  appOrigin: string;
  localOpenAI?: Readonly<{
    apiKey: string;
    organization: string;
    project: string;
  }>;
}): Promise<PrivateRuntimeApplicationFixture> {
  const databaseEnvironment = parseTestDatabaseEnvironment(process.env);
  const { databaseMajor } = await attestTestDatabaseTarget(
    databaseEnvironment.DATABASE_URL,
  );
  const suffix = randomUUID().replaceAll("-", "").slice(0, 16);
  const fixtureNamespace = scopedNamespace(
    databaseEnvironment.DEMO_FIXTURE_NAMESPACE,
    suffix,
  );
  const keyPrefix = `personal-browser-${suffix}`;
  const { localOpenAI } = input;
  if (localOpenAI && !/^http:\/\/localhost:\d{1,5}$/u.test(input.appOrigin)) {
    throw new Error("The local OpenAI fixture requires a loopback app.");
  }
  const policy = personalDeploymentPolicy(suffix, Boolean(localOpenAI));
  const gateSource = localOpenAI
    ? "local_fictional_openai"
    : "synthetic_personal_browser";
  const gateDigestScope = localOpenAI ? gateSource : "personal-browser";
  const appEnvironment = Object.freeze({
    APP_ENV: "test",
    APP_BASE_URL: input.appOrigin,
    AUTH_PROVIDER: "demo",
    DATABASE_URL: databaseEnvironment.DATABASE_URL,
    DEMO_FIXTURE_NAMESPACE: fixtureNamespace,
    SESSION_SIGNING_SECRET: secret(),
    LOG_LEVEL: "error",
    MODEL_PROVIDER: "openai",
    OPENAI_API_KEY:
      localOpenAI?.apiKey ?? `synthetic-personal-browser-${suffix}`,
    OPENAI_CREDENTIAL_PROFILE_KEY: "openai_primary_v1",
    OPENAI_ATTESTED_ORGANIZATION:
      localOpenAI?.organization ?? "synthetic-personal-org",
    OPENAI_ATTESTED_PROJECT:
      localOpenAI?.project ?? "synthetic-personal-project",
    OPENAI_SAFETY_IDENTIFIER_SECRET: secret(),
    OPENAI_MODEL_PRIVATE: privateModel,
    OPENAI_MODEL_SHARED: "gpt-5.6-sol",
    OPENAI_REASONING_EFFORT: "low",
    OPENAI_STORE: "false",
    MODEL_TIMEOUT_MS: localOpenAI ? "20000" : "5000",
    PRIVATE_CONVERSATION_RUNTIME_MODE: "ecr_v1",
    PRIVATE_CONVERSATION_RUNTIME_POLICY_JSON: JSON.stringify(policy),
    CTX_PRIVATE_LIFECYCLE_V1_ENABLED: "true",
    RUNTIME_BUDGET_PROFILE: "standalone_alpha_v1",
    RUNTIME_BUDGET_ENVIRONMENT: `personal-browser-${suffix}`,
    RUNTIME_BUDGET_HASH_SECRET: secret(),
  });

  const connection = createDatabaseConnection(databaseEnvironment);
  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    await connection.close();
  };

  try {
    const principals = await seedFictionalPrincipals(
      connection.database,
      fixtureNamespace,
    );
    const owner = principals.find(({ fixtureKey }) => fixtureKey === "maya");
    const nonOwner = principals.find(
      ({ fixtureKey }) => fixtureKey === "daniel",
    );
    if (!owner || !nonOwner) {
      throw new Error("Expected the two fictional Personal principals.");
    }

    const runtime = createPrivateConversationRuntime({
      environment: appEnvironment,
      database: connection.database,
      fetch: async () => {
        throw new Error("Provider fetch is unavailable during fixture setup.");
      },
    });
    const descriptor = runtime.ecrDescriptor;
    if (!descriptor) {
      throw new Error("Expected the Personal ECR runtime descriptor.");
    }

    const providerOperationService = createProviderOperationService({
      database: connection.database,
      fixtureNamespace,
    });
    const attemptService = createConversationRuntimeAttemptService({
      database: connection.database,
      fixtureNamespace,
    });
    const replyProfile = descriptor.providerProfiles.reply;
    const availability =
      await providerOperationService.registerAvailabilityGate({
        gateId: randomUUID(),
        credentialProfileKey: replyProfile.profile.credentialProfileKey,
        projectKeyDigest: replyProfile.profile.projectKeyDigest,
        endpointClass: "responses",
        state: "available",
        revision: 1,
        notBefore: null,
        reasonCode: `${gateSource}_availability`,
        decisionDigest: digest(
          `${gateDigestScope}-availability:${fixtureNamespace}`,
        ),
      });
    if (!availability.gateId) {
      throw new Error("Expected the isolated Personal availability gate.");
    }

    for (const role of ["reply", "summary"] as const) {
      const profile = descriptor.providerProfiles[role];
      const registration = await attemptService.registerProfileGate({
        profile,
        decision: {
          reasonCode: `${gateSource}_profile_approval`,
          decisionDigest: digest(
            `${gateDigestScope}-profile:${fixtureNamespace}:${profile.digest}`,
          ),
        },
      });
      if (registration.status !== "registered") {
        throw new Error("Expected the isolated Personal profile gate.");
      }
    }

    const memoryFixture = await createActive107MemoryFixture(
      connection,
      connection,
      fixtureNamespace,
    );
    if (
      memoryFixture.harness.maya.id !== owner.id ||
      memoryFixture.memory.status !== "active"
    ) {
      throw new Error("Expected approved owner-private Memory for Maya.");
    }

    const personalContext = createPersonalContextService({
      database: connection.database,
      fixtureNamespace,
    });
    const preference = await personalContext.create(owner.id, {
      kind: "response_length",
      value: "concise",
      idempotencyKey: `${keyPrefix}-preference`,
    });

    return {
      appEnvironment,
      connection,
      databaseMajor,
      descriptor,
      fixtureNamespace,
      memory: memoryFixture.memory,
      owner,
      preference: preference.item,
      nonOwner,
      suffix,
      close,
    };
  } catch (error) {
    await close();
    throw error;
  }
}
