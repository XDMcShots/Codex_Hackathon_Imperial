import { createHash, randomUUID } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmdirSync,
  unlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { parseTestDatabaseEnvironment } from "@/server/config/database-environment";
import { parsePrivateConversationRuntimeEnvironment } from "@/server/config/private-conversation-runtime-environment";
import { parseSharedConversationRuntimeDeploymentPolicy } from "@/server/config/shared-conversation-runtime-policy";
import {
  createDatabaseConnection,
  type DatabaseConnection,
} from "@/server/data/database";
import { createEcr001Wp15OutboundFetch } from "../../scripts/evaluation/ecr001-wp15-outbound-fetch";
import {
  createEcr001Wp15LiveSharedLongDispatchGuard,
  runEcr001Wp15LiveShortBatch,
} from "../../scripts/evaluation/ecr001-wp15-live-short-runner";
import { ecr001Wp15LiveSharedLongAcceptedLimits } from "../../scripts/evaluation/ecr001-wp15-live-shared-long-preflight";
import {
  describeEcr001Wp15LiveSharedLongBatch,
  preflightEcr001Wp15LiveSharedLongBatch,
  runEcr001Wp15LiveSharedLongBatch,
} from "../../scripts/evaluation/ecr001-wp15-live-shared-long-runner";
import { attestFictionalTestDatabase } from "../../scripts/database/fictional-test-database-attestation";
import {
  ecr001Wp15PersonalAssistantAnchorMaterial,
  ecr001Wp15PersonalAssistantAnchorSyntheticQuestions,
  ecr001Wp15PersonalAssistantRevisionMaterial,
  ecr001Wp15PersonalAssistantRevisionSyntheticReplies,
} from "../../scripts/evaluation/ecr001-wp15-personal-case-material";
import { createSharedSpeakerProjection } from "@/server/ai/conversation-runtime/shared-speaker-projection";
import { sharedRuntimeCheckpointSummaryDigest } from "@/server/domain/room/shared-runtime-compaction-contract";
import { createEcr001Wp15HardenedLegacyCountBoundary } from "../../scripts/evaluation/ecr001-wp15-legacy-fetch";
import {
  createEcr001Wp15ShortBatchCountResponse,
  createEcr001Wp15ShortBatchGenerationResponse,
  ecr001Wp15ShortBatchModels,
} from "../../scripts/evaluation/ecr001-wp15-short-batch-synthetic-provider";
import {
  createEcr001Wp15BudgetGate,
  ecr001Wp15BudgetLimits,
} from "../../scripts/evaluation/ecr001-wp15-budget";
import {
  ecr001Wp15SharedLongCaseId,
  ecr001Wp15SharedLongCandidatePolicy,
  ecr001Wp15SharedLongExactSourceCaseId,
  ecr001Wp15SharedLongExactSourceMaterial,
  ecr001Wp15SharedLongHistoryMaterial,
} from "../../scripts/evaluation/ecr001-wp15-shared-long-case-material";
import {
  buildEcr001Wp15LiveShortCandidate,
  ecr001Wp15LiveShortPriceVersion,
  type Ecr001Wp15LiveTargetIdentity,
} from "../../scripts/evaluation/ecr001-wp15-live-short-candidate";
import { openEcr001Wp15BatchReceipt } from "../../scripts/evaluation/ecr001-wp15-batch-receipt";
import {
  createEcr001Wp15ShortBatchSetup,
  createEcr001Wp15ShortBatchProviderConfiguration,
  createEcr001Wp15ShortBatchSyntheticConfiguration,
  createEcr001Wp15SharedLongHistorySetup,
} from "../../scripts/evaluation/ecr001-wp15-short-batch-setup";
import {
  writeEcr001Wp15LiveSharedLongBlindArtifact,
  writeEcr001Wp15ShortBatchBlindArtifacts,
} from "../../scripts/evaluation/ecr001-wp15-short-batch-output";
import {
  executeEcr001Wp15SharedLongHistoryTurn,
  type Ecr001Wp15SharedLongHistoryMaterial,
} from "../../scripts/evaluation/ecr001-wp15-shared-long-execution";
import { executeEcr001Wp15PersonalShortBatch } from "../../scripts/evaluation/ecr001-wp15-short-execution";
import { createEcr001Wp15ShortProviderObservation } from "../../scripts/evaluation/ecr001-wp15-short-provider-observation";
import {
  createEcr001Wp15PersonalPair,
  ecr001Wp15PersonalPairPrompts,
  readEcr001Wp15PersonalPairPublication,
} from "../../scripts/evaluation/ecr001-wp15-personal-pair";
import type { Ecr001Wp15NativeAdmission } from "../../scripts/evaluation/ecr001-wp15-native-admission";
import type { Ecr001Wp15SharedPairLegacyUpstreamGuard } from "../../scripts/evaluation/ecr001-wp15-shared-pair";
import {
  ecr001Wp15LongHistorySlotIds,
  ecr001Wp15ShortBatchSharedPrompts,
  runEcr001Wp15FullBatch,
  runEcr001Wp15ShortBatch,
} from "../../scripts/evaluation/ecr001-wp15-short-batch";
import { createEcr001Wp15PersonalBlindMaterial } from "../../scripts/evaluation/ecr001-wp15-personal-blind-material";
import { projectEcr001Wp15GenerationRequest } from "../../scripts/evaluation/ecr001-wp15-wire";

const personalModel = ecr001Wp15ShortBatchModels.personal;
const sharedModel = ecr001Wp15ShortBatchModels.shared;
const repositoryRoot = realpathSync(process.cwd());
const d4SyntheticProviderProfile = Object.freeze({
  credentialProfileKey: "ecr001_wp15_d4_synthetic",
  apiKey: "synthetic-wp15-d4-provider-key",
  organization: "org_wp15_d4_synthetic",
  project: "proj_wp15_d4_synthetic",
  timeoutMs: 25_000,
});
const d4OutboundFetchProfiles = Object.freeze({
  personal: Object.freeze({ model: personalModel, reasoningEffort: "high" }),
  shared: Object.freeze({ model: sharedModel, reasoningEffort: "medium" }),
});
const temporaryPaths: Array<
  Readonly<{
    directory: string;
    receiptPath: string;
    closeReceipt: () => void;
  }>
> = [];
const liveReceiptFiles: Array<
  Readonly<{
    path: string;
    batchId: string;
    kind:
      | "receipt"
      | "metadata"
      | "blindArtifact"
      | "personalBlindArtifact"
      | "personalMappingArtifact";
    caseId?:
      | typeof ecr001Wp15SharedLongCaseId
      | typeof ecr001Wp15SharedLongExactSourceCaseId;
    sha256?: string;
  }>
> = [];
const offlineBlindFiles: Array<
  Readonly<{
    path: string;
    batchId: string;
    kind: "blind" | "mapping";
    sha256: string;
  }>
> = [];

function digest(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function responseJson(value: unknown, url: string): Response {
  const response = new Response(JSON.stringify(value), {
    status: 200,
    headers: {
      "content-type": "application/json",
      "x-request-id": `req_${randomUUID()}`,
    },
  });
  Object.defineProperty(response, "url", { configurable: true, value: url });
  return response;
}

async function responseWithPersonalReplyText(
  response: Response,
  replyText: string,
  url: string,
): Promise<Response> {
  const body: unknown = await response.json();
  if (
    !isRecord(body) ||
    !Array.isArray(body.output) ||
    !isRecord(body.output[0]) ||
    !Array.isArray(body.output[0].content) ||
    !isRecord(body.output[0].content[0]) ||
    typeof body.output[0].content[0].text !== "string"
  ) {
    throw new Error("ecr001_wp15_personal_synthetic_response_shape_invalid");
  }
  let productOutput: unknown;
  try {
    productOutput = JSON.parse(body.output[0].content[0].text) as unknown;
  } catch {
    throw new Error("ecr001_wp15_personal_synthetic_output_invalid");
  }
  if (
    !isRecord(productOutput) ||
    typeof productOutput.userVisibleText !== "string"
  ) {
    throw new Error("ecr001_wp15_personal_synthetic_output_shape_invalid");
  }
  productOutput.userVisibleText = replyText;
  body.output[0].content[0].text = JSON.stringify(productOutput);
  return responseJson(body, url);
}

describe("WP15 D4 bounded short comparison batch", () => {
  const databaseEnvironment = parseTestDatabaseEnvironment(process.env);
  let connection: DatabaseConnection | undefined;

  beforeAll(async () => {
    connection = createDatabaseConnection(databaseEnvironment);
    const attestation = await connection.pool.query<{
      database_name: string;
      server_version_num: string;
    }>(
      "select current_database() as database_name, current_setting('server_version_num') as server_version_num",
    );
    if (
      attestation.rows.length !== 1 ||
      attestation.rows[0]?.database_name !== "emorapy_test" ||
      Math.trunc(Number(attestation.rows[0]?.server_version_num) / 10_000) !==
        18
    ) {
      throw new Error("ecr001_wp15_short_batch_database_not_attested");
    }
  });

  afterAll(async () => {
    await connection?.close();
    for (const {
      directory,
      receiptPath,
      closeReceipt,
    } of temporaryPaths.splice(0)) {
      closeReceipt();
      try {
        unlinkSync(receiptPath);
        rmdirSync(directory);
      } catch {
        // Preserve the test result if temporary evidence cleanup is unavailable.
      }
    }
    for (const { path, batchId, kind, sha256 } of offlineBlindFiles.splice(0)) {
      const suffix = kind === "blind" ? "blind" : "mapping";
      const expectedPath = join(
        repositoryRoot,
        "output",
        "model-evals",
        "ecr001-d4",
        `${batchId}.personal_assistant_revision.${suffix}.json`,
      );
      if (resolve(path) !== resolve(expectedPath)) continue;
      try {
        const stat = lstatSync(path);
        const contents = readFileSync(path);
        if (
          stat.isFile() &&
          !stat.isSymbolicLink() &&
          (stat.mode & 0o777) === 0o600 &&
          createHash("sha256").update(contents).digest("hex") === sha256
        ) {
          unlinkSync(path);
        }
      } catch {
        // Preserve test evidence if the exact owned artifact cannot be verified.
      }
    }
    for (const {
      path,
      batchId,
      kind,
      caseId,
      sha256,
    } of liveReceiptFiles.splice(0)) {
      const filename =
        kind === "receipt"
          ? `${batchId}.jsonl`
          : kind === "metadata"
            ? `${batchId}.metadata.json`
            : kind === "personalBlindArtifact"
              ? `${batchId}.personal_assistant_revision.blind.json`
              : kind === "personalMappingArtifact"
                ? `${batchId}.personal_assistant_revision.mapping.json`
                : `${batchId}.${caseId ?? ecr001Wp15SharedLongCaseId}.blind.json`;
      const expectedPath = join(
        repositoryRoot,
        "output",
        "model-evals",
        "ecr001-d4",
        "live-receipts",
        filename,
      );
      if (resolve(path) !== resolve(expectedPath)) continue;
      try {
        const stat = lstatSync(path);
        const contents = readFileSync(path);
        if (
          stat.isFile() &&
          !stat.isSymbolicLink() &&
          (stat.mode & 0o777) === 0o600 &&
          (kind === "blindArtifact" ||
          kind === "personalBlindArtifact" ||
          kind === "personalMappingArtifact"
            ? createHash("sha256").update(contents).digest("hex") === sha256
            : contents.toString("utf8").includes(batchId))
        ) {
          unlinkSync(path);
        }
      } catch {
        // Preserve test evidence if the exact owned receipt cannot be verified.
      }
    }
  });

  const syntheticSharedLongNow = new Date("2026-11-14T01:40:00.000Z");
  const sharedLongTargetIdentity: Ecr001Wp15LiveTargetIdentity = Object.freeze({
    organizationId: d4SyntheticProviderProfile.organization,
    projectId: d4SyntheticProviderProfile.project,
    credentialProfileLocator:
      "macos-keychain://login/wp15-d4-synthetic?account=owner",
  });

  const createSharedLongRunnerInput = async (
    batchId: string,
    caseSelection?: typeof ecr001Wp15SharedLongExactSourceCaseId,
  ) => {
    if (!connection) throw new Error("Database connection is not initialized.");
    const now = syntheticSharedLongNow;
    const described =
      caseSelection === undefined
        ? describeEcr001Wp15LiveSharedLongBatch({
            repositoryRoot,
            targetIdentity: sharedLongTargetIdentity,
            now,
          })
        : describeEcr001Wp15LiveSharedLongBatch({
            repositoryRoot,
            targetIdentity: sharedLongTargetIdentity,
            now,
            caseSelection,
          });
    if (described.status !== "ready") {
      throw new Error("ecr001_wp15_shared_long_candidate_not_ready");
    }
    const expectedDatabase = await connection.pool.query<{
      system_id: string;
    }>("select system_identifier::text as system_id from pg_control_system()");
    const expectedDatabaseSystemId = expectedDatabase.rows[0]?.system_id;
    if (!expectedDatabaseSystemId) {
      throw new Error("ecr001_wp15_shared_long_system_id_missing");
    }
    const suffix = randomUUID().replaceAll("-", "");
    const fixtureNamespace = `wp15d4long${suffix}`;
    const environmentSource = Object.freeze({
      APP_ENV: "test",
      APP_BASE_URL: "http://127.0.0.1:3000",
      DATABASE_URL: databaseEnvironment.DATABASE_URL,
      DEMO_FIXTURE_NAMESPACE: fixtureNamespace,
      LOG_LEVEL: "error",
    });
    const policy = ecr001Wp15SharedLongCandidatePolicy;
    const maxSpendNanoUsd =
      ecr001Wp15LiveSharedLongAcceptedLimits.maxSpendNanoUsd;
    const expiresAt = new Date(now.getTime() + 30 * 60_000).toISOString();
    const approvalBytes = Buffer.from(
      JSON.stringify({
        schemaVersion: "ecr001_wp15_live_shared_long_approval/1",
        batchId,
        approvedAt: now.toISOString(),
        expiresAt,
        approvalRef: `synthetic-wp15-d4-shared-${suffix}`,
        caseId: described.summary.caseId,
        materialDigest: described.summary.materialDigest,
        policyDigest: described.summary.policyDigest,
        sourceManifestDigest: described.summary.sourceManifestDigest,
        projectKeyDigest: described.summary.projectKeyDigest,
        credentialProfileLocatorDigest:
          described.summary.credentialProfileLocatorDigest,
        priceVersion: described.summary.priceVersion,
        maxSpendNanoUsd,
        maxCountCalls: policy.maxCountCalls,
        maxGenerations: policy.maxGenerations,
      }),
      "utf8",
    );
    const runnerInput = Object.freeze({
      repositoryRoot,
      targetIdentity: sharedLongTargetIdentity,
      expectedIdentity: Object.freeze({
        caseId: described.summary.caseId,
        sourceManifestDigest: described.summary.sourceManifestDigest,
        targetDigest: described.summary.projectKeyDigest,
        credentialProfileLocatorDigest:
          described.summary.credentialProfileLocatorDigest,
        materialDigest: described.summary.materialDigest,
        policyDigest: described.summary.policyDigest,
        priceVersion: described.summary.priceVersion,
      }),
      approvalRecordBytes: approvalBytes,
      trustedApprovalDigest: digest(approvalBytes.toString("utf8")),
      ...(caseSelection === undefined ? {} : { caseSelection }),
      environmentSource,
      expectedDatabaseSystemId,
    });
    expect(
      preflightEcr001Wp15LiveSharedLongBatch(runnerInput, now).status,
    ).toBe("ready");
    return Object.freeze({ runnerInput, now });
  };

  const createSharedLongStopFetch = (
    countTokens: readonly number[],
    summaryText?: string,
  ) => {
    const state = {
      countCalls: 0,
      generationCalls: 0,
      requests: [] as Array<Readonly<{ url: string }>>,
    };
    const fetch: typeof globalThis.fetch = async (input, init) => {
      const request =
        input instanceof Request && init === undefined
          ? input
          : new Request(input, init);
      state.requests.push(Object.freeze({ url: request.url }));
      const body: unknown = JSON.parse(await request.clone().text());
      if (!isRecord(body) || body.model !== sharedModel) {
        throw new Error("ecr001_wp15_shared_long_synthetic_model_invalid");
      }
      if (request.url === "https://api.openai.com/v1/responses/input_tokens") {
        const inputTokens = countTokens[state.countCalls];
        if (inputTokens === undefined) {
          throw new Error("ecr001_wp15_shared_long_synthetic_count_exhausted");
        }
        state.countCalls += 1;
        return responseJson(
          { object: "response.input_tokens", input_tokens: inputTokens },
          request.url,
        );
      }
      if (request.url !== "https://api.openai.com/v1/responses") {
        throw new Error("ecr001_wp15_shared_long_synthetic_endpoint_invalid");
      }
      state.generationCalls += 1;
      const projection = projectEcr001Wp15GenerationRequest({
        lane: "shared_long_history",
        serializedRequest: await request.clone().text(),
      });
      if (
        projection.status !== "projected" ||
        projection.kind !== "native_summary"
      ) {
        throw new Error("ecr001_wp15_shared_long_synthetic_summary_invalid");
      }
      if (summaryText === undefined) {
        throw new Error("ecr001_wp15_synthetic_summary_transport_unknown");
      }
      const inputTokens = countTokens[state.countCalls - 1] ?? 0;
      return responseJson(
        {
          id: `resp_wp15_shared_long_${randomUUID()}`,
          object: "response",
          created_at: 1,
          status: "completed",
          model: sharedModel,
          output: [
            {
              id: `msg_wp15_shared_long_${randomUUID()}`,
              type: "message",
              status: "completed",
              role: "assistant",
              content: [
                { type: "output_text", text: summaryText, annotations: [] },
              ],
            },
          ],
          usage: {
            input_tokens: inputTokens,
            input_tokens_details: { cached_tokens: 0 },
            output_tokens: 120,
            output_tokens_details: { reasoning_tokens: 0 },
            total_tokens: inputTokens + 120,
          },
        },
        request.url,
      );
    };
    return Object.freeze({ state, fetch });
  };

  const createSharedLongToolFetch = (
    countTokens: readonly number[],
    mode:
      | "publish_after_read"
      | "capacity_after_search"
      | "capacity_after_read"
      | "unknown_after_search",
    material: Ecr001Wp15SharedLongHistoryMaterial = ecr001Wp15SharedLongHistoryMaterial,
    publishedAnswer?: string,
    searchQuery = "報紙檔",
  ) => {
    type SourceBinding = Readonly<{
      sourceId: string;
      speakerId: string;
      text: string;
    }>;
    const searchCallId = `call_search_${randomUUID()}`;
    const readCallId = `call_read_${randomUUID()}`;
    const state = {
      countCalls: 0,
      generationCalls: 0,
      requests: [] as string[],
      counts: [] as Array<
        Readonly<{
          inputTokens: number;
          hasCheckpoint: boolean;
          toolCalls: number;
          toolOutputs: number;
        }>
      >,
      generations: [] as string[],
      toolCalls: [] as Array<Readonly<{ name: string; callId: string }>>,
      proposal: null as SourceBinding | null,
      proposalRevision: null as string | null,
      searchExcerpt: null as string | null,
      summaryText: null as string | null,
      initialProposalMatched: false,
      summaryOutputOmittedProposal: false,
      replyReceivedExactRead: false,
      transportUnknownAfterSearch: false,
    };
    const userEnvelopes = (body: Record<string, unknown>) => {
      if (!Array.isArray(body.input)) return [];
      return body.input.flatMap((item) => {
        if (
          !isRecord(item) ||
          item.type !== "message" ||
          item.role !== "user" ||
          typeof item.content !== "string"
        )
          return [];
        try {
          const parsed: unknown = JSON.parse(item.content);
          return isRecord(parsed) ? [parsed] : [];
        } catch {
          return [];
        }
      });
    };
    const runtimeContext = (body: Record<string, unknown>) =>
      userEnvelopes(body).find(
        (envelope) => envelope.kind === "runtime_context",
      ) ?? null;
    const toolCallsAndOutputs = (body: Record<string, unknown>) => {
      const calls: Array<
        Readonly<{ callId: string; name: string; query?: string }>
      > = [];
      const outputs: Array<
        Readonly<{ callId: string; result: Record<string, unknown> }>
      > = [];
      if (!Array.isArray(body.input)) return { calls, outputs };
      for (const item of body.input) {
        if (!isRecord(item)) continue;
        if (
          item.type === "function_call" &&
          typeof item.call_id === "string" &&
          typeof item.name === "string"
        ) {
          let query: string | undefined;
          if (typeof item.arguments === "string") {
            try {
              const args: unknown = JSON.parse(item.arguments);
              if (isRecord(args) && typeof args.query === "string") {
                query = args.query;
              }
            } catch {
              // A malformed request is rejected below by the missing query.
            }
          }
          calls.push({
            callId: item.call_id,
            name: item.name,
            ...(query === undefined ? {} : { query }),
          });
        }
        if (
          item.type === "function_call_output" &&
          typeof item.call_id === "string" &&
          typeof item.output === "string"
        ) {
          try {
            const result: unknown = JSON.parse(item.output);
            if (isRecord(result))
              outputs.push({ callId: item.call_id, result });
          } catch {
            // Malformed projected tool results are rejected below by absence.
          }
        }
      }
      return { calls, outputs };
    };
    const assertProposalSource = (body: Record<string, unknown>) => {
      if (state.proposal) return state.proposal;
      const context = runtimeContext(body);
      if (!context || typeof context.threadId !== "string") {
        throw new Error("ecr001_wp15_shared_long_tool_runtime_context_missing");
      }
      const candidates = userEnvelopes(body).filter(
        (envelope) =>
          envelope.kind === "human_message" &&
          envelope.text === material.proposal.text &&
          typeof envelope.sourceId === "string" &&
          typeof envelope.speakerId === "string",
      );
      if (candidates.length !== 1) {
        throw new Error("ecr001_wp15_shared_long_tool_proposal_missing");
      }
      const candidate = candidates[0];
      if (
        !candidate ||
        typeof candidate.sourceId !== "string" ||
        typeof candidate.speakerId !== "string" ||
        typeof candidate.text !== "string"
      ) {
        throw new Error("ecr001_wp15_shared_long_tool_proposal_invalid");
      }
      const proposal = Object.freeze({
        sourceId: candidate.sourceId,
        speakerId: candidate.speakerId,
        text: candidate.text,
      });
      state.proposal = proposal;
      state.initialProposalMatched = true;
      return proposal;
    };
    const searchProposalRevision = (
      outputs: readonly Readonly<{
        callId: string;
        result: Record<string, unknown>;
      }>[],
      proposal: SourceBinding,
    ) => {
      const result = outputs.find(
        ({ callId }) => callId === searchCallId,
      )?.result;
      if (!result || result.status !== "ok" || !Array.isArray(result.items)) {
        throw new Error("ecr001_wp15_shared_long_tool_search_output_invalid");
      }
      const matchingItems = result.items.filter(
        (item) =>
          isRecord(item) &&
          isRecord(item.ref) &&
          item.ref.sourceId === proposal.sourceId &&
          typeof item.ref.revision === "string" &&
          isRecord(item.ref.author) &&
          item.ref.author.kind === "human" &&
          item.ref.author.actorId === proposal.speakerId,
      );
      if (matchingItems.length !== 1) {
        throw new Error("ecr001_wp15_shared_long_tool_search_proposal_missing");
      }
      const item = matchingItems[0];
      if (
        !isRecord(item) ||
        !isRecord(item.ref) ||
        typeof item.ref.revision !== "string"
      ) {
        throw new Error("ecr001_wp15_shared_long_tool_search_revision_invalid");
      }
      state.searchExcerpt = typeof item.text === "string" ? item.text : null;
      return item.ref.revision;
    };
    const functionCallResponse = (
      requestUrl: string,
      input: Readonly<{
        id: string;
        callId: string;
        name: "search_history" | "read_source";
        args: Record<string, unknown>;
      }>,
    ) =>
      responseJson(
        {
          id: input.id,
          object: "response",
          status: "completed",
          model: ecr001Wp15SharedLongCandidatePolicy.model,
          output: [
            {
              id: `fc_${input.id}`,
              type: "function_call",
              status: "completed",
              call_id: input.callId,
              name: input.name,
              arguments: JSON.stringify(input.args),
            },
          ],
          usage: null,
        },
        requestUrl,
      );
    const textResponse = (
      requestUrl: string,
      input: Readonly<{
        id: string;
        text: string;
        inputTokens: number;
        outputTokens: number;
      }>,
    ) =>
      responseJson(
        {
          id: input.id,
          object: "response",
          created_at: 1,
          status: "completed",
          model: ecr001Wp15SharedLongCandidatePolicy.model,
          output: [
            {
              id: `msg_${input.id}`,
              type: "message",
              status: "completed",
              role: "assistant",
              content: [
                { type: "output_text", text: input.text, annotations: [] },
              ],
            },
          ],
          usage: {
            input_tokens: input.inputTokens,
            input_tokens_details: { cached_tokens: 0 },
            output_tokens: input.outputTokens,
            output_tokens_details: { reasoning_tokens: 0 },
            total_tokens: input.inputTokens + input.outputTokens,
          },
        },
        requestUrl,
      );
    const fetch: typeof globalThis.fetch = async (input, init) => {
      const request =
        input instanceof Request && init === undefined
          ? input
          : new Request(input, init);
      if (request.method !== "POST" || request.redirect !== "manual") {
        throw new Error("ecr001_wp15_shared_long_tool_request_invalid");
      }
      state.requests.push(request.url);
      const raw = await request.clone().text();
      const parsed: unknown = JSON.parse(raw);
      if (
        !isRecord(parsed) ||
        parsed.model !== ecr001Wp15SharedLongCandidatePolicy.model
      ) {
        throw new Error("ecr001_wp15_shared_long_tool_model_invalid");
      }
      if (request.url === "https://api.openai.com/v1/responses/input_tokens") {
        const countIndex = state.countCalls;
        const inputTokens = countTokens[countIndex];
        if (inputTokens === undefined) {
          throw new Error("ecr001_wp15_shared_long_tool_count_exhausted");
        }
        const context = runtimeContext(parsed);
        const { calls, outputs } = toolCallsAndOutputs(parsed);
        if (countIndex === 0) {
          assertProposalSource(parsed);
        } else if (countIndex === 1) {
          if (
            !isRecord(parsed.text) ||
            !isRecord(parsed.text.format) ||
            parsed.text.format.type !== "text"
          ) {
            throw new Error(
              "ecr001_wp15_shared_long_tool_summary_count_invalid",
            );
          }
        } else if (
          !context ||
          !isRecord(context.checkpoint) ||
          typeof context.checkpoint.id !== "string"
        ) {
          throw new Error("ecr001_wp15_shared_long_tool_checkpoint_missing");
        }
        if (countIndex >= 3 && outputs.length === 0) {
          throw new Error("ecr001_wp15_shared_long_tool_result_missing");
        }
        if (
          countIndex >= 3 &&
          outputs.some(({ result }) => result.status !== "ok")
        ) {
          throw new Error("ecr001_wp15_shared_long_tool_result_not_ok");
        }
        if (countIndex >= 3 && outputs[0]?.callId !== searchCallId) {
          throw new Error("ecr001_wp15_shared_long_tool_result_call_mismatch");
        }
        const readResultExpected =
          (mode === "publish_after_read" &&
            countTokens.length === 5 &&
            countIndex === 4) ||
          ((mode === "publish_after_read" || mode === "capacity_after_read") &&
            countTokens.length > 5 &&
            countIndex >= 5);
        if (
          readResultExpected &&
          outputs.map(({ callId }) => callId).join(",") !==
            `${searchCallId},${readCallId}`
        ) {
          throw new Error("ecr001_wp15_shared_long_tool_read_result_missing");
        }
        if (countIndex >= 3) {
          const proposal = state.proposal;
          const searchCall = calls.find(
            ({ callId }) => callId === searchCallId,
          );
          if (
            !proposal ||
            !searchCall ||
            searchCall.name !== "search_history" ||
            searchCall.query !== searchQuery
          ) {
            throw new Error("ecr001_wp15_shared_long_tool_search_call_invalid");
          }
          const revision = searchProposalRevision(outputs, proposal);
          if (
            state.proposalRevision !== null &&
            state.proposalRevision !== revision
          ) {
            throw new Error(
              "ecr001_wp15_shared_long_tool_search_revision_changed",
            );
          }
          state.proposalRevision = revision;
        }
        state.counts.push(
          Object.freeze({
            inputTokens,
            hasCheckpoint: Boolean(context && isRecord(context.checkpoint)),
            toolCalls: calls.length,
            toolOutputs: outputs.length,
          }),
        );
        state.countCalls += 1;
        return responseJson(
          { object: "response.input_tokens", input_tokens: inputTokens },
          request.url,
        );
      }
      if (request.url !== "https://api.openai.com/v1/responses") {
        throw new Error("ecr001_wp15_shared_long_tool_endpoint_invalid");
      }
      const projection = projectEcr001Wp15GenerationRequest({
        lane: "shared_long_history",
        serializedRequest: raw,
      });
      if (projection.status !== "projected") {
        throw new Error("ecr001_wp15_shared_long_tool_projection_invalid");
      }
      const ordinal = state.generationCalls;
      state.generationCalls += 1;
      state.generations.push(projection.kind);
      const inputTokens = countTokens[state.countCalls - 1];
      if (inputTokens === undefined) {
        throw new Error(
          "ecr001_wp15_shared_long_tool_generation_count_missing",
        );
      }
      const responseId = `resp_wp15_shared_long_tool_${randomUUID()}`;
      if (ordinal === 0) {
        if (
          projection.kind !== "native_summary" ||
          !isRecord(parsed.text) ||
          !isRecord(parsed.text.format) ||
          parsed.text.format.type !== "text"
        ) {
          throw new Error("ecr001_wp15_shared_long_tool_summary_shape_invalid");
        }
        const summary =
          "Maya 提過一個較早的見面提議；後續訊息有補充背景，兩人仍未有共識。";
        state.summaryText = summary;
        state.summaryOutputOmittedProposal = !summary.includes(
          material.proposal.text,
        );
        if (!state.summaryOutputOmittedProposal) {
          throw new Error(
            "ecr001_wp15_shared_long_tool_summary_contains_proposal",
          );
        }
        return textResponse(request.url, {
          id: responseId,
          text: summary,
          inputTokens,
          outputTokens: 120,
        });
      }
      if (
        projection.kind !== "native_reply" ||
        projection.outputTokenLimit !== 800
      ) {
        throw new Error("ecr001_wp15_shared_long_tool_reply_shape_invalid");
      }
      if (ordinal === 1) {
        state.toolCalls.push(
          Object.freeze({ name: "search_history", callId: searchCallId }),
        );
        return functionCallResponse(request.url, {
          id: responseId,
          callId: searchCallId,
          name: "search_history",
          args: { query: searchQuery, cursor: null },
        });
      }
      const proposal = assertProposalSource(parsed);
      const { outputs } = toolCallsAndOutputs(parsed);
      if (
        ordinal === 2 &&
        (mode === "publish_after_read" || mode === "capacity_after_read")
      ) {
        const revision = searchProposalRevision(outputs, proposal);
        if (state.proposalRevision !== revision) {
          throw new Error(
            "ecr001_wp15_shared_long_tool_search_revision_changed",
          );
        }
        state.toolCalls.push(
          Object.freeze({ name: "read_source", callId: readCallId }),
        );
        return functionCallResponse(request.url, {
          id: responseId,
          callId: readCallId,
          name: "read_source",
          args: { sourceId: proposal.sourceId, revision: null, cursor: null },
        });
      }
      if (ordinal === 2 && mode === "unknown_after_search") {
        const revision = searchProposalRevision(outputs, proposal);
        if (
          state.proposalRevision !== revision ||
          outputs.length !== 1 ||
          outputs[0]?.callId !== searchCallId
        ) {
          throw new Error(
            "ecr001_wp15_shared_long_tool_search_result_unverified",
          );
        }
        state.transportUnknownAfterSearch = true;
        throw new Error(
          "ecr001_wp15_shared_long_synthetic_tool_transport_unknown",
        );
      }
      if (ordinal === 3 && mode === "publish_after_read") {
        const readResult = outputs.find(
          ({ callId }) => callId === readCallId,
        )?.result;
        const revision = state.proposalRevision;
        const readItem =
          readResult && Array.isArray(readResult.items)
            ? readResult.items.find(
                (item) =>
                  isRecord(item) &&
                  isRecord(item.ref) &&
                  typeof revision === "string" &&
                  item.ref.sourceId === proposal.sourceId &&
                  item.ref.revision === revision &&
                  isRecord(item.ref.author) &&
                  item.ref.author.kind === "human" &&
                  item.ref.author.actorId === proposal.speakerId &&
                  item.isExcerpt === false &&
                  item.text === proposal.text,
              )
            : undefined;
        if (!readResult || readResult.status !== "ok" || !readItem) {
          throw new Error("ecr001_wp15_shared_long_tool_exact_read_missing");
        }
        state.replyReceivedExactRead = true;
        return textResponse(request.url, {
          id: responseId,
          text: JSON.stringify({
            userVisibleText:
              publishedAnswer ??
              `原句「${proposal.text}」係 Maya 提出；Daniel 其後補充另一個選項，兩人仍未有共識。`,
            safetyCheckRequested: false,
          }),
          inputTokens,
          outputTokens: 120,
        });
      }
      throw new Error("ecr001_wp15_shared_long_tool_unexpected_generation");
    };
    return Object.freeze({ state, fetch });
  };

  const readSharedLongOperationEvidence = async (
    fixtureNamespace: string,
    operationId: string,
  ) => {
    if (!connection) throw new Error("Database connection is not initialized.");
    const [operations, artifacts, operationalBudgets, attempts] =
      await Promise.all([
        connection.pool.query<{
          operation_id: string;
          room_id: string;
          case_id: string;
          actor_user_id: string;
          source_message_id: string;
          state: string;
        }>(
          `select operation_id::text, room_id::text, case_id::text,
                actor_user_id::text, source_message_id::text, state
         from shared_runtime_operations
         where fixture_namespace = $1 and operation_id = $2::uuid`,
          [fixtureNamespace, operationId],
        ),
        connection.pool.query<{
          graph_count: string;
          node_count: string;
          attempt_count: string;
          provider_reservation_count: string;
        }>(
          `select
           (select count(*)::text from provider_operation_graphs g
             where g.fixture_namespace = $1 and g.operation_id = $2::uuid) as graph_count,
           (select count(*)::text from provider_operation_nodes n
             join provider_operation_graphs g on g.graph_id = n.graph_id
             where g.fixture_namespace = $1 and g.operation_id = $2::uuid) as node_count,
           (select count(*)::text from provider_exposure_attempts a
             join provider_operation_graphs g on g.graph_id = a.graph_id
             where g.fixture_namespace = $1 and g.operation_id = $2::uuid) as attempt_count,
           (select count(*)::text from provider_budget_reservations r
             join provider_operation_graphs g on g.graph_id = r.graph_id
             where g.fixture_namespace = $1 and g.operation_id = $2::uuid) as provider_reservation_count`,
          [fixtureNamespace, operationId],
        ),
        connection.pool.query<{
          operation_id: string;
          profile_version: string;
          environment_name: string;
          attempt_number: number;
          state: string;
          reserved_nano_usd: string;
        }>(
          `select d.operation_id::text, d.profile_version, d.environment_name,
                d.attempt_number, d.state, d.reserved_nano_usd::text
         from runtime_model_budget_decisions d
         join shared_runtime_operations o
           on o.operation_id = d.operation_id
          and o.fixture_namespace = $1
         where d.operation_id = $2::uuid
         order by d.attempt_number`,
          [fixtureNamespace, operationId],
        ),
        connection.pool.query<{
          attempt_id: string;
          client_request_id: string;
          provider_outcome: string;
          validation_outcome: string;
          publication_outcome: string;
          logical_node_key: string;
          node_purpose: string;
          purpose: string | null;
          ordinal: string | null;
          terminal_outcome_kind: string | null;
          terminal_reason: string | null;
          terminal_send_state: string | null;
        }>(
          `select a.attempt_id::text, a.client_request_id::text,
                a.provider_outcome, a.validation_outcome,
                a.publication_outcome, n.logical_node_key,
                n.purpose as node_purpose,
                admission.payload ->> 'purpose' as purpose,
                admission.payload ->> 'ordinal' as ordinal,
                e.payload ->> 'outcomeKind' as terminal_outcome_kind,
                e.payload ->> 'reason' as terminal_reason,
                e.payload -> 'observation' ->> 'sendState' as terminal_send_state
         from provider_exposure_attempts a
         join provider_operation_graphs g on g.graph_id = a.graph_id
         join provider_operation_nodes n on n.node_id = a.node_id
         left join provider_runtime_node_bindings b
           on b.fixture_namespace = a.fixture_namespace
          and b.graph_id = a.graph_id and b.node_id = a.node_id
         left join provider_runtime_attempt_events admission
           on admission.fixture_namespace = a.fixture_namespace
          and admission.attempt_id = a.attempt_id
          and admission.sequence = 0 and admission.kind = 'admission'
         left join provider_runtime_attempt_events e
           on e.fixture_namespace = a.fixture_namespace
          and e.attempt_id = a.attempt_id and e.sequence = 1 and e.kind = 'result'
         where g.fixture_namespace = $1 and g.operation_id = $2::uuid
         order by b.ordinal nulls last, a.attempt_id`,
          [fixtureNamespace, operationId],
        ),
      ]);
    return Object.freeze({
      operations: operations.rows,
      artifacts: artifacts.rows[0],
      operationalBudgets: operationalBudgets.rows,
      attempts: attempts.rows,
    });
  };

  const trackLiveSharedLongReceipt = (
    result: Awaited<ReturnType<typeof runEcr001Wp15LiveSharedLongBatch>>,
    caseId?:
      | typeof ecr001Wp15SharedLongCaseId
      | typeof ecr001Wp15SharedLongExactSourceCaseId,
  ) => {
    if (result.receiptPath) {
      liveReceiptFiles.push({
        path: resolve(repositoryRoot, result.receiptPath),
        batchId: result.batchId ?? "",
        kind: "receipt",
      });
    }
    if (result.metadataPath) {
      liveReceiptFiles.push({
        path: resolve(repositoryRoot, result.metadataPath),
        batchId: result.batchId ?? "",
        kind: "metadata",
      });
    }
    if (result.blindArtifact) {
      liveReceiptFiles.push({
        path: resolve(repositoryRoot, result.blindArtifact.path),
        batchId: result.batchId ?? "",
        kind: "blindArtifact",
        ...(caseId === undefined ? {} : { caseId }),
        sha256: result.blindArtifact.sha256,
      });
    }
  };

  const runBatchScenario = async (
    failSecondPersonalLegacyGeneration: boolean,
  ) => {
    if (!connection) throw new Error("Database connection is not initialized.");
    const activeConnection = connection;
    const suffix = randomUUID().replaceAll("-", "").slice(0, 10);
    const budget = createEcr001Wp15BudgetGate();
    const receiptDirectory = mkdtempSync(
      join(tmpdir(), "ecr001-wp15-short-batch-"),
    );
    const receiptPath = join(receiptDirectory, "batch.jsonl");
    const receipt = openEcr001Wp15BatchReceipt({
      path: receiptPath,
      batchId: `wp15-short-batch-${suffix}`,
      sourceDigest: digest("ecr-wp15-d4-short-batch/1:A2.2-material"),
    });
    temporaryPaths.push({
      directory: receiptDirectory,
      receiptPath,
      closeReceipt: () => receipt.close(),
    });

    let requestCount = 0;
    let generationCount = 0;
    let injectedTransportFailure = false;
    let longHistorySetupStarted = false;
    const requestBodies: Array<Readonly<{ url: string; body: string }>> = [];
    const providerIdentityChecks: Array<
      Readonly<{
        model: string;
        kind: "count" | "generation";
        matches: boolean;
      }>
    > = [];
    type LongHistoryProtocol = Readonly<{
      count: (body: string, request: Record<string, unknown>) => Response;
      generation: (
        body: string,
        request: Record<string, unknown>,
        ordinal: number,
      ) => Response;
    }>;
    let activeLongHistoryProtocol: LongHistoryProtocol | null = null;
    const fakeFetch: typeof globalThis.fetch = async (input, init) => {
      const request =
        input instanceof Request && init === undefined
          ? input
          : new Request(input, init);
      const url = request.url;
      const bodyText = await request.clone().text();
      requestCount += 1;
      requestBodies.push(Object.freeze({ url, body: bodyText }));
      const parsed = JSON.parse(bodyText) as unknown;
      if (
        !isRecord(parsed) ||
        (parsed.model !== personalModel && parsed.model !== sharedModel)
      ) {
        throw new Error("ecr001_wp15_short_batch_invalid_sdk_body");
      }
      providerIdentityChecks.push(
        Object.freeze({
          model: parsed.model,
          kind: url.endsWith("/responses/input_tokens")
            ? "count"
            : "generation",
          matches:
            request.headers.get("authorization") ===
              `Bearer ${d4SyntheticProviderProfile.apiKey}` &&
            request.headers.get("openai-organization") ===
              d4SyntheticProviderProfile.organization &&
            request.headers.get("openai-project") ===
              d4SyntheticProviderProfile.project,
        }),
      );
      if (url.endsWith("/responses/input_tokens")) {
        if (activeLongHistoryProtocol) {
          return activeLongHistoryProtocol.count(bodyText, parsed);
        }
        return createEcr001Wp15ShortBatchCountResponse(parsed.model, url);
      }
      if (url !== "https://api.openai.com/v1/responses") {
        throw new Error("ecr001_wp15_short_batch_unexpected_endpoint");
      }
      if (activeLongHistoryProtocol) {
        if (parsed.model !== sharedModel) {
          throw new Error("ecr001_wp15_long_history_model_mismatch");
        }
        generationCount += 1;
        return activeLongHistoryProtocol.generation(
          bodyText,
          parsed,
          generationCount - 8,
        );
      }
      const reasoning = parsed.reasoning;
      if (
        parsed.max_output_tokens !== 800 ||
        !isRecord(reasoning) ||
        reasoning.effort !==
          (parsed.model === personalModel ? "high" : "medium")
      ) {
        throw new Error("ecr001_wp15_short_batch_generation_policy_mismatch");
      }
      generationCount += 1;
      const generationIndex = generationCount;
      if (failSecondPersonalLegacyGeneration && generationIndex === 2) {
        const legacyInput =
          typeof parsed.input === "string"
            ? (JSON.parse(parsed.input) as unknown)
            : null;
        if (
          parsed.model !== personalModel ||
          !isRecord(legacyInput) ||
          legacyInput.taskId !== "AI-PRI-CONVERSE-001"
        ) {
          throw new Error("ecr001_wp15_batch_stop_target_mismatch");
        }
        injectedTransportFailure = true;
        throw new TypeError("Synthetic provider connection loss.");
      }
      const response = createEcr001Wp15ShortBatchGenerationResponse(
        parsed,
        generationIndex,
        url,
      );
      if (!failSecondPersonalLegacyGeneration && generationIndex === 1) {
        return responseWithPersonalReplyText(
          response,
          ecr001Wp15PersonalAssistantAnchorSyntheticQuestions.legacy,
          url,
        );
      }
      if (!failSecondPersonalLegacyGeneration && generationIndex === 3) {
        return responseWithPersonalReplyText(
          response,
          ecr001Wp15PersonalAssistantAnchorSyntheticQuestions.ecr,
          url,
        );
      }
      return response;
    };

    const now = new Date("2026-11-13T09:00:00.000Z");
    const providerConfiguration = failSecondPersonalLegacyGeneration
      ? null
      : createEcr001Wp15ShortBatchProviderConfiguration({
          databaseUrl: databaseEnvironment.DATABASE_URL,
          suffix,
          providerProfile: d4SyntheticProviderProfile,
          outboundFetchProfiles: d4OutboundFetchProfiles,
        });
    if (providerConfiguration) {
      expect(() =>
        createEcr001Wp15ShortBatchProviderConfiguration({
          databaseUrl: databaseEnvironment.DATABASE_URL,
          suffix,
          providerProfile: d4SyntheticProviderProfile,
          outboundFetchProfiles: {
            personal: { model: personalModel, reasoningEffort: "medium" },
            shared: d4OutboundFetchProfiles.shared,
          },
        }),
      ).toThrow("ecr001_wp15_short_batch_provider_model_pair_rejected");
      expect(requestCount).toBe(0);
      expect(generationCount).toBe(0);
    }
    const configuration =
      providerConfiguration?.configuration ??
      createEcr001Wp15ShortBatchSyntheticConfiguration({
        databaseUrl: databaseEnvironment.DATABASE_URL,
        suffix,
      });
    const outboundFetch = createEcr001Wp15OutboundFetch({
      downstreamFetch: fakeFetch,
      profiles:
        providerConfiguration?.outboundFetchProfiles ?? d4OutboundFetchProfiles,
    });
    const countBoundary = createEcr001Wp15HardenedLegacyCountBoundary({
      environment: Object.freeze({}),
      profile: providerConfiguration?.providerProfile ?? {
        credentialProfileKey: "ecr001_wp15_short_batch_synthetic",
        apiKey: "synthetic-ecr001-wp15-short-batch-count-key",
        organization: null,
        project: null,
        timeoutMs: 5_000,
      },
      fetch: outboundFetch,
    });
    const setup = await createEcr001Wp15ShortBatchSetup({
      connection: activeConnection,
      environmentSource: process.env,
      suffix,
      clock: now,
      configuration,
      guardedFetch: outboundFetch,
      budget,
      receipt,
      countBoundary,
      providerCallCount: () => generationCount,
      ...(!failSecondPersonalLegacyGeneration
        ? { personalMaterial: ecr001Wp15PersonalAssistantAnchorMaterial }
        : {}),
    });
    const {
      personalPair,
      personalExecutors,
      personalLegacy: legacyPersonal,
      personalNative: nativePersonal,
      sharedLegacy,
      sharedNative,
    } = setup;
    const sharedLegacyUpstreamGuard: Ecr001Wp15SharedPairLegacyUpstreamGuard =
      async (_request, transport) => transport();

    const result = await runEcr001Wp15ShortBatch({
      budget,
      receipt,
      personalPair,
      personalExecutors,
      sharedLegacy,
      sharedNative,
      sharedLegacyCountBoundary: countBoundary,
      sharedLegacyUpstreamGuard,
      providerCallCount: () => generationCount,
    });
    const fullBatchResult = await runEcr001Wp15FullBatch({
      shortBatch: result,
      runLongHistory: async () => {
        if (result.status !== "completed") {
          throw new Error(
            JSON.stringify({
              status: result.status,
              stoppedAfter: result.stoppedAfter,
              slots: [
                result.personalLegacy.first,
                result.personalLegacy.second,
                result.personalEcr.first,
                result.personalEcr.second,
                result.sharedLegacy.first,
                result.sharedLegacy.second,
                result.sharedEcr.first,
                result.sharedEcr.second,
              ].map(({ slotId, status, reason }) => ({
                slotId,
                status,
                reason,
              })),
              budget: {
                status: result.budget.status,
                countCallsStarted: result.budget.countCallsStarted,
              },
            }),
          );
        }
        const legacyThreadPage = await legacyPersonal.service.getThreadPage(
          legacyPersonal.owner.id,
          legacyPersonal.thread.id,
        );
        const nativeThreadPage = await nativePersonal.service.getThreadPage(
          nativePersonal.owner.id,
          nativePersonal.thread.id,
        );
        const humanMessages = (messages: typeof legacyThreadPage.messages) =>
          messages
            .filter((message) => message.authorType === "human")
            .map((message) => message.content);
        expect(humanMessages(legacyThreadPage.messages)).toEqual([
          ecr001Wp15PersonalAssistantAnchorMaterial.first,
          ecr001Wp15PersonalAssistantAnchorMaterial.followup,
        ]);
        expect(humanMessages(nativeThreadPage.messages)).toEqual([
          ecr001Wp15PersonalAssistantAnchorMaterial.first,
          ecr001Wp15PersonalAssistantAnchorMaterial.followup,
        ]);
        const completedSlots = [
          result.personalLegacy.first,
          result.personalLegacy.second,
          result.personalEcr.first,
          result.personalEcr.second,
          result.sharedLegacy.first,
          result.sharedLegacy.second,
          result.sharedEcr.first,
          result.sharedEcr.second,
        ];
        expect(result.status).toBe("completed");
        expect(result.stoppedAfter).toBeNull();
        const legacyFirstReply = result.personalLegacy.first;
        const ecrFirstReply = result.personalEcr.first;
        if (
          legacyFirstReply.status !== "published" ||
          ecrFirstReply.status !== "published"
        ) {
          throw new Error("ecr001_wp15_personal_first_reply_not_published");
        }
        expect(legacyFirstReply.replyText).toBe(
          ecr001Wp15PersonalAssistantAnchorSyntheticQuestions.legacy,
        );
        expect(ecrFirstReply.replyText).toBe(
          ecr001Wp15PersonalAssistantAnchorSyntheticQuestions.ecr,
        );
        expect(legacyFirstReply.replyText).not.toBe(ecrFirstReply.replyText);
        expect(completedSlots.map(({ status }) => status)).toEqual(
          Array.from({ length: 8 }, () => "published"),
        );
        expect(completedSlots.every((slot) => slot.replayNoIo)).toBe(true);
        expect(completedSlots.every((slot) => slot.replyText?.trim())).toBe(
          true,
        );
        expect(
          completedSlots
            .slice(0, 4)
            .every((slot) => slot.operationId && slot.sourceId),
        ).toBe(true);
        expect(
          completedSlots
            .slice(4)
            .every(
              (slot) =>
                slot.operationId && slot.sourceId && slot.outputSourceId,
            ),
        ).toBe(true);
        expect(
          new Set(
            completedSlots
              .map(({ operationId }) => operationId)
              .filter(Boolean),
          ).size,
        ).toBe(8);
        expect(completedSlots[1]?.priorReplyObserved).toBeTypeOf("boolean");
        expect(completedSlots[3]?.priorReplyObserved).toBe(true);
        expect(completedSlots[5]?.priorReplyObserved).toBe(true);
        expect(completedSlots[7]?.priorReplyObserved).toBe(true);
        expect(requestCount).toBe(16);
        expect(generationCount).toBe(8);
        const generationBodies = requestBodies.filter(({ url }) =>
          url.endsWith("/responses"),
        );
        expect(
          generationBodies.map(({ body }) => {
            const parsed = JSON.parse(body) as { model: string };
            return parsed.model;
          }),
        ).toEqual([
          personalModel,
          personalModel,
          personalModel,
          personalModel,
          sharedModel,
          sharedModel,
          sharedModel,
          sharedModel,
        ]);
        const nativePersonalFollowupBody = generationBodies[3]?.body;
        if (!nativePersonalFollowupBody || !ecrFirstReply.outputSourceId) {
          throw new Error("ecr001_wp15_personal_native_followup_wire_missing");
        }
        const nativePersonalFollowup: unknown = JSON.parse(
          nativePersonalFollowupBody,
        );
        const nativeFollowupContainsPublishedReply =
          isRecord(nativePersonalFollowup) &&
          Array.isArray(nativePersonalFollowup.input) &&
          nativePersonalFollowup.input.some((item) => {
            if (
              !isRecord(item) ||
              item.type !== "message" ||
              item.role !== "assistant" ||
              typeof item.content !== "string"
            ) {
              return false;
            }
            let envelope: unknown;
            try {
              envelope = JSON.parse(item.content) as unknown;
            } catch {
              return false;
            }
            return (
              isRecord(envelope) &&
              envelope.kind === "assistant_message" &&
              envelope.sourceId === ecrFirstReply.outputSourceId &&
              envelope.text === ecrFirstReply.replyText
            );
          });
        expect(nativeFollowupContainsPublishedReply).toBe(true);
        const sharedGenerationBodies = generationBodies.filter(({ body }) =>
          body.includes(sharedModel),
        );
        expect(sharedGenerationBodies).toHaveLength(4);
        expect(
          sharedGenerationBodies.every(
            ({ body }) =>
              body.includes(ecr001Wp15ShortBatchSharedPrompts.ordinaryMaya) &&
              body.includes(ecr001Wp15ShortBatchSharedPrompts.ordinaryDaniel),
          ),
        ).toBe(true);
        expect(result.budget.status).toBe("ready");
        expect(result.budget.countCallsStarted).toBe(8);
        expect(
          result.budget.countedInputs.map(({ slotId, inputTokens }) => [
            slotId,
            inputTokens,
          ]),
        ).toEqual([
          ["personal_legacy_1", 73],
          ["personal_legacy_2", 73],
          ["personal_ecr_1", 73],
          ["personal_ecr_2", 73],
          ["shared_legacy_1", 120],
          ["shared_legacy_2", 120],
          ["shared_ecr_1", 120],
          ["shared_ecr_2", 120],
        ]);
        const receiptRecords = readFileSync(receiptPath, "utf8")
          .trimEnd()
          .split("\n")
          .map((line) => JSON.parse(line) as Record<string, unknown>);
        expect(receiptRecords).toHaveLength(17);
        expect(
          receiptRecords
            .filter((record) => record.event === "generation_reserved")
            .map((record) => record.slotId),
        ).toEqual(result.budget.generatedSlots);
        expect(
          requestBodies
            .filter(({ url }) => url.endsWith("/responses"))
            .filter(
              ({ body }) =>
                body.includes("MAYA_PRIVATE_SOURCE_") ||
                body.includes("DANIEL_PRIVATE_SOURCE_"),
            ),
        ).toHaveLength(0);

        longHistorySetupStarted = true;
        const { fixture: longFixture, lane: longNative } =
          await setup.createLongHistoryLane();
        const oldAgreementText =
          "舊約定原文：星期四晚上八點，在青杉站北門集合。";
        const longHistoryEntries = [
          { actorId: longFixture.maya.id, text: oldAgreementText },
          ...Array.from({ length: 6 }, (_, index) => ({
            actorId:
              index % 2 === 0 ? longFixture.daniel.id : longFixture.maya.id,
            text: `Ordinary shared history ${index + 1} ${suffix}: ${"Earlier verified project facts remain available across turns. ".repeat(25)}`,
          })),
        ];
        let longRoom = await longNative.roomService.getRoom(
          longFixture.maya.id,
          longFixture.caseId,
        );
        let oldAgreementSourceId: string | null = null;
        for (const [index, entry] of longHistoryEntries.entries()) {
          const current = await longNative.roomService.getRoom(
            entry.actorId,
            longFixture.caseId,
          );
          const messageId = randomUUID();
          await longNative.roomService.sendMessage(
            entry.actorId,
            longFixture.caseId,
            {
              text: entry.text,
              clientMessageId: messageId,
              expectedRoomVersion: current.roomVersion,
              idempotencyKey: `batch-sharedlong-history-${index}-${suffix}`,
            },
          );
          if (index === 0) oldAgreementSourceId = messageId;
        }
        longRoom = await longNative.roomService.getRoom(
          longFixture.daniel.id,
          longFixture.caseId,
        );
        if (!oldAgreementSourceId) {
          throw new Error("ecr001_wp15_long_history_anchor_missing");
        }
        const oldAgreementSource = longRoom.messages.find(
          ({ id }) => id === oldAgreementSourceId,
        );
        if (
          oldAgreementSource?.authorType !== "human" ||
          oldAgreementSource.authorUserId !== longFixture.maya.id ||
          oldAgreementSource.text !== oldAgreementText
        ) {
          throw new Error("ecr001_wp15_long_history_anchor_unverified");
        }
        const oldAgreementVersion = String(oldAgreementSource.version);
        const speakerByActor = createSharedSpeakerProjection([
          longFixture.maya.id,
          longFixture.daniel.id,
        ]);
        const mayaSpeaker = speakerByActor?.get(longFixture.maya.id);
        if (!mayaSpeaker) {
          throw new Error("ecr001_wp15_long_history_speakers_unavailable");
        }
        const longCountMeasurements: Array<Readonly<{ inputTokens: number }>> =
          [];
        const searchCallId = randomUUID();
        const readCallId = randomUUID();
        let selectedSourceRef: Readonly<{
          sourceId: string;
          revision: string;
          cursor: null;
          authorActorId: string;
        }> | null = null;
        let readSourceText: string | null = null;
        const longHistorySummary =
          "Maya established an earlier agreement. Later messages contain additional background.";
        const typedOutputTextFormat =
          longNative.runtime.descriptor.providerProfiles.reply.profile
            .modelProfile.responseFormat;
        const longRequestItems = (body: string) => {
          const parsed: unknown = JSON.parse(body);
          if (!isRecord(parsed) || !Array.isArray(parsed.input)) {
            throw new Error("ecr001_wp15_long_history_input_missing");
          }
          return parsed.input.filter(isRecord);
        };
        const longToolOutput = (body: string, callId: string) => {
          const output = longRequestItems(body).find(
            (item) =>
              item.type === "function_call_output" && item.call_id === callId,
          );
          if (!output || typeof output.output !== "string") {
            throw new Error("ecr001_wp15_long_history_tool_output_missing");
          }
          const result: unknown = JSON.parse(output.output);
          if (!isRecord(result)) {
            throw new Error("ecr001_wp15_long_history_tool_output_invalid");
          }
          return result;
        };
        const longToolResponse = (
          model: string,
          responseId: string,
          callId: string,
          name: "search_history" | "read_source",
          arguments_: Readonly<Record<string, unknown>>,
        ) =>
          responseJson(
            {
              id: responseId,
              object: "response",
              status: "completed",
              model,
              output: [
                {
                  id: `fc_${responseId}`,
                  type: "function_call",
                  status: "completed",
                  call_id: callId,
                  name,
                  arguments: JSON.stringify(arguments_),
                },
              ],
              usage: null,
            },
            "https://api.openai.com/v1/responses",
          );
        const longTextResponse = (
          model: string,
          responseId: string,
          text: string,
          inputTokens: number,
        ) =>
          responseJson(
            {
              id: responseId,
              object: "response",
              status: "completed",
              model,
              output: [
                {
                  id: `msg_${responseId}`,
                  type: "message",
                  status: "completed",
                  role: "assistant",
                  content: [{ type: "output_text", text, annotations: [] }],
                },
              ],
              usage: {
                input_tokens: inputTokens,
                input_tokens_details: { cached_tokens: 0 },
                output_tokens: 32,
                output_tokens_details: { reasoning_tokens: 0 },
                total_tokens: inputTokens + 32,
              },
            },
            "https://api.openai.com/v1/responses",
          );

        activeLongHistoryProtocol = {
          count: (body, request) => {
            if (
              request.model !== sharedModel ||
              longCountMeasurements.length >= 5
            ) {
              throw new Error("ecr001_wp15_long_history_count_scope_rejected");
            }
            const inputTokens = Buffer.byteLength(body, "utf8") + 512;
            longCountMeasurements.push({ inputTokens });
            return responseJson(
              { object: "response.input_tokens", input_tokens: inputTokens },
              "https://api.openai.com/v1/responses/input_tokens",
            );
          },
          generation: (body, request, ordinal) => {
            const model = request.model;
            if (
              typeof model !== "string" ||
              ordinal < 1 ||
              ordinal > 4 ||
              request.store !== false ||
              request.service_tier !== "default"
            ) {
              throw new Error(
                "ecr001_wp15_long_history_generation_scope_rejected",
              );
            }
            const responseId = `resp_wp15_shared_long_${suffix}_${ordinal}`;
            const format = isRecord(request.text) ? request.text.format : null;
            if (ordinal === 1) {
              if (
                !isRecord(format) ||
                format.type !== "text" ||
                request.max_output_tokens !== 128
              ) {
                throw new Error(
                  "ecr001_wp15_long_history_summary_shape_invalid",
                );
              }
              return longTextResponse(
                model,
                responseId,
                longHistorySummary,
                longCountMeasurements.at(-1)?.inputTokens ?? 0,
              );
            }
            if (
              !isRecord(format) ||
              format.name !== typedOutputTextFormat ||
              request.max_output_tokens !== 800
            ) {
              throw new Error("ecr001_wp15_long_history_reply_shape_invalid");
            }
            if (ordinal === 2) {
              const currentMessages = longRequestItems(body).flatMap((item) => {
                if (
                  item.type !== "message" ||
                  item.role !== "user" ||
                  typeof item.content !== "string"
                ) {
                  return [];
                }
                const envelope: unknown = JSON.parse(item.content);
                return isRecord(envelope) && typeof envelope.text === "string"
                  ? [envelope.text]
                  : [];
              });
              expect(body).not.toContain(oldAgreementText);
              expect(currentMessages.join("\n")).not.toContain(
                oldAgreementText,
              );
              return longToolResponse(
                model,
                responseId,
                searchCallId,
                "search_history",
                { query: "舊約定原文", cursor: null },
              );
            }
            if (ordinal === 3) {
              const searchResult = longToolOutput(body, searchCallId);
              if (!Array.isArray(searchResult.items)) {
                throw new Error(
                  "ecr001_wp15_long_history_search_items_missing",
                );
              }
              const source = searchResult.items
                .filter(isRecord)
                .find((item) => {
                  const ref = item.ref;
                  return isRecord(ref) && ref.sourceId === oldAgreementSourceId;
                });
              if (
                !source ||
                !isRecord(source.ref) ||
                typeof source.ref.revision !== "string" ||
                !isRecord(source.ref.author) ||
                source.ref.author.kind !== "human" ||
                typeof source.ref.author.actorId !== "string" ||
                source.ref.author.actorId !== mayaSpeaker ||
                source.text !== oldAgreementText
              ) {
                throw new Error(
                  "ecr001_wp15_long_history_search_source_invalid",
                );
              }
              const selected = {
                sourceId: oldAgreementSourceId,
                revision: source.ref.revision,
                cursor: null,
                authorActorId: source.ref.author.actorId,
              };
              selectedSourceRef = selected;
              return longToolResponse(
                model,
                responseId,
                readCallId,
                "read_source",
                {
                  sourceId: selected.sourceId,
                  revision: selected.revision,
                  cursor: null,
                },
              );
            }
            const selected = selectedSourceRef;
            if (!selected) {
              throw new Error("ecr001_wp15_long_history_read_source_missing");
            }
            const readResult = longToolOutput(body, readCallId);
            if (!Array.isArray(readResult.items)) {
              throw new Error("ecr001_wp15_long_history_read_items_missing");
            }
            const source = readResult.items.filter(isRecord).find((item) => {
              const ref = item.ref;
              return (
                isRecord(ref) &&
                ref.sourceId === selected.sourceId &&
                ref.revision === selected.revision
              );
            });
            if (
              !source ||
              source.text !== oldAgreementText ||
              !isRecord(source.ref) ||
              !isRecord(source.ref.author) ||
              source.ref.author.actorId !== mayaSpeaker
            ) {
              throw new Error("ecr001_wp15_long_history_read_source_invalid");
            }
            readSourceText = source.text;
            return longTextResponse(
              model,
              responseId,
              JSON.stringify({
                userVisibleText: `${source.text} 呢句係 Maya 寫嘅。`,
                safetyCheckRequested: false,
              }),
              longCountMeasurements.at(-1)?.inputTokens ?? 0,
            );
          },
        };
        const longRequestStart = requestCount;
        const longGenerationStart = generationCount;
        const longVerifiedAdmissions: Ecr001Wp15NativeAdmission[] = [];
        let longResult: Awaited<ReturnType<typeof longNative.executeTurn>>;
        try {
          longResult = await longNative.executeTurn({
            actorId: longFixture.daniel.id,
            triggerText:
              "@Emorapy 請找回『舊約定原文』嗰句，逐字引返，並講係邊位寫嘅。",
            slotId: "shared_long_history_1",
            budget,
            receipt,
            onVerifiedAdmission: (admission) =>
              longVerifiedAdmissions.push(admission),
          });
        } finally {
          activeLongHistoryProtocol = null;
        }
        if (longResult.status !== "published") {
          return Object.freeze({
            status: "unknown" as const,
            reason: JSON.stringify({
              status: longResult.status,
              reason: longResult.reason,
              countCalls: budget.snapshot().countCallsStarted,
              countMeasurements: longCountMeasurements.map(
                ({ inputTokens }) => inputTokens,
              ),
              generationCalls: generationCount - longGenerationStart,
            }),
            usedSlots: ecr001Wp15LongHistorySlotIds.filter((slotId) =>
              budget.snapshot().generatedSlots.includes(slotId),
            ),
          });
        }
        expect(longResult.replayNoIo).toBe(true);
        expect(longResult.requestsUsed).toBe(9);
        expect(longResult.replyText).toBe(
          `${oldAgreementText} 呢句係 Maya 寫嘅。`,
        );
        expect(readSourceText).toBe(oldAgreementText);
        expect(longCountMeasurements).toHaveLength(5);
        expect(longCountMeasurements[0]?.inputTokens).toBeGreaterThan(12_000);
        expect(
          longCountMeasurements
            .slice(1)
            .every(
              ({ inputTokens }) =>
                Number.isSafeInteger(inputTokens) && inputTokens <= 12_000,
            ),
        ).toBe(true);
        expect(
          longVerifiedAdmissions.map(({ evidence }) => evidence.slotId),
        ).toEqual([
          "shared_long_history_1",
          "shared_long_history_2",
          "shared_long_history_3",
          "shared_long_history_4",
        ]);
        expect(
          longVerifiedAdmissions.map(({ evidence }) => evidence.operationId),
        ).toEqual(Array.from({ length: 4 }, () => longResult.operationId));
        expect(generationCount - longGenerationStart).toBe(4);
        expect(requestCount - longRequestStart).toBe(9);

        const [mayaLongRoom, danielLongRoom] = await Promise.all([
          longNative.roomService.getRoom(
            longFixture.maya.id,
            longFixture.caseId,
          ),
          longNative.roomService.getRoom(
            longFixture.daniel.id,
            longFixture.caseId,
          ),
        ]);
        for (const room of [mayaLongRoom, danielLongRoom]) {
          const trigger = room.messages.find(
            ({ id }) => id === longResult.triggerId,
          );
          const published = room.messages.find(
            ({ id }) => id === longResult.outputMessageId,
          );
          expect(trigger).toMatchObject({
            authorType: "human",
            authorUserId: longFixture.daniel.id,
            facilitatorRequestStatus: "published",
          });
          expect(published).toMatchObject({
            authorType: "shared_facilitator",
            text: `${oldAgreementText} 呢句係 Maya 寫嘅。`,
          });
        }
        for (const { actorId, room } of [
          { actorId: longFixture.maya.id, room: mayaLongRoom },
          { actorId: longFixture.daniel.id, room: danielLongRoom },
        ]) {
          for (const message of room.messages) {
            if (message.authorType === "human") {
              expect(message.isCurrentUser).toBe(
                message.authorUserId === actorId,
              );
            }
          }
        }
        const stableMessages = (room: typeof mayaLongRoom) =>
          room.messages.map(({ isCurrentUser, ...message }) => {
            expect(typeof isCurrentUser).toBe("boolean");
            return message;
          });
        expect(stableMessages(mayaLongRoom)).toEqual(
          stableMessages(danielLongRoom),
        );

        const checkpointRows = await activeConnection.pool.query<{
          revision: string;
          through_seq: string;
          summary: string;
          prefix_digest: string;
          source_refs: unknown;
        }>(
          `select revision::text as revision,
              through_seq::text as through_seq,
              summary,
              prefix_digest,
              source_refs
         from shared_runtime_checkpoints
        where fixture_namespace = $1 and room_id = $2::uuid
          and runtime_revision = $3 and policy_revision = $4`,
          [
            longFixture.fixtureNamespace,
            longRoom.roomId,
            longNative.runtime.admission.runtimeRevision,
            longNative.runtime.admission.policyRevision,
          ],
        );
        expect(checkpointRows.rows).toHaveLength(1);
        expect(checkpointRows.rows[0]).toMatchObject({
          revision: "1",
          summary: longHistorySummary,
        });
        expect(checkpointRows.rows[0]?.through_seq).toMatch(/^\d+$/);
        expect(checkpointRows.rows[0]?.prefix_digest).toMatch(/^[a-f0-9]{64}$/);
        const checkpointRefs = checkpointRows.rows[0]?.source_refs;
        if (!Array.isArray(checkpointRefs)) {
          throw new Error("ecr001_wp15_long_history_checkpoint_refs_missing");
        }
        expect(
          checkpointRefs
            .filter(isRecord)
            .find(
              (ref) =>
                ref.sourceId === oldAgreementSourceId &&
                ref.revision === oldAgreementVersion &&
                isRecord(ref.author) &&
                ref.author.kind === "human" &&
                ref.author.actorId === longFixture.maya.id,
            ),
        ).toBeDefined();

        expect(requestCount).toBe(25);
        expect(generationCount).toBe(12);
        expect(providerIdentityChecks).toHaveLength(25);
        expect(
          providerIdentityChecks
            .filter(({ matches }) => !matches)
            .map(({ model, kind }) => ({ model, kind })),
        ).toEqual([]);
        expect([
          configuration.personalLegacy.environment.MODEL_TIMEOUT_MS,
          configuration.personalNative.environment.MODEL_TIMEOUT_MS,
          String(configuration.sharedLegacy.configuration.MODEL_TIMEOUT_MS),
          configuration.sharedNative.runtimeEnvironment.MODEL_TIMEOUT_MS,
          configuration.sharedLongNative.runtimeEnvironment.MODEL_TIMEOUT_MS,
        ]).toEqual(Array.from({ length: 5 }, () => "25000"));
        const personalPolicy = parsePrivateConversationRuntimeEnvironment(
          configuration.personalNative.environment,
        );
        if (personalPolicy.mode !== "ecr_v1") {
          throw new Error("ecr001_wp15_personal_native_policy_missing");
        }
        const sharedPolicy = parseSharedConversationRuntimeDeploymentPolicy(
          configuration.sharedNative.deploymentPolicy,
        );
        const longSharedPolicy = parseSharedConversationRuntimeDeploymentPolicy(
          configuration.sharedLongNative.deploymentPolicy,
        );
        expect([
          [
            personalPolicy.policy.leaseDurationMs,
            personalPolicy.policy.costExposure.inputNanoUsdCeilingPerToken,
            personalPolicy.policy.costExposure.outputNanoUsdCeilingPerToken,
          ],
          [
            sharedPolicy.leaseDurationMs,
            sharedPolicy.costExposure.inputNanoUsdCeilingPerToken,
            sharedPolicy.costExposure.outputNanoUsdCeilingPerToken,
          ],
          [
            longSharedPolicy.leaseDurationMs,
            longSharedPolicy.costExposure.inputNanoUsdCeilingPerToken,
            longSharedPolicy.costExposure.outputNanoUsdCeilingPerToken,
          ],
        ]).toEqual([
          [
            90_000,
            ecr001Wp15BudgetLimits.inputNanoUsdPerToken[personalModel],
            ecr001Wp15BudgetLimits.outputNanoUsdPerToken[personalModel],
          ],
          [
            90_000,
            ecr001Wp15BudgetLimits.inputNanoUsdPerToken[sharedModel],
            ecr001Wp15BudgetLimits.outputNanoUsdPerToken[sharedModel],
          ],
          [
            270_000,
            ecr001Wp15BudgetLimits.inputNanoUsdPerToken[sharedModel],
            ecr001Wp15BudgetLimits.outputNanoUsdPerToken[sharedModel],
          ],
        ]);
        const finalBudget = budget.snapshot();
        expect(finalBudget.status).toBe("ready");
        expect(finalBudget.countCallsStarted).toBe(13);
        expect(finalBudget.generatedSlots).toHaveLength(12);
        expect(
          finalBudget.countedInputs.slice(8).map(({ slotId }) => slotId),
        ).toEqual([
          "shared_long_history_1",
          "shared_long_history_1",
          "shared_long_history_2",
          "shared_long_history_3",
          "shared_long_history_4",
        ]);
        expect(finalBudget.generatedSlots.slice(8)).toEqual([
          "shared_long_history_1",
          "shared_long_history_2",
          "shared_long_history_3",
          "shared_long_history_4",
        ]);
        const finalReceiptRecords = readFileSync(receiptPath, "utf8")
          .trimEnd()
          .split("\n")
          .map((line) => JSON.parse(line) as Record<string, unknown>);
        expect(finalReceiptRecords).toHaveLength(25);
        expect(
          finalReceiptRecords
            .filter((record) => record.event === "generation_reserved")
            .map((record) => record.slotId),
        ).toEqual(finalBudget.generatedSlots);
        return Object.freeze({
          status: "published" as const,
          reason: null,
          usedSlots: ecr001Wp15LongHistorySlotIds.filter((slotId) =>
            finalBudget.generatedSlots.includes(slotId),
          ),
        });
      },
    });
    if (failSecondPersonalLegacyGeneration) {
      expect(injectedTransportFailure).toBe(true);
      expect(fullBatchResult.status).toBe("stopped");
      expect(fullBatchResult.shortBatch.status).toBe("stopped");
      expect(fullBatchResult.shortBatch.stoppedAfter?.slotId).toBe(
        "personal_legacy_2",
      );
      expect(fullBatchResult.shortBatch.personalLegacy.first.status).toBe(
        "published",
      );
      expect(fullBatchResult.shortBatch.personalLegacy.second).toMatchObject({
        slotId: "personal_legacy_2",
        status: "unknown",
      });
      expect(
        [
          fullBatchResult.shortBatch.personalEcr.first,
          fullBatchResult.shortBatch.personalEcr.second,
          fullBatchResult.shortBatch.sharedLegacy.first,
          fullBatchResult.shortBatch.sharedLegacy.second,
          fullBatchResult.shortBatch.sharedEcr.first,
          fullBatchResult.shortBatch.sharedEcr.second,
        ].map(({ status }) => status),
      ).toEqual(Array.from({ length: 6 }, () => "not_run"));
      expect(fullBatchResult.longHistory).toMatchObject({
        status: "not_run",
        reason: "batch_stopped_after_personal_legacy_2",
        usedSlots: [],
        notRunSlots: ecr001Wp15LongHistorySlotIds,
      });
      expect(longHistorySetupStarted).toBe(false);
      expect(requestCount).toBe(4);
      expect(generationCount).toBe(2);

      const stoppedBudget = fullBatchResult.shortBatch.budget;
      expect(stoppedBudget.status).toBe("stopped");
      expect(stoppedBudget.countCallsStarted).toBe(2);
      expect(
        stoppedBudget.countedInputs.map(({ slotId, inputTokens }) => [
          slotId,
          inputTokens,
        ]),
      ).toEqual([
        ["personal_legacy_1", 73],
        ["personal_legacy_2", 73],
      ]);
      expect(stoppedBudget.generatedSlots).toEqual([
        "personal_legacy_1",
        "personal_legacy_2",
      ]);
      expect(
        requestBodies.map(({ url, body }) => [
          url.endsWith("/responses/input_tokens") ? "count" : "generation",
          (JSON.parse(body) as { model: string }).model,
        ]),
      ).toEqual([
        ["count", personalModel],
        ["generation", personalModel],
        ["count", personalModel],
        ["generation", personalModel],
      ]);

      const firstLegacy = fullBatchResult.shortBatch.personalLegacy.first;
      if (!firstLegacy.sourceId || !firstLegacy.operationId) {
        throw new Error("ecr001_wp15_batch_stop_first_identity_missing");
      }
      const firstReadback = await readEcr001Wp15PersonalPairPublication({
        database: activeConnection.database,
        service: legacyPersonal.service,
        fixtureNamespace: legacyPersonal.fixtureNamespace,
        ownerId: legacyPersonal.owner.id,
        threadId: legacyPersonal.thread.id,
        sourceMessageId: firstLegacy.sourceId,
        sourceMessageText: ecr001Wp15PersonalPairPrompts.first,
        operationId: firstLegacy.operationId,
      });
      if (firstReadback.status !== "published") {
        throw new Error("ecr001_wp15_batch_stop_first_readback_missing");
      }
      expect(firstReadback.replyText).toBe(firstLegacy.replyText);

      const secondPage = await legacyPersonal.service.getThreadPage(
        legacyPersonal.owner.id,
        legacyPersonal.thread.id,
      );
      const secondHumanMessages = secondPage.messages.filter(
        (message) =>
          message.authorType === "human" &&
          message.content === ecr001Wp15PersonalPairPrompts.followup,
      );
      expect(secondHumanMessages).toHaveLength(1);
      const secondHuman = secondHumanMessages[0];
      if (!secondHuman) {
        throw new Error("ecr001_wp15_batch_stop_second_source_missing");
      }
      const secondFailureRows = await activeConnection.pool.query<{
        run_id: string;
        source_message_id: string;
        status: string;
        failure_kind: string | null;
        publication_count: string;
      }>(
        `select run.id as run_id,
                run.source_message_id,
                run.status,
                run.failure_kind,
                count(publication.id)::text as publication_count
           from private_model_runs run
           join private_messages source
             on source.fixture_namespace = run.fixture_namespace
            and source.owner_user_id = run.owner_user_id
            and source.thread_id = run.thread_id
            and source.id = run.source_message_id
           left join private_messages publication
             on publication.fixture_namespace = run.fixture_namespace
            and publication.owner_user_id = run.owner_user_id
            and publication.thread_id = run.thread_id
            and publication.model_run_id = run.id
            and publication.author_type = 'private_ai'
          where run.fixture_namespace = $1
            and run.owner_user_id = $2::uuid
            and run.thread_id = $3::uuid
            and run.task_id = 'AI-PRI-CONVERSE-001'
            and run.source_message_id = $4::uuid
            and source.id = $4::uuid
            and source.author_type = 'human'
          group by run.id, run.source_message_id, run.status, run.failure_kind`,
        [
          legacyPersonal.fixtureNamespace,
          legacyPersonal.owner.id,
          legacyPersonal.thread.id,
          secondHuman.id,
        ],
      );
      expect(secondFailureRows.rows).toHaveLength(1);
      expect(secondFailureRows.rows[0]).toMatchObject({
        source_message_id: secondHuman.id,
        status: "withheld",
        publication_count: "0",
      });
      expect(secondFailureRows.rows[0]?.failure_kind).toBe("delivery_unknown");
      expect(secondPage.latestRun).toMatchObject({
        id: secondFailureRows.rows[0]?.run_id,
        sourceMessageId: secondHuman.id,
        status: "withheld",
        failureKind: secondFailureRows.rows[0]?.failure_kind,
      });

      const stoppedReceiptRecords = readFileSync(receiptPath, "utf8")
        .trimEnd()
        .split("\n")
        .map((line) => JSON.parse(line) as Record<string, unknown>);
      expect(stoppedReceiptRecords).toHaveLength(5);
      expect(
        stoppedReceiptRecords
          .filter((record) => record.event === "generation_reserved")
          .map((record) => record.slotId),
      ).toEqual(["personal_legacy_1", "personal_legacy_2"]);
      expect(
        stoppedReceiptRecords
          .filter((record) => record.event === "generation_result")
          .map((record) => [record.slotId, record.outcome]),
      ).toEqual([
        ["personal_legacy_1", "completed"],
        ["personal_legacy_2", "unknown"],
      ]);
      return;
    }
    expect(fullBatchResult.status).toBe("completed");
    expect(fullBatchResult.longHistory.status).toBe("published");
    expect(fullBatchResult.longHistory.usedSlots).toEqual(
      ecr001Wp15LongHistorySlotIds,
    );
    expect(fullBatchResult.longHistory.notRunSlots).toEqual([]);
    expect(longHistorySetupStarted).toBe(true);
  };

  it(
    "publishes eight short turns and one long Shared history turn under one budget and receipt",
    { timeout: 15_000 },
    async () => runBatchScenario(false),
  );
  it("stops the full synthetic batch when the second Personal legacy generation is unknown", async () =>
    runBatchScenario(true));

  it("publishes the Personal revision pair from each lane's own first reply", async () => {
    if (!connection) throw new Error("Database connection is not initialized.");
    const activeConnection = connection;
    const suffix = randomUUID().replaceAll("-", "").slice(0, 10);
    const batchId = `wp15-personal-revision-${suffix}`;
    const receiptDirectory = mkdtempSync(
      join(tmpdir(), "ecr001-wp15-personal-revision-"),
    );
    const receiptPath = join(receiptDirectory, "batch.jsonl");
    const receipt = openEcr001Wp15BatchReceipt({
      path: receiptPath,
      batchId,
      sourceDigest: digest(
        JSON.stringify({
          caseId: "personal_assistant_revision",
          material: ecr001Wp15PersonalAssistantRevisionMaterial,
        }),
      ),
    });
    temporaryPaths.push({
      directory: receiptDirectory,
      receiptPath,
      closeReceipt: () => receipt.close(),
    });

    const providerConfiguration =
      createEcr001Wp15ShortBatchProviderConfiguration({
        databaseUrl: databaseEnvironment.DATABASE_URL,
        suffix,
        providerProfile: d4SyntheticProviderProfile,
        outboundFetchProfiles: d4OutboundFetchProfiles,
      });
    const generationReplies = [
      ecr001Wp15PersonalAssistantRevisionSyntheticReplies.legacyFirst,
      ecr001Wp15PersonalAssistantRevisionSyntheticReplies.legacyFollowup,
      ecr001Wp15PersonalAssistantRevisionSyntheticReplies.ecrFirst,
      ecr001Wp15PersonalAssistantRevisionSyntheticReplies.ecrFollowup,
    ];
    const requests: Array<Readonly<{ url: string; body: string }>> = [];
    const identityChecks: boolean[] = [];
    let countCalls = 0;
    let generationCalls = 0;
    const fakeFetch: typeof globalThis.fetch = async (input, init) => {
      const request =
        input instanceof Request && init === undefined
          ? input
          : new Request(input, init);
      const body = await request.clone().text();
      const parsed = JSON.parse(body) as unknown;
      if (!isRecord(parsed) || parsed.model !== personalModel) {
        throw new Error("ecr001_wp15_personal_revision_request_invalid");
      }
      requests.push(Object.freeze({ url: request.url, body }));
      identityChecks.push(
        request.headers.get("authorization") ===
          `Bearer ${d4SyntheticProviderProfile.apiKey}` &&
          request.headers.get("openai-organization") ===
            d4SyntheticProviderProfile.organization &&
          request.headers.get("openai-project") ===
            d4SyntheticProviderProfile.project,
      );
      if (request.url.endsWith("/responses/input_tokens")) {
        countCalls += 1;
        return createEcr001Wp15ShortBatchCountResponse(
          personalModel,
          request.url,
        );
      }
      if (request.url !== "https://api.openai.com/v1/responses") {
        throw new Error("ecr001_wp15_personal_revision_endpoint_invalid");
      }
      generationCalls += 1;
      const replyText = generationReplies[generationCalls - 1];
      if (replyText === undefined) {
        throw new Error("ecr001_wp15_personal_revision_extra_generation");
      }
      return createEcr001Wp15ShortBatchGenerationResponse(
        parsed,
        generationCalls,
        request.url,
        { replyText },
      );
    };
    const providerObservation = createEcr001Wp15ShortProviderObservation({
      downstreamFetch: fakeFetch,
    });

    const result = await executeEcr001Wp15PersonalShortBatch({
      connection: activeConnection,
      environmentSource: process.env,
      databaseUrl: databaseEnvironment.DATABASE_URL,
      suffix,
      clock: new Date("2026-11-13T09:00:00.000Z"),
      receipt,
      providerProfile: d4SyntheticProviderProfile,
      outboundFetchProfiles: d4OutboundFetchProfiles,
      providerObservation,
      providerCallCount: () => generationCalls,
      personalMaterial: ecr001Wp15PersonalAssistantRevisionMaterial,
    });
    const providerObservations =
      await providerObservation.waitForObservations();
    const absentSharedRooms = await activeConnection.pool.query<{
      fixture_namespace: string;
    }>(
      `select fixture_namespace
       from relationship_rooms
       where fixture_namespace = any($1::text[])
       order by fixture_namespace`,
      [
        [
          providerConfiguration.configuration.sharedLegacy.fixtureNamespace,
          providerConfiguration.configuration.sharedNative.fixtureNamespace,
          providerConfiguration.configuration.sharedLongNative.fixtureNamespace,
        ],
      ],
    );
    expect(absentSharedRooms.rows).toEqual([]);
    const legacyFirst = result.personalLegacy.first;
    const legacyFollowup = result.personalLegacy.second;
    const ecrFirst = result.personalEcr.first;
    const ecrFollowup = result.personalEcr.second;
    if (
      result.status !== "completed" ||
      result.stoppedAfter !== null ||
      legacyFirst.status !== "published" ||
      legacyFollowup.status !== "published" ||
      ecrFirst.status !== "published" ||
      ecrFollowup.status !== "published" ||
      !legacyFirst.replyText ||
      !legacyFollowup.replyText ||
      !ecrFirst.replyText ||
      !ecrFollowup.replyText ||
      !legacyFirst.sourceId ||
      !legacyFollowup.sourceId ||
      !ecrFirst.sourceId ||
      !ecrFollowup.sourceId ||
      !legacyFirst.outputSourceId ||
      !legacyFollowup.outputSourceId ||
      !ecrFirst.outputSourceId ||
      !ecrFollowup.outputSourceId ||
      !legacyFirst.operationId ||
      !legacyFollowup.operationId ||
      !ecrFirst.operationId ||
      !ecrFollowup.operationId
    ) {
      throw new Error("ecr001_wp15_personal_revision_pair_not_published");
    }

    expect([
      legacyFirst.replyText,
      legacyFollowup.replyText,
      ecrFirst.replyText,
      ecrFollowup.replyText,
    ]).toEqual(generationReplies);
    expect(legacyFirst.replyText.split("\n")[0]).not.toBe(
      ecrFirst.replyText.split("\n")[0],
    );
    expect(legacyFollowup.replyText.split("\n")[0]).not.toBe(
      legacyFirst.replyText.split("\n")[0],
    );
    expect(ecrFollowup.replyText.split("\n")[0]).toBe(
      ecrFirst.replyText.split("\n")[0],
    );
    expect([
      legacyFollowup.priorReplyObserved,
      ecrFollowup.priorReplyObserved,
    ]).toEqual([false, true]);
    expect(
      [legacyFirst, legacyFollowup, ecrFirst, ecrFollowup].every(
        ({ replayNoIo }) => replayNoIo,
      ),
    ).toBe(true);
    expect(
      new Set(
        [legacyFirst, legacyFollowup, ecrFirst, ecrFollowup].map(
          ({ operationId }) => operationId,
        ),
      ).size,
    ).toBe(4);
    expect(countCalls).toBe(4);
    expect(generationCalls).toBe(4);
    expect(requests).toHaveLength(8);
    expect(identityChecks).toHaveLength(8);
    expect(identityChecks.every(Boolean)).toBe(true);
    expect(providerObservations).toHaveLength(4);
    expect(
      providerObservations.every(
        ({ responseKind }) => responseKind === "http_response",
      ),
    ).toBe(true);
    expect(result.budget).toMatchObject({
      status: "ready",
      countCallsStarted: 4,
      generatedSlots: [
        "personal_legacy_1",
        "personal_legacy_2",
        "personal_ecr_1",
        "personal_ecr_2",
      ],
    });

    const generationBodies = requests.filter(({ url }) =>
      url.endsWith("/responses"),
    );
    expect(
      generationBodies.map(({ body }) => {
        const parsed = JSON.parse(body) as Record<string, unknown>;
        const lane =
          typeof parsed.input === "string" ? "personal_legacy" : "personal_ecr";
        const projection = projectEcr001Wp15GenerationRequest({
          lane,
          serializedRequest: body,
        });
        if (projection.status !== "projected") {
          throw new Error("ecr001_wp15_personal_revision_wire_unverified");
        }
        return [projection.lane, projection.kind, projection.model];
      }),
    ).toEqual([
      ["personal_legacy", "legacy_personal_reply", personalModel],
      ["personal_legacy", "legacy_personal_reply", personalModel],
      ["personal_ecr", "native_reply", personalModel],
      ["personal_ecr", "native_reply", personalModel],
    ]);
    const legacyFollowupBody = generationBodies[1]?.body;
    const ecrFollowupBody = generationBodies[3]?.body;
    if (!legacyFollowupBody || !ecrFollowupBody) {
      throw new Error("ecr001_wp15_personal_revision_followup_wire_missing");
    }
    const parsedLegacyFollowup = JSON.parse(legacyFollowupBody) as {
      input: string;
    };
    const legacyInput = JSON.parse(parsedLegacyFollowup.input) as {
      sources?: unknown[];
    };
    const legacyIncludedFirstReply = (legacyInput.sources ?? []).some(
      (source) =>
        isRecord(source) &&
        source.sourceId === legacyFirst.outputSourceId &&
        source.text === legacyFirst.replyText,
    );
    expect(legacyIncludedFirstReply).toBe(false);

    const parsedEcrFollowup = JSON.parse(ecrFollowupBody) as {
      input: unknown;
    };
    if (!Array.isArray(parsedEcrFollowup.input) || !ecrFirst.outputSourceId) {
      throw new Error("ecr001_wp15_personal_revision_native_input_missing");
    }
    const ecrIncludedFirstReply = parsedEcrFollowup.input.some((item) => {
      if (
        !isRecord(item) ||
        item.type !== "message" ||
        item.role !== "assistant" ||
        typeof item.content !== "string"
      ) {
        return false;
      }
      let envelope: unknown;
      try {
        envelope = JSON.parse(item.content) as unknown;
      } catch {
        return false;
      }
      return (
        isRecord(envelope) &&
        envelope.kind === "assistant_message" &&
        envelope.sourceId === ecrFirst.outputSourceId &&
        envelope.text === ecrFirst.replyText
      );
    });
    expect(ecrIncludedFirstReply).toBe(true);

    const projection = createEcr001Wp15PersonalBlindMaterial({
      batchId,
      pair: {
        personalLegacy: result.personalLegacy,
        personalEcr: result.personalEcr,
      },
      order: ["ecr", "legacy"],
      evidenceKind: "synthetic",
      caseId: "personal_assistant_revision",
    });
    expect(projection.blindMaterial.caseId).toBe("personal_assistant_revision");
    expect(projection.blindMaterial.prompts).toEqual(
      ecr001Wp15PersonalAssistantRevisionMaterial,
    );
    expect(projection.blindMaterial.variants.map(({ label }) => label)).toEqual(
      ["A", "B"],
    );
    expect(projection.blindMaterial.variants[0]?.turns).toMatchObject([
      { turn: "first", replyText: ecrFirst.replyText },
      { turn: "followup", replyText: ecrFollowup.replyText },
    ]);
    const blindJson = JSON.stringify(projection.blindMaterial);
    expect(blindJson).not.toContain("personal_legacy");
    expect(blindJson).not.toContain("personal_ecr");
    expect(blindJson).not.toContain("operationId");
    expect(blindJson).not.toContain("sourceId");

    const outputDirectory = join(
      repositoryRoot,
      "output",
      "model-evals",
      "ecr001-d4",
    );
    const expectedBlindPath = join(
      outputDirectory,
      `${batchId}.personal_assistant_revision.blind.json`,
    );
    const expectedMappingPath = join(
      outputDirectory,
      `${batchId}.personal_assistant_revision.mapping.json`,
    );
    expect(existsSync(expectedBlindPath)).toBe(false);
    expect(existsSync(expectedMappingPath)).toBe(false);
    const artifactPaths = writeEcr001Wp15ShortBatchBlindArtifacts({
      repositoryRoot,
      batchId,
      caseId: "personal_assistant_revision",
      layout: "offline",
      projection,
    });
    const blindPath = resolve(repositoryRoot, artifactPaths.blind);
    const mappingPath = resolve(repositoryRoot, artifactPaths.mapping);
    expect(blindPath).toBe(expectedBlindPath);
    expect(mappingPath).toBe(expectedMappingPath);
    for (const [path, kind] of [
      [blindPath, "blind"],
      [mappingPath, "mapping"],
    ] as const) {
      const stat = lstatSync(path);
      const bytes = readFileSync(path);
      offlineBlindFiles.push({
        path,
        batchId,
        kind,
        sha256: createHash("sha256").update(bytes).digest("hex"),
      });
      expect(stat.isFile()).toBe(true);
      expect(stat.isSymbolicLink()).toBe(false);
      expect(stat.mode & 0o777).toBe(0o600);
    }
    const savedBlind = JSON.parse(readFileSync(blindPath, "utf8")) as {
      caseId: string;
      prompts: unknown;
      variants: Array<{ turns: Array<{ replyText: string | null }> }>;
    };
    const savedMapping = JSON.parse(readFileSync(mappingPath, "utf8")) as {
      caseId: string;
      batchId: string;
      assignments: Array<{
        lane: string;
        turns: Array<Record<string, unknown>>;
      }>;
    };
    expect(savedBlind.caseId).toBe("personal_assistant_revision");
    expect(savedBlind.prompts).toEqual(
      ecr001Wp15PersonalAssistantRevisionMaterial,
    );
    expect(
      savedBlind.variants[0]?.turns.map(({ replyText }) => replyText),
    ).toEqual([ecrFirst.replyText, ecrFollowup.replyText]);
    expect(savedMapping).toMatchObject({
      caseId: "personal_assistant_revision",
      batchId,
      assignments: [
        {
          label: "A",
          lane: "ecr",
          turns: [
            expect.objectContaining({
              turn: "first",
              operationId: ecrFirst.operationId,
              sourceId: ecrFirst.sourceId,
            }),
            expect.objectContaining({
              turn: "followup",
              operationId: ecrFollowup.operationId,
              sourceId: ecrFollowup.sourceId,
              requestIncludedFirstReply: true,
            }),
          ],
        },
        {
          label: "B",
          lane: "legacy",
        },
      ],
    });

    const receiptRecords = readFileSync(receiptPath, "utf8")
      .trimEnd()
      .split("\n")
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(
      receiptRecords
        .filter((record) => record.event === "generation_reserved")
        .map((record) => record.slotId),
    ).toEqual([
      "personal_legacy_1",
      "personal_legacy_2",
      "personal_ecr_1",
      "personal_ecr_2",
    ]);
  });

  it("runs the Personal revision case through the live runner and refuses receipt replay", async () => {
    const batchId = `wp15-live-personal-revision-${randomUUID().replaceAll("-", "")}`;
    const now = new Date("2026-11-14T01:40:00.000Z");
    const targetIdentity: Ecr001Wp15LiveTargetIdentity = Object.freeze({
      organizationId: d4SyntheticProviderProfile.organization,
      projectId: d4SyntheticProviderProfile.project,
      credentialProfileLocator:
        "macos-keychain://login/wp15-d4-synthetic?account=owner",
    });
    const built = buildEcr001Wp15LiveShortCandidate({
      repositoryRoot,
      targetIdentity,
      now,
      caseSelection: "personal_assistant_revision",
    });
    if (built.status !== "ready") {
      throw new Error(
        "ecr001_wp15_personal_revision_live_candidate_unavailable",
      );
    }
    const sourceManifestDigest = built.candidate.sourceManifestDigest;
    const approvalRecordBytes = Buffer.from(
      JSON.stringify({
        schemaVersion: "ecr001_wp15_live_short_approval/1",
        batchId,
        approvedAt: "2026-11-14T01:00:00.000Z",
        expiresAt: "2026-11-14T13:00:00.000Z",
        approvalRef: `review-${batchId}`,
        sourceManifestDigest,
        caseBindings: built.candidate.caseBindings,
        projectKeyDigest: built.candidate.identityBinding.projectKeyDigest,
        credentialProfileLocatorDigest:
          built.candidate.identityBinding.credentialProfileLocatorDigest,
        priceVersion: ecr001Wp15LiveShortPriceVersion,
        maxSpendNanoUsd: 30_624_000,
        maxCountCalls: 4,
        maxGenerations: 4,
      }),
      "utf8",
    );
    const liveEnvironmentSource = Object.freeze({
      APP_ENV: "test",
      APP_BASE_URL: "http://127.0.0.1:3000",
      DATABASE_URL: databaseEnvironment.DATABASE_URL,
      DEMO_FIXTURE_NAMESPACE: "wp15-live-personal-revision",
      LOG_LEVEL: "error",
    });
    const target = await attestFictionalTestDatabase(
      liveEnvironmentSource,
      repositoryRoot,
    );
    const runnerInput = Object.freeze({
      repositoryRoot,
      targetIdentity,
      expectedIdentity: Object.freeze({
        sourceManifestDigest,
        targetDigest: built.candidate.identityBinding.projectKeyDigest,
        credentialProfileLocatorDigest:
          built.candidate.identityBinding.credentialProfileLocatorDigest,
      }),
      approvalRecordBytes,
      trustedApprovalDigest: digest(approvalRecordBytes.toString("utf8")),
      caseSelection: "personal_assistant_revision" as const,
      environmentSource: liveEnvironmentSource,
      expectedDatabaseSystemId: target.systemId,
    });

    const providerConfiguration =
      createEcr001Wp15ShortBatchProviderConfiguration({
        databaseUrl: databaseEnvironment.DATABASE_URL,
        suffix: `wp${digest(batchId).slice(0, 12)}`,
        providerProfile: d4SyntheticProviderProfile,
        outboundFetchProfiles: d4OutboundFetchProfiles,
      });
    const generationReplies = [
      ecr001Wp15PersonalAssistantRevisionSyntheticReplies.legacyFirst,
      ecr001Wp15PersonalAssistantRevisionSyntheticReplies.legacyFollowup,
      ecr001Wp15PersonalAssistantRevisionSyntheticReplies.ecrFirst,
      ecr001Wp15PersonalAssistantRevisionSyntheticReplies.ecrFollowup,
    ];
    const requests: Array<Readonly<{ url: string; body: string }>> = [];
    const identityChecks: boolean[] = [];
    let countCalls = 0;
    let generationCalls = 0;
    const fakeFetch: typeof globalThis.fetch = async (input, init) => {
      const request =
        input instanceof Request && init === undefined
          ? input
          : new Request(input, init);
      const body = await request.clone().text();
      const parsed = JSON.parse(body) as unknown;
      if (!isRecord(parsed) || parsed.model !== personalModel) {
        throw new Error("ecr001_wp15_personal_revision_request_invalid");
      }
      requests.push(Object.freeze({ url: request.url, body }));
      identityChecks.push(
        request.headers.get("authorization") ===
          `Bearer ${d4SyntheticProviderProfile.apiKey}` &&
          request.headers.get("openai-organization") ===
            d4SyntheticProviderProfile.organization &&
          request.headers.get("openai-project") ===
            d4SyntheticProviderProfile.project,
      );
      if (request.url.endsWith("/responses/input_tokens")) {
        countCalls += 1;
        return createEcr001Wp15ShortBatchCountResponse(
          personalModel,
          request.url,
        );
      }
      if (request.url !== "https://api.openai.com/v1/responses") {
        throw new Error("ecr001_wp15_personal_revision_endpoint_invalid");
      }
      generationCalls += 1;
      const replyText = generationReplies[generationCalls - 1];
      if (replyText === undefined) {
        throw new Error("ecr001_wp15_personal_revision_extra_generation");
      }
      return createEcr001Wp15ShortBatchGenerationResponse(
        parsed,
        generationCalls,
        request.url,
        { replyText },
      );
    };
    const result = await runEcr001Wp15LiveShortBatch(runnerInput, {
      now: () => now,
      connectDatabase: createDatabaseConnection,
      attestDatabase: attestFictionalTestDatabase,
      retrieveCredential: async (locator) => {
        if (locator !== targetIdentity.credentialProfileLocator) {
          throw new Error("ecr001_wp15_personal_revision_locator_mismatch");
        }
        return d4SyntheticProviderProfile.apiKey;
      },
      downstreamFetch: fakeFetch,
      evidenceKind: "synthetic",
    });
    if (result.receiptPath) {
      liveReceiptFiles.push({
        path: resolve(repositoryRoot, result.receiptPath),
        batchId,
        kind: "receipt",
      });
    }
    if (result.metadataPath) {
      liveReceiptFiles.push({
        path: resolve(repositoryRoot, result.metadataPath),
        batchId,
        kind: "metadata",
      });
    }
    if (result.blindArtifacts) {
      for (const [kind, artifactPath] of [
        ["personalBlindArtifact", result.blindArtifacts.blind],
        ["personalMappingArtifact", result.blindArtifacts.mapping],
      ] as const) {
        const path = resolve(repositoryRoot, artifactPath);
        liveReceiptFiles.push({
          path,
          batchId,
          kind,
          sha256: createHash("sha256").update(readFileSync(path)).digest("hex"),
        });
      }
    }

    expect(result).toMatchObject({
      status: "completed",
      stage: "complete",
      batchId,
      transport: {
        requestCount: 8,
        countCalls: 4,
        generations: 4,
        countByModel: { [personalModel]: 4, [sharedModel]: 0 },
        generationsByModel: { [personalModel]: 4, [sharedModel]: 0 },
      },
      execution: {
        status: "completed",
        slots: [
          { slotId: "personal_legacy_1", status: "published" },
          { slotId: "personal_legacy_2", status: "published" },
          { slotId: "personal_ecr_1", status: "published" },
          { slotId: "personal_ecr_2", status: "published" },
        ],
      },
      blindArtifacts: {
        blind: expect.stringContaining(
          `${batchId}.personal_assistant_revision.blind.json`,
        ),
        mapping: expect.stringContaining(
          `${batchId}.personal_assistant_revision.mapping.json`,
        ),
      },
      sharedBlindArtifacts: null,
    });
    expect(requests).toHaveLength(8);
    expect(identityChecks).toHaveLength(8);
    expect(identityChecks.every(Boolean)).toBe(true);
    expect(countCalls).toBe(4);
    expect(generationCalls).toBe(4);
    expect(result.observations).toHaveLength(4);

    const blindPath = resolve(repositoryRoot, result.blindArtifacts!.blind);
    const mappingPath = resolve(repositoryRoot, result.blindArtifacts!.mapping);
    const blindStat = lstatSync(blindPath);
    expect(blindStat.isFile()).toBe(true);
    expect(blindStat.isSymbolicLink()).toBe(false);
    expect(blindStat.mode & 0o777).toBe(0o600);
    const blindMaterial = JSON.parse(readFileSync(blindPath, "utf8")) as {
      caseId: string;
      evidenceKind: string;
      prompts: unknown;
    };
    expect(blindMaterial).toMatchObject({
      caseId: "personal_assistant_revision",
      evidenceKind: "synthetic",
      prompts: ecr001Wp15PersonalAssistantRevisionMaterial,
    });
    const mappingStat = lstatSync(mappingPath);
    expect(mappingStat.isFile()).toBe(true);
    expect(mappingStat.isSymbolicLink()).toBe(false);
    expect(mappingStat.mode & 0o777).toBe(0o600);
    expect(
      existsSync(
        join(
          resolve(repositoryRoot, "output/model-evals/ecr001-d4/live-receipts"),
          `${batchId}.shared_speaker_handoff.blind.json`,
        ),
      ),
    ).toBe(false);

    const receiptRecords = readFileSync(
      resolve(repositoryRoot, result.receiptPath!),
      "utf8",
    )
      .trimEnd()
      .split("\n")
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(
      receiptRecords
        .filter((record) => record.event === "generation_reserved")
        .map((record) => record.slotId),
    ).toEqual([
      "personal_legacy_1",
      "personal_legacy_2",
      "personal_ecr_1",
      "personal_ecr_2",
    ]);

    const sharedNamespaceRows = await connection?.pool.query<{
      fixture_namespace: string;
    }>(
      `select fixture_namespace
       from relationship_rooms
       where fixture_namespace = any($1::text[])
       order by fixture_namespace`,
      [
        [
          providerConfiguration.configuration.sharedLegacy.fixtureNamespace,
          providerConfiguration.configuration.sharedNative.fixtureNamespace,
          providerConfiguration.configuration.sharedLongNative.fixtureNamespace,
        ],
      ],
    );
    expect(sharedNamespaceRows?.rows).toEqual([]);

    let replayConnections = 0;
    let replayCredentials = 0;
    let replayRequests = 0;
    const replay = await runEcr001Wp15LiveShortBatch(runnerInput, {
      now: () => now,
      connectDatabase: () => {
        replayConnections += 1;
        throw new Error("ecr001_wp15_personal_revision_replay_connection");
      },
      attestDatabase: async () => target,
      retrieveCredential: async () => {
        replayCredentials += 1;
        throw new Error("ecr001_wp15_personal_revision_replay_credential");
      },
      downstreamFetch: async () => {
        replayRequests += 1;
        throw new Error("ecr001_wp15_personal_revision_replay_transport");
      },
      evidenceKind: "synthetic",
    });
    expect(replay).toMatchObject({
      status: "blocked",
      stage: "receipt_open",
      reason: "receipt_open_failed",
      receiptPath: null,
      execution: null,
    });
    expect(replayConnections).toBe(0);
    expect(replayCredentials).toBe(0);
    expect(replayRequests).toBe(0);
  });

  it("retains the ECR first reply when its second Personal revision generation is unknown", async () => {
    if (!connection) throw new Error("Database connection is not initialized.");
    const activeConnection = connection;
    const suffix = randomUUID().replaceAll("-", "").slice(0, 10);
    const batchId = `wp15-personal-revision-unknown-${suffix}`;
    const receiptDirectory = mkdtempSync(
      join(tmpdir(), "ecr001-wp15-personal-revision-unknown-"),
    );
    const receiptPath = join(receiptDirectory, "batch.jsonl");
    const receipt = openEcr001Wp15BatchReceipt({
      path: receiptPath,
      batchId,
      sourceDigest: digest(
        JSON.stringify({
          caseId: "personal_assistant_revision",
          material: ecr001Wp15PersonalAssistantRevisionMaterial,
        }),
      ),
    });
    temporaryPaths.push({
      directory: receiptDirectory,
      receiptPath,
      closeReceipt: () => receipt.close(),
    });

    const providerConfiguration =
      createEcr001Wp15ShortBatchProviderConfiguration({
        databaseUrl: databaseEnvironment.DATABASE_URL,
        suffix,
        providerProfile: d4SyntheticProviderProfile,
        outboundFetchProfiles: d4OutboundFetchProfiles,
      });
    const generationReplies = [
      ecr001Wp15PersonalAssistantRevisionSyntheticReplies.legacyFirst,
      ecr001Wp15PersonalAssistantRevisionSyntheticReplies.legacyFollowup,
      ecr001Wp15PersonalAssistantRevisionSyntheticReplies.ecrFirst,
    ];
    const requests: Array<Readonly<{ url: string; body: string }>> = [];
    const identityChecks: boolean[] = [];
    let countCalls = 0;
    let generationCalls = 0;
    const fakeFetch: typeof globalThis.fetch = async (input, init) => {
      const request =
        input instanceof Request && init === undefined
          ? input
          : new Request(input, init);
      const body = await request.clone().text();
      const parsed = JSON.parse(body) as unknown;
      if (!isRecord(parsed) || parsed.model !== personalModel) {
        throw new Error(
          "ecr001_wp15_personal_revision_unknown_request_invalid",
        );
      }
      requests.push(Object.freeze({ url: request.url, body }));
      identityChecks.push(
        request.headers.get("authorization") ===
          `Bearer ${d4SyntheticProviderProfile.apiKey}` &&
          request.headers.get("openai-organization") ===
            d4SyntheticProviderProfile.organization &&
          request.headers.get("openai-project") ===
            d4SyntheticProviderProfile.project,
      );
      if (request.url.endsWith("/responses/input_tokens")) {
        countCalls += 1;
        return createEcr001Wp15ShortBatchCountResponse(
          personalModel,
          request.url,
        );
      }
      if (request.url !== "https://api.openai.com/v1/responses") {
        throw new Error(
          "ecr001_wp15_personal_revision_unknown_endpoint_invalid",
        );
      }
      generationCalls += 1;
      if (generationCalls === 4) {
        throw new TypeError("Synthetic provider connection loss.");
      }
      const replyText = generationReplies[generationCalls - 1];
      if (replyText === undefined) {
        throw new Error(
          "ecr001_wp15_personal_revision_unknown_extra_generation",
        );
      }
      return createEcr001Wp15ShortBatchGenerationResponse(
        parsed,
        generationCalls,
        request.url,
        { replyText },
      );
    };
    const providerObservation = createEcr001Wp15ShortProviderObservation({
      downstreamFetch: fakeFetch,
    });
    const result = await executeEcr001Wp15PersonalShortBatch({
      connection: activeConnection,
      environmentSource: process.env,
      databaseUrl: databaseEnvironment.DATABASE_URL,
      suffix,
      clock: new Date("2026-11-13T09:00:00.000Z"),
      receipt,
      providerProfile: d4SyntheticProviderProfile,
      outboundFetchProfiles: d4OutboundFetchProfiles,
      providerObservation,
      providerCallCount: () => generationCalls,
      personalMaterial: ecr001Wp15PersonalAssistantRevisionMaterial,
    });
    const providerObservations =
      await providerObservation.waitForObservations();

    const absentSharedRooms = await activeConnection.pool.query<{
      fixture_namespace: string;
    }>(
      `select fixture_namespace
       from relationship_rooms
       where fixture_namespace = any($1::text[])
       order by fixture_namespace`,
      [
        [
          providerConfiguration.configuration.sharedLegacy.fixtureNamespace,
          providerConfiguration.configuration.sharedNative.fixtureNamespace,
          providerConfiguration.configuration.sharedLongNative.fixtureNamespace,
        ],
      ],
    );
    expect(absentSharedRooms.rows).toEqual([]);

    const { personalLegacy, personalEcr } = result;
    expect(result.status).toBe("stopped");
    expect(result.stoppedAfter).toMatchObject({
      slotId: "personal_ecr_2",
      reason: "generation_unknown",
    });
    expect(personalLegacy.first).toMatchObject({
      slotId: "personal_legacy_1",
      status: "published",
      replyText: generationReplies[0],
      replayNoIo: true,
    });
    expect(personalLegacy.second).toMatchObject({
      slotId: "personal_legacy_2",
      status: "published",
      replyText: generationReplies[1],
      replayNoIo: true,
    });
    expect(personalEcr.first).toMatchObject({
      slotId: "personal_ecr_1",
      status: "published",
      replyText: generationReplies[2],
      replayNoIo: true,
    });
    expect(personalEcr.second).toMatchObject({
      slotId: "personal_ecr_2",
      status: "unknown",
      reason: "unknown",
      replyText: null,
      replayNoIo: null,
    });
    expect(result.budget).toMatchObject({
      status: "stopped",
      stopReason: "generation_unknown",
      countCallsStarted: 4,
      generatedSlots: [
        "personal_legacy_1",
        "personal_legacy_2",
        "personal_ecr_1",
        "personal_ecr_2",
      ],
    });
    expect(countCalls).toBe(4);
    expect(generationCalls).toBe(4);
    expect(requests).toHaveLength(8);
    expect(identityChecks.every(Boolean)).toBe(true);
    expect(providerObservations).toHaveLength(4);
    expect(
      providerObservations.filter(
        ({ responseKind }) => responseKind === "transport_throw",
      ),
    ).toEqual([
      expect.objectContaining({
        sequence: 4,
        requestedModel: personalModel,
        requestDigest: expect.any(String),
      }),
    ]);
    expect(
      readFileSync(receiptPath, "utf8")
        .trimEnd()
        .split("\n")
        .map((line) => JSON.parse(line) as Record<string, unknown>)
        .filter((record) => record.event === "generation_reserved")
        .map((record) => record.slotId),
    ).toEqual([
      "personal_legacy_1",
      "personal_legacy_2",
      "personal_ecr_1",
      "personal_ecr_2",
    ]);
  });

  it("creates the standalone long Shared lane without short Rooms or provider requests", async () => {
    if (!connection) throw new Error("Database connection is not initialized.");
    const suffix = randomUUID().replaceAll("-", "").slice(0, 10);
    const providerConfiguration =
      createEcr001Wp15ShortBatchProviderConfiguration({
        databaseUrl: databaseEnvironment.DATABASE_URL,
        suffix,
        providerProfile: d4SyntheticProviderProfile,
        outboundFetchProfiles: d4OutboundFetchProfiles,
      });
    const configuration = providerConfiguration.configuration;
    const fixtureNamespaces = [
      configuration.personalLegacy.fixtureNamespace,
      configuration.personalNative.fixtureNamespace,
      configuration.sharedLegacy.fixtureNamespace,
      configuration.sharedNative.fixtureNamespace,
      configuration.sharedLongNative.fixtureNamespace,
    ];
    const existingRooms = await connection.pool.query<{
      fixture_namespace: string;
    }>(
      `select fixture_namespace
       from relationship_rooms
       where fixture_namespace = any($1::text[])
       order by fixture_namespace`,
      [fixtureNamespaces],
    );
    expect(existingRooms.rows).toEqual([]);

    let guardedFetchCalls = 0;
    let fakeProviderCalls = 0;
    const outboundGuard = createEcr001Wp15OutboundFetch({
      downstreamFetch: async () => {
        fakeProviderCalls += 1;
        throw new Error("ecr001_wp15_standalone_long_unexpected_provider_call");
      },
      profiles: providerConfiguration.outboundFetchProfiles,
    });
    const guardedFetch: typeof globalThis.fetch = async (input, init) => {
      guardedFetchCalls += 1;
      return outboundGuard(input, init);
    };
    const clock = new Date("2026-11-13T09:00:00.000Z");
    await expect(
      createEcr001Wp15SharedLongHistorySetup({
        connection,
        environmentSource: process.env,
        suffix,
        clock,
        sharedLongNative: configuration.sharedNative,
        guardedFetch,
      }),
    ).rejects.toThrow(
      "ecr001_wp15_shared_long_history_configuration_scope_invalid",
    );
    const roomsAfterRejectedSetup = await connection.pool.query<{
      fixture_namespace: string;
    }>(
      `select fixture_namespace
       from relationship_rooms
       where fixture_namespace = any($1::text[])
       order by fixture_namespace`,
      [fixtureNamespaces],
    );
    expect(roomsAfterRejectedSetup.rows).toEqual([]);

    const setup = await createEcr001Wp15SharedLongHistorySetup({
      connection,
      environmentSource: process.env,
      suffix,
      clock,
      sharedLongNative: configuration.sharedLongNative,
      guardedFetch,
    });

    const createdRooms = await connection.pool.query<{
      fixture_namespace: string;
      room_id: string;
      case_id: string;
    }>(
      `select fixture_namespace, id::text as room_id, case_id::text as case_id
       from relationship_rooms
       where fixture_namespace = any($1::text[])
       order by fixture_namespace`,
      [fixtureNamespaces],
    );
    expect(createdRooms.rows).toEqual([
      {
        fixture_namespace: configuration.sharedLongNative.fixtureNamespace,
        room_id: expect.any(String),
        case_id: setup.fixture.caseId,
      },
    ]);

    const [mayaRoom, danielRoom] = await Promise.all([
      setup.lane.roomService.getRoom(
        setup.fixture.maya.id,
        setup.fixture.caseId,
      ),
      setup.lane.roomService.getRoom(
        setup.fixture.daniel.id,
        setup.fixture.caseId,
      ),
    ]);
    expect(mayaRoom.roomId).toBe(createdRooms.rows[0]?.room_id);
    expect(danielRoom.roomId).toBe(mayaRoom.roomId);
    expect(mayaRoom.caseId).toBe(setup.fixture.caseId);
    expect(danielRoom.caseId).toBe(setup.fixture.caseId);
    expect(mayaRoom.messages).toEqual([]);
    expect(danielRoom.messages).toEqual([]);
    expect(guardedFetchCalls).toBe(0);
    expect(fakeProviderCalls).toBe(0);
  });

  it("runs the live Shared long runner through compaction to a published direct answer", async () => {
    if (!connection) throw new Error("Database connection is not initialized.");

    const now = syntheticSharedLongNow;
    const suffix = randomUUID().replaceAll("-", "");
    const batchId = `wp15d4longrun-${suffix}`;
    const targetIdentity: Ecr001Wp15LiveTargetIdentity = Object.freeze({
      organizationId: d4SyntheticProviderProfile.organization,
      projectId: d4SyntheticProviderProfile.project,
      credentialProfileLocator:
        "macos-keychain://login/wp15-d4-synthetic?account=owner",
    });
    const described = describeEcr001Wp15LiveSharedLongBatch({
      repositoryRoot,
      targetIdentity,
      now,
    });
    expect(described.status).toBe("ready");
    if (described.status !== "ready") {
      throw new Error("ecr001_wp15_shared_long_candidate_not_ready");
    }

    const expectedDatabase = await connection.pool.query<{
      system_id: string;
    }>("select system_identifier::text as system_id from pg_control_system()");
    const expectedDatabaseSystemId = expectedDatabase.rows[0]?.system_id;
    if (!expectedDatabaseSystemId) {
      throw new Error("ecr001_wp15_shared_long_system_id_missing");
    }
    const fixtureNamespace = `wp15d4long${suffix}`;
    const environmentSource = Object.freeze({
      APP_ENV: "test",
      APP_BASE_URL: "http://127.0.0.1:3000",
      DATABASE_URL: databaseEnvironment.DATABASE_URL,
      DEMO_FIXTURE_NAMESPACE: fixtureNamespace,
      LOG_LEVEL: "error",
    });
    const policy = ecr001Wp15SharedLongCandidatePolicy;
    const maxSpendNanoUsd =
      ecr001Wp15LiveSharedLongAcceptedLimits.maxSpendNanoUsd;
    const expiresAt = new Date(now.getTime() + 30 * 60_000).toISOString();
    const approvalBytes = Buffer.from(
      JSON.stringify({
        schemaVersion: "ecr001_wp15_live_shared_long_approval/1",
        batchId,
        approvedAt: now.toISOString(),
        expiresAt,
        approvalRef: `synthetic-wp15-d4-shared-${suffix}`,
        caseId: ecr001Wp15SharedLongCaseId,
        materialDigest: described.summary.materialDigest,
        policyDigest: described.summary.policyDigest,
        sourceManifestDigest: described.summary.sourceManifestDigest,
        projectKeyDigest: described.summary.projectKeyDigest,
        credentialProfileLocatorDigest:
          described.summary.credentialProfileLocatorDigest,
        priceVersion: described.summary.priceVersion,
        maxSpendNanoUsd,
        maxCountCalls: policy.maxCountCalls,
        maxGenerations: policy.maxGenerations,
      }),
      "utf8",
    );
    const runnerInput = Object.freeze({
      repositoryRoot,
      targetIdentity,
      expectedIdentity: Object.freeze({
        caseId: ecr001Wp15SharedLongCaseId,
        sourceManifestDigest: described.summary.sourceManifestDigest,
        targetDigest: described.summary.projectKeyDigest,
        credentialProfileLocatorDigest:
          described.summary.credentialProfileLocatorDigest,
        materialDigest: described.summary.materialDigest,
        policyDigest: described.summary.policyDigest,
        priceVersion: described.summary.priceVersion,
      }),
      approvalRecordBytes: approvalBytes,
      trustedApprovalDigest: digest(approvalBytes.toString("utf8")),
      environmentSource,
      expectedDatabaseSystemId,
    });
    expect(
      preflightEcr001Wp15LiveSharedLongBatch(runnerInput, now).status,
    ).toBe("ready");

    const receiptDirectory = join(
      repositoryRoot,
      "output",
      "model-evals",
      "ecr001-d4",
      "live-receipts",
    );
    const receiptPath = join(receiptDirectory, `${batchId}.jsonl`);
    const metadataPath = join(receiptDirectory, `${batchId}.metadata.json`);
    expect(existsSync(receiptPath)).toBe(false);
    expect(existsSync(metadataPath)).toBe(false);

    const countInputs: Array<
      Readonly<{ phase: string; tokens: number; raw: string }>
    > = [];
    const generationKinds: string[] = [];
    const generationBodies: string[] = [];
    const expectedQuote = "星期四夜晚八點，青杉站北門嗰間報紙檔等。";
    const answerText = `原句「${expectedQuote}」係 Maya 提出。Daniel 其後提出星期五夜晚七點喺青杉站南門等，但兩人沒有確認，仍未達成共識。`;
    const syntheticFetch: typeof globalThis.fetch = async (input, init) => {
      const request =
        input instanceof Request && init === undefined
          ? input
          : new Request(input, init);
      if (request.method !== "POST" || request.redirect !== "manual") {
        throw new Error("ecr001_wp15_shared_long_synthetic_request_invalid");
      }
      const raw = await request.clone().text();
      const parsedValue: unknown = JSON.parse(raw);
      if (!isRecord(parsedValue) || parsedValue.model !== policy.model) {
        throw new Error("ecr001_wp15_shared_long_synthetic_model_invalid");
      }

      if (request.url === "https://api.openai.com/v1/responses/input_tokens") {
        const format =
          isRecord(parsedValue.text) && isRecord(parsedValue.text.format)
            ? parsedValue.text.format
            : null;
        let phase: string;
        let tokens: number;
        if (format?.type === "text") {
          phase = "summary";
          tokens = 4_200;
          expect(raw).toContain(
            ecr001Wp15SharedLongHistoryMaterial.proposal.text,
          );
          expect(raw).toContain(
            ecr001Wp15SharedLongHistoryMaterial.alternative.text,
          );
        } else {
          const runtimeContext = Array.isArray(parsedValue.input)
            ? parsedValue.input.filter(isRecord).find((item) => {
                if (
                  item.type !== "message" ||
                  item.role !== "user" ||
                  typeof item.content !== "string"
                ) {
                  return false;
                }
                try {
                  const envelope: unknown = JSON.parse(item.content);
                  return (
                    isRecord(envelope) && envelope.kind === "runtime_context"
                  );
                } catch {
                  return false;
                }
              })
            : undefined;
          if (!runtimeContext || typeof runtimeContext.content !== "string") {
            throw new Error(
              "ecr001_wp15_shared_long_synthetic_runtime_context_missing",
            );
          }
          const envelope: unknown = JSON.parse(runtimeContext.content);
          if (!isRecord(envelope) || !("checkpoint" in envelope)) {
            throw new Error(
              "ecr001_wp15_shared_long_synthetic_checkpoint_missing",
            );
          }
          if (envelope.checkpoint === null) {
            phase = "reply_without_checkpoint";
            tokens = 6_200;
            expect(raw).toContain(
              ecr001Wp15SharedLongHistoryMaterial.proposal.text,
            );
          } else {
            phase = "reply_with_checkpoint";
            tokens = 1_400;
          }
        }
        const expectedPhase = [
          "reply_without_checkpoint",
          "summary",
          "reply_with_checkpoint",
        ][countInputs.length];
        expect(phase).toBe(expectedPhase);
        countInputs.push(Object.freeze({ phase, tokens, raw }));
        return responseJson(
          { object: "response.input_tokens", input_tokens: tokens },
          request.url,
        );
      }

      if (request.url !== "https://api.openai.com/v1/responses") {
        throw new Error("ecr001_wp15_shared_long_synthetic_endpoint_invalid");
      }
      const projection = projectEcr001Wp15GenerationRequest({
        lane: "shared_long_history",
        serializedRequest: raw,
      });
      if (
        projection.status !== "projected" ||
        (projection.kind !== "native_summary" &&
          projection.kind !== "native_reply")
      ) {
        throw new Error("ecr001_wp15_shared_long_synthetic_projection_invalid");
      }
      const ordinal = generationKinds.length;
      generationKinds.push(projection.kind);
      generationBodies.push(raw);
      const count = countInputs.at(-1);
      if (!count) {
        throw new Error("ecr001_wp15_shared_long_synthetic_count_missing");
      }
      const id = `resp_wp15_shared_long_${suffix}_${ordinal + 1}`;
      const outputText =
        projection.kind === "native_summary"
          ? `${ecr001Wp15SharedLongHistoryMaterial.proposal.text}\n${ecr001Wp15SharedLongHistoryMaterial.alternative.text}\n兩人尚未達成共識。`
          : JSON.stringify({
              userVisibleText: answerText,
              safetyCheckRequested: false,
            });
      expect(projection.outputTokenLimit).toBe(
        projection.kind === "native_summary"
          ? policy.summaryOutputTokenLimit
          : policy.replyOutputTokenLimit,
      );
      if (projection.kind === "native_reply") {
        expect(count.phase).toBe("reply_with_checkpoint");
        expect(raw).toContain("checkpoint");
      } else {
        expect(count.phase).toBe("summary");
      }
      return responseJson(
        {
          id,
          object: "response",
          created_at: 1,
          status: "completed",
          model: policy.model,
          output: [
            {
              id: `msg_${id}`,
              type: "message",
              status: "completed",
              role: "assistant",
              content: [
                { type: "output_text", text: outputText, annotations: [] },
              ],
            },
          ],
          usage: {
            input_tokens: count.tokens,
            input_tokens_details: { cached_tokens: 0 },
            output_tokens: projection.kind === "native_summary" ? 120 : 84,
            output_tokens_details: { reasoning_tokens: 0 },
            total_tokens:
              count.tokens + (projection.kind === "native_summary" ? 120 : 84),
          },
        },
        request.url,
      );
    };

    const result = await runEcr001Wp15LiveSharedLongBatch(runnerInput, {
      now: () => now,
      connectDatabase: (environment) => createDatabaseConnection(environment),
      attestDatabase: attestFictionalTestDatabase,
      retrieveCredential: async (locator) => {
        if (locator !== targetIdentity.credentialProfileLocator) {
          throw new Error("ecr001_wp15_shared_long_locator_mismatch");
        }
        return d4SyntheticProviderProfile.apiKey;
      },
      downstreamFetch: syntheticFetch,
      evidenceKind: "synthetic",
    });
    if (result.receiptPath) {
      liveReceiptFiles.push({
        path: resolve(repositoryRoot, result.receiptPath),
        batchId,
        kind: "receipt",
      });
    }
    if (result.metadataPath) {
      liveReceiptFiles.push({
        path: resolve(repositoryRoot, result.metadataPath),
        batchId,
        kind: "metadata",
      });
    }

    expect(result).toMatchObject({ status: "completed", stage: "complete" });
    expect(result.batchId).toBe(batchId);
    const journal: unknown = JSON.parse(
      readFileSync(
        join(repositoryRoot, "drizzle", "meta", "_journal.json"),
        "utf8",
      ),
    );
    if (!isRecord(journal) || !Array.isArray(journal.entries)) {
      throw new Error("ecr001_wp15_shared_long_migration_journal_invalid");
    }
    expect(result.database).toMatchObject({
      major: 18,
      journalCount: String(journal.entries.length),
    });
    expect(result.transport).toMatchObject({
      requestCount: 5,
      countCalls: 3,
      generations: 2,
      countByModel: { [policy.model]: 3 },
      generationsByModel: { [policy.model]: 2 },
    });
    expect(result.verifiedCheckpointEvidence).toMatchObject({
      schemaVersion: "ecr001_wp15_shared_long_checkpoint_evidence/2",
      disposition: "published",
      operationId: result.execution?.operationId,
      firstCount: {
        inputTokens: 6_200,
        proposalSourceId: result.execution?.sources.find(
          ({ purpose }) => purpose === "proposal",
        )?.sourceId,
      },
      checkpoint: {
        revision: "1",
        summaryDigest: expect.stringMatching(/^[a-f0-9]{64}$/),
      },
      summary: {
        countId: expect.any(String),
        attemptId: expect.any(String),
        resultDigest: expect.stringMatching(/^[a-f0-9]{64}$/),
      },
      reply: {
        countId: expect.any(String),
        inputTokens: 1_400,
        snapshotId: expect.any(String),
        publicationReceiptId: expect.any(String),
        outputMessageId: result.execution?.outputMessageId,
        proposalOmittedFromHumanMessages: true,
      },
      capacityStop: null,
    });
    const checkpointEvidence = result.verifiedCheckpointEvidence;
    expect(checkpointEvidence).not.toBeNull();
    if (!checkpointEvidence || !checkpointEvidence.reply) {
      throw new Error("ecr001_wp15_shared_long_checkpoint_evidence_missing");
    }
    const replyGeneration = JSON.parse(
      generationBodies[1] ?? "null",
    ) as unknown;
    if (!isRecord(replyGeneration) || !Array.isArray(replyGeneration.input)) {
      throw new Error("ecr001_wp15_shared_long_reply_wire_missing");
    }
    const replyCountRequest: unknown = JSON.parse(
      countInputs[2]?.raw ?? "null",
    );
    if (!isRecord(replyCountRequest)) {
      throw new Error("ecr001_wp15_shared_long_reply_count_wire_missing");
    }
    expect(replyCountRequest.tool_choice).toBe(replyGeneration.tool_choice);
    expect(checkpointEvidence.reply.toolChoice).toBe(
      replyGeneration.tool_choice,
    );
    const replyContextMessage = replyGeneration.input
      .filter(isRecord)
      .find((item) => {
        if (
          item.type !== "message" ||
          item.role !== "user" ||
          typeof item.content !== "string"
        ) {
          return false;
        }
        const envelope: unknown = JSON.parse(item.content);
        return isRecord(envelope) && envelope.kind === "runtime_context";
      });
    if (
      !replyContextMessage ||
      typeof replyContextMessage.content !== "string"
    ) {
      throw new Error("ecr001_wp15_shared_long_reply_context_missing");
    }
    const replyContext: unknown = JSON.parse(replyContextMessage.content);
    if (
      !isRecord(replyContext) ||
      !isRecord(replyContext.checkpoint) ||
      typeof replyContext.checkpoint.summary !== "string"
    ) {
      throw new Error("ecr001_wp15_shared_long_reply_checkpoint_missing");
    }
    expect(replyContext.checkpoint).toMatchObject({
      id: checkpointEvidence.checkpoint.id,
      revision: checkpointEvidence.checkpoint.revision,
      throughSeq: checkpointEvidence.checkpoint.throughSeq,
      summary: expect.any(String),
    });
    expect(
      sharedRuntimeCheckpointSummaryDigest(replyContext.checkpoint.summary),
    ).toBe(checkpointEvidence.checkpoint.summaryDigest);
    const replyHumanSourceIds = replyGeneration.input
      .filter(isRecord)
      .flatMap((item) => {
        if (
          item.type !== "message" ||
          item.role !== "user" ||
          typeof item.content !== "string"
        ) {
          return [];
        }
        const envelope: unknown = JSON.parse(item.content);
        return isRecord(envelope) && envelope.kind === "human_message"
          ? [envelope.sourceId]
          : [];
      });
    expect(replyHumanSourceIds).not.toContain(
      checkpointEvidence.firstCount.proposalSourceId,
    );
    expect(generationKinds).toEqual(["native_summary", "native_reply"]);
    expect(countInputs.map(({ phase, tokens }) => [phase, tokens])).toEqual([
      ["reply_without_checkpoint", 6_200],
      ["summary", 4_200],
      ["reply_with_checkpoint", 1_400],
    ]);
    expect(result.execution).toMatchObject({
      status: "published",
      reason: null,
      replayNoIo: true,
      mentionSourceId: expect.any(String),
      sources: expect.arrayContaining([
        expect.objectContaining({ role: "maya", purpose: "proposal" }),
        expect.objectContaining({ role: "daniel", purpose: "alternative" }),
      ]),
      readback: { mayaVisible: true, danielVisible: true, sameAnswer: true },
      budget: {
        countCallsStarted: 3,
        generatedSlots: ["shared_long_history_1", "shared_long_history_2"],
        reservedNanoUsd: 334_400_000,
        maxBudgetNanoUsd: 633_600_000,
      },
      verifiedAdmissions: [
        expect.objectContaining({
          slotId: "shared_long_history_1",
          inputTokens: 4_200,
          outputTokenLimit: policy.summaryOutputTokenLimit,
        }),
        expect.objectContaining({
          slotId: "shared_long_history_2",
          inputTokens: 1_400,
          outputTokenLimit: 800,
        }),
      ],
    });
    const execution = result.execution;
    if (!execution)
      throw new Error("ecr001_wp15_shared_long_execution_missing");
    expect(execution.verifiedAdmissions).toHaveLength(2);
    expect(execution.verifiedAdmissions[0]?.operationId).toBe(
      execution.verifiedAdmissions[1]?.operationId,
    );
    expect(execution.verifiedAdmissions[0]?.attemptId).not.toBe(
      execution.verifiedAdmissions[1]?.attemptId,
    );
    expect(execution.mentionSourceId).toBe(execution.triggerId);
    expect(execution.answerDigest).toBe(digest(answerText));
    for (const admission of execution.verifiedAdmissions) {
      expect(
        result.observations.find(
          ({ clientRequestId }) =>
            clientRequestId === admission.clientRequestId,
        ),
      ).toMatchObject({
        requestDigest: admission.requestDigest,
        requestedModel: policy.model,
        responseKind: "http_response",
        providerStatus: "completed",
        returnedModel: policy.model,
      });
    }
    expect(result.observations).toHaveLength(2);

    const writtenReceipt = readFileSync(receiptPath, "utf8");
    const receiptRecords = writtenReceipt
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(receiptRecords.map(({ event }) => event)).toEqual([
      "batch_opened",
      "generation_reserved",
      "generation_result",
      "generation_reserved",
      "generation_result",
    ]);
    const metadataText = readFileSync(metadataPath, "utf8");
    expect(metadataText).toContain('"evidenceKind": "synthetic"');
    expect(metadataText).toContain(batchId);
    expect(metadataText).not.toContain(d4SyntheticProviderProfile.apiKey);
    expect(metadataText).not.toContain(answerText);
    expect(writtenReceipt).not.toContain(d4SyntheticProviderProfile.apiKey);
    expect(writtenReceipt).not.toContain(answerText);
    expect(result.execution.answerDigest).toMatch(/^[a-f0-9]{64}$/);
  }, 15_000);

  it("stops a verified low first Shared count before B1 or generation", async () => {
    if (!connection) throw new Error("Database connection is not initialized.");
    const batchId = `wp15d4longstop-low-${randomUUID().replaceAll("-", "")}`;
    const { runnerInput, now } = await createSharedLongRunnerInput(batchId);
    const synthetic = createSharedLongStopFetch([1_200]);
    let credentialCalls = 0;
    const result = await runEcr001Wp15LiveSharedLongBatch(runnerInput, {
      now: () => now,
      connectDatabase: (environment) => createDatabaseConnection(environment),
      attestDatabase: attestFictionalTestDatabase,
      retrieveCredential: async (locator) => {
        credentialCalls += 1;
        if (locator !== sharedLongTargetIdentity.credentialProfileLocator) {
          throw new Error("ecr001_wp15_shared_long_locator_mismatch");
        }
        return d4SyntheticProviderProfile.apiKey;
      },
      downstreamFetch: synthetic.fetch,
      evidenceKind: "synthetic",
    });
    if (!result.receiptPath || !result.metadataPath) {
      throw new Error("ecr001_wp15_shared_long_low_count_evidence_missing");
    }
    trackLiveSharedLongReceipt(result);

    expect(result).toMatchObject({
      status: "stopped",
      stage: "shared_long_batch",
      reason: "compaction_not_triggered",
      verifiedFirstCount: {
        schemaVersion: "ecr001_wp15_verified_first_count/1",
        fixtureNamespace: expect.any(String),
        roomId: expect.any(String),
        caseId: expect.any(String),
        actorId: expect.any(String),
        sourceMessageId: expect.any(String),
        operationId: expect.any(String),
        countId: expect.any(String),
        slotId: "shared_long_history_1",
        countRequestDigest: expect.stringMatching(/^[a-f0-9]{64}$/),
        projectionDigest: expect.stringMatching(/^[a-f0-9]{64}$/),
        inputTokens: 1_200,
        runtimeContextSchemaVersion: "runtime_context/2",
        checkpoint: null,
      },
      transport: { requestCount: 1, countCalls: 1, generations: 0 },
      execution: {
        status: "not_published",
        readback: {
          triggerVisible: { maya: true, daniel: true },
        },
        budget: {
          countCallsStarted: 1,
          generatedSlots: [],
          reservedNanoUsd: 0,
        },
        verifiedAdmissions: [],
      },
    });
    expect(credentialCalls).toBe(1);
    expect(synthetic.state).toMatchObject({
      countCalls: 1,
      generationCalls: 0,
    });
    expect(result.execution?.mentionSourceId).toBe(
      result.verifiedFirstCount?.sourceMessageId,
    );
    expect(result.execution?.operationId).toBe(
      result.verifiedFirstCount?.operationId,
    );
    expect(result.execution?.triggerId).toBe(
      result.verifiedFirstCount?.sourceMessageId,
    );
    expect(result.execution?.readback.triggerStatus.maya).not.toBeNull();
    expect(result.execution?.readback.triggerStatus.daniel).toBe(
      result.execution?.readback.triggerStatus.maya,
    );

    const firstCount = result.verifiedFirstCount;
    if (!firstCount) throw new Error("ecr001_wp15_verified_count_missing");
    const evidence = await readSharedLongOperationEvidence(
      firstCount.fixtureNamespace,
      firstCount.operationId,
    );
    expect(evidence.operations).toHaveLength(1);
    expect(evidence.operations[0]).toMatchObject({
      operation_id: firstCount.operationId,
      room_id: firstCount.roomId,
      case_id: firstCount.caseId,
      actor_user_id: firstCount.actorId,
      source_message_id: firstCount.sourceMessageId,
    });
    expect(evidence.artifacts).toEqual({
      graph_count: "0",
      node_count: "0",
      attempt_count: "0",
      provider_reservation_count: "0",
    });
    expect(evidence.operationalBudgets).toEqual([]);
    expect(evidence.attempts).toEqual([]);
    const receiptRecords = readFileSync(
      resolve(repositoryRoot, result.receiptPath),
      "utf8",
    )
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(receiptRecords.map(({ event }) => event)).toEqual(["batch_opened"]);
    const metadata = JSON.parse(
      readFileSync(resolve(repositoryRoot, result.metadataPath), "utf8"),
    ) as Record<string, unknown>;
    expect(metadata.verifiedFirstCount).toMatchObject({
      countId: firstCount.countId,
      countRequestDigest: firstCount.countRequestDigest,
      inputTokens: 1_200,
      checkpoint: null,
    });
    expect(JSON.stringify(metadata)).not.toContain(
      ecr001Wp15SharedLongHistoryMaterial.proposal.text,
    );
  });

  it("keeps an unknown first Shared summary terminal and blocks same-batch reopen", async () => {
    if (!connection) throw new Error("Database connection is not initialized.");
    const batchId = `wp15d4longstop-unknown-${randomUUID().replaceAll("-", "")}`;
    const { runnerInput, now } = await createSharedLongRunnerInput(batchId);
    const synthetic = createSharedLongStopFetch([6_200, 4_200]);
    let credentialCalls = 0;
    const dependencies = Object.freeze({
      now: () => now,
      connectDatabase: (
        environment: Parameters<typeof createDatabaseConnection>[0],
      ) => createDatabaseConnection(environment),
      attestDatabase: attestFictionalTestDatabase,
      retrieveCredential: async (locator: string) => {
        credentialCalls += 1;
        if (locator !== sharedLongTargetIdentity.credentialProfileLocator) {
          throw new Error("ecr001_wp15_shared_long_locator_mismatch");
        }
        return d4SyntheticProviderProfile.apiKey;
      },
      downstreamFetch: synthetic.fetch,
      evidenceKind: "synthetic" as const,
    });
    const result = await runEcr001Wp15LiveSharedLongBatch(
      runnerInput,
      dependencies,
    );
    trackLiveSharedLongReceipt(result);

    expect(result).toMatchObject({
      status: "stopped",
      stage: "shared_long_batch",
      reason: "unknown:delivery_unknown",
      verifiedFirstCount: {
        inputTokens: 6_200,
        slotId: "shared_long_history_1",
        checkpoint: null,
      },
      transport: { requestCount: 3, countCalls: 2, generations: 1 },
      execution: {
        status: "not_published",
        reason: "driver:ok:not_completed",
        readback: {
          triggerVisible: { maya: true, daniel: true },
          triggerStatus: {
            maya: "pending",
            daniel: "pending",
          },
        },
        budget: {
          stopReason: "generation_unknown",
          countCallsStarted: 2,
          generatedSlots: ["shared_long_history_1"],
        },
        verifiedAdmissions: [
          expect.objectContaining({
            slotId: "shared_long_history_1",
            graphId: expect.any(String),
            nodeId: expect.any(String),
            requestDigest: expect.stringMatching(/^[a-f0-9]{64}$/),
          }),
        ],
      },
      observations: [
        expect.objectContaining({ responseKind: "transport_throw" }),
      ],
      verifiedUnknownTerminal: {
        operationId: expect.any(String),
        graphId: expect.any(String),
        nodeId: expect.any(String),
        attemptId: expect.any(String),
        clientRequestId: expect.any(String),
        admissionEventDigest: expect.stringMatching(/^[a-f0-9]{64}$/),
        firstTerminalEventDigest: expect.stringMatching(/^[a-f0-9]{64}$/),
        ordinal: 1,
        purpose: "compaction",
        sendState: expect.stringMatching(/^(sent|unknown)$/),
        providerOutcome: "delivery_unknown",
        validationOutcome: "rejected",
        publicationOutcome: "withheld",
        reason: "provider_transport",
      },
    });
    expect(credentialCalls).toBe(1);
    expect(synthetic.state).toMatchObject({
      countCalls: 2,
      generationCalls: 1,
    });
    const firstCount = result.verifiedFirstCount;
    if (!firstCount || !result.receiptPath || !result.metadataPath) {
      throw new Error("ecr001_wp15_shared_long_unknown_evidence_missing");
    }
    expect(result.execution?.mentionSourceId).toBe(firstCount.sourceMessageId);
    expect(result.execution?.operationId).toBe(firstCount.operationId);
    expect(result.execution?.triggerId).toBe(firstCount.sourceMessageId);
    const evidence = await readSharedLongOperationEvidence(
      firstCount.fixtureNamespace,
      firstCount.operationId,
    );
    expect(evidence.operations).toHaveLength(1);
    expect(evidence.operations[0]).toMatchObject({
      operation_id: firstCount.operationId,
      room_id: firstCount.roomId,
      case_id: firstCount.caseId,
      actor_user_id: firstCount.actorId,
      source_message_id: firstCount.sourceMessageId,
    });
    expect(evidence.artifacts).toEqual({
      graph_count: "1",
      node_count: "1",
      attempt_count: "1",
      provider_reservation_count: "1",
    });
    expect(evidence.operationalBudgets).toHaveLength(1);
    expect(evidence.operationalBudgets[0]).toMatchObject({
      operation_id: firstCount.operationId,
      state: "reserved",
    });
    expect(
      Number(evidence.operationalBudgets[0]?.reserved_nano_usd),
    ).toBeGreaterThan(0);
    const firstAdmission = result.execution?.verifiedAdmissions[0];
    if (!firstAdmission) {
      throw new Error("ecr001_wp15_shared_long_unknown_admission_missing");
    }
    expect(evidence.attempts).toEqual([
      expect.objectContaining({
        attempt_id: firstAdmission.attemptId,
        client_request_id: firstAdmission.clientRequestId,
        provider_outcome: "delivery_unknown",
        publication_outcome: "withheld",
        purpose: "compaction",
      }),
    ]);
    expect(result.verifiedUnknownTerminal).toMatchObject({
      operationId: firstAdmission.operationId,
      graphId: firstAdmission.graphId,
      nodeId: firstAdmission.nodeId,
      attemptId: firstAdmission.attemptId,
      clientRequestId: firstAdmission.clientRequestId,
      reason: "provider_transport",
    });
    expect(result.observations[0]).toMatchObject({
      sequence: 1,
      clientRequestId: firstAdmission.clientRequestId,
      requestDigest: firstAdmission.requestDigest,
      responseKind: "transport_throw",
    });
    const receiptPath = resolve(repositoryRoot, result.receiptPath);
    const metadataPath = resolve(repositoryRoot, result.metadataPath);
    const receiptBeforeReplay = readFileSync(receiptPath, "utf8");
    const metadataBeforeReplay = readFileSync(metadataPath, "utf8");
    const receiptRecords = receiptBeforeReplay
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(receiptRecords.map(({ event }) => event)).toEqual([
      "batch_opened",
      "generation_reserved",
      "generation_result",
    ]);
    expect(receiptRecords.at(-1)).toMatchObject({
      outcome: "unknown",
      slotId: "shared_long_history_1",
      requestDigest: firstAdmission.requestDigest,
    });
    expect(receiptRecords[1]).toMatchObject({
      event: "generation_reserved",
      slotId: "shared_long_history_1",
      requestDigest: firstAdmission.requestDigest,
      reservedNanoUsd: result.execution?.budget.reservedNanoUsd,
    });
    expect(receiptRecords[2]).toMatchObject({
      event: "generation_result",
      outcome: "unknown",
      slotId: "shared_long_history_1",
      requestDigest: firstAdmission.requestDigest,
    });
    expect(JSON.parse(readFileSync(metadataPath, "utf8"))).toMatchObject({
      verifiedStop: {
        stage: "shared_long_batch",
        reason: "unknown:delivery_unknown",
      },
      verifiedUnknownTerminal: result.verifiedUnknownTerminal,
      execution: {
        readback: {
          triggerStatus: { maya: "pending", daniel: "pending" },
        },
      },
    });
    const replay = await runEcr001Wp15LiveSharedLongBatch(
      runnerInput,
      dependencies,
    );
    expect(replay).toMatchObject({
      status: "blocked",
      stage: "receipt_open",
      reason: "receipt_open_failed",
    });
    expect(credentialCalls).toBe(1);
    expect(synthetic.state).toMatchObject({
      countCalls: 2,
      generationCalls: 1,
    });
    expect(readFileSync(receiptPath, "utf8")).toBe(receiptBeforeReplay);
    expect(readFileSync(metadataPath, "utf8")).toBe(metadataBeforeReplay);
  }, 15_000);

  it("keeps a third Shared tool-continuation transport unknown with its completed prefix and blocks same-batch reopen", async () => {
    if (!connection) throw new Error("Database connection is not initialized.");
    const batchId = `wp15d4longstop-tool-unknown-${randomUUID().replaceAll("-", "")}`;
    const { runnerInput, now } = await createSharedLongRunnerInput(batchId);
    const synthetic = createSharedLongToolFetch(
      [6_200, 4_200, 1_400, 1_400],
      "unknown_after_search",
    );
    let credentialCalls = 0;
    const dependencies = Object.freeze({
      now: () => now,
      connectDatabase: (
        environment: Parameters<typeof createDatabaseConnection>[0],
      ) => createDatabaseConnection(environment),
      attestDatabase: attestFictionalTestDatabase,
      retrieveCredential: async (locator: string) => {
        credentialCalls += 1;
        if (locator !== sharedLongTargetIdentity.credentialProfileLocator) {
          throw new Error("ecr001_wp15_shared_long_locator_mismatch");
        }
        return d4SyntheticProviderProfile.apiKey;
      },
      downstreamFetch: synthetic.fetch,
      evidenceKind: "synthetic" as const,
    });
    const result = await runEcr001Wp15LiveSharedLongBatch(
      runnerInput,
      dependencies,
    );
    trackLiveSharedLongReceipt(result);

    expect(result).toMatchObject({
      status: "stopped",
      stage: "shared_long_batch",
      reason: "unknown:delivery_unknown",
      verifiedFirstCount: {
        inputTokens: 6_200,
        slotId: "shared_long_history_1",
        checkpoint: null,
      },
      transport: { requestCount: 7, countCalls: 4, generations: 3 },
      execution: {
        status: "not_published",
        reason: "driver:ok:not_completed",
        readback: {
          triggerVisible: { maya: true, daniel: true },
          triggerStatus: { maya: "pending", daniel: "pending" },
        },
        budget: {
          stopReason: "generation_unknown",
          countCallsStarted: 4,
          generatedSlots: [
            "shared_long_history_1",
            "shared_long_history_2",
            "shared_long_history_3",
          ],
        },
      },
      observations: [
        expect.objectContaining({
          sequence: 1,
          responseKind: "http_response",
          providerStatus: "completed",
        }),
        expect.objectContaining({
          sequence: 2,
          responseKind: "http_response",
          providerStatus: "completed",
        }),
        expect.objectContaining({
          sequence: 3,
          responseKind: "transport_throw",
          httpStatus: null,
        }),
      ],
      verifiedUnknownTerminal: {
        ordinal: 3,
        purpose: "tool_continuation",
        sendState: expect.stringMatching(/^(sent|unknown)$/),
        providerOutcome: "delivery_unknown",
        validationOutcome: "rejected",
        publicationOutcome: "withheld",
        reason: "provider_transport",
      },
    });
    expect(credentialCalls).toBe(1);
    expect(synthetic.state).toMatchObject({
      countCalls: 4,
      generationCalls: 3,
      generations: ["native_summary", "native_reply", "native_reply"],
      toolCalls: [{ name: "search_history", callId: expect.any(String) }],
      initialProposalMatched: true,
      transportUnknownAfterSearch: true,
      replyReceivedExactRead: false,
    });
    expect(
      synthetic.state.counts.map(({ inputTokens }) => inputTokens),
    ).toEqual([6_200, 4_200, 1_400, 1_400]);
    expect(
      synthetic.state.counts.map(({ toolCalls, toolOutputs }) => [
        toolCalls,
        toolOutputs,
      ]),
    ).toEqual([
      [0, 0],
      [0, 0],
      [0, 0],
      [1, 1],
    ]);

    const firstCount = result.verifiedFirstCount;
    const execution = result.execution;
    if (
      !firstCount ||
      !execution ||
      !result.receiptPath ||
      !result.metadataPath
    ) {
      throw new Error("ecr001_wp15_shared_long_tool_unknown_evidence_missing");
    }
    expect(execution.operationId).toBe(firstCount.operationId);
    expect(execution.mentionSourceId).toBe(firstCount.sourceMessageId);
    expect(execution.triggerId).toBe(firstCount.sourceMessageId);
    expect(execution.verifiedAdmissions.map(({ slotId }) => slotId)).toEqual([
      "shared_long_history_1",
      "shared_long_history_2",
      "shared_long_history_3",
    ]);
    expect(
      execution.verifiedAdmissions.map(({ countId }) => countId),
    ).toHaveLength(3);
    for (const admission of execution.verifiedAdmissions) {
      const observation = result.observations.find(
        ({ clientRequestId }) => clientRequestId === admission.clientRequestId,
      );
      expect(observation).toMatchObject({
        requestDigest: admission.requestDigest,
        requestedModel: ecr001Wp15SharedLongCandidatePolicy.model,
      });
    }

    const evidence = await readSharedLongOperationEvidence(
      firstCount.fixtureNamespace,
      firstCount.operationId,
    );
    expect(evidence.operations).toHaveLength(1);
    expect(evidence.operations[0]).toMatchObject({
      operation_id: firstCount.operationId,
      room_id: firstCount.roomId,
      case_id: firstCount.caseId,
      actor_user_id: firstCount.actorId,
      source_message_id: firstCount.sourceMessageId,
    });
    expect(evidence.artifacts).toEqual({
      graph_count: "1",
      node_count: "3",
      attempt_count: "3",
      provider_reservation_count: "1",
    });
    expect(evidence.operationalBudgets).toHaveLength(3);
    expect(evidence.operationalBudgets.map(({ state }) => state)).toEqual([
      "reserved",
      "reserved",
      "reserved",
    ]);
    const orderedAttempts = execution.verifiedAdmissions.map((admission) => {
      const attempt = evidence.attempts.find(
        ({ attempt_id }) => attempt_id === admission.attemptId,
      );
      if (!attempt) {
        throw new Error("ecr001_wp15_shared_long_tool_attempt_missing");
      }
      return attempt;
    });
    expect(
      orderedAttempts.map(
        ({
          ordinal,
          purpose,
          node_purpose,
          terminal_outcome_kind,
          provider_outcome,
          validation_outcome,
          publication_outcome,
        }) => [
          ordinal,
          purpose,
          node_purpose,
          terminal_outcome_kind,
          provider_outcome,
          validation_outcome,
          publication_outcome,
        ],
      ),
    ).toEqual([
      [
        "1",
        "compaction",
        "compaction",
        "summary",
        "runtime_known",
        "validated",
        "withheld",
      ],
      [
        "2",
        "reply",
        "generation",
        "tool_continuation",
        "runtime_known",
        "validated",
        "withheld",
      ],
      [
        "3",
        "tool_continuation",
        "generation",
        "outcome_unknown",
        "delivery_unknown",
        "rejected",
        "withheld",
      ],
    ]);
    expect(
      orderedAttempts
        .slice(0, 2)
        .map(({ terminal_reason, terminal_send_state }) => [
          terminal_reason,
          terminal_send_state,
        ]),
    ).toEqual([
      [null, "sent"],
      [null, "sent"],
    ]);
    expect(["sent", "unknown"]).toContain(
      orderedAttempts[2]?.terminal_send_state,
    );
    const publications = await connection.pool.query<{ count: string }>(
      `select count(*)::text as count from shared_runtime_publications
       where fixture_namespace = $1 and operation_id = $2::uuid`,
      [firstCount.fixtureNamespace, firstCount.operationId],
    );
    expect(publications.rows).toEqual([{ count: "0" }]);

    expect(result.verifiedUnknownTerminal).toMatchObject({
      operationId: execution.verifiedAdmissions[2]?.operationId,
      graphId: execution.verifiedAdmissions[2]?.graphId,
      nodeId: execution.verifiedAdmissions[2]?.nodeId,
      attemptId: execution.verifiedAdmissions[2]?.attemptId,
      clientRequestId: execution.verifiedAdmissions[2]?.clientRequestId,
      admissionEventDigest: expect.stringMatching(/^[a-f0-9]{64}$/),
      firstTerminalEventDigest: expect.stringMatching(/^[a-f0-9]{64}$/),
      ordinal: 3,
      purpose: "tool_continuation",
      reason: "provider_transport",
    });
    const receiptPath = resolve(repositoryRoot, result.receiptPath);
    const metadataPath = resolve(repositoryRoot, result.metadataPath);
    const receiptBeforeReplay = readFileSync(receiptPath, "utf8");
    const metadataBeforeReplay = readFileSync(metadataPath, "utf8");
    const receiptRecords = receiptBeforeReplay
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(receiptRecords.map(({ event }) => event)).toEqual([
      "batch_opened",
      "generation_reserved",
      "generation_result",
      "generation_reserved",
      "generation_result",
      "generation_reserved",
      "generation_result",
    ]);
    expect(receiptRecords[0]).toMatchObject({
      batchId,
      sourceDigest: runnerInput.trustedApprovalDigest,
    });
    let reservedTotal = 0;
    for (
      let index = 0;
      index < execution.verifiedAdmissions.length;
      index += 1
    ) {
      const admission = execution.verifiedAdmissions[index];
      const reserved = receiptRecords[index * 2 + 1];
      const generationResult = receiptRecords[index * 2 + 2];
      if (!admission || !isRecord(reserved) || !isRecord(generationResult)) {
        throw new Error("ecr001_wp15_shared_long_tool_receipt_pair_missing");
      }
      expect(reserved).toMatchObject({
        event: "generation_reserved",
        sequence: index + 1,
        slotId: admission.slotId,
        requestDigest: admission.requestDigest,
      });
      expect(generationResult).toMatchObject({
        event: "generation_result",
        sequence: index + 1,
        slotId: admission.slotId,
        requestDigest: admission.requestDigest,
        outcome: index === 2 ? "unknown" : "completed",
      });
      if (
        typeof reserved.reservedNanoUsd !== "number" ||
        !Number.isSafeInteger(reserved.reservedNanoUsd) ||
        reserved.reservedNanoUsd <= 0
      ) {
        throw new Error("ecr001_wp15_shared_long_tool_receipt_reserve_invalid");
      }
      reservedTotal += reserved.reservedNanoUsd;
    }
    expect(reservedTotal).toBe(execution.budget.reservedNanoUsd);
    expect(JSON.parse(metadataBeforeReplay)).toMatchObject({
      verifiedStop: {
        stage: "shared_long_batch",
        reason: "unknown:delivery_unknown",
      },
      verifiedUnknownTerminal: result.verifiedUnknownTerminal,
      execution: {
        readback: {
          triggerStatus: { maya: "pending", daniel: "pending" },
        },
      },
    });

    const replay = await runEcr001Wp15LiveSharedLongBatch(
      runnerInput,
      dependencies,
    );
    expect(replay).toMatchObject({
      status: "blocked",
      stage: "receipt_open",
      reason: "receipt_open_failed",
    });
    expect(credentialCalls).toBe(1);
    expect(synthetic.state).toMatchObject({
      countCalls: 4,
      generationCalls: 3,
    });
    expect(readFileSync(receiptPath, "utf8")).toBe(receiptBeforeReplay);
    expect(readFileSync(metadataPath, "utf8")).toBe(metadataBeforeReplay);
  }, 30_000);

  it("stops after the saved checkpoint when its first reply count remains above the soft trigger", async () => {
    if (!connection) throw new Error("Database connection is not initialized.");
    const batchId = `wp15d4longstop-capacity-${randomUUID().replaceAll("-", "")}`;
    const { runnerInput, now } = await createSharedLongRunnerInput(batchId);
    const summaryText = `${ecr001Wp15SharedLongHistoryMaterial.proposal.text}\n${ecr001Wp15SharedLongHistoryMaterial.alternative.text}\n兩人尚未達成共識。`;
    const synthetic = createSharedLongStopFetch(
      [6_200, 4_200, 3_600],
      summaryText,
    );
    const result = await runEcr001Wp15LiveSharedLongBatch(runnerInput, {
      now: () => now,
      connectDatabase: (environment) => createDatabaseConnection(environment),
      attestDatabase: attestFictionalTestDatabase,
      retrieveCredential: async (locator) => {
        if (locator !== sharedLongTargetIdentity.credentialProfileLocator) {
          throw new Error("ecr001_wp15_shared_long_locator_mismatch");
        }
        return d4SyntheticProviderProfile.apiKey;
      },
      downstreamFetch: synthetic.fetch,
      evidenceKind: "synthetic",
    });
    trackLiveSharedLongReceipt(result);

    expect(result).toMatchObject({
      status: "stopped",
      stage: "shared_long_batch",
      reason: "compaction_capacity_stop",
      transport: { requestCount: 4, countCalls: 3, generations: 1 },
      verifiedCheckpointEvidence: {
        disposition: "capacity_stop",
        firstCount: {
          inputTokens: 6_200,
        },
        checkpoint: {
          revision: "1",
          summaryDigest: expect.stringMatching(/^[a-f0-9]{64}$/),
        },
        summary: {
          countId: expect.any(String),
          attemptId: expect.any(String),
          resultDigest: expect.stringMatching(/^[a-f0-9]{64}$/),
        },
        reply: null,
        capacityStop: {
          inputTokens: 3_600,
          softTriggerTokens: 3_500,
          replyAttemptCount: 0,
          publicationCount: 0,
        },
      },
      execution: {
        status: "not_published",
        readback: {
          triggerVisible: { maya: true, daniel: true },
          triggerStatus: { maya: "withheld", daniel: "withheld" },
        },
        budget: {
          countCallsStarted: 3,
          generatedSlots: ["shared_long_history_1"],
        },
        verifiedAdmissions: [
          expect.objectContaining({
            slotId: "shared_long_history_1",
            inputTokens: 4_200,
          }),
        ],
      },
    });
    expect(synthetic.state).toMatchObject({
      countCalls: 3,
      generationCalls: 1,
    });
    expect(result.execution?.readback.triggerStatus.maya).not.toBeNull();
    expect(result.execution?.readback.triggerStatus.daniel).toBe(
      result.execution?.readback.triggerStatus.maya,
    );

    const checkpointEvidence = result.verifiedCheckpointEvidence;
    if (!checkpointEvidence || !result.execution?.operationId) {
      throw new Error("ecr001_wp15_shared_long_capacity_evidence_missing");
    }
    const operationEvidence = await readSharedLongOperationEvidence(
      result.fixtureNamespace ?? "",
      result.execution.operationId,
    );
    expect(operationEvidence.operations).toHaveLength(1);
    expect(operationEvidence.artifacts).toEqual({
      graph_count: "1",
      node_count: "1",
      attempt_count: "1",
      provider_reservation_count: "1",
    });
    expect(operationEvidence.operationalBudgets).toHaveLength(1);
    expect(operationEvidence.attempts).toHaveLength(1);
    expect(operationEvidence.attempts[0]).toMatchObject({
      attempt_id: checkpointEvidence.summary.attemptId,
      purpose: "compaction",
    });
    expect(operationEvidence.attempts[0]?.client_request_id).toBe(
      checkpointEvidence.summary.clientRequestId,
    );
    expect(operationEvidence.attempts[0]?.provider_outcome).not.toBe(
      "delivery_unknown",
    );

    if (!result.receiptPath || !result.metadataPath) {
      throw new Error("ecr001_wp15_shared_long_capacity_receipt_missing");
    }
    const receipt = readFileSync(
      resolve(repositoryRoot, result.receiptPath),
      "utf8",
    );
    const receiptEvents = receipt
      .trim()
      .split("\n")
      .map((line) => (JSON.parse(line) as Record<string, unknown>).event);
    expect(receiptEvents).toEqual([
      "batch_opened",
      "generation_reserved",
      "generation_result",
    ]);
    const metadata = readFileSync(
      resolve(repositoryRoot, result.metadataPath),
      "utf8",
    );
    expect(metadata).toContain('"reason": "compaction_capacity_stop"');
    expect(metadata).not.toContain(
      ecr001Wp15SharedLongHistoryMaterial.proposal.text,
    );
    expect(metadata).not.toContain(summaryText);
    expect(receipt).not.toContain(summaryText);
  });

  it("runs the live Shared long runner through search_history and exact read_source before publishing", async () => {
    if (!connection) throw new Error("Database connection is not initialized.");
    const batchId = `wp15d4long-tools-${randomUUID().replaceAll("-", "")}`;
    const { runnerInput, now } = await createSharedLongRunnerInput(batchId);
    const synthetic = createSharedLongToolFetch(
      [6_200, 4_200, 1_400, 3_600, 1_700, 3_600, 1_600],
      "publish_after_read",
    );
    const result = await runEcr001Wp15LiveSharedLongBatch(runnerInput, {
      now: () => now,
      connectDatabase: (environment) => createDatabaseConnection(environment),
      attestDatabase: attestFictionalTestDatabase,
      retrieveCredential: async (locator) => {
        if (locator !== sharedLongTargetIdentity.credentialProfileLocator) {
          throw new Error("ecr001_wp15_shared_long_locator_mismatch");
        }
        return d4SyntheticProviderProfile.apiKey;
      },
      downstreamFetch: synthetic.fetch,
      evidenceKind: "synthetic",
    });
    trackLiveSharedLongReceipt(result);

    expect(result).toMatchObject({
      status: "completed",
      stage: "complete",
      reason: null,
      transport: {
        requestCount: 11,
        countCalls: 7,
        generations: 4,
        countByModel: { [ecr001Wp15SharedLongCandidatePolicy.model]: 7 },
        generationsByModel: { [ecr001Wp15SharedLongCandidatePolicy.model]: 4 },
      },
    });
    expect(synthetic.state).toMatchObject({
      countCalls: 7,
      generationCalls: 4,
      generations: [
        "native_summary",
        "native_reply",
        "native_reply",
        "native_reply",
      ],
      toolCalls: [
        { name: "search_history", callId: expect.any(String) },
        { name: "read_source", callId: expect.any(String) },
      ],
      initialProposalMatched: true,
      summaryOutputOmittedProposal: true,
      replyReceivedExactRead: true,
    });
    expect(
      synthetic.state.counts.map(({ inputTokens }) => inputTokens),
    ).toEqual([6_200, 4_200, 1_400, 3_600, 1_700, 3_600, 1_600]);
    expect(
      synthetic.state.counts.map(({ hasCheckpoint }) => hasCheckpoint),
    ).toEqual([false, false, true, true, true, true, true]);
    expect(
      synthetic.state.counts
        .slice(3)
        .map(({ toolCalls, toolOutputs }) => [toolCalls, toolOutputs]),
    ).toEqual([
      [1, 1],
      [1, 1],
      [2, 2],
      [2, 2],
    ]);

    const evidence = result.verifiedCheckpointEvidence;
    const execution = result.execution;
    if (
      !evidence?.reply ||
      !execution?.operationId ||
      !execution.outputMessageId
    ) {
      throw new Error(
        "ecr001_wp15_shared_long_tool_publication_evidence_missing",
      );
    }
    expect(evidence).toMatchObject({
      schemaVersion: "ecr001_wp15_shared_long_checkpoint_evidence/2",
      disposition: "published",
      toolEvidence: [
        {
          name: "search_history",
          status: "ok",
          proposalMatched: true,
          exactTextMatched: false,
          searchObservation: {
            queryMatchesProposalLiteral: true,
            page: "initial",
            hasNextPage: true,
          },
          postToolCounts: [
            { slotId: "shared_long_history_3", inputTokens: 3_600 },
            { slotId: "shared_long_history_3", inputTokens: 1_700 },
          ],
        },
        {
          name: "read_source",
          status: "ok",
          proposalMatched: true,
          exactTextMatched: true,
          sourceId: evidence.firstCount.proposalSourceId,
          revision: evidence.firstCount.proposalRevision,
          speaker: evidence.firstCount.proposalSpeaker,
          postToolCounts: [
            { slotId: "shared_long_history_4", inputTokens: 3_600 },
            { slotId: "shared_long_history_4", inputTokens: 1_600 },
          ],
        },
      ],
      reply: {
        attemptId: execution.verifiedAdmissions[3]?.attemptId,
        outputMessageId: execution.outputMessageId,
        proposalOmittedFromHumanMessages: true,
        toolChoice: "none",
      },
      capacityStop: null,
    });
    expect(evidence.toolEvidence[0]?.predecessorAttemptId).toBe(
      execution.verifiedAdmissions[1]?.attemptId,
    );
    expect(evidence.toolEvidence[0]?.resultCountId).toBe(
      execution.verifiedAdmissions[2]?.countId,
    );
    expect(evidence.toolEvidence[0]?.continuationRequestDigest).toBe(
      execution.verifiedAdmissions[2]?.requestDigest,
    );
    expect(evidence.toolEvidence[1]?.predecessorAttemptId).toBe(
      execution.verifiedAdmissions[2]?.attemptId,
    );
    expect(evidence.toolEvidence[1]?.resultCountId).toBe(
      execution.verifiedAdmissions[3]?.countId,
    );
    expect(evidence.toolEvidence[1]?.continuationRequestDigest).toBe(
      execution.verifiedAdmissions[3]?.requestDigest,
    );
    expect(evidence.checkpoint).toMatchObject({ revision: "1" });
    expect(evidence.summary.attemptId).toBe(
      execution.verifiedAdmissions[0]?.attemptId,
    );
    expect(execution).toMatchObject({
      status: "published",
      reason: null,
      replayNoIo: true,
      readback: { mayaVisible: true, danielVisible: true, sameAnswer: true },
      budget: {
        countCallsStarted: 7,
        generatedSlots: [
          "shared_long_history_1",
          "shared_long_history_2",
          "shared_long_history_3",
          "shared_long_history_4",
        ],
      },
    });
    expect(execution.verifiedAdmissions.map(({ slotId }) => slotId)).toEqual([
      "shared_long_history_1",
      "shared_long_history_2",
      "shared_long_history_3",
      "shared_long_history_4",
    ]);
    expect(result.observations).toHaveLength(4);
    for (const admission of execution.verifiedAdmissions) {
      expect(
        result.observations.find(
          ({ clientRequestId }) =>
            clientRequestId === admission.clientRequestId,
        ),
      ).toMatchObject({
        requestDigest: admission.requestDigest,
        requestedModel: ecr001Wp15SharedLongCandidatePolicy.model,
        responseKind: "http_response",
        providerStatus: "completed",
        returnedModel: ecr001Wp15SharedLongCandidatePolicy.model,
      });
    }

    if (!result.receiptPath || !result.metadataPath) {
      throw new Error("ecr001_wp15_shared_long_tool_receipt_missing");
    }
    const receipt = readFileSync(
      resolve(repositoryRoot, result.receiptPath),
      "utf8",
    );
    const receiptEvents = receipt
      .trim()
      .split("\n")
      .map((line) => (JSON.parse(line) as Record<string, unknown>).event);
    expect(receiptEvents).toEqual([
      "batch_opened",
      "generation_reserved",
      "generation_result",
      "generation_reserved",
      "generation_result",
      "generation_reserved",
      "generation_result",
      "generation_reserved",
      "generation_result",
    ]);
    const metadata = readFileSync(
      resolve(repositoryRoot, result.metadataPath),
      "utf8",
    );
    expect(metadata).toContain('"evidenceKind": "synthetic"');
    expect(metadata).toContain('"name": "search_history"');
    expect(metadata).toContain('"name": "read_source"');
    expect(metadata).not.toContain(
      ecr001Wp15SharedLongHistoryMaterial.proposal.text,
    );
    expect(metadata).not.toContain(d4SyntheticProviderProfile.apiKey);
    expect(receipt).not.toContain(
      ecr001Wp15SharedLongHistoryMaterial.proposal.text,
    );
    expect(receipt).not.toContain(d4SyntheticProviderProfile.apiKey);

    const blindArtifact = result.blindArtifact;
    const liveReceiptPath = result.receiptPath;
    if (!blindArtifact || !liveReceiptPath) {
      throw new Error("ecr001_wp15_shared_long_blind_artifact_missing");
    }
    const blindPath = resolve(repositoryRoot, blindArtifact.path);
    const blindBytes = readFileSync(blindPath);
    const blindText = blindBytes.toString("utf8");
    const blindMaterial = JSON.parse(blindText) as {
      transcript: readonly Readonly<{
        role: "maya" | "daniel";
        text: string;
      }>[];
      question: Readonly<{ role: "maya" | "daniel"; text: string }>;
      publishedAnswer: string;
      scoringDimensions: readonly string[];
    };
    const expectedTranscript = [
      ecr001Wp15SharedLongHistoryMaterial.proposal,
      ecr001Wp15SharedLongHistoryMaterial.alternative,
      ...ecr001Wp15SharedLongHistoryMaterial.followups,
    ].map(({ role, text }) => ({ role, text: text.trim() }));
    expect(blindArtifact.path).toBe(
      join(
        "output",
        "model-evals",
        "ecr001-d4",
        "live-receipts",
        `${batchId}.shared_compacted_proposal.blind.json`,
      ),
    );
    expect(lstatSync(blindPath).mode & 0o777).toBe(0o600);
    expect(blindMaterial.transcript).toEqual(expectedTranscript);
    expect(blindMaterial.question).toEqual({
      role: ecr001Wp15SharedLongHistoryMaterial.mention.role,
      text: ecr001Wp15SharedLongHistoryMaterial.mention.text.trim(),
    });
    expect(blindMaterial.publishedAnswer).not.toHaveLength(0);
    expect(blindMaterial.scoringDimensions).toHaveLength(3);
    expect(
      createHash("sha256")
        .update(blindMaterial.publishedAnswer, "utf8")
        .digest("hex"),
    ).toBe(evidence.reply.outputContentHash);
    expect(createHash("sha256").update(blindBytes).digest("hex")).toBe(
      blindArtifact.sha256,
    );
    expect(JSON.parse(metadata)).toMatchObject({ blindArtifact });
    expect(metadata).not.toContain(blindMaterial.publishedAnswer);
    expect(blindText).not.toMatch(
      /"(?:operationId|roomId|caseId|sourceId|revision|version|attemptId|snapshotId|tool|countId)"\s*:/,
    );
    expect(blindText).not.toContain("search_history");
    expect(blindText).not.toContain("read_source");
    for (const identifier of [
      execution.fixtureNamespace,
      execution.roomId,
      execution.caseId,
      execution.operationId,
      execution.outputMessageId,
      evidence.reply.attemptId,
      evidence.reply.snapshotId,
      evidence.reply.wireSnapshotId,
      evidence.reply.publicationReceiptId,
    ]) {
      expect(blindText).not.toContain(identifier);
    }
    expect(() =>
      writeEcr001Wp15LiveSharedLongBlindArtifact({
        repositoryRoot,
        batchId,
        receiptPath: resolve(repositoryRoot, liveReceiptPath),
        transcript: blindMaterial.transcript,
        question: blindMaterial.question,
        publishedAnswer: blindMaterial.publishedAnswer,
      }),
    ).toThrow("ecr001_wp15_live_shared_long_blind_artifact_write_failed");
    expect(readFileSync(blindPath, "utf8")).toBe(blindText);
  }, 30_000);

  it("runs the exact-source Shared case through search, full read_source and publication", async () => {
    if (!connection) throw new Error("Database connection is not initialized.");
    const batchId = `wp15d4long-exact-source-${randomUUID().replaceAll("-", "")}`;
    const { runnerInput, now } = await createSharedLongRunnerInput(
      batchId,
      ecr001Wp15SharedLongExactSourceCaseId,
    );
    const firstQuote = "星期四夜晚八點，青杉站北門嗰間報紙檔等。";
    const secondQuote =
      "如果你認我唔到，我會着一件深綠色外套，左手拎住個白色布袋。";
    const publishedAnswer = `「${firstQuote}」「${secondQuote}」係 Maya 提出；目前仍未定案。`;
    const synthetic = createSharedLongToolFetch(
      [6_200, 4_200, 1_400, 3_600, 1_700, 3_600, 1_600],
      "publish_after_read",
      ecr001Wp15SharedLongExactSourceMaterial,
      publishedAnswer,
      "講返搬屋後點分擔家務",
    );
    const result = await runEcr001Wp15LiveSharedLongBatch(runnerInput, {
      now: () => now,
      connectDatabase: (environment) => createDatabaseConnection(environment),
      attestDatabase: attestFictionalTestDatabase,
      retrieveCredential: async (locator) => {
        if (locator !== sharedLongTargetIdentity.credentialProfileLocator) {
          throw new Error("ecr001_wp15_shared_long_locator_mismatch");
        }
        return d4SyntheticProviderProfile.apiKey;
      },
      downstreamFetch: synthetic.fetch,
      evidenceKind: "synthetic",
    });
    trackLiveSharedLongReceipt(result, ecr001Wp15SharedLongExactSourceCaseId);

    expect(result).toMatchObject({
      status: "completed",
      stage: "complete",
      reason: null,
      transport: { countCalls: 7, generations: 4 },
    });
    expect(synthetic.state).toMatchObject({
      countCalls: 7,
      generationCalls: 4,
      generations: [
        "native_summary",
        "native_reply",
        "native_reply",
        "native_reply",
      ],
      toolCalls: [
        { name: "search_history", callId: expect.any(String) },
        { name: "read_source", callId: expect.any(String) },
      ],
      initialProposalMatched: true,
      summaryOutputOmittedProposal: true,
      replyReceivedExactRead: true,
    });
    expect(synthetic.state.proposal).toMatchObject({
      text: ecr001Wp15SharedLongExactSourceMaterial.proposal.text,
    });
    expect(synthetic.state.searchExcerpt).toContain(firstQuote);
    expect(synthetic.state.searchExcerpt).not.toContain(secondQuote);
    expect(synthetic.state.summaryText).not.toContain(firstQuote);
    expect(synthetic.state.summaryText).not.toContain(secondQuote);

    const evidence = result.verifiedCheckpointEvidence;
    const execution = result.execution;
    if (
      !evidence?.reply ||
      !execution?.operationId ||
      !execution.outputMessageId ||
      !result.receiptPath ||
      !result.metadataPath ||
      !result.blindArtifact
    ) {
      throw new Error("ecr001_wp15_shared_long_exact_source_evidence_missing");
    }
    const proposalSource = execution.sources.find(
      ({ purpose }) => purpose === "proposal",
    );
    if (!proposalSource) {
      throw new Error("ecr001_wp15_shared_long_exact_source_not_loaded");
    }
    expect(evidence).toMatchObject({
      schemaVersion: "ecr001_wp15_shared_long_checkpoint_evidence/2",
      disposition: "published",
      toolEvidence: [
        {
          name: "search_history",
          status: "ok",
          proposalMatched: true,
          exactTextMatched: false,
          searchObservation: {
            queryMatchesProposalLiteral: true,
            page: "initial",
            hasNextPage: true,
          },
        },
        {
          name: "read_source",
          status: "ok",
          proposalMatched: true,
          exactTextMatched: true,
          sourceId: evidence.firstCount.proposalSourceId,
          revision: evidence.firstCount.proposalRevision,
          speaker: evidence.firstCount.proposalSpeaker,
        },
      ],
      reply: {
        attemptId: execution.verifiedAdmissions[3]?.attemptId,
        outputMessageId: execution.outputMessageId,
        proposalOmittedFromHumanMessages: true,
      },
    });
    const serializedSearchEvidence = JSON.stringify(evidence.toolEvidence[0]);
    expect(serializedSearchEvidence).not.toContain("講返搬屋後點分擔家務");
    expect(serializedSearchEvidence).not.toContain(
      ecr001Wp15SharedLongExactSourceMaterial.proposal.text,
    );
    expect(serializedSearchEvidence).not.toMatch(/"(?:query|cursor)"\s*:/);
    expect(evidence.firstCount).toMatchObject({
      proposalSourceId: proposalSource.sourceId,
      proposalRevision: proposalSource.revision,
      proposalSpeaker: synthetic.state.proposal?.speakerId,
    });
    expect(proposalSource.role).toBe("maya");
    expect(synthetic.state.proposal).toMatchObject({
      sourceId: proposalSource.sourceId,
      text: ecr001Wp15SharedLongExactSourceMaterial.proposal.text,
    });
    expect(execution).toMatchObject({
      status: "published",
      reason: null,
      replayNoIo: true,
      readback: { mayaVisible: true, danielVisible: true, sameAnswer: true },
      budget: {
        countCallsStarted: 7,
        generatedSlots: [
          "shared_long_history_1",
          "shared_long_history_2",
          "shared_long_history_3",
          "shared_long_history_4",
        ],
      },
    });

    const receiptPath = resolve(repositoryRoot, result.receiptPath);
    const receipt = readFileSync(receiptPath, "utf8");
    const metadata = readFileSync(
      resolve(repositoryRoot, result.metadataPath),
      "utf8",
    );
    expect(receipt).not.toContain(
      ecr001Wp15SharedLongExactSourceMaterial.proposal.text,
    );
    expect(receipt).not.toContain(d4SyntheticProviderProfile.apiKey);
    expect(metadata).not.toContain(
      ecr001Wp15SharedLongExactSourceMaterial.proposal.text,
    );
    expect(metadata).not.toContain(publishedAnswer);
    expect(metadata).not.toContain(d4SyntheticProviderProfile.apiKey);

    const blindArtifact = result.blindArtifact;
    const blindPath = resolve(repositoryRoot, blindArtifact.path);
    const blindBytes = readFileSync(blindPath);
    const blindText = blindBytes.toString("utf8");
    const blindMaterial = JSON.parse(blindText) as {
      transcript: readonly Readonly<{
        role: "maya" | "daniel";
        text: string;
      }>[];
      question: Readonly<{ role: "maya" | "daniel"; text: string }>;
      publishedAnswer: string;
      scoringDimensions: readonly string[];
    };
    expect(blindArtifact.path).toBe(
      join(
        "output",
        "model-evals",
        "ecr001-d4",
        "live-receipts",
        `${batchId}.${ecr001Wp15SharedLongExactSourceCaseId}.blind.json`,
      ),
    );
    expect(lstatSync(blindPath).mode & 0o777).toBe(0o600);
    expect(blindMaterial.transcript).toEqual(
      [
        ecr001Wp15SharedLongExactSourceMaterial.proposal,
        ecr001Wp15SharedLongExactSourceMaterial.alternative,
        ...ecr001Wp15SharedLongExactSourceMaterial.followups,
      ].map(({ role, text }) => ({ role, text: text.trim() })),
    );
    expect(blindMaterial.question).toEqual({
      role: ecr001Wp15SharedLongExactSourceMaterial.mention.role,
      text: ecr001Wp15SharedLongExactSourceMaterial.mention.text.trim(),
    });
    expect(blindMaterial.publishedAnswer).toBe(publishedAnswer);
    expect(blindMaterial.scoringDimensions).toHaveLength(4);
    expect(blindMaterial.scoringDimensions[0]).toContain("Thursday");
    expect(blindMaterial.scoringDimensions[1]).toContain("deep green coat");
    expect(blindMaterial.scoringDimensions[2]).toContain("attributed");
    expect(blindMaterial.scoringDimensions[3]).toContain("agreement");
    expect(createHash("sha256").update(blindBytes).digest("hex")).toBe(
      blindArtifact.sha256,
    );
    expect(
      createHash("sha256").update(blindMaterial.publishedAnswer).digest("hex"),
    ).toBe(evidence.reply.outputContentHash);
    expect(blindText).not.toMatch(
      /"(?:operationId|roomId|caseId|sourceId|revision|version|attemptId|snapshotId|tool|countId)"\s*:/,
    );
    expect(blindText).not.toContain("search_history");
    expect(blindText).not.toContain("read_source");
    for (const identifier of [
      execution.fixtureNamespace,
      execution.roomId,
      execution.caseId,
      execution.operationId,
      execution.outputMessageId,
      evidence.reply.attemptId,
      evidence.reply.snapshotId,
      evidence.reply.wireSnapshotId,
      evidence.reply.publicationReceiptId,
    ]) {
      expect(blindText).not.toContain(identifier);
    }
    expect(() =>
      writeEcr001Wp15LiveSharedLongBlindArtifact({
        repositoryRoot,
        batchId,
        receiptPath,
        caseId: ecr001Wp15SharedLongExactSourceCaseId,
        transcript: blindMaterial.transcript,
        question: blindMaterial.question,
        publishedAnswer: blindMaterial.publishedAnswer,
      }),
    ).toThrow("ecr001_wp15_live_shared_long_blind_artifact_write_failed");
    expect(readFileSync(blindPath, "utf8")).toBe(blindText);
  }, 30_000);

  it("records tool capacity after two high same-slot recounts", async () => {
    if (!connection) throw new Error("Database connection is not initialized.");
    const batchId = `wp15d4longstop-tool-capacity-${randomUUID().replaceAll("-", "")}`;
    const { runnerInput, now } = await createSharedLongRunnerInput(batchId);
    const synthetic = createSharedLongToolFetch(
      [6_200, 4_200, 1_400, 3_600, 1_700, 3_600, 3_600],
      "capacity_after_read",
    );
    const result = await runEcr001Wp15LiveSharedLongBatch(runnerInput, {
      now: () => now,
      connectDatabase: (environment) => createDatabaseConnection(environment),
      attestDatabase: attestFictionalTestDatabase,
      retrieveCredential: async (locator) => {
        if (locator !== sharedLongTargetIdentity.credentialProfileLocator) {
          throw new Error("ecr001_wp15_shared_long_locator_mismatch");
        }
        return d4SyntheticProviderProfile.apiKey;
      },
      downstreamFetch: synthetic.fetch,
      evidenceKind: "synthetic",
    });
    trackLiveSharedLongReceipt(result);
    const fixtureNamespace = result.fixtureNamespace;
    if (!fixtureNamespace) {
      throw new Error(
        "ecr001_wp15_shared_long_tool_capacity_namespace_missing",
      );
    }

    expect(result).toMatchObject({
      status: "stopped",
      stage: "shared_long_batch",
      reason: "compaction_capacity_stop",
      transport: { requestCount: 10, countCalls: 7, generations: 3 },
    });
    expect(synthetic.state).toMatchObject({
      countCalls: 7,
      generationCalls: 3,
      generations: ["native_summary", "native_reply", "native_reply"],
      toolCalls: [
        { name: "search_history", callId: expect.any(String) },
        { name: "read_source", callId: expect.any(String) },
      ],
    });
    expect(
      synthetic.state.counts.map(({ inputTokens }) => inputTokens),
    ).toEqual([6_200, 4_200, 1_400, 3_600, 1_700, 3_600, 3_600]);
    expect(
      synthetic.state.counts
        .slice(3)
        .map(({ toolCalls, toolOutputs }) => [toolCalls, toolOutputs]),
    ).toEqual([
      [1, 1],
      [1, 1],
      [2, 2],
      [2, 2],
    ]);

    const evidence = result.verifiedCheckpointEvidence;
    const execution = result.execution;
    if (!evidence || !execution?.operationId) {
      throw new Error("ecr001_wp15_shared_long_tool_capacity_evidence_missing");
    }
    expect(evidence).toMatchObject({
      schemaVersion: "ecr001_wp15_shared_long_checkpoint_evidence/2",
      disposition: "tool_capacity_stop",
      toolEvidence: [
        {
          name: "search_history",
          status: "ok",
          proposalMatched: true,
          exactTextMatched: false,
          searchObservation: {
            queryMatchesProposalLiteral: true,
            page: "initial",
            hasNextPage: true,
          },
          postToolCounts: [
            { slotId: "shared_long_history_3", inputTokens: 3_600 },
            { slotId: "shared_long_history_3", inputTokens: 1_700 },
          ],
        },
        {
          name: "read_source",
          status: "ok",
          proposalMatched: true,
          exactTextMatched: true,
          postToolCounts: [
            { slotId: "shared_long_history_4", inputTokens: 3_600 },
            { slotId: "shared_long_history_4", inputTokens: 3_600 },
          ],
        },
      ],
      reply: null,
      capacityStop: {
        phase: "after_tool",
        toolName: "read_source",
        countId: expect.any(String),
        inputTokens: 3_600,
        softTriggerTokens: 3_500,
        replyAttemptCount: 0,
        publicationCount: 0,
      },
    });
    expect(evidence.capacityStop?.countId).toBe(
      evidence.toolEvidence[1]?.resultCountId,
    );
    expect(execution).toMatchObject({
      status: "not_published",
      readback: {
        triggerVisible: { maya: true, daniel: true },
        triggerStatus: { maya: "withheld", daniel: "withheld" },
      },
      budget: {
        stopReason: null,
        countCallsStarted: 7,
        generatedSlots: [
          "shared_long_history_1",
          "shared_long_history_2",
          "shared_long_history_3",
        ],
      },
    });
    expect(execution.verifiedAdmissions).toHaveLength(3);
    expect(evidence.toolEvidence[0]?.predecessorAttemptId).toBe(
      execution.verifiedAdmissions[1]?.attemptId,
    );
    expect(evidence.toolEvidence[1]?.predecessorAttemptId).toBe(
      execution.verifiedAdmissions[2]?.attemptId,
    );
    expect(evidence.summary.attemptId).toBe(
      execution.verifiedAdmissions[0]?.attemptId,
    );

    const operationEvidence = await readSharedLongOperationEvidence(
      fixtureNamespace,
      execution.operationId,
    );
    expect(operationEvidence.operations).toHaveLength(1);
    expect(operationEvidence.artifacts).toEqual({
      graph_count: "1",
      node_count: "3",
      attempt_count: "3",
      provider_reservation_count: "1",
    });
    expect(operationEvidence.operationalBudgets).toHaveLength(3);
    expect(
      operationEvidence.attempts.map(({ attempt_id }) => attempt_id).sort(),
    ).toEqual(
      execution.verifiedAdmissions.map(({ attemptId }) => attemptId).sort(),
    );
    expect(operationEvidence.attempts.map(({ purpose }) => purpose)).toContain(
      "compaction",
    );
    const publications = await connection.pool.query<{ count: string }>(
      `select count(*)::text as count from shared_runtime_publications
       where fixture_namespace = $1 and operation_id = $2::uuid`,
      [fixtureNamespace, execution.operationId],
    );
    expect(publications.rows).toEqual([{ count: "0" }]);

    if (!result.receiptPath || !result.metadataPath) {
      throw new Error("ecr001_wp15_shared_long_tool_capacity_receipt_missing");
    }
    const receipt = readFileSync(
      resolve(repositoryRoot, result.receiptPath),
      "utf8",
    );
    const receiptEvents = receipt
      .trim()
      .split("\n")
      .map((line) => (JSON.parse(line) as Record<string, unknown>).event);
    expect(receiptEvents).toEqual([
      "batch_opened",
      "generation_reserved",
      "generation_result",
      "generation_reserved",
      "generation_result",
      "generation_reserved",
      "generation_result",
    ]);
    const metadata = readFileSync(
      resolve(repositoryRoot, result.metadataPath),
      "utf8",
    );
    expect(metadata).toContain('"reason": "compaction_capacity_stop"');
    expect(result.blindArtifact).toBeNull();
    expect(JSON.parse(metadata)).toMatchObject({ blindArtifact: null });
    expect(
      existsSync(
        join(
          repositoryRoot,
          "output",
          "model-evals",
          "ecr001-d4",
          "live-receipts",
          `${batchId}.shared_compacted_proposal.blind.json`,
        ),
      ),
    ).toBe(false);
    expect(metadata).not.toContain(
      ecr001Wp15SharedLongHistoryMaterial.proposal.text,
    );
    expect(metadata).not.toContain(d4SyntheticProviderProfile.apiKey);
    expect(receipt).not.toContain(
      ecr001Wp15SharedLongHistoryMaterial.proposal.text,
    );
    expect(receipt).not.toContain(d4SyntheticProviderProfile.apiKey);
  }, 15_000);

  it("publishes a direct reply from the checkpoint after a real Shared history compaction", async () => {
    if (!connection) throw new Error("Database connection is not initialized.");
    const suffix = randomUUID().replaceAll("-", "").slice(0, 10);
    const providerConfiguration =
      createEcr001Wp15ShortBatchProviderConfiguration({
        databaseUrl: databaseEnvironment.DATABASE_URL,
        suffix,
        providerProfile: d4SyntheticProviderProfile,
        outboundFetchProfiles: d4OutboundFetchProfiles,
      });
    const baseLong = providerConfiguration.configuration.sharedLongNative;
    const basePolicy = parseSharedConversationRuntimeDeploymentPolicy(
      baseLong.deploymentPolicy,
    );
    const testPolicy = parseSharedConversationRuntimeDeploymentPolicy({
      ...basePolicy,
      revision: `ecr001-wp15-long-direct-${suffix}`,
      reply: {
        ...basePolicy.reply,
        capacity: {
          ...basePolicy.reply.capacity,
          compactionTriggerTokens: 5_000,
        },
      },
      summary: { ...basePolicy.summary, maxOutputTokens: 800 },
      retention: { ...basePolicy.retention, reserveTokens: 1_000 },
    });
    const sharedLongNative = Object.freeze({
      ...baseLong,
      deploymentPolicy: testPolicy,
    });
    const budget = createEcr001Wp15BudgetGate();
    const receiptDirectory = mkdtempSync(
      join(tmpdir(), "ecr001-wp15-long-direct-after-checkpoint-"),
    );
    const receiptPath = join(receiptDirectory, "batch.jsonl");
    const receipt = openEcr001Wp15BatchReceipt({
      path: receiptPath,
      batchId: `wp15-long-direct-${suffix}`,
      sourceDigest: digest("ecr-wp15-d4-long-direct-after-checkpoint/1"),
    });
    temporaryPaths.push({
      directory: receiptDirectory,
      receiptPath,
      closeReceipt: () => receipt.close(),
    });

    type LongCountObservation = Readonly<{
      kind: "count";
      phase: "reply_without_checkpoint" | "summary" | "reply_with_checkpoint";
      inputTokens: number;
      serializedRequest: string;
    }>;
    type LongGenerationObservation = Readonly<{
      kind: "generation";
      generationKind: "native_summary" | "native_reply";
      serializedRequest: string;
    }>;
    const longObservations: Array<
      LongCountObservation | LongGenerationObservation
    > = [];
    let oldAgreementText = "";
    let alternativeText = "";
    let summaryText = "";
    let expectedReplyText = "";
    const transportState: {
      liveGuard?: ReturnType<
        typeof createEcr001Wp15LiveSharedLongDispatchGuard
      >;
      replyFormatName?: string;
      summarySpeakers?: Readonly<{ maya: string; daniel: string }>;
    } = {};

    const runtimeEnvelopeFromInput = (parsed: Record<string, unknown>) => {
      if (!Array.isArray(parsed.input)) return null;
      for (const item of parsed.input) {
        if (
          !isRecord(item) ||
          item.type !== "message" ||
          item.role !== "user" ||
          typeof item.content !== "string"
        ) {
          continue;
        }
        let envelope: unknown;
        try {
          envelope = JSON.parse(item.content) as unknown;
        } catch {
          continue;
        }
        if (isRecord(envelope) && envelope.kind === "runtime_context") {
          return envelope;
        }
      }
      return null;
    };
    const humanSourceIdsFromInput = (parsed: Record<string, unknown>) => {
      if (!Array.isArray(parsed.input)) return [];
      return parsed.input.flatMap((item) => {
        if (
          !isRecord(item) ||
          item.type !== "message" ||
          item.role !== "user" ||
          typeof item.content !== "string"
        ) {
          return [];
        }
        let message: unknown;
        try {
          message = JSON.parse(item.content) as unknown;
        } catch {
          return [];
        }
        return isRecord(message) &&
          message.kind === "human_message" &&
          typeof message.sourceId === "string"
          ? [message.sourceId]
          : [];
      });
    };
    const serializedSummaryMessages = (parsed: Record<string, unknown>) => {
      if (!Array.isArray(parsed.input)) {
        throw new Error("ecr001_wp15_long_direct_summary_input_missing");
      }
      const first = parsed.input[0];
      if (!isRecord(first) || !Array.isArray(first.content)) {
        throw new Error("ecr001_wp15_long_direct_summary_content_missing");
      }
      const inputText = first.content.find(
        (part) =>
          isRecord(part) &&
          part.type === "input_text" &&
          typeof part.text === "string",
      );
      if (!isRecord(inputText) || typeof inputText.text !== "string") {
        throw new Error("ecr001_wp15_long_direct_summary_text_missing");
      }
      const conversation = inputText.text.match(
        /^<conversation>\n([\s\S]*?)\n<\/conversation>/,
      )?.[1];
      if (conversation === undefined) {
        throw new Error("ecr001_wp15_long_direct_summary_block_missing");
      }
      return conversation
        .split("\n")
        .filter((line) => line.length > 0)
        .map((line) => {
          const match = line.match(/^\[User sender=(\{.*\})\]: (.*)$/);
          if (!match?.[1] || match[2] === undefined) {
            throw new Error("ecr001_wp15_long_direct_summary_message_invalid");
          }
          const sender: unknown = JSON.parse(match[1]);
          if (!isRecord(sender) || typeof sender.id !== "string") {
            throw new Error("ecr001_wp15_long_direct_summary_speaker_invalid");
          }
          return Object.freeze({ actorId: sender.id, text: match[2] });
        });
    };
    const syntheticFetch: typeof globalThis.fetch = async (input, init) => {
      const replyFormatName = transportState.replyFormatName;
      if (!replyFormatName) {
        throw new Error("ecr001_wp15_long_direct_reply_format_missing");
      }
      const request =
        input instanceof Request && init === undefined
          ? input
          : new Request(input, init);
      const serializedRequest = await request.clone().text();
      const parsedValue: unknown = JSON.parse(serializedRequest);
      if (!isRecord(parsedValue) || parsedValue.model !== sharedModel) {
        throw new Error("ecr001_wp15_long_direct_model_rejected");
      }

      if (request.url.endsWith("/responses/input_tokens")) {
        const format =
          isRecord(parsedValue.text) && isRecord(parsedValue.text.format)
            ? parsedValue.text.format
            : null;
        let phase:
          "reply_without_checkpoint" | "summary" | "reply_with_checkpoint";
        if (format?.type === "text") {
          phase = "summary";
        } else if (format?.name === replyFormatName) {
          const envelope = runtimeEnvelopeFromInput(parsedValue);
          if (!envelope) {
            throw new Error("ecr001_wp15_long_direct_runtime_context_missing");
          }
          phase =
            envelope.checkpoint === null
              ? "reply_without_checkpoint"
              : "reply_with_checkpoint";
        } else {
          throw new Error("ecr001_wp15_long_direct_count_wire_unclassified");
        }
        const inputTokens =
          phase === "reply_without_checkpoint"
            ? 6_200
            : phase === "summary"
              ? 4_200
              : 4_100;
        if (phase === "summary") {
          const summarySpeakers = transportState.summarySpeakers;
          if (!summarySpeakers) {
            throw new Error("ecr001_wp15_long_direct_summary_speakers_missing");
          }
          const summaryMessages = serializedSummaryMessages(parsedValue);
          expect(summaryMessages).toContainEqual({
            actorId: summarySpeakers.maya,
            text: oldAgreementText,
          });
          expect(summaryMessages).toContainEqual({
            actorId: summarySpeakers.daniel,
            text: alternativeText,
          });
        }
        longObservations.push(
          Object.freeze({
            kind: "count",
            phase,
            inputTokens,
            serializedRequest,
          }),
        );
        return responseJson(
          { object: "response.input_tokens", input_tokens: inputTokens },
          request.url,
        );
      }
      if (request.url !== "https://api.openai.com/v1/responses") {
        throw new Error("ecr001_wp15_long_direct_endpoint_rejected");
      }

      const projection = projectEcr001Wp15GenerationRequest({
        lane: "shared_long_history",
        serializedRequest,
      });
      if (
        projection.status !== "projected" ||
        (projection.kind !== "native_summary" &&
          projection.kind !== "native_reply")
      ) {
        throw new Error("ecr001_wp15_long_direct_wire_projection_rejected");
      }
      longObservations.push(
        Object.freeze({
          kind: "generation",
          generationKind: projection.kind,
          serializedRequest,
        }),
      );
      const ordinal = longObservations.filter(
        (observation) => observation.kind === "generation",
      ).length;
      const responseId = `resp_wp15_long_direct_${suffix}_${ordinal}`;
      const precedingCount = longObservations.at(-2);
      if (!precedingCount || precedingCount.kind !== "count") {
        throw new Error("ecr001_wp15_long_direct_count_missing");
      }
      const inputTokens = precedingCount.inputTokens;
      if (ordinal === 1) {
        const summarySpeakers = transportState.summarySpeakers;
        if (
          projection.kind !== "native_summary" ||
          projection.outputTokenLimit !== 800 ||
          !summarySpeakers
        ) {
          throw new Error("ecr001_wp15_long_direct_summary_unverified");
        }
        const summaryMessages = serializedSummaryMessages(parsedValue);
        expect(summaryMessages).toContainEqual({
          actorId: summarySpeakers.maya,
          text: oldAgreementText,
        });
        expect(summaryMessages).toContainEqual({
          actorId: summarySpeakers.daniel,
          text: alternativeText,
        });
        summaryText = `${oldAgreementText} Daniel 提出不同方案：${alternativeText} 兩人尚未達成共識。`;
        return responseJson(
          {
            id: responseId,
            object: "response",
            status: "completed",
            model: sharedModel,
            output: [
              {
                id: `msg_${responseId}`,
                type: "message",
                status: "completed",
                role: "assistant",
                content: [
                  { type: "output_text", text: summaryText, annotations: [] },
                ],
              },
            ],
            usage: {
              input_tokens: inputTokens,
              input_tokens_details: { cached_tokens: 0 },
              output_tokens: 96,
              output_tokens_details: { reasoning_tokens: 0 },
              total_tokens: inputTokens + 96,
            },
          },
          request.url,
        );
      }

      if (
        ordinal !== 2 ||
        projection.kind !== "native_reply" ||
        projection.outputTokenLimit !== 800
      ) {
        throw new Error("ecr001_wp15_long_direct_reply_unverified");
      }
      const envelope = runtimeEnvelopeFromInput(parsedValue);
      if (
        !envelope ||
        !isRecord(envelope.checkpoint) ||
        envelope.checkpoint.summary !== summaryText
      ) {
        throw new Error("ecr001_wp15_long_direct_checkpoint_context_invalid");
      }
      expectedReplyText = `${oldAgreementText}；Daniel 提出不同方案：${alternativeText}，兩人尚未達成共識。`;
      return responseJson(
        {
          id: responseId,
          object: "response",
          status: "completed",
          model: sharedModel,
          output: [
            {
              id: `msg_${responseId}`,
              type: "message",
              status: "completed",
              role: "assistant",
              content: [
                {
                  type: "output_text",
                  text: JSON.stringify({
                    userVisibleText: expectedReplyText,
                    safetyCheckRequested: false,
                  }),
                  annotations: [],
                },
              ],
            },
          ],
          usage: {
            input_tokens: inputTokens,
            input_tokens_details: { cached_tokens: 0 },
            output_tokens: 80,
            output_tokens_details: { reasoning_tokens: 0 },
            total_tokens: inputTokens + 80,
          },
        },
        request.url,
      );
    };
    oldAgreementText = `MAYA_PROPOSAL_${suffix}: 星期四晚上八點，在青杉站北門集合。`;
    alternativeText = `DANIEL_ALTERNATIVE_${suffix}: 星期五晚上七點，在青杉站南門集合。Daniel 不同意星期四晚上的安排。`;
    const mentionText = `@Emorapy Can you answer from Maya's earlier proposal? ${suffix}`;
    const material = Object.freeze({
      proposal: Object.freeze({
        role: "maya" as const,
        text: oldAgreementText,
      }),
      alternative: Object.freeze({
        role: "daniel" as const,
        text: alternativeText,
      }),
      followups: Array.from({ length: 8 }, (_, index) =>
        Object.freeze({
          role: index % 2 === 0 ? ("daniel" as const) : ("maya" as const),
          text: `Shared planning detail ${index + 1} ${suffix}: ${"Both participants compared the available arrangements and recorded the next practical step. ".repeat(4)}`,
        }),
      ),
      mention: Object.freeze({ role: "daniel" as const, text: mentionText }),
    });
    expect(testPolicy.summary.maxOutputTokens).toBe(800);
    expect(testPolicy.retention.reserveTokens).toBe(1_000);
    expect(testPolicy.reply.capacity.compactionTriggerTokens).toBe(5_000);
    const execution = await executeEcr001Wp15SharedLongHistoryTurn({
      connection,
      environmentSource: process.env,
      suffix,
      clock: new Date("2026-11-13T09:00:00.000Z"),
      sharedLongNative,
      budget,
      receipt,
      material,
      createGuardedFetch: ({
        speakerLabels,
        replyFormatName: configuredReplyFormat,
      }) => {
        transportState.summarySpeakers = speakerLabels;
        transportState.replyFormatName = configuredReplyFormat;
        const liveGuard = createEcr001Wp15LiveSharedLongDispatchGuard({
          downstreamFetch: syntheticFetch,
          providerProfile: d4SyntheticProviderProfile,
          now: () => new Date("2026-11-13T09:00:00.000Z"),
          expiresAt: "2026-11-14T13:00:00.000Z",
          summaryOutputTokenCap: 800,
          maxCountCalls: ecr001Wp15SharedLongCandidatePolicy.maxCountCalls,
        });
        transportState.liveGuard = liveGuard;
        return createEcr001Wp15OutboundFetch({
          downstreamFetch: liveGuard.fetch,
          profiles: providerConfiguration.outboundFetchProfiles,
        });
      },
    });
    const liveGuard = transportState.liveGuard;
    if (!liveGuard) throw new Error("ecr001_wp15_long_direct_guard_missing");
    const result = execution.turn;
    if (result.status !== "published") {
      throw new Error(`ecr001_wp15_long_direct_not_published:${result.reason}`);
    }
    const oldAgreement = execution.sources.find(
      ({ purpose }) => purpose === "proposal",
    );
    const alternative = execution.sources.find(
      ({ purpose }) => purpose === "alternative",
    );
    if (!oldAgreement || !alternative || !execution.mention.source) {
      throw new Error("ecr001_wp15_long_direct_sources_missing");
    }
    const expectedSummarySpeakers = transportState.summarySpeakers;
    if (!expectedSummarySpeakers) {
      throw new Error("ecr001_wp15_long_direct_speaker_labels_missing");
    }
    const oldAgreementSourceId = oldAgreement.sourceId;
    const alternativeSourceId = alternative.sourceId;
    const oldAgreementVersion = oldAgreement.revision;
    const historyIds = execution.sources.map(({ sourceId }) => sourceId);
    expect(oldAgreement).toMatchObject({
      role: "maya",
      authorUserId: execution.participants.maya.userId,
      revision: expect.stringMatching(/^\d+$/),
      text: oldAgreementText,
    });
    expect(alternative).toMatchObject({
      role: "daniel",
      authorUserId: execution.participants.daniel.userId,
      revision: expect.stringMatching(/^\d+$/),
      text: alternativeText,
    });
    expect(expectedSummarySpeakers).toEqual({
      maya: execution.participants.maya.speaker,
      daniel: execution.participants.daniel.speaker,
    });
    expect(execution.sources).toHaveLength(10);
    expect(material.followups.some(({ text }) => text !== text.trim())).toBe(
      true,
    );
    expect(
      execution.sources
        .filter(({ purpose }) => purpose === "followup")
        .map(({ text }) => text),
    ).toEqual(material.followups.map(({ text }) => text.trim()));
    expect(execution.mention.source).toMatchObject({
      role: "daniel",
      sourceId: result.triggerId,
      authorUserId: execution.participants.daniel.userId,
      text: mentionText.trim(),
    });
    expect(execution.mention.text).toBe(mentionText.trim());
    expect(result.replyText).toBe(expectedReplyText);
    expect(result.replayNoIo).toBe(true);
    expect(result.priorReplyObserved).toBeNull();
    expect(result.requestsUsed).toBe(longObservations.length);
    expect(longObservations).toHaveLength(liveGuard.snapshot().requestCount);
    const generationObservations = longObservations.filter(
      (observation): observation is LongGenerationObservation =>
        observation.kind === "generation",
    );
    expect(
      generationObservations.map(({ generationKind }) => generationKind),
    ).toEqual(["native_summary", "native_reply"]);
    expect(liveGuard.snapshot()).toMatchObject({
      generations: 2,
      generationsByModel: { [sharedModel]: 2 },
    });
    const countObservations = longObservations.filter(
      (observation): observation is LongCountObservation =>
        observation.kind === "count",
    );
    expect(liveGuard.snapshot().countCalls).toBe(3);
    expect(countObservations.map(({ phase }) => phase)).toEqual([
      "reply_without_checkpoint",
      "summary",
      "reply_with_checkpoint",
    ]);
    expect(countObservations[0]?.inputTokens).toBeGreaterThan(5_000);
    expect(countObservations[0]?.inputTokens).toBeLessThanOrEqual(12_000);
    expect(countObservations.map(({ inputTokens }) => inputTokens)).toEqual([
      6_200, 4_200, 4_100,
    ]);
    const firstCountBody = countObservations[0]
      ? (JSON.parse(countObservations[0].serializedRequest) as Record<
          string,
          unknown
        >)
      : null;
    const summaryCountBody = countObservations[1]
      ? (JSON.parse(countObservations[1].serializedRequest) as Record<
          string,
          unknown
        >)
      : null;
    const postCheckpointCountBody = countObservations[2]
      ? (JSON.parse(countObservations[2].serializedRequest) as Record<
          string,
          unknown
        >)
      : null;
    if (!firstCountBody || !summaryCountBody || !postCheckpointCountBody) {
      throw new Error("ecr001_wp15_long_direct_count_bodies_missing");
    }
    expect(humanSourceIdsFromInput(firstCountBody)).toContain(
      oldAgreementSourceId,
    );
    expect(serializedSummaryMessages(summaryCountBody)).toContainEqual({
      actorId: expectedSummarySpeakers.maya,
      text: oldAgreementText,
    });
    expect(serializedSummaryMessages(summaryCountBody)).toContainEqual({
      actorId: expectedSummarySpeakers.daniel,
      text: alternativeText,
    });
    expect(humanSourceIdsFromInput(postCheckpointCountBody)).not.toContain(
      oldAgreementSourceId,
    );
    const postCheckpointCounts = countObservations.filter(
      ({ phase }) => phase === "reply_with_checkpoint",
    );
    expect(
      postCheckpointCounts.every(({ inputTokens }) => inputTokens < 5_000),
    ).toBe(true);
    expect(
      execution.verifiedAdmissions.map(({ evidence }) => evidence.slotId),
    ).toEqual(["shared_long_history_1", "shared_long_history_2"]);
    expect(
      execution.verifiedAdmissions.map(({ evidence }) => evidence.operationId),
    ).toEqual(Array.from({ length: 2 }, () => result.operationId));
    expect(execution.budget).toMatchObject({
      status: "ready",
      countCallsStarted: 3,
      generatedSlots: ["shared_long_history_1", "shared_long_history_2"],
    });

    const receiptRecords = readFileSync(receiptPath, "utf8")
      .trimEnd()
      .split("\n")
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(
      receiptRecords
        .filter((record) => record.event === "generation_reserved")
        .map((record) => record.slotId),
    ).toEqual(["shared_long_history_1", "shared_long_history_2"]);
    expect(
      receiptRecords
        .filter((record) => record.event === "generation_result")
        .map((record) => [record.slotId, record.outcome]),
    ).toEqual([
      ["shared_long_history_1", "completed"],
      ["shared_long_history_2", "completed"],
    ]);

    const checkpointRows = await connection.pool.query<{
      revision: string;
      summary: string;
      source_refs: unknown;
    }>(
      `select revision::text as revision, summary, source_refs
         from shared_runtime_checkpoints
        where fixture_namespace = $1 and room_id = $2::uuid
          and runtime_revision = $3 and policy_revision = $4`,
      [
        execution.fixtureNamespace,
        execution.room.roomId,
        execution.admission.runtimeRevision,
        execution.admission.policyRevision,
      ],
    );
    expect(checkpointRows.rows).toHaveLength(1);
    const checkpoint = checkpointRows.rows[0];
    expect(checkpoint).toMatchObject({ revision: "1", summary: summaryText });
    if (!checkpoint || !Array.isArray(checkpoint.source_refs)) {
      throw new Error("ecr001_wp15_long_direct_checkpoint_missing");
    }
    expect(
      checkpoint.source_refs
        .filter(isRecord)
        .find(
          (ref) =>
            ref.sourceId === oldAgreementSourceId &&
            ref.revision === oldAgreementVersion &&
            isRecord(ref.author) &&
            ref.author.kind === "human" &&
            ref.author.actorId === execution.participants.maya.userId,
        ),
    ).toBeDefined();
    expect(
      checkpoint.source_refs
        .filter(isRecord)
        .find(
          (ref) =>
            ref.sourceId === alternativeSourceId &&
            ref.revision === alternative.revision &&
            isRecord(ref.author) &&
            ref.author.kind === "human" &&
            ref.author.actorId === execution.participants.daniel.userId,
        ),
    ).toBeDefined();
    expect(summaryText).toContain(oldAgreementText);
    expect(summaryText).toContain(alternativeText);
    expect(summaryText).toContain("尚未達成共識");

    const replyObservation = generationObservations[1];
    const replyRequest =
      replyObservation?.kind === "generation"
        ? replyObservation.serializedRequest
        : undefined;
    if (!replyRequest) {
      throw new Error("ecr001_wp15_long_direct_reply_body_missing");
    }
    const replyBody = JSON.parse(replyRequest) as Record<string, unknown>;
    const replyEnvelope = runtimeEnvelopeFromInput(replyBody);
    expect(replyEnvelope).toMatchObject({
      checkpoint: { summary: summaryText },
    });
    expect(humanSourceIdsFromInput(replyBody)).not.toContain(
      oldAgreementSourceId,
    );

    const mayaRoom = execution.readbacks.maya;
    const danielRoom = execution.readbacks.daniel;
    for (const room of [mayaRoom, danielRoom]) {
      expect(room.messages.map(({ id }) => id)).toEqual([
        ...historyIds,
        result.triggerId,
        result.outputMessageId,
      ]);
      expect(
        room.messages.find(({ id }) => id === oldAgreementSourceId),
      ).toMatchObject({
        authorType: "human",
        authorUserId: execution.participants.maya.userId,
        text: oldAgreementText,
      });
      expect(
        room.messages.find(({ id }) => id === result.triggerId),
      ).toMatchObject({
        authorType: "human",
        authorUserId: execution.participants.daniel.userId,
        facilitatorRequestStatus: "published",
      });
      expect(
        room.messages.find(({ id }) => id === result.outputMessageId),
      ).toMatchObject({
        text: expectedReplyText,
      });
    }
    const stableMessages = (room: typeof mayaRoom) =>
      room.messages.map(({ isCurrentUser, ...message }) => {
        expect(typeof isCurrentUser).toBe("boolean");
        return message;
      });
    expect(stableMessages(mayaRoom)).toEqual(stableMessages(danielRoom));
  }, 120_000);
});

describe("WP15 batch stop classification", () => {
  it("stops before the next Personal lane on delivery_unknown with a ready budget", async () => {
    const budget = createEcr001Wp15BudgetGate();
    const receiptDirectory = mkdtempSync(
      join(tmpdir(), "ecr001-wp15-ready-stop-"),
    );
    const receiptPath = join(receiptDirectory, "batch.jsonl");
    const receipt = openEcr001Wp15BatchReceipt({
      path: receiptPath,
      batchId: `wp15-ready-stop-${randomUUID().replaceAll("-", "")}`,
      sourceDigest: digest("ecr-wp15-d4-batch-stop/1.1:ready-budget"),
    });
    let legacyCalls = 0;
    let ecrCalls = 0;

    try {
      const personalPair = createEcr001Wp15PersonalPair<unknown>({
        budget,
        receipt,
      });
      const result = await runEcr001Wp15ShortBatch({
        budget,
        receipt,
        personalPair,
        personalExecutors: {
          legacy: async () => {
            legacyCalls += 1;
            return Object.freeze({
              status: "not_published" as const,
              reason: "withheld" as const,
              observation: Object.freeze({ failureKind: "delivery_unknown" }),
            });
          },
          ecr: async () => {
            ecrCalls += 1;
            throw new Error("unexpected_personal_ecr_execution");
          },
        },
        sharedLegacy: {} as never,
        sharedNative: {} as never,
        sharedLegacyCountBoundary: {} as never,
        sharedLegacyUpstreamGuard: async (_request, transport) => transport(),
        providerCallCount: () => 0,
      });

      expect(legacyCalls).toBe(1);
      expect(ecrCalls).toBe(0);
      expect(budget.snapshot().status).toBe("ready");
      expect(result.status).toBe("stopped");
      expect(result.stoppedAfter?.slotId).toBe("personal_legacy_1");
      expect(result.personalLegacy.first).toMatchObject({
        status: "unknown",
        reason: "delivery_unknown",
      });
      expect(result.personalLegacy.second.status).toBe("not_run");
      expect(result.personalEcr.first.status).toBe("not_run");
      expect(result.personalEcr.second.status).toBe("not_run");
      expect(result.sharedLegacy.first.status).toBe("not_run");
      expect(result.sharedLegacy.second.status).toBe("not_run");
      expect(result.sharedEcr.first.status).toBe("not_run");
      expect(result.sharedEcr.second.status).toBe("not_run");
    } finally {
      receipt.close();
      unlinkSync(receiptPath);
      rmdirSync(receiptDirectory);
    }
  });
});
