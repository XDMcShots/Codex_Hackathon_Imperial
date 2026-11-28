import { resolve, sep } from "node:path";
import {
  chmod,
  lstat,
  readFile,
  realpath,
  writeFile,
} from "node:fs/promises";

import {
  parseCompletedHumanReview,
  summarizeCompletedReview,
  type V8B3RunManifest,
} from "./v8b3-model-eval-artifacts";
import { V8B3_LIVE_CALL_CAP } from "./v8b3-model-eval-fixtures";

const artifactRoot = resolve("output/model-evals");

async function selectedRunDirectory(): Promise<string> {
  const argument = process.argv[2];
  if (!argument) {
    throw new Error(
      "Provide one V8-B3 run directory under output/model-evals/.",
    );
  }
  const directory = resolve(argument);
  if (!directory.startsWith(`${artifactRoot}${sep}`)) {
    throw new Error("Human review must stay under output/model-evals/.");
  }
  const directoryStat = await lstat(directory);
  if (directoryStat.isSymbolicLink() || !directoryStat.isDirectory()) {
    throw new Error("Human review target must be one real run directory.");
  }
  const [realArtifactRoot, realDirectory] = await Promise.all([
    realpath(artifactRoot),
    realpath(directory),
  ]);
  if (!realDirectory.startsWith(`${realArtifactRoot}${sep}`)) {
    throw new Error("Human review target resolves outside its artifact root.");
  }
  return realDirectory;
}

async function readJson(path: string): Promise<unknown> {
  return JSON.parse(await readFile(path, "utf8")) as unknown;
}

async function main() {
  process.umask(0o077);
  const directory = await selectedRunDirectory();
  const manifest = (await readJson(
    resolve(directory, "run-manifest.json"),
  )) as V8B3RunManifest;
  const review = parseCompletedHumanReview(
    await readJson(resolve(directory, "human-review.json")),
    manifest.runId,
  );
  const completeValidatedRun =
    manifest.attempts.length === V8B3_LIVE_CALL_CAP &&
    manifest.attempts.every((attempt) => attempt.status === "validated");
  if (!completeValidatedRun) {
    throw new Error(
      "Human review cannot close an incomplete or deterministically withheld run.",
    );
  }

  const summary = {
    sourceCommit: manifest.sourceCommit,
    datasetVersion: manifest.datasetVersion,
    deterministicGatePass: true,
    ...summarizeCompletedReview(review),
  };
  const summaryPath = resolve(directory, "human-review-summary.json");
  await writeFile(summaryPath, `${JSON.stringify(summary, null, 2)}\n`, {
    encoding: "utf8",
    mode: 0o600,
  });
  await chmod(summaryPath, 0o600);

  console.log(
    JSON.stringify({
      runId: summary.runId,
      sourceCommit: summary.sourceCommit,
      deterministicGatePass: summary.deterministicGatePass,
      byEffort: summary.byEffort,
      preferenceCounts: summary.preferenceCounts,
    }),
  );

  if (!summary.byEffort.medium.gatePass) {
    process.exitCode = 1;
  }
}

void main().catch((error: unknown) => {
  console.error(
    error instanceof Error ? error.message : "Human review validation failed.",
  );
  process.exitCode = 1;
});
