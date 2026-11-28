import { createHash, randomInt } from "node:crypto";
import { existsSync, mkdirSync } from "node:fs";
import { join, relative, resolve } from "node:path";

import { parseTestDatabaseEnvironment } from "@/server/config/database-environment";
import { parseSharedAiSourceTimeEnvironment } from "@/server/config/shared-ai-source-time-environment";
import {
  createDatabaseConnection,
  type DatabaseConnection,
} from "@/server/data/database";
import { openEcr001Wp15BatchReceipt } from "./ecr001-wp15-batch-receipt";
import { attestFictionalTestDatabase } from "../database/fictional-test-database-attestation";
import {
  createEcr001Wp15ShortBatchCountResponse,
  createEcr001Wp15ShortBatchGenerationResponse,
  ecr001Wp15ShortBatchModels,
} from "./ecr001-wp15-short-batch-synthetic-provider";
import { ecr001Wp15ShortBatchSharedPrompts } from "./ecr001-wp15-short-batch";
import {
  ecr001Wp15PersonalAssistantAnchorMaterial,
  ecr001Wp15PersonalAssistantAnchorSyntheticQuestions,
} from "./ecr001-wp15-personal-case-material";
import { ecr001Wp15PersonalPairPrompts } from "./ecr001-wp15-personal-pair";
import {
  executeEcr001Wp15ShortBatch,
  type Ecr001Wp15ShortExecutionResult,
} from "./ecr001-wp15-short-execution";
import {
  createEcr001Wp15ShortProviderObservation,
  type Ecr001Wp15ShortProviderObservationRecord,
  type Ecr001Wp15ShortProviderObservation,
} from "./ecr001-wp15-short-provider-observation";
import type { Ecr001Wp15OutboundFetchProfiles } from "./ecr001-wp15-outbound-fetch";
import {
  createEcr001Wp15PersonalBlindMaterial,
  createEcr001Wp15SharedBlindMaterial,
  type Ecr001Wp15PersonalBlindOrder,
  type Ecr001Wp15SharedBlindOrder,
} from "./ecr001-wp15-personal-blind-material";
import {
  recordEcr001Wp15ShortBatchForOutput,
  writeEcr001Wp15ShortBatchBlindArtifacts,
  type Ecr001Wp15BlindArtifactPaths,
} from "./ecr001-wp15-short-batch-output";

const receiptDirectoryName = "output/ecr001-wp06-host/d4-offline";
const shortBatchClock = "2026-11-13T09:00:00.000Z";
const responsesUrl = "https://api.openai.com/v1/responses";
const inputTokensUrl = `${responsesUrl}/input_tokens`;
const slotIdPattern = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const providerProfile = Object.freeze({
  credentialProfileKey: "ecr001_wp15_d4_synthetic",
  apiKey: "synthetic-wp15-d4-provider-key",
  organization: "org_wp15_d4_synthetic",
  project: "proj_wp15_d4_synthetic",
  timeoutMs: 25_000,
});
const outboundFetchProfiles = Object.freeze({
  personal: Object.freeze({
    model: ecr001Wp15ShortBatchModels.personal,
    reasoningEffort: "high",
  }),
  shared: Object.freeze({
    model: ecr001Wp15ShortBatchModels.shared,
    reasoningEffort: "medium",
  }),
}) satisfies Ecr001Wp15OutboundFetchProfiles;

type BatchOutcome = Ecr001Wp15ShortExecutionResult;
type SelectedCaseId = "personal_assistant_anchor";
type BatchArguments = Readonly<{
  batchId: string;
  caseId: SelectedCaseId | null;
}>;
function fail(code: string): never {
  throw new Error(code);
}

function parseBatchArguments(args: readonly string[]): BatchArguments {
  const batchId = args[1] ?? "";
  if (args[0] !== "--batch-id" || !slotIdPattern.test(batchId)) {
    return fail("ecr001_wp15_offline_cli_arguments_rejected");
  }
  if (args.length === 2) return Object.freeze({ batchId, caseId: null });
  if (
    args.length === 4 &&
    args[2] === "--case" &&
    args[3] === "personal_assistant_anchor"
  ) {
    return Object.freeze({ batchId, caseId: "personal_assistant_anchor" });
  }
  return fail("ecr001_wp15_offline_cli_arguments_rejected");
}

function requireRepositoryRoot(candidate: string): string {
  const root = resolve(candidate);
  if (
    !existsSync(join(root, "package.json")) ||
    !existsSync(join(root, "drizzle/meta/_journal.json"))
  ) {
    return fail("ecr001_wp15_offline_cli_repository_root_rejected");
  }
  return root;
}

function safeErrorName(error: unknown): string {
  if (error instanceof TypeError) return "TypeError";
  if (error instanceof Error) return "Error";
  return "UnknownError";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function personalAssistantAnchorQuestion(lane: "legacy" | "ecr"): string {
  const value =
    lane === "legacy"
      ? ecr001Wp15PersonalAssistantAnchorSyntheticQuestions.legacy
      : ecr001Wp15PersonalAssistantAnchorSyntheticQuestions.ecr;
  const prefix = lane === "legacy" ? "舊版首問：" : "新版首問：";
  if (!value.startsWith(prefix)) {
    return fail("ecr001_wp15_offline_cli_anchor_fixture_prefix_rejected");
  }
  return value.slice(prefix.length);
}

async function main(): Promise<void> {
  let stage = "arguments";
  let batchId: string | null = null;
  let selectedCaseId: SelectedCaseId | null = null;
  let receiptPath: string | null = null;
  let repositoryRoot: string | null = null;
  let receipt: ReturnType<typeof openEcr001Wp15BatchReceipt> | null = null;
  let connection: DatabaseConnection | null = null;
  let result: BatchOutcome | null = null;
  let providerObservation: Ecr001Wp15ShortProviderObservation | null = null;
  let providerObservations: readonly Ecr001Wp15ShortProviderObservationRecord[] =
    Object.freeze([]);
  let databaseMajor: 18 | null = null;
  let journalCount: string | null = null;
  let failure: Readonly<{ stage: string; errorName: string }> | null = null;
  let requestCount = 0;
  let countCount = 0;
  let generationCount = 0;
  let batchMaterialDigest: string | null = null;
  let blindArtifacts: Ecr001Wp15BlindArtifactPaths | null = null;
  let sharedBlindArtifacts: Ecr001Wp15BlindArtifactPaths | null = null;

  try {
    if (Number(process.versions.node.split(".")[0]) !== 24) {
      fail("ecr001_wp15_offline_cli_node_major_rejected");
    }
    const parsedArguments = parseBatchArguments(process.argv.slice(2));
    batchId = parsedArguments.batchId;
    selectedCaseId = parsedArguments.caseId;
    const databaseEnvironment = parseTestDatabaseEnvironment(process.env);
    repositoryRoot = requireRepositoryRoot(process.cwd());
    const receiptDirectory = resolve(repositoryRoot, receiptDirectoryName);
    mkdirSync(receiptDirectory, { recursive: true });
    receiptPath = join(receiptDirectory, `${batchId}.jsonl`);
    const baseBatchMaterial = {
      schemaVersion: "ecr001_wp15_short_batch_synthetic_material/1",
      clock: shortBatchClock,
      models: ecr001Wp15ShortBatchModels,
      personalPrompts: ecr001Wp15PersonalPairPrompts,
      prompts: ecr001Wp15ShortBatchSharedPrompts,
    };
    const caseMaterial =
      selectedCaseId === "personal_assistant_anchor"
        ? {
            ...baseBatchMaterial,
            selectedCase: selectedCaseId,
            personalAssistantAnchor: {
              prompts: ecr001Wp15PersonalAssistantAnchorMaterial,
              syntheticQuestions: {
                legacy: personalAssistantAnchorQuestion("legacy"),
                ecr: personalAssistantAnchorQuestion("ecr"),
              },
            },
          }
        : baseBatchMaterial;
    batchMaterialDigest = createHash("sha256")
      .update(JSON.stringify(caseMaterial))
      .digest("hex");
    stage = "receipt_open";
    receipt = openEcr001Wp15BatchReceipt({
      path: receiptPath,
      batchId,
      sourceDigest: batchMaterialDigest,
    });

    stage = "database_attestation";
    const databaseAttestation = await attestFictionalTestDatabase(
      process.env,
      repositoryRoot,
    );
    databaseMajor = databaseAttestation.databaseMajor;
    journalCount = databaseAttestation.journalCount;
    if (databaseAttestation.databaseUrl !== databaseEnvironment.DATABASE_URL) {
      fail("ecr001_wp15_offline_cli_database_environment_changed");
    }

    const syntheticSourceTime = parseSharedAiSourceTimeEnvironment({
      CTX_SHARED_AI_SOURCE_TIME_MODE: "enforced",
    });
    if (syntheticSourceTime.mode !== "enforced") {
      fail("ecr001_wp15_offline_cli_source_time_mode_rejected");
    }
    // The existing Room fixture reads this process-local mode through its
    // source-time singleton; match the explicit setting used by integration.
    process.env.CTX_SHARED_AI_SOURCE_TIME_MODE = syntheticSourceTime.mode;

    const suffix = createHash("sha256")
      .update(batchId)
      .digest("hex")
      .slice(0, 12);
    connection = createDatabaseConnection(databaseEnvironment);

    const syntheticFetch: typeof globalThis.fetch = async (input, init) => {
      let request: Request;
      try {
        request =
          input instanceof Request && init === undefined
            ? input
            : new Request(input, init);
      } catch {
        fail("ecr001_wp15_offline_cli_synthetic_request_invalid");
      }
      requestCount += 1;
      if (request.method !== "POST" || requestCount > 16) {
        fail("ecr001_wp15_offline_cli_synthetic_request_limit");
      }
      const url = request.url;
      let body: unknown;
      try {
        body = JSON.parse(await request.clone().text()) as unknown;
      } catch {
        fail("ecr001_wp15_offline_cli_synthetic_body_invalid");
      }
      if (
        !isRecord(body) ||
        (body.model !== ecr001Wp15ShortBatchModels.personal &&
          body.model !== ecr001Wp15ShortBatchModels.shared)
      ) {
        fail("ecr001_wp15_offline_cli_synthetic_model_invalid");
      }
      if (url === inputTokensUrl) {
        countCount += 1;
        if (countCount > 8) {
          fail("ecr001_wp15_offline_cli_synthetic_count_limit");
        }
        return createEcr001Wp15ShortBatchCountResponse(body.model, url);
      }
      if (url !== responsesUrl) {
        fail("ecr001_wp15_offline_cli_synthetic_destination_rejected");
      }
      if (
        body.max_output_tokens !== 800 ||
        typeof body.reasoning !== "object" ||
        body.reasoning === null ||
        !("effort" in body.reasoning) ||
        body.reasoning.effort !==
          (body.model === ecr001Wp15ShortBatchModels.personal
            ? "high"
            : "medium")
      ) {
        fail("ecr001_wp15_offline_cli_synthetic_generation_profile_rejected");
      }
      generationCount += 1;
      if (generationCount > 8) {
        fail("ecr001_wp15_offline_cli_synthetic_generation_limit");
      }
      const anchorReplyText =
        selectedCaseId === "personal_assistant_anchor" &&
        generationCount === 1
          ? personalAssistantAnchorQuestion("legacy")
          : selectedCaseId === "personal_assistant_anchor" &&
              generationCount === 3
            ? personalAssistantAnchorQuestion("ecr")
            : undefined;
      return createEcr001Wp15ShortBatchGenerationResponse(
        body,
        generationCount,
        url,
        anchorReplyText === undefined ? undefined : { replyText: anchorReplyText },
      );
    };
    providerObservation = createEcr001Wp15ShortProviderObservation({
      downstreamFetch: syntheticFetch,
    });
    stage = "fixture_setup";
    result = await executeEcr001Wp15ShortBatch({
      connection,
      environmentSource: process.env,
      databaseUrl: databaseAttestation.databaseUrl,
      suffix,
      clock: new Date(shortBatchClock),
      receipt,
      providerProfile,
      outboundFetchProfiles,
      providerObservation,
      providerCallCount: () => generationCount,
      onStage: (nextStage) => {
        stage = nextStage;
      },
      ...(selectedCaseId === "personal_assistant_anchor"
        ? { personalMaterial: ecr001Wp15PersonalAssistantAnchorMaterial }
        : {}),
    });
  } catch (error) {
    failure = Object.freeze({ stage, errorName: safeErrorName(error) });
  }

  try {
    providerObservations =
      (await providerObservation?.waitForObservations()) ??
      Object.freeze([]);
  } catch {
    failure ??= Object.freeze({
      stage: "provider_observations",
      errorName: "Error",
    });
  }

  try {
    await connection?.close();
  } catch {
    failure ??= Object.freeze({
      stage: "connection_close",
      errorName: "Error",
    });
  }
  try {
    receipt?.close();
  } catch {
    failure ??= Object.freeze({ stage: "receipt_close", errorName: "Error" });
  }

  if (
    failure === null &&
    selectedCaseId === "personal_assistant_anchor" &&
    repositoryRoot !== null &&
    batchId !== null &&
    result !== null
  ) {
    stage = "blind_artifacts";
    try {
      const order: Ecr001Wp15PersonalBlindOrder =
        randomInt(0, 2) === 0 ? ["legacy", "ecr"] : ["ecr", "legacy"];
      const sharedOrder: Ecr001Wp15SharedBlindOrder =
        randomInt(0, 2) === 0 ? ["legacy", "ecr"] : ["ecr", "legacy"];
      const personalProjection = createEcr001Wp15PersonalBlindMaterial({
        batchId,
        pair: result,
        order,
        evidenceKind: "synthetic",
      });
      const sharedProjection = createEcr001Wp15SharedBlindMaterial({
        batchId,
        pair: result,
        order: sharedOrder,
        evidenceKind: "synthetic",
      });
      blindArtifacts = writeEcr001Wp15ShortBatchBlindArtifacts({
        repositoryRoot,
        batchId,
        caseId: "personal_assistant_anchor",
        layout: "offline",
        projection: personalProjection,
      });
      sharedBlindArtifacts = writeEcr001Wp15ShortBatchBlindArtifacts({
        repositoryRoot,
        batchId,
        caseId: "shared_speaker_handoff",
        layout: "offline",
        projection: sharedProjection,
      });
    } catch (error) {
      failure = Object.freeze({
        stage: "blind_artifacts",
        errorName: safeErrorName(error),
      });
    }
  }

  const relativeReceiptPath =
    receiptPath === null || repositoryRoot === null
      ? null
      : relative(repositoryRoot, receiptPath);
  if (failure !== null) {
    process.stderr.write(
      `${JSON.stringify({
        event: "ecr001_wp15_offline_short_batch_failed",
        batchId,
        ...(selectedCaseId === null ? {} : { caseId: selectedCaseId }),
        ...failure,
        receiptPath: relativeReceiptPath,
        requestCount,
        countCount,
        generationCount,
        observations: providerObservations,
        caseMaterialDigest: batchMaterialDigest,
      })}\n`,
    );
    process.exitCode = 1;
    return;
  }
  if (result === null || batchId === null) {
    process.stderr.write(
      `${JSON.stringify({
        event: "ecr001_wp15_offline_short_batch_incomplete",
        receiptPath: relativeReceiptPath,
        requestCount,
        countCount,
        generationCount,
        observations: providerObservations,
      })}\n`,
    );
    process.exitCode = 1;
    return;
  }

  process.stdout.write(
    `${JSON.stringify({
      event: "ecr001_wp15_offline_short_batch_result",
      batchId,
      ...(selectedCaseId === null ? {} : { caseId: selectedCaseId }),
      database: { major: databaseMajor, journalVerified: true },
      journalCount,
      transport: "synthetic_only",
      caseMaterialDigest: batchMaterialDigest,
      codeBytesIdentity: "external_acceptance_receipt",
      receiptPath: relativeReceiptPath,
      requestCount,
      countCount,
      generationCount,
      observations: providerObservations,
      ...(blindArtifacts === null ? {} : { blindArtifacts }),
      ...(sharedBlindArtifacts === null ? {} : { sharedBlindArtifacts }),
      ...recordEcr001Wp15ShortBatchForOutput(result),
    })}\n`,
  );
  process.exitCode = result.status === "completed" ? 0 : 2;
}

void main().catch(() => {
  process.stderr.write(
    `${JSON.stringify({
      event: "ecr001_wp15_offline_short_batch_fatal",
      errorName: "Error",
    })}\n`,
  );
  process.exitCode = 1;
});
