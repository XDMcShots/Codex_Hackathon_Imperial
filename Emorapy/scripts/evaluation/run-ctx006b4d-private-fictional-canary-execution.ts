import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  closeSync,
  fsyncSync,
  openSync,
  readFileSync,
  realpathSync,
  writeSync,
} from "node:fs";
import { basename, dirname, isAbsolute, relative, resolve } from "node:path";

import { format } from "prettier";

import type { ModelTokenUsage } from "@/server/ai/adapter/model-adapter";
import { createConfiguredOpenAIModelAdapter } from "@/server/ai/openai/openai-model-adapter";
import { deriveCanonicalOpenAIProviderIdentityBinding } from "@/server/ai/openai/openai-provider-identity-binding";
import { parseOpenAIEnvironment } from "@/server/config/openai-environment";

import {
  ctx006b0CredentialProfileKey,
  ctx006b0CredentialProfileLocator,
} from "./ctx006b0-private-paid-authorization-package";
import {
  ctx006b4cAbsoluteSpendCeilingNanoUsd,
  ctx006b4cApprovalStatement,
  ctx006b4cApprovalVersion,
  ctx006b4cPackageNotAfter,
  generateCtx006b4cAuthorizationReport,
  type Ctx006b4cApprovalRecord,
} from "./ctx006b4c-private-fictional-canary-authorization-package";
import {
  ctx006b4dCompleteDecision,
  ctx006b4dOfficialRevalidationVersion,
  evaluateCtx006b4dExecutionGate,
  executeCtx006b4dCanary,
  type Ctx006b4dExecutionContext,
  type Ctx006b4dMetadataPreflightResult,
  type Ctx006b4dOfficialRevalidation,
  type Ctx006b4dProvider,
} from "./ctx006b4d-private-fictional-canary-execution";

const modelURL = "https://api.openai.com/v1/models/gpt-5.6-luna";
const providerRequestIdPattern = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/;

function syntheticApproval(exactSource: string): Ctx006b4cApprovalRecord {
  const report = generateCtx006b4cAuthorizationReport();
  const binding = report.authorizationPackage.providerIdentity.identityBinding;
  return {
    approvalVersion: ctx006b4cApprovalVersion,
    authorizationPackageDigest: report.packageDigest,
    exactExecutionSourceCommitSha: exactSource,
    productOwnerId: "alex.wong",
    securityProviderApproverId: "alex.wong",
    operatorId: "alex.wong",
    organizationIdDigest: binding.organizationIdDigest,
    projectKeyDigest: binding.projectKeyDigest,
    credentialProfileLocatorDigest: binding.credentialProfileLocatorDigest,
    exactMaximumSpendNanoUsd: ctx006b4cAbsoluteSpendCeilingNanoUsd,
    approvedAt: "2026-08-07T09:00:00.000Z",
    executionNotAfter: ctx006b4cPackageNotAfter,
    authorizationStatement: ctx006b4cApprovalStatement,
    fictionalOnlyAccepted: true,
    storeFalseNotZeroDataRetentionAccepted: true,
    providerRetentionUpToThirtyDaysAccepted: true,
    zeroAutomaticRetryAccepted: true,
    terminalUnknownDeliveryAccepted: true,
    executionTimeOfficialRevalidationAccepted: true,
    noQualityComparisonOrWinnerClaimAccepted: true,
  };
}

function syntheticOfficialRevalidation(): Ctx006b4dOfficialRevalidation {
  const official =
    generateCtx006b4cAuthorizationReport().authorizationPackage.officialContract;
  return {
    version: ctx006b4dOfficialRevalidationVersion,
    checkedAt: "2026-08-07T09:00:30.000Z",
    checkedBy: "alex.wong",
    modelPageUrl: official.sources.luna,
    responsesPageUrl: official.sources.responses,
    pricingPageUrl: official.sources.pricing,
    dataControlsPageUrl: official.sources.dataControls,
    model: official.model,
    reasoningEffort: official.reasoningEffort,
    responsesCreateAvailable: true,
    storeFalseSupported: true,
    inputPriceUsdPerMillionTokens: official.inputPriceUsdPerMillionTokens,
    outputPriceUsdPerMillionTokens: official.outputPriceUsdPerMillionTokens,
    regionalUpliftBasisPoints: official.regionalUpliftBasisPoints,
  };
}

function deterministicProvider(): Ctx006b4dProvider {
  const identityBinding =
    generateCtx006b4cAuthorizationReport().authorizationPackage.providerIdentity
      .identityBinding;
  let call = 0;
  return {
    credentialProfileKey: ctx006b0CredentialProfileKey,
    identityBinding,
    async metadataPreflight() {
      return {
        kind: "completed",
        model: "gpt-5.6-luna",
        providerRequestId: "req_ctx006b4d_metadata",
        latencyMs: 12,
      };
    },
    async invoke() {
      call += 1;
      const usage: ModelTokenUsage = {
        inputTokens: 1_000 + call,
        cachedInputTokens: 0,
        cacheWriteTokens: 0,
        outputTokens: 100 + call,
        reasoningTokens: 20 + call,
        totalTokens: 1_100 + call * 2,
      };
      return {
        kind: "completed",
        output: { synthetic: true },
        returnedModel: "gpt-5.6-luna",
        latencyMs: 100 + call,
        usage,
        providerRequestId: `req_ctx006b4d_${String(call).padStart(2, "0")}`,
      };
    },
  };
}

async function deterministicRun() {
  const exactSource = "1".repeat(40);
  return executeCtx006b4dCanary({
    exactExecutionSourceCommitSha: exactSource,
    evaluatedAt: "2026-08-07T09:01:00.000Z",
    approval: syntheticApproval(exactSource),
    officialRevalidation: syntheticOfficialRevalidation(),
    provider: deterministicProvider(),
  });
}

function readJson<T>(path: string): T {
  return JSON.parse(readFileSync(path, "utf8")) as T;
}

function argument(name: string) {
  const index = process.argv.indexOf(name);
  if (index < 0 || !process.argv[index + 1]) {
    throw new Error(`Missing required ${name} argument.`);
  }
  return process.argv[index + 1]!;
}

function exactTrackedSource() {
  const source = execFileSync("git", ["rev-parse", "HEAD"], {
    encoding: "utf8",
  }).trim();
  try {
    execFileSync("git", ["diff", "--quiet"]);
    execFileSync("git", ["diff", "--cached", "--quiet"]);
  } catch {
    throw new Error("CTX-006B4D live execution requires a clean tracked tree.");
  }
  return source;
}

function openOneShotLedger(path: string, initial: unknown) {
  if (!isAbsolute(path)) {
    throw new Error("CTX-006B4D ledger path must be absolute.");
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
    throw new Error("CTX-006B4D ledger must remain outside the repository.");
  }
  const descriptor = openSync(resolvedPath, "wx", 0o600);
  const append = (value: unknown) => {
    writeSync(descriptor, `${JSON.stringify(value)}\n`, undefined, "utf8");
    fsyncSync(descriptor);
  };
  append(initial);
  return {
    append,
    close: () => closeSync(descriptor),
  } as const;
}

function liveMetadataPreflight(options: Readonly<{
  apiKey: string;
  organizationId: string;
  projectId: string;
  timeoutMs: number;
}>): () => Promise<Ctx006b4dMetadataPreflightResult> {
  return async () => {
    const startedAt = Date.now();
    try {
      const response = await fetch(modelURL, {
        method: "GET",
        redirect: "manual",
        headers: {
          Authorization: `Bearer ${options.apiKey}`,
          "OpenAI-Organization": options.organizationId,
          "OpenAI-Project": options.projectId,
          "X-Client-Request-Id": "emorapy-ctx006b4d-metadata-preflight",
        },
        signal: AbortSignal.timeout(options.timeoutMs),
      });
      const providerRequestId = response.headers.get("x-request-id");
      if (
        response.status >= 300 &&
        response.status < 400
      ) {
        return {
          kind: "failed",
          reasonCode: "metadata_redirect_rejected",
          deliveryStatus: "not_delivered",
          ...(providerRequestId && providerRequestIdPattern.test(providerRequestId)
            ? { providerRequestId }
            : {}),
          latencyMs: Math.max(0, Date.now() - startedAt),
        };
      }
      if (response.url && response.url !== modelURL) {
        return {
          kind: "failed",
          reasonCode: "metadata_response_origin_rejected",
          deliveryStatus: "not_delivered",
          ...(providerRequestId && providerRequestIdPattern.test(providerRequestId)
            ? { providerRequestId }
            : {}),
          latencyMs: Math.max(0, Date.now() - startedAt),
        };
      }
      if (
        response.status !== 200 ||
        !providerRequestId ||
        !providerRequestIdPattern.test(providerRequestId)
      ) {
        return {
          kind: "failed",
          reasonCode: `metadata_http_${response.status}`,
          deliveryStatus: "not_delivered",
          ...(providerRequestId && providerRequestIdPattern.test(providerRequestId)
            ? { providerRequestId }
            : {}),
          latencyMs: Math.max(0, Date.now() - startedAt),
        };
      }
      const body = (await response.json()) as Readonly<{
        id?: unknown;
        object?: unknown;
      }>;
      if (body.id !== "gpt-5.6-luna" || body.object !== "model") {
        return {
          kind: "failed",
          reasonCode: "metadata_model_contract_invalid",
          deliveryStatus: "not_delivered",
          providerRequestId,
          latencyMs: Math.max(0, Date.now() - startedAt),
        };
      }
      return {
        kind: "completed",
        model: "gpt-5.6-luna",
        providerRequestId,
        latencyMs: Math.max(0, Date.now() - startedAt),
      };
    } catch {
      return {
        kind: "failed",
        reasonCode: "metadata_delivery_unknown",
        deliveryStatus: "unknown",
        latencyMs: Math.max(0, Date.now() - startedAt),
      };
    }
  };
}

async function liveRun() {
  if (process.argv.filter((value) => value === "--execute").length !== 1) {
    throw new Error("CTX-006B4D live execution requires exactly one --execute.");
  }
  const approval = readJson<Ctx006b4cApprovalRecord>(argument("--approval"));
  const officialRevalidation = readJson<Ctx006b4dOfficialRevalidation>(
    argument("--official-revalidation"),
  );
  const exactExecutionSourceCommitSha = exactTrackedSource();
  const evaluatedAt = new Date().toISOString();
  const credentialProfileLocator =
    process.env.CTX006B4D_CREDENTIAL_PROFILE_LOCATOR;
  if (credentialProfileLocator !== ctx006b0CredentialProfileLocator) {
    throw new Error("CTX-006B4D credential profile locator is not canonical.");
  }
  const organizationId = process.env.OPENAI_ATTESTED_ORGANIZATION;
  const projectId = process.env.OPENAI_ATTESTED_PROJECT;
  if (!organizationId || !projectId) {
    throw new Error("CTX-006B4D requires attested organization and project IDs.");
  }
  const identityBinding = deriveCanonicalOpenAIProviderIdentityBinding({
    organizationId,
    projectId,
    credentialProfileLocator,
  });
  const gateOnlyProvider: Ctx006b4dProvider = {
    credentialProfileKey: ctx006b0CredentialProfileKey,
    identityBinding,
    metadataPreflight: () => {
      throw new Error("CTX-006B4D gate-only provider is not executable.");
    },
    invoke: () => {
      throw new Error("CTX-006B4D gate-only provider is not executable.");
    },
  };
  const gate = evaluateCtx006b4dExecutionGate({
    exactExecutionSourceCommitSha,
    evaluatedAt,
    approval,
    officialRevalidation,
    provider: gateOnlyProvider,
  });
  if (!gate.authorized) {
    throw new Error(`CTX-006B4D authorization denied: ${gate.reasons.join(",")}`);
  }
  if (process.env.OPENAI_API_KEY !== undefined) {
    throw new Error("CTX-006B4D rejects an ambient OpenAI API key.");
  }
  const ledger = openOneShotLedger(argument("--ledger"), {
    event: "ctx006b4d_execution_reserved",
    packageDigest: generateCtx006b4cAuthorizationReport().packageDigest,
    exactExecutionSourceCommitSha,
    evaluatedAt,
    approvalDigest: approval.authorizationPackageDigest,
    providerCallsPerformed: 0,
  });
  try {
    const apiKey = execFileSync(
      "security",
      [
        "find-generic-password",
        "-s",
        "emorapy.openai.private_fictional_evaluation.v1",
        "-a",
        "openai_emorapy_project",
        "-w",
      ],
      { encoding: "utf8", maxBuffer: 4_096 },
    ).trim();
    const configuration = parseOpenAIEnvironment({
      OPENAI_API_KEY: apiKey,
      OPENAI_CREDENTIAL_PROFILE_KEY: ctx006b0CredentialProfileKey,
      OPENAI_ATTESTED_ORGANIZATION: organizationId,
      OPENAI_ATTESTED_PROJECT: projectId,
      OPENAI_SAFETY_IDENTIFIER_SECRET: randomBytes(32).toString("hex"),
      OPENAI_MODEL_PRIVATE: "gpt-5.6-luna",
      OPENAI_MODEL_SHARED: "gpt-5.6-sol",
      OPENAI_REASONING_EFFORT: "high",
      OPENAI_STORE: "false",
      MODEL_TIMEOUT_MS: "25000",
    });
    const adapter = createConfiguredOpenAIModelAdapter({
      configuration,
      environment: process.env,
      fetch: globalThis.fetch,
    });
    const provider: Ctx006b4dProvider = {
      credentialProfileKey: configuration.OPENAI_CREDENTIAL_PROFILE_KEY,
      identityBinding,
      metadataPreflight: liveMetadataPreflight({
        apiKey,
        organizationId,
        projectId,
        timeoutMs: configuration.MODEL_TIMEOUT_MS,
      }),
      invoke: (request, abortSignal) => adapter.invoke(request, abortSignal),
    };
    const context: Ctx006b4dExecutionContext = {
      exactExecutionSourceCommitSha,
      evaluatedAt,
      approval,
      officialRevalidation,
      provider,
    };
    const report = await executeCtx006b4dCanary(context);
    ledger.append({ event: "ctx006b4d_execution_reconciled", report });
    return report;
  } catch (error) {
    ledger.append({
      event: "ctx006b4d_execution_stopped_unreconciled",
      reasonCode: error instanceof Error ? error.name : "unknown_error",
    });
    throw error;
  } finally {
    ledger.close();
  }
}

async function main() {
  const live = process.argv.includes("--execute");
  const report = live ? await liveRun() : await deterministicRun();
  if (!live && report.formalOutcome !== ctx006b4dCompleteDecision) {
    throw new Error("CTX-006B4D deterministic execution did not complete.");
  }
  process.stdout.write(
    await format(`${JSON.stringify(report)}\n`, { parser: "json" }),
  );
}

void main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : "unknown_error";
  process.stderr.write(`CTX-006B4D execution failed: ${message}\n`);
  process.exitCode = 1;
});
