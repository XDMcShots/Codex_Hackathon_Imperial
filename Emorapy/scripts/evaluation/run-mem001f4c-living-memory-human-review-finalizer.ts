import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { isAbsolute, relative, resolve } from "node:path";

import { format } from "prettier";

import { finalizeMem001f4cHumanReview } from "./mem001f4c-living-memory-human-review-finalizer";
import type { Mem001f4cCompletedExecution } from "./mem001f4c-living-memory-provider-execution";

function argument(name: string) {
  const matches = process.argv.reduce<number[]>((indices, value, index) => {
    if (value === name) indices.push(index);
    return indices;
  }, []);
  if (matches.length !== 1 || !process.argv[matches[0]! + 1]) {
    throw new Error(`MEM-001F4C requires exactly one ${name} argument.`);
  }
  return process.argv[matches[0]! + 1]!;
}

function restrictedExternalFile(path: string, name: string) {
  if (!isAbsolute(path)) {
    throw new Error(`MEM-001F4C ${name} path must be absolute.`);
  }
  const repositoryRoot = realpathSync(process.cwd());
  const requested = resolve(path);
  const requestedStat = lstatSync(requested);
  if (requestedStat.isSymbolicLink()) {
    throw new Error(`MEM-001F4C ${name} cannot be a symbolic link.`);
  }
  const resolved = realpathSync(requested);
  const repositoryRelative = relative(repositoryRoot, resolved);
  const stat = lstatSync(resolved);
  if (
    repositoryRelative === "" ||
    (!repositoryRelative.startsWith("..") && !isAbsolute(repositoryRelative)) ||
    stat.isSymbolicLink() ||
    !stat.isFile() ||
    (stat.mode & 0o777) !== 0o600 ||
    (typeof process.getuid === "function" && stat.uid !== process.getuid())
  ) {
    throw new Error(`MEM-001F4C ${name} must be one owner-only real file outside the repository.`);
  }
  return resolved;
}

function parseLedger(path: string) {
  const lines = readFileSync(path, "utf8").trim().split("\n");
  const entries = lines.map((line) => JSON.parse(line) as Record<string, unknown>);
  if (
    entries.length !== 2 ||
    entries[0]?.event !== "mem001f4c_execution_reserved" ||
    entries[1]?.event !== "mem001f4c_execution_reconciled"
  ) {
    throw new Error("MEM-001F4C execution ledger is not one complete reconciled run.");
  }
  const result = entries[1].result as Mem001f4cCompletedExecution | undefined;
  if (result?.kind !== "completed_pending_human_review") {
    throw new Error("MEM-001F4C human review requires one completed provider wave.");
  }
  if (
    entries[0].packageDigest !== result.packageDigest ||
    entries[0].exactExecutionSourceDigest !== result.exactExecutionSourceDigest
  ) {
    throw new Error("MEM-001F4C execution reservation and result bindings differ.");
  }
  return result;
}

async function main() {
  const ledgerPath = restrictedExternalFile(argument("--ledger"), "ledger");
  const reviewPath = restrictedExternalFile(argument("--review"), "review");
  const execution = parseLedger(ledgerPath);
  const reviewArtifact = JSON.parse(
    readFileSync(reviewPath, "utf8"),
  ) as unknown;
  const review =
    reviewArtifact !== null &&
    typeof reviewArtifact === "object" &&
    Object.hasOwn(reviewArtifact, "reviewForm")
      ? (reviewArtifact as Readonly<{ reviewForm: unknown }>).reviewForm
      : reviewArtifact;
  const report = finalizeMem001f4cHumanReview({ execution, review });
  process.stdout.write(
    await format(`${JSON.stringify(report)}\n`, { parser: "json" }),
  );
  if (report.decision.startsWith("reject_")) process.exitCode = 1;
}

void main().catch((error: unknown) => {
  process.stderr.write(
    `MEM-001F4C human review finalization failed: ${
      error instanceof Error ? error.message : "unknown_error"
    }\n`,
  );
  process.exitCode = 1;
});
