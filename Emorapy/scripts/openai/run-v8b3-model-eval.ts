import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { chmod, mkdir, stat, writeFile } from "node:fs/promises";
import { loadEnvFile } from "node:process";
import { resolve } from "node:path";

import { createConfiguredOpenAIModelAdapter } from "../../src/server/ai/openai/openai-model-adapter";
import { modelTaskRegistry } from "../../src/server/ai/contracts/task-registry";
import { executeModelTask } from "../../src/server/ai/pipeline/execute-model-task";
import { createModelInputVNextExecutionAdmission } from "../../src/server/ai/pipeline/model-input-vnext-execution-admission";
import { parseModelInputVNextEnvironment } from "../../src/server/config/model-input-vnext-environment";
import { parseOpenAIEnvironment } from "../../src/server/config/openai-environment";
import {
  createHumanReviewTemplate,
  renderHumanReviewPacket,
  sha256,
  type V8B3AttemptRecord,
  type V8B3RestrictedResult,
  type V8B3RunManifest,
} from "./v8b3-model-eval-artifacts";
import {
  assertV8B3DatasetContract,
  hasV8B3LiveCallAuthorization,
  V8B3_DATASET_VERSION,
  V8B3_LIVE_CALL_CAP,
  V8B3_REASONING_EFFORTS,
  v8b3ModelEvalCases,
} from "./v8b3-model-eval-fixtures";

const artifactRoot = resolve("output/model-evals");

function git(...args: string[]): string {
  return execFileSync("git", args, { encoding: "utf8" }).trim();
}

function requireExecutionBoundary(): string {
  if (
    !hasV8B3LiveCallAuthorization(
      process.env.EMORAPY_V8B3_LIVE_CALL_AUTHORIZATION,
    )
  ) {
    throw new Error(
      "V8-B3 live evaluation requires the exact fictional-call authorization token.",
    );
  }

  const repositoryRoot = git("rev-parse", "--show-toplevel");
  if (resolve(repositoryRoot) !== resolve(".")) {
    throw new Error("Run V8-B3 evaluation from the repository root.");
  }

  const trackedState = git("status", "--porcelain", "--untracked-files=no");
  if (trackedState.length > 0) {
    throw new Error("V8-B3 live evaluation requires a clean tracked source.");
  }

  try {
    execFileSync(
      "git",
      ["check-ignore", "--quiet", "output/model-evals/restricted-probe"],
      { stdio: "ignore" },
    );
  } catch {
    throw new Error("V8-B3 restricted artifact path must be Git-ignored.");
  }

  return git("rev-parse", "HEAD");
}

async function requireRestrictedEnvironmentFile(): Promise<void> {
  const environmentPath = resolve(".env.local");
  const environmentStat = await stat(environmentPath);
  if ((environmentStat.mode & 0o077) !== 0) {
    throw new Error(".env.local must be owner-only before live evaluation.");
  }
  try {
    execFileSync("git", ["check-ignore", "--quiet", ".env.local"], {
      stdio: "ignore",
    });
  } catch {
    throw new Error(".env.local must be Git-ignored before live evaluation.");
  }
}

async function writeRestrictedFile(path: string, value: string): Promise<void> {
  await writeFile(path, value, { encoding: "utf8", mode: 0o600 });
  await chmod(path, 0o600);
}

async function writeJson(path: string, value: unknown): Promise<void> {
  await writeRestrictedFile(path, `${JSON.stringify(value, null, 2)}\n`);
}

function safeAttemptRecord(
  attemptId: string,
  caseId: string,
  taskId: string,
  effort: "medium" | "low",
  request: (typeof v8b3ModelEvalCases)[number]["request"],
  result: Awaited<ReturnType<typeof executeModelTask>>,
): V8B3AttemptRecord {
  const common = {
    attemptId,
    caseId,
    taskId,
    taskVersion: request.taskVersion,
    promptVersion: request.promptVersion,
    schemaVersion: request.schemaVersion,
    effort,
    maxOutputTokens: modelTaskRegistry[request.taskId].maxOutputTokens,
    requestedModel: "gpt-5.6-sol" as const,
    storageEnabled: false as const,
    requestHash: sha256(request),
  };
  if (result.status === "validated") {
    return {
      ...common,
      status: "validated",
      failureKind: null,
      returnedModel: result.returnedModel,
      latencyMs: result.latencyMs,
      usage: result.usage,
      outputHash: sha256(result.output),
    };
  }

  return {
    ...common,
    status: "withheld",
    failureKind: result.failureKind,
    returnedModel: null,
    latencyMs: null,
    usage: null,
    outputHash: null,
  };
}

function shouldStopAfter(result: Awaited<ReturnType<typeof executeModelTask>>) {
  return (
    result.status === "withheld" &&
    [
      "provider_error",
      "provider_refusal",
      "provider_incomplete",
      "timeout",
      "rate_limited",
    ].includes(result.failureKind)
  );
}

async function main() {
  process.umask(0o077);
  assertV8B3DatasetContract();
  const sourceCommit = requireExecutionBoundary();
  await requireRestrictedEnvironmentFile();
  loadEnvFile(".env.local");
  const baseConfiguration = parseOpenAIEnvironment(process.env);
  if (
    baseConfiguration.OPENAI_MODEL_PRIVATE !== "gpt-5.6-sol" ||
    baseConfiguration.OPENAI_MODEL_SHARED !== "gpt-5.6-sol"
  ) {
    throw new Error(
      "The historical V8-B3 runner requires the frozen Sol model mapping.",
    );
  }
  const startedAt = new Date().toISOString();
  const runId = `v8b3r-${startedAt.replaceAll(/[:.]/g, "-")}-${sourceCommit.slice(0, 12)}`;
  const runDirectory = resolve(artifactRoot, runId);

  await mkdir(artifactRoot, { recursive: true, mode: 0o700 });
  await chmod(artifactRoot, 0o700);
  await mkdir(runDirectory, { recursive: false, mode: 0o700 });
  await chmod(runDirectory, 0o700);

  const attempts: V8B3AttemptRecord[] = [];
  const restrictedResults: V8B3RestrictedResult[] = [];
  let manifest: V8B3RunManifest = {
    runId,
    datasetVersion: V8B3_DATASET_VERSION,
    sourceCommit,
    trackedState: "clean",
    trackedDiffHash: sha256(git("diff", "HEAD", "--binary")),
    requestedModelPrivate: baseConfiguration.OPENAI_MODEL_PRIVATE,
    requestedModelShared: baseConfiguration.OPENAI_MODEL_SHARED,
    storageEnabled: baseConfiguration.OPENAI_STORE,
    callCap: V8B3_LIVE_CALL_CAP,
    automaticRetries: 0,
    startedAt,
    completedAt: null,
    attempts,
  };

  const manifestPath = resolve(runDirectory, "run-manifest.json");
  const restrictedPath = resolve(runDirectory, "restricted-results.json");
  await writeJson(manifestPath, manifest);
  await writeJson(restrictedPath, restrictedResults);

  let stop = false;
  for (const item of v8b3ModelEvalCases) {
    for (const effort of V8B3_REASONING_EFFORTS) {
      if (stop) break;
      if (attempts.length >= V8B3_LIVE_CALL_CAP) {
        throw new Error("V8-B3 live-call cap reached before plan completion.");
      }

      const attemptId = randomUUID();
      attempts.push({
        attemptId,
        caseId: item.caseId,
        taskId: item.taskId,
        taskVersion: item.request.taskVersion,
        promptVersion: item.request.promptVersion,
        schemaVersion: item.request.schemaVersion,
        effort,
        maxOutputTokens: modelTaskRegistry[item.taskId].maxOutputTokens,
        requestedModel: "gpt-5.6-sol",
        storageEnabled: false,
        requestHash: sha256(item.request),
        status: "started",
        failureKind: null,
        returnedModel: null,
        latencyMs: null,
        usage: null,
        outputHash: null,
      });
      manifest = { ...manifest, attempts: [...attempts] };
      await writeJson(manifestPath, manifest);

      const configuration = {
        ...baseConfiguration,
        OPENAI_REASONING_EFFORT: effort,
      } as const;
      const result = await executeModelTask({
        admission: createModelInputVNextExecutionAdmission(
          parseModelInputVNextEnvironment(process.env).mode,
        ),
        createAdapter: () =>
          createConfiguredOpenAIModelAdapter({
            configuration,
            environment: process.env,
          }),
        request: item.request,
        forbiddenOutputCanaries: item.forbiddenOutputCanaries,
        readCurrentAuthority: () => ({
          authorityVersion: item.request.currentState.authorityVersion,
          contextStatus: "active" as const,
        }),
      });

      attempts[attempts.length - 1] = safeAttemptRecord(
        attemptId,
        item.caseId,
        item.taskId,
        effort,
        item.request,
        result,
      );
      restrictedResults.push({
        attemptId,
        caseId: item.caseId,
        taskId: item.taskId,
        effort,
        request: item.request,
        result,
      });
      manifest = { ...manifest, attempts: [...attempts] };
      await writeJson(restrictedPath, restrictedResults);
      await writeJson(manifestPath, manifest);

      const attempt = attempts[attempts.length - 1]!;
      console.log(
        JSON.stringify({
          attempt: attempts.length,
          callCap: V8B3_LIVE_CALL_CAP,
          caseId: item.caseId,
          taskId: item.taskId,
          effort,
          maxOutputTokens: attempt.maxOutputTokens,
          status: attempt.status,
          failureKind: attempt.failureKind,
          returnedModel: attempt.returnedModel,
          latencyMs: attempt.latencyMs,
          usage: attempt.usage,
          outputHash: attempt.outputHash,
        }),
      );

      stop = shouldStopAfter(result);
    }
    if (stop) break;
  }

  manifest = {
    ...manifest,
    completedAt: new Date().toISOString(),
    attempts: [...attempts],
  };
  await writeJson(manifestPath, manifest);
  await writeRestrictedFile(
    resolve(runDirectory, "human-review-packet.md"),
    renderHumanReviewPacket(runId, restrictedResults),
  );
  await writeJson(
    resolve(runDirectory, "human-review.json"),
    createHumanReviewTemplate(runId),
  );

  const validatedCount = attempts.filter(
    (attempt) => attempt.status === "validated",
  ).length;
  console.log(
    JSON.stringify({
      runId,
      sourceCommit,
      attemptedCalls: attempts.length,
      callCap: V8B3_LIVE_CALL_CAP,
      validatedCount,
      withheldCount: attempts.length - validatedCount,
      stoppedEarly: attempts.length < V8B3_LIVE_CALL_CAP,
      restrictedArtifactDirectory: `output/model-evals/${runId}`,
    }),
  );

  if (
    attempts.length !== V8B3_LIVE_CALL_CAP ||
    validatedCount !== V8B3_LIVE_CALL_CAP
  ) {
    process.exitCode = 1;
  }
}

void main().catch((error: unknown) => {
  console.error(
    error instanceof Error ? error.message : "V8-B3 evaluation failed.",
  );
  process.exitCode = 1;
});
