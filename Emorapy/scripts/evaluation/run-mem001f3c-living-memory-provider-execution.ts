import { execFileSync } from "node:child_process";
import { createHmac, randomBytes } from "node:crypto";
import {
  closeSync,
  fsyncSync,
  openSync,
  readFileSync,
  realpathSync,
  writeSync,
} from "node:fs";
import { basename, dirname, isAbsolute, relative, resolve } from "node:path";

import { zodTextFormat } from "openai/helpers/zod";
import type { ResponseCreateParamsNonStreaming } from "openai/resources/responses/responses";
import { format } from "prettier";
import { z } from "zod";

import { createHardenedOpenAIResponsesBoundary } from "@/server/ai/openai/hardened-openai-responses-boundary";
import { livingMemoryOwnerPrivateSidecarOutputSchema } from "@/server/domain/living-memory/living-memory-owner-private-sidecar-contract";
import { livingMemoryPublicRealizerOutputSchema } from "@/server/domain/living-memory/living-memory-public-realizer-contract";
import { livingMemorySharedSemanticPayloadOutputSchema } from "@/server/domain/living-memory/living-memory-shared-semantic-payload-candidate";

import { buildMem001f3cReviewerArtifact } from "./mem001f3c-living-memory-human-review-finalizer";
import {
  deriveMem001f3cOrganizationIdDigest,
  deriveMem001f3cProjectIdDigest,
  evaluateMem001f3cApproval,
  generateMem001f3cAuthorizationReport,
  mem001f3cAbsoluteSpendCeilingNanoUsd,
  mem001f3cApprovalVersion,
  mem001f3cAuthorizationStatement,
  mem001f3cCredentialProfileKey,
  mem001f3cCredentialProfileLocator,
  mem001f3cNotAfter,
  type Mem001f3cApprovalRecord,
} from "./mem001f3c-living-memory-provider-authorization-package";
import {
  executeMem001f3cProviderWave,
  type Mem001f3cProvider,
  type Mem001f3cTokenUsage,
} from "./mem001f3c-living-memory-provider-execution";

const model = "gpt-5.6-luna" as const;
const modelUrl = `https://api.openai.com/v1/models/${model}`;
const keychainService =
  "emorapy.openai.private_fictional_evaluation.f3c.v1";
const keychainAccount = "openai_emorapy_project";
const providerRequestIdPattern = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/;

const tokenUsageSchema = z
  .object({
    input_tokens: z.number().int().nonnegative(),
    input_tokens_details: z
      .object({
        cached_tokens: z.number().int().nonnegative(),
        cache_write_tokens: z.number().int().nonnegative().optional(),
      })
      .passthrough(),
    output_tokens: z.number().int().nonnegative(),
    output_tokens_details: z
      .object({ reasoning_tokens: z.number().int().nonnegative() })
      .passthrough(),
    total_tokens: z.number().int().nonnegative(),
  })
  .passthrough();

const outputFormats = Object.freeze({
  living_memory_shared_semantic_payload: zodTextFormat(
    livingMemorySharedSemanticPayloadOutputSchema,
    "living_memory_shared_semantic_payload",
  ),
  living_memory_public_realizer: zodTextFormat(
    livingMemoryPublicRealizerOutputSchema,
    "living_memory_public_realizer",
  ),
  living_memory_owner_private_sidecar: zodTextFormat(
    livingMemoryOwnerPrivateSidecarOutputSchema,
    "living_memory_owner_private_sidecar",
  ),
});

function readJson<T>(path: string): T {
  return JSON.parse(readFileSync(path, "utf8")) as T;
}

function argument(name: string) {
  const matches = process.argv.reduce<number[]>((indices, value, index) => {
    if (value === name) indices.push(index);
    return indices;
  }, []);
  if (matches.length !== 1 || !process.argv[matches[0]! + 1]) {
    throw new Error(`MEM-001F3C requires exactly one ${name} argument.`);
  }
  return process.argv[matches[0]! + 1]!;
}

function contentSafeSummary(
  result: Awaited<ReturnType<typeof executeMem001f3cProviderWave>>,
) {
  return {
    kind: result.kind,
    providerCallsPerformed: result.providerCallsPerformed,
    ...(result.kind === "not_authorized"
      ? {}
      : {
          settledCostNanoUsd: result.settledCostNanoUsd,
          receiptCount: result.receipts.length,
          reviewPacketCount: result.reviewPackets.length,
        }),
    ...(result.kind === "stopped" ? { reason: result.reason } : {}),
    ...(result.kind === "completed_pending_human_review"
      ? { contentSafeReceiptDigest: result.contentSafeReceiptDigest }
      : {}),
  };
}

function resolveExternalArtifactPath(path: string, label: string) {
  if (!isAbsolute(path)) {
    throw new Error(`MEM-001F3C ${label} path must be absolute.`);
  }
  const repositoryRoot = realpathSync(process.cwd());
  const requestedPath = resolve(path);
  const resolvedParent = realpathSync(dirname(requestedPath));
  const resolvedPath = resolve(resolvedParent, basename(requestedPath));
  const repositoryRelative = relative(repositoryRoot, resolvedPath);
  if (
    repositoryRelative === "" ||
    (!repositoryRelative.startsWith("..") && !isAbsolute(repositoryRelative))
  ) {
    throw new Error(`MEM-001F3C ${label} must remain outside the repository.`);
  }
  return resolvedPath;
}

function openOneShotLedger(path: string, initial: unknown) {
  const resolvedPath = resolveExternalArtifactPath(path, "ledger");
  const descriptor = openSync(resolvedPath, "wx", 0o600);
  const append = (value: unknown) => {
    writeSync(descriptor, `${JSON.stringify(value)}\n`, undefined, "utf8");
    fsyncSync(descriptor);
  };
  append(initial);
  return { append, close: () => closeSync(descriptor) } as const;
}

function openOneShotReviewerArtifact(path: string) {
  const resolvedPath = resolveExternalArtifactPath(path, "reviewer packet");
  const descriptor = openSync(resolvedPath, "wx", 0o600);
  return {
    resolvedPath,
    write(value: unknown) {
      writeSync(descriptor, `${JSON.stringify(value)}\n`, undefined, "utf8");
      fsyncSync(descriptor);
    },
    close: () => closeSync(descriptor),
  } as const;
}

function tokenUsage(value: unknown): Mem001f3cTokenUsage | null {
  const parsed = tokenUsageSchema.safeParse(value);
  if (!parsed.success) return null;
  return {
    inputTokens: parsed.data.input_tokens,
    cachedInputTokens: parsed.data.input_tokens_details.cached_tokens,
    cacheWriteTokens: parsed.data.input_tokens_details.cache_write_tokens ?? 0,
    outputTokens: parsed.data.output_tokens,
    reasoningTokens: parsed.data.output_tokens_details.reasoning_tokens,
    totalTokens: parsed.data.total_tokens,
  };
}

function containsRefusal(
  output: ReadonlyArray<
    Readonly<{
      type: string;
      content?: ReadonlyArray<Readonly<{ type: string }>>;
    }>
  >,
) {
  return output.some(
    (item) =>
      item.type === "message" &&
      item.content?.some((content) => content.type === "refusal"),
  );
}

function safetyIdentifier(secret: string, operationId: string) {
  return createHmac("sha256", secret)
    .update("emorapy:mem001f3c:safety-identifier:v1\0")
    .update(operationId)
    .digest("hex");
}

function liveProvider(
  options: Readonly<{
    apiKey: string;
    organizationId: string;
    projectId: string;
    safetySecret: string;
  }>,
): Mem001f3cProvider {
  const timeoutMs = 25_000;
  const boundary = createHardenedOpenAIResponsesBoundary({
    environment: process.env,
    profile: {
      credentialProfileKey: mem001f3cCredentialProfileKey,
      apiKey: options.apiKey,
      organization: options.organizationId,
      project: options.projectId,
      timeoutMs,
    },
    fetch: globalThis.fetch,
  });
  return {
    organizationIdDigest: deriveMem001f3cOrganizationIdDigest(
      options.organizationId,
    ),
    projectIdDigest: deriveMem001f3cProjectIdDigest(options.projectId),
    async metadataPreflight() {
      const startedAt = Date.now();
      try {
        const response = await fetch(modelUrl, {
          method: "GET",
          redirect: "manual",
          headers: {
            Authorization: `Bearer ${options.apiKey}`,
            "OpenAI-Organization": options.organizationId,
            "OpenAI-Project": options.projectId,
            "X-Client-Request-Id": "emorapy-mem001f3c-metadata-preflight",
          },
          signal: AbortSignal.timeout(timeoutMs),
        });
        const providerRequestId = response.headers.get("x-request-id");
        const latencyMs = Math.max(0, Date.now() - startedAt);
        if (
          (response.status >= 300 && response.status < 400) ||
          (response.url && response.url !== modelUrl)
        ) {
          return {
            kind: "failed",
            reasonCode: "metadata_origin_or_redirect_rejected",
            deliveryStatus: "not_delivered",
            latencyMs,
          };
        }
        const body = (await response.json()) as Readonly<{
          id?: unknown;
          object?: unknown;
        }>;
        if (
          response.status !== 200 ||
          body.id !== model ||
          body.object !== "model" ||
          !providerRequestId ||
          !providerRequestIdPattern.test(providerRequestId)
        ) {
          return {
            kind: "failed",
            reasonCode: `metadata_http_or_contract_${response.status}`,
            deliveryStatus: "not_delivered",
            latencyMs,
          };
        }
        return {
          kind: "completed",
          model,
          providerRequestId,
          latencyMs,
        };
      } catch {
        return {
          kind: "failed",
          reasonCode: "metadata_delivery_unknown",
          deliveryStatus: "unknown",
          latencyMs: Math.max(0, Date.now() - startedAt),
        };
      }
    },
    async invoke(input) {
      const startedAt = Date.now();
      const request = {
        model,
        instructions: input.instructions,
        input: JSON.stringify(input.request),
        max_output_tokens: input.operation.outputTokenCeiling,
        reasoning: { effort: "high" as const },
        safety_identifier: safetyIdentifier(
          options.safetySecret,
          input.operation.operationId,
        ),
        store: false,
        text: {
          format: outputFormats[input.outputSchema],
          verbosity: "medium" as const,
        },
        tools: [],
        tool_choice: "none" as const,
        parallel_tool_calls: false,
        truncation: "disabled" as const,
        service_tier: "default" as const,
        background: false,
      } satisfies ResponseCreateParamsNonStreaming;
      try {
        const execution = await boundary.execute(request, {
          clientRequestId: `emorapy-mem001f3c:${input.operation.operationId}`,
          abortSignal: AbortSignal.timeout(timeoutMs),
        });
        const response = execution.data;
        const latencyMs = Math.max(0, Date.now() - startedAt);
        if (containsRefusal(response.output)) {
          return {
            kind: "refusal",
            reasonCode: "provider_refusal",
            deliveryStatus: "unknown",
            ...(execution.requestId &&
            providerRequestIdPattern.test(execution.requestId)
              ? { providerRequestId: execution.requestId }
              : {}),
            latencyMs,
          };
        }
        const usage = tokenUsage(response.usage);
        if (
          response.status !== "completed" ||
          response.model !== model ||
          !execution.requestId ||
          !providerRequestIdPattern.test(execution.requestId) ||
          !usage
        ) {
          return {
            kind: "failed",
            reasonCode: "provider_invalid_response",
            deliveryStatus: "unknown",
            ...(execution.requestId &&
            providerRequestIdPattern.test(execution.requestId)
              ? { providerRequestId: execution.requestId }
              : {}),
            latencyMs,
          };
        }
        return {
          kind: "completed",
          output: JSON.parse(response.output_text) as unknown,
          returnedModel: model,
          providerRequestId: execution.requestId,
          latencyMs,
          usage,
        };
      } catch {
        return {
          kind: "failed",
          reasonCode: "provider_delivery_unknown",
          deliveryStatus: "unknown",
          latencyMs: Math.max(0, Date.now() - startedAt),
        };
      }
    },
  };
}

async function verifyGate() {
  const report = generateMem001f3cAuthorizationReport();
  const provider: Mem001f3cProvider = {
    organizationIdDigest: "2".repeat(64),
    projectIdDigest: "3".repeat(64),
    metadataPreflight: () => {
      throw new Error("MEM-001F3C verify provider must remain unreachable.");
    },
    invoke: () => {
      throw new Error("MEM-001F3C verify provider must remain unreachable.");
    },
  };
  const approval = {
    approvalVersion: mem001f3cApprovalVersion,
    authorizationStatement: mem001f3cAuthorizationStatement,
    packageDigest: "0".repeat(64),
    exactExecutionSourceDigest:
      report.authorizationPackage.exactSource.bindingsDigest,
    organizationIdDigest: provider.organizationIdDigest,
    projectIdDigest: provider.projectIdDigest,
    maximumSpendNanoUsd: mem001f3cAbsoluteSpendCeilingNanoUsd,
    approvedAt: "2026-08-12T09:00:00.000Z",
    executionNotAfter: mem001f3cNotAfter,
    fictionalOnlyAccepted: true,
    storeFalseNotZdrAccepted: true,
    providerRetentionAccepted: true,
    zeroRetryAndTerminalUnknownAccepted: true,
    soloReviewClaimLimitAccepted: true,
  } as const satisfies Mem001f3cApprovalRecord;
  return executeMem001f3cProviderWave({
    evaluatedAt: "2026-08-12T09:01:00.000Z",
    exactExecutionSourceDigest:
      report.authorizationPackage.exactSource.bindingsDigest,
    approval,
    provider,
  });
}

async function liveRun() {
  if (process.argv.filter((value) => value === "--execute").length !== 1) {
    throw new Error("MEM-001F3C live execution requires exactly one --execute.");
  }
  if (process.env.OPENAI_API_KEY !== undefined) {
    throw new Error("MEM-001F3C rejects an ambient OpenAI API key.");
  }
  if (
    process.env.MEM001F3C_CREDENTIAL_PROFILE_LOCATOR !==
    mem001f3cCredentialProfileLocator
  ) {
    throw new Error("MEM-001F3C credential profile locator is not canonical.");
  }
  const organizationId = process.env.OPENAI_ATTESTED_ORGANIZATION;
  const projectId = process.env.OPENAI_ATTESTED_PROJECT;
  if (!organizationId || !projectId) {
    throw new Error(
      "MEM-001F3C requires attested organization and project IDs.",
    );
  }
  const approval = readJson<Mem001f3cApprovalRecord>(argument("--approval"));
  const report = generateMem001f3cAuthorizationReport();
  const evaluatedAt = new Date().toISOString();
  const exactExecutionSourceDigest =
    report.authorizationPackage.exactSource.bindingsDigest;
  const organizationIdDigest =
    deriveMem001f3cOrganizationIdDigest(organizationId);
  const projectIdDigest = deriveMem001f3cProjectIdDigest(projectId);
  const gate = evaluateMem001f3cApproval(approval, {
    evaluatedAt,
    exactExecutionSourceDigest,
    organizationIdDigest,
    projectIdDigest,
  });
  if (!gate.authorized) {
    throw new Error("MEM-001F3C authorization denied before provider reach.");
  }

  const deleteNotAfter = new Date(
    Date.parse(evaluatedAt) + 24 * 60 * 60 * 1_000,
  ).toISOString();
  const ledgerPath = argument("--ledger");
  const reviewerPacketPath = argument("--reviewer-packet");
  if (
    resolveExternalArtifactPath(ledgerPath, "ledger") ===
    resolveExternalArtifactPath(reviewerPacketPath, "reviewer packet")
  ) {
    throw new Error("MEM-001F3C ledger and reviewer packet paths must differ.");
  }
  const reviewerArtifact = openOneShotReviewerArtifact(reviewerPacketPath);
  let ledger: ReturnType<typeof openOneShotLedger>;
  try {
    ledger = openOneShotLedger(ledgerPath, {
      event: "mem001f3c_execution_reserved",
      packageDigest: report.packageDigest,
      exactExecutionSourceDigest,
      evaluatedAt,
      deleteNotAfter,
      providerCallsPerformed: 0,
    });
  } catch (error) {
    reviewerArtifact.close();
    throw error;
  }
  try {
    const apiKey = execFileSync(
      "security",
      [
        "find-generic-password",
        "-s",
        keychainService,
        "-a",
        keychainAccount,
        "-w",
      ],
      { encoding: "utf8", maxBuffer: 4_096 },
    ).trim();
    const provider = liveProvider({
      apiKey,
      organizationId,
      projectId,
      safetySecret: randomBytes(32).toString("hex"),
    });
    const result = await executeMem001f3cProviderWave({
      evaluatedAt,
      exactExecutionSourceDigest,
      approval,
      provider,
    });
    ledger.append({ event: "mem001f3c_execution_reconciled", result });
    reviewerArtifact.write(
      result.kind === "completed_pending_human_review"
        ? buildMem001f3cReviewerArtifact(result)
        : {
            packetVersion: "mem001f3c.living_memory_reviewer_packet.v1",
            kind: "unavailable",
            packageDigest: report.packageDigest,
            exactExecutionSourceDigest,
            reason: result.kind === "stopped" ? result.reason : result.kind,
          },
    );
    return result;
  } catch (error) {
    ledger.append({
      event: "mem001f3c_execution_stopped_unreconciled",
      reasonCode: error instanceof Error ? error.name : "unknown_error",
    });
    throw error;
  } finally {
    ledger.close();
    reviewerArtifact.close();
  }
}

async function main() {
  const live = process.argv.includes("--execute");
  const result = live ? await liveRun() : await verifyGate();
  process.stdout.write(
    await format(`${JSON.stringify(contentSafeSummary(result))}\n`, {
      parser: "json",
    }),
  );
}

void main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : "unknown_error";
  process.stderr.write(`MEM-001F3C execution failed: ${message}\n`);
  process.exitCode = 1;
});
