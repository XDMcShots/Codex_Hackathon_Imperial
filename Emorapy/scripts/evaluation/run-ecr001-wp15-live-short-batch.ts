import { createDatabaseConnection } from "@/server/data/database";
import { attestFictionalTestDatabase } from "../database/fictional-test-database-attestation";
import {
  describeEcr001Wp15LiveShortBatch,
  parseEcr001Wp15LiveShortCliArguments,
  preflightEcr001Wp15LiveShortBatch,
  runEcr001Wp15LiveShortBatch,
  type Ecr001Wp15LiveShortPreflightInput,
} from "./ecr001-wp15-live-short-runner";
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

function approvalInput(
  repositoryRoot: string,
  identity: ReturnType<typeof readEcr001Wp15LiveCliTargetIdentity>,
  caseSelection?: "personal_assistant_revision",
): Ecr001Wp15LiveShortPreflightInput {
  const approvalPath = readEcr001Wp15LiveCliRequiredEnvironment(
    "ECR001_WP15_LIVE_APPROVAL_PATH",
  );
  const expected = readEcr001Wp15LiveCliExpectedIdentity();
  return Object.freeze({
    repositoryRoot,
    targetIdentity: identity,
    expectedIdentity: expected,
    approvalRecordBytes:
      readEcr001Wp15LiveCliApprovalBytes(approvalPath),
    trustedApprovalDigest: readEcr001Wp15LiveCliDigest(
      "ECR001_WP15_LIVE_APPROVAL_SHA256",
    ),
    ...(caseSelection === undefined ? {} : { caseSelection }),
  });
}

async function main(): Promise<void> {
  let stage = "arguments";
  try {
    requireEcr001Wp15LiveCliNode24();
    const cliArguments = parseEcr001Wp15LiveShortCliArguments(
      process.argv.slice(2),
    );
    const mode = parseEcr001Wp15LiveCliMode(cliArguments.modeArguments);
    const repositoryRoot = requireEcr001Wp15LiveCliRepositoryRoot(
      process.cwd(),
    );
    stage = "identity";
    const identity = readEcr001Wp15LiveCliTargetIdentity();
    const current = new Date();
    if (mode === "--describe") {
      const described = describeEcr001Wp15LiveShortBatch({
        repositoryRoot,
        targetIdentity: identity,
        now: current,
        ...(cliArguments.caseSelection === undefined
          ? {}
          : { caseSelection: cliArguments.caseSelection }),
      });
      emitEcr001Wp15LiveCliOutput({
        event: "ecr001_wp15_live_short_describe",
        status: described.status,
        ...(described.status === "ready"
          ? { candidate: described.summary }
          : { stage: described.stage, reason: described.reason }),
      }, described.status !== "ready");
      if (described.status !== "ready") process.exitCode = 1;
      return;
    }

    stage = "preflight_inputs";
    const prepared = approvalInput(
      repositoryRoot,
      identity,
      cliArguments.caseSelection,
    );
    if (mode === "--preflight") {
      stage = "preflight";
      const checked = preflightEcr001Wp15LiveShortBatch(prepared, current);
      if (checked.status !== "ready") {
        emitEcr001Wp15LiveCliOutput({
          event: "ecr001_wp15_live_short_preflight",
          status: "blocked",
          stage: checked.stage,
          reason: checked.reason,
        }, true);
        process.exitCode = 1;
        return;
      }
      emitEcr001Wp15LiveCliOutput({
        event: "ecr001_wp15_live_short_preflight",
        status: "ready",
        batchId: checked.authorizedScope.batchId,
        approvalRef: checked.authorizedScope.approvalRef,
        approvalDigest: checked.authorizedScope.approvalDigest,
        sourceManifestDigest: checked.authorizedScope.sourceManifestDigest,
        projectKeyDigest: checked.authorizedScope.projectKeyDigest,
        credentialProfileLocatorDigest:
          checked.authorizedScope.credentialProfileLocatorDigest,
        priceVersion: checked.authorizedScope.priceVersion,
        expiresAt: checked.authorizedScope.expiresAt,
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
    const result = await runEcr001Wp15LiveShortBatch(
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
          retrieveEcr001Wp15LiveCliCredential(locator, identity),
        downstreamFetch: globalThis.fetch,
        evidenceKind: "real",
      },
    );
    emitEcr001Wp15LiveCliOutput({
      event: "ecr001_wp15_live_short_batch_result",
      ...result,
    }, result.status === "failed" || result.status === "blocked");
    process.exitCode =
      result.status === "completed" ? 0 : result.status === "stopped" ? 2 : 1;
  } catch (error) {
    emitEcr001Wp15LiveCliOutput(
      {
        event: "ecr001_wp15_live_short_batch_failed",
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
      event: "ecr001_wp15_live_short_batch_fatal",
      stage: "fatal",
      reason: "ecr001_wp15_live_cli_failed",
    },
    true,
  );
  process.exitCode = 1;
});
