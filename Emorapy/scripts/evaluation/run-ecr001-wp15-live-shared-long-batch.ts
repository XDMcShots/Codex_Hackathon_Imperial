import { createDatabaseConnection } from "@/server/data/database";
import { attestFictionalTestDatabase } from "../database/fictional-test-database-attestation";
import {
  ecr001Wp15SharedLongCaseId,
  ecr001Wp15SharedLongExactSourceCaseId,
} from "./ecr001-wp15-shared-long-case-material";
import {
  ecr001Wp15LiveShortPriceVersion,
  type Ecr001Wp15LiveTargetIdentity,
} from "./ecr001-wp15-live-short-candidate";
import type { Ecr001Wp15SharedLongExpectedIdentity } from "./ecr001-wp15-shared-long-candidate";
import {
  describeEcr001Wp15LiveSharedLongBatch,
  parseEcr001Wp15LiveSharedLongCaseArguments,
  preflightEcr001Wp15LiveSharedLongBatch,
  runEcr001Wp15LiveSharedLongBatch,
  type Ecr001Wp15LiveSharedLongPreflightInput,
} from "./ecr001-wp15-live-shared-long-runner";
import { ecr001Wp15LiveSharedLongAcceptedLimits } from "./ecr001-wp15-live-shared-long-preflight";
import {
  emitEcr001Wp15LiveCliOutput,
  parseEcr001Wp15LiveCliMode,
  readEcr001Wp15LiveCliApprovalBytes,
  readEcr001Wp15LiveCliDigest,
  readEcr001Wp15LiveCliExecutionEnvironment,
  readEcr001Wp15LiveCliExpectedIdentity,
  readEcr001Wp15LiveCliRequiredEnvironment,
  readEcr001Wp15LiveCliTargetIdentity,
  requireEcr001Wp15LiveCliNode24,
  requireEcr001Wp15LiveCliRepositoryRoot,
  retrieveEcr001Wp15LiveCliCredential,
  safeEcr001Wp15LiveCliErrorCode,
} from "./ecr001-wp15-live-cli-common";

function expectedIdentity(
  caseSelection?: typeof ecr001Wp15SharedLongExactSourceCaseId,
): Ecr001Wp15SharedLongExpectedIdentity {
  const priceVersion = readEcr001Wp15LiveCliRequiredEnvironment(
    "ECR001_WP15_LIVE_EXPECTED_PRICE_VERSION",
  );
  if (priceVersion !== ecr001Wp15LiveShortPriceVersion) {
    throw new Error("ecr001_wp15_live_cli_price_version_invalid");
  }
  return Object.freeze({
    ...readEcr001Wp15LiveCliExpectedIdentity(),
    caseId: caseSelection ?? ecr001Wp15SharedLongCaseId,
    materialDigest: readEcr001Wp15LiveCliDigest(
      "ECR001_WP15_LIVE_EXPECTED_MATERIAL_SHA256",
    ),
    policyDigest: readEcr001Wp15LiveCliDigest(
      "ECR001_WP15_LIVE_EXPECTED_POLICY_SHA256",
    ),
    priceVersion,
  });
}

function preflightInput(
  repositoryRoot: string,
  targetIdentity: Ecr001Wp15LiveTargetIdentity,
  caseSelection?: typeof ecr001Wp15SharedLongExactSourceCaseId,
): Ecr001Wp15LiveSharedLongPreflightInput {
  return Object.freeze({
    repositoryRoot,
    targetIdentity,
    expectedIdentity: expectedIdentity(caseSelection),
    ...(caseSelection === undefined ? {} : { caseSelection }),
    approvalRecordBytes: readEcr001Wp15LiveCliApprovalBytes(
      readEcr001Wp15LiveCliRequiredEnvironment(
        "ECR001_WP15_LIVE_APPROVAL_PATH",
      ),
    ),
    trustedApprovalDigest: readEcr001Wp15LiveCliDigest(
      "ECR001_WP15_LIVE_APPROVAL_SHA256",
    ),
  });
}

async function main(): Promise<void> {
  let stage = "arguments";
  try {
    requireEcr001Wp15LiveCliNode24();
    const parsedArguments = parseEcr001Wp15LiveSharedLongCaseArguments(
      process.argv.slice(2),
    );
    const mode = parseEcr001Wp15LiveCliMode(parsedArguments.modeArguments);
    const { caseSelection } = parsedArguments;
    const repositoryRoot = requireEcr001Wp15LiveCliRepositoryRoot(
      process.cwd(),
    );
    stage = "identity";
    const targetIdentity = readEcr001Wp15LiveCliTargetIdentity();
    const now = new Date();
    if (mode === "--describe") {
      const described = describeEcr001Wp15LiveSharedLongBatch({
        repositoryRoot,
        targetIdentity,
        now,
        ...(caseSelection === undefined ? {} : { caseSelection }),
      });
      emitEcr001Wp15LiveCliOutput(
        {
          event: "ecr001_wp15_live_shared_long_describe",
          status: described.status,
          ...(described.status === "ready"
            ? { candidate: described.summary }
            : { stage: described.stage, reason: described.reason }),
        },
        described.status !== "ready",
      );
      if (described.status !== "ready") process.exitCode = 1;
      return;
    }

    stage = "preflight_inputs";
    const prepared = preflightInput(
      repositoryRoot,
      targetIdentity,
      caseSelection,
    );
    if (mode === "--preflight") {
      stage = "preflight";
      const checked = preflightEcr001Wp15LiveSharedLongBatch(prepared, now);
      if (checked.status !== "ready") {
        emitEcr001Wp15LiveCliOutput(
          {
            event: "ecr001_wp15_live_shared_long_preflight",
            status: "blocked",
            stage: checked.stage,
            reason: checked.reason,
          },
          true,
        );
        process.exitCode = 1;
        return;
      }
      emitEcr001Wp15LiveCliOutput({
        event: "ecr001_wp15_live_shared_long_preflight",
        status: "ready",
        batchId: checked.authorizedScope.batchId,
        approvalRef: checked.authorizedScope.approvalRef,
        approvalDigest: checked.authorizedScope.approvalDigest,
        caseId: checked.authorizedScope.caseId,
        materialDigest: checked.authorizedScope.materialDigest,
        policyDigest: checked.authorizedScope.policyDigest,
        sourceManifestDigest: checked.authorizedScope.sourceManifestDigest,
        projectKeyDigest: checked.authorizedScope.projectKeyDigest,
        credentialProfileLocatorDigest:
          checked.authorizedScope.credentialProfileLocatorDigest,
        priceVersion: checked.authorizedScope.priceVersion,
        expiresAt: checked.authorizedScope.expiresAt,
        model: ecr001Wp15LiveSharedLongAcceptedLimits.model,
        reasoningEffort:
          ecr001Wp15LiveSharedLongAcceptedLimits.reasoningEffort,
        maxCountCalls: checked.authorizedScope.maxCountCalls,
        maxGenerations: checked.authorizedScope.maxGenerations,
        maxSpendNanoUsd: checked.authorizedScope.maxSpendNanoUsd,
      });
      return;
    }

    stage = "database_configuration";
    const executionEnvironment =
      readEcr001Wp15LiveCliExecutionEnvironment();
    process.env.CTX_SHARED_AI_SOURCE_TIME_MODE =
      executionEnvironment.sourceTimeMode;
    stage = "execute";
    const result = await runEcr001Wp15LiveSharedLongBatch(
      {
        ...prepared,
        environmentSource: executionEnvironment.environmentSource,
        expectedDatabaseSystemId:
          executionEnvironment.expectedDatabaseSystemId,
      },
      {
        now: () => new Date(),
        connectDatabase: createDatabaseConnection,
        attestDatabase: attestFictionalTestDatabase,
        retrieveCredential: (locator) =>
          retrieveEcr001Wp15LiveCliCredential(locator, targetIdentity),
        downstreamFetch: globalThis.fetch,
        evidenceKind: "real",
      },
    );
    emitEcr001Wp15LiveCliOutput(
      {
        event: "ecr001_wp15_live_shared_long_batch_result",
        ...result,
      },
      result.status === "failed" || result.status === "blocked",
    );
    process.exitCode =
      result.status === "completed" ? 0 : result.status === "stopped" ? 2 : 1;
  } catch (error) {
    emitEcr001Wp15LiveCliOutput(
      {
        event: "ecr001_wp15_live_shared_long_batch_failed",
        stage,
        reason: safeEcr001Wp15LiveCliErrorCode(error),
      },
      true,
    );
    process.exitCode = 1;
  }
}

void main().catch(() => {
  emitEcr001Wp15LiveCliOutput(
    {
      event: "ecr001_wp15_live_shared_long_batch_fatal",
      stage: "fatal",
      reason: "ecr001_wp15_live_cli_failed",
    },
    true,
  );
  process.exitCode = 1;
});
