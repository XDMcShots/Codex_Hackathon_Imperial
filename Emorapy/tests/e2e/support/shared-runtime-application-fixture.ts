import { createHash, randomBytes, randomUUID } from "node:crypto";

import { attestTestDatabaseTarget } from "../../../scripts/database/postgresql-major-attestation";
import { parseTestDatabaseEnvironment } from "@/server/config/database-environment";
import { parseSharedConversationRuntimeEnvironment } from "@/server/config/shared-conversation-runtime-environment";
import {
  createDatabaseConnection,
  type DatabaseConnection,
} from "@/server/data/database";
import { createActiveRoomHarness } from "../../integration/support/active-room-harness";
import { createRegistryMemoryFixture } from "../../integration/support/context-registry-fixture";
import { createSharedMemoryService } from "@/server/domain/memory/shared-memory-service";
import { readCurrentCaseApprovedSharedMemoryPerspectiveForRoomUsing } from "@/server/domain/memory/shared-memory-compiler";
import { createConversationRuntimeAttemptService } from "@/server/runtime/conversation-runtime-attempt-service";
import { createProviderOperationService } from "@/server/runtime/provider-operation-service";
import { createSharedConversationRuntime } from "@/server/domain/room/shared-conversation-runtime";

const sharedModel = "gpt-5.6-sol" as const;
export type SharedRuntimeApplicationScenario = "c3a" | "c3b" | "c3c";
export type SharedRuntimeSpeakerProjection = "room_participant_v1";
export type SharedRuntimeCaseMemoryFixture = Readonly<{
  itemId: string;
  itemVersion: number;
  approvalReceiptId: string;
  contentHash: string;
  exactText: string;
  authorUserId: string;
  relationshipId: string;
}>;
type SharedRoomFixture =
  | Awaited<ReturnType<typeof createActiveRoomHarness>>
  | Awaited<ReturnType<typeof createRegistryMemoryFixture>>;

function digest(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function secret(): string {
  return randomBytes(32).toString("base64url");
}

function scopedNamespace(base: string, suffix: string): string {
  const prefix = base.slice(0, 32).replace(/-+$/u, "") || "ecr-browser";
  return `${prefix}-shared-${suffix}`;
}

export function sharedDeploymentPolicy(
  suffix: string,
  speakerProjection?: SharedRuntimeSpeakerProjection,
) {
  return {
    schemaVersion: "ecr_shared_deployment/1",
    revision: `shared-browser-deployment-${suffix}`,
    expectedSharedModel: sharedModel,
    allowedReturnedModels: [sharedModel],
    ...(speakerProjection === undefined
      ? {}
      : { sharedSpeakerProjection: speakerProjection }),
    reply: {
      maxOutputTokens: 128,
      capacity: {
        window: 32_768,
        maxInputTokens: 24_000,
        compactionTriggerTokens: 7_000,
        safetyMargin: 512,
      },
    },
    summary: {
      maxOutputTokens: 128,
      capacity: {
        window: 32_768,
        maxInputTokens: 24_000,
        compactionTriggerTokens: 20_000,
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
        maxSearchResults: 4,
        excerptCodePoints: 500,
        readPageCodePoints: 1_000,
        maxQueryCodePoints: 128,
        maxCursorBytes: 2_048,
      },
      maxToolCalls: 1,
    },
    costExposure: {
      revision: `shared-browser-cost-${suffix}`,
      inputNanoUsdCeilingPerToken: 1,
      outputNanoUsdCeilingPerToken: 2,
    },
  } as const;
}

export type SharedRuntimeApplicationFixture = Readonly<{
  appEnvironment: Readonly<Record<string, string>>;
  caseId: string;
  connection: DatabaseConnection;
  databaseMajor: 18;
  fixtureNamespace: string;
  keyPrefix: string;
  roomId: string;
  runtime: ReturnType<typeof createSharedConversationRuntime>;
  caseMemory: SharedRuntimeCaseMemoryFixture | null;
  suffix: string;
  close: () => Promise<void>;
  fixture: SharedRoomFixture;
}>;

export async function createSharedRuntimeApplicationFixture(input: {
  appOrigin: string;
  scenario?: SharedRuntimeApplicationScenario;
  speakerProjection?: SharedRuntimeSpeakerProjection;
  caseMemoryFixture?: boolean;
  namespaceRooms?: boolean;
}): Promise<SharedRuntimeApplicationFixture> {
  const scenario = input.scenario ?? "c3a";
  if (input.namespaceRooms && scenario !== "c3a") {
    throw new Error("Namespace Room selection is available only for C3a.");
  }
  if (input.speakerProjection !== undefined && scenario !== "c3a") {
    throw new Error("Speaker projection is available only for C3a.");
  }
  const databaseEnvironment = parseTestDatabaseEnvironment(process.env);
  const attestation = await attestTestDatabaseTarget(
    databaseEnvironment.DATABASE_URL,
  );
  const suffix = randomUUID().replaceAll("-", "").slice(0, 16);
  const fixtureNamespace = scopedNamespace(
    databaseEnvironment.DEMO_FIXTURE_NAMESPACE,
    suffix,
  );
  const keyPrefix = `shared-browser-${suffix}`;
  const sessionSigningSecret = secret();
  const openAISafetyIdentifierSecret = secret();
  const runtimeBudgetHashSecret = secret();
  const policy = sharedDeploymentPolicy(suffix, input.speakerProjection);
  const runtimeEnvironment = Object.freeze({
    APP_ENV: "test",
    APP_BASE_URL: input.appOrigin,
    AUTH_PROVIDER: "demo",
    DATABASE_URL: databaseEnvironment.DATABASE_URL,
    DEMO_FIXTURE_NAMESPACE: fixtureNamespace,
    SESSION_SIGNING_SECRET: sessionSigningSecret,
    LOG_LEVEL: "error",
    MODEL_PROVIDER: "openai",
    OPENAI_API_KEY: `synthetic-shared-browser-${suffix}`,
    OPENAI_CREDENTIAL_PROFILE_KEY: "openai_primary_v1",
    OPENAI_ATTESTED_ORGANIZATION: "",
    OPENAI_ATTESTED_PROJECT: "",
    OPENAI_SAFETY_IDENTIFIER_SECRET: openAISafetyIdentifierSecret,
    OPENAI_MODEL_PRIVATE: sharedModel,
    OPENAI_MODEL_SHARED: sharedModel,
    OPENAI_REASONING_EFFORT: "low",
    OPENAI_STORE: "false",
    MODEL_TIMEOUT_MS:
      scenario === "c3b" ? "45000" : scenario === "c3c" ? "90000" : "5000",
    EMORAPY_SHARED_BROWSER_SCENARIO: scenario,
    CTX_SHARED_AI_SOURCE_TIME_MODE: "enforced",
    CTX_PRIVATE_LIFECYCLE_V1_ENABLED: "true",
    REPAIR_PLAN_CO_DESIGN_V1: "disabled",
    RUNTIME_BUDGET_PROFILE: "standalone_alpha_v1",
    RUNTIME_BUDGET_ENVIRONMENT: `shared-browser-${suffix}`,
    RUNTIME_BUDGET_HASH_SECRET: runtimeBudgetHashSecret,
  });

  const connection = createDatabaseConnection(databaseEnvironment);
  let fixture: SharedRoomFixture | undefined;
  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    await connection.close();
  };

  try {
    const fixtureNow = new Date();
    const registryFixture = input.caseMemoryFixture
      ? await createRegistryMemoryFixture({
          connection,
          fixtureNamespace,
          now: fixtureNow,
          keyPrefix,
        })
      : null;
    fixture =
      registryFixture ??
      (await createActiveRoomHarness({
        connection,
        fixtureNamespace,
        now: fixtureNow,
        keyPrefix,
      }));
    const activeFixture = fixture;
    let caseMemory: SharedRuntimeCaseMemoryFixture | null = null;
    if (registryFixture !== null) {
      const memory = createSharedMemoryService({
        database: connection.database,
        fixtureNamespace,
        now: () => fixtureNow,
        decisionTokenEnvironment: "test",
        decisionTokenSecret: `synthetic-shared-cutover-memory-${suffix}-secret`,
      });
      const created = await memory.createProposal(
        activeFixture.maya.id,
        activeFixture.caseId,
        {
          expectedPrivateProposalVersion:
            registryFixture.mayaLearning.approvedProposal.version,
          target: "case_limited_perspective",
          idempotencyKey: `shared-cutover-${suffix}-memory-create`,
        },
      );
      const proposal = created.memory.private.proposal;
      if (!proposal) throw new Error("Expected a Shared Memory proposal.");
      const exactText =
        "When plans change, I need a brief explanation before we choose the next step.";
      const edited = await memory.editProposal(
        activeFixture.maya.id,
        activeFixture.caseId,
        proposal.id,
        {
          expectedProposalVersion: proposal.version,
          exactText,
          idempotencyKey: `shared-cutover-${suffix}-memory-edit`,
        },
      );
      const editedProposal = edited.memory.private.proposal;
      if (!editedProposal) {
        throw new Error("Expected the edited Shared Memory proposal.");
      }
      const approved = await memory.decideProposal(
        activeFixture.maya.id,
        activeFixture.caseId,
        proposal.id,
        {
          expectedProposalVersion: editedProposal.version,
          decision: "source_approve",
          idempotencyKey: `shared-cutover-${suffix}-memory-approve`,
        },
      );
      const items = await connection.pool.query<{
        id: string;
        current_version: string;
        relationship_id: string;
      }>(
        "select id::text, current_version::text, relationship_id::text from shared_memory_items " +
          "where fixture_namespace = $1 and proposal_id = $2::uuid",
        [fixtureNamespace, proposal.id],
      );
      if (items.rows.length !== 1) {
        throw new Error("Expected one persisted Shared Memory item.");
      }
      const item = items.rows[0]!;
      const memoryRoom = await activeFixture.room.getRoom(
        activeFixture.maya.id,
        activeFixture.caseId,
      );
      const projection =
        await readCurrentCaseApprovedSharedMemoryPerspectiveForRoomUsing(
          connection.database,
          {
            fixtureNamespace,
            roomId: memoryRoom.roomId,
            relationshipId: item.relationship_id,
            caseId: activeFixture.caseId,
            participantUserIds: [
              activeFixture.maya.id,
              activeFixture.daniel.id,
            ],
            itemId: item.id,
            itemVersion: Number(item.current_version),
            currentTime: fixtureNow,
          },
        );
      if (!projection || projection.exactText !== exactText) {
        throw new Error("Expected the approved same-Case Memory projection.");
      }
      if (projection.approval.receiptId !== approved.receipt.operationId) {
        throw new Error("Expected the original source approval receipt.");
      }
      caseMemory = Object.freeze({
        itemId: projection.itemId,
        itemVersion: projection.itemVersion,
        approvalReceiptId: projection.approval.receiptId,
        contentHash: digest(projection.exactText),
        exactText: projection.exactText,
        authorUserId: projection.authorUserId,
        relationshipId: item.relationship_id,
      });
    }
    const room = await activeFixture.room.getRoom(
      activeFixture.maya.id,
      activeFixture.caseId,
    );
    const startupEnvironment = Object.freeze({
      ...runtimeEnvironment,
      SHARED_CONVERSATION_RUNTIME_MODE: "ecr_v1",
      SHARED_CONVERSATION_RUNTIME_POLICY_JSON: JSON.stringify(policy),
      SHARED_CONVERSATION_RUNTIME_ROOMS_JSON: input.namespaceRooms
        ? JSON.stringify({ mode: "namespace" })
        : JSON.stringify([
            { caseId: activeFixture.caseId, roomId: room.roomId },
          ]),
    });
    const configuration =
      parseSharedConversationRuntimeEnvironment(startupEnvironment);
    if (
      configuration.mode !== "ecr_v1" ||
      (input.namespaceRooms
        ? configuration.roomScopes !== "namespace"
        : configuration.roomScopes === "namespace" ||
          configuration.roomScopes.length !== 1 ||
          configuration.roomScopes[0]?.caseId !==
            activeFixture.caseId.toLowerCase() ||
          configuration.roomScopes[0]?.roomId !== room.roomId.toLowerCase())
    ) {
      throw new Error(
        "Shared Room deployment scope did not match the fixture.",
      );
    }

    const runtime = createSharedConversationRuntime({
      database: connection.database,
      environment: startupEnvironment,
      deploymentPolicy: configuration.deploymentPolicy,
      fetch: async () => {
        throw new Error("Provider access is disabled during fixture setup.");
      },
    });
    const replyProfile = runtime.descriptor.providerProfiles.reply;
    const summaryProfile = runtime.descriptor.providerProfiles.summary;
    const availabilityGateId = randomUUID();
    const availability = await createProviderOperationService({
      database: connection.database,
      fixtureNamespace,
    }).registerAvailabilityGate({
      gateId: availabilityGateId,
      credentialProfileKey: replyProfile.profile.credentialProfileKey,
      projectKeyDigest: replyProfile.profile.projectKeyDigest,
      endpointClass: "responses",
      state: "available",
      revision: 1,
      notBefore: null,
      reasonCode: "synthetic_shared_browser_availability",
      decisionDigest: digest(`shared-browser-availability:${suffix}`),
    });
    if (availability.gateId !== availabilityGateId) {
      throw new Error("Expected the Shared synthetic availability gate.");
    }

    const attempts = createConversationRuntimeAttemptService({
      database: connection.database,
      fixtureNamespace,
    });
    for (const [index, profile] of [replyProfile, summaryProfile].entries()) {
      const gate = await attempts.registerProfileGate({
        profile,
        decision: {
          reasonCode:
            index === 0
              ? "synthetic_shared_browser_reply"
              : "synthetic_shared_browser_summary",
          decisionDigest: digest(
            `shared-browser-profile:${suffix}:${profile.digest}`,
          ),
        },
      });
      if (gate.status !== "registered") {
        throw new Error("Expected both exact Shared profile gates.");
      }
    }

    return Object.freeze({
      appEnvironment: Object.freeze({
        ...startupEnvironment,
        NODE_ENV: "production",
        NEXT_TELEMETRY_DISABLED: "1",
        SHARED_CONVERSATION_RUNTIME_POLICY_JSON: JSON.stringify(policy),
        SHARED_CONVERSATION_RUNTIME_ROOMS_JSON:
          startupEnvironment.SHARED_CONVERSATION_RUNTIME_ROOMS_JSON,
      }),
      caseId: activeFixture.caseId,
      connection,
      databaseMajor: attestation.databaseMajor,
      fixtureNamespace,
      keyPrefix,
      roomId: room.roomId,
      runtime,
      caseMemory,
      suffix,
      close,
      fixture: activeFixture,
    });
  } catch (error) {
    await close();
    throw error;
  }
}
