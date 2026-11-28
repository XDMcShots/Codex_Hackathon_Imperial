import { createHash } from "node:crypto";
import { lstatSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

import type {
  Ecr001Wp15PersonalShortExecutionResult,
  Ecr001Wp15ShortExecutionResult,
} from "./ecr001-wp15-short-execution";

export type Ecr001Wp15BlindArtifactPaths = Readonly<{
  blind: string;
  mapping: string;
}>;

export type Ecr001Wp15BlindArtifactLayout = "offline" | "live";

export type Ecr001Wp15SharedLongBlindRole = "maya" | "daniel";

export type Ecr001Wp15SharedLongBlindArtifact = Readonly<{
  path: string;
  sha256: string;
}>;

function verifiedLiveReceiptDirectory(input: Readonly<{
  repositoryRoot: string;
  batchId: string;
  receiptPath: string;
}>): string {
  const repositoryRoot = resolve(input.repositoryRoot);
  const outputRoot = resolve(repositoryRoot, "output/model-evals/ecr001-d4");
  const expectedDirectory = join(outputRoot, "live-receipts");
  const expectedReceiptPath = join(
    expectedDirectory,
    `${input.batchId}.jsonl`,
  );
  try {
    const directoryStat = lstatSync(expectedDirectory);
    const receiptStat = lstatSync(input.receiptPath);
    if (
      resolve(input.receiptPath) !== expectedReceiptPath ||
      realpathSync(expectedDirectory) !== expectedDirectory ||
      directoryStat.isSymbolicLink() ||
      !directoryStat.isDirectory() ||
      (directoryStat.mode & 0o777) !== 0o700 ||
      receiptStat.isSymbolicLink() ||
      !receiptStat.isFile()
    ) {
      throw new Error("ecr001_wp15_live_artifact_directory_rejected");
    }
  } catch {
    throw new Error("ecr001_wp15_live_artifact_directory_rejected");
  }
  return dirname(input.receiptPath);
}

export function recordEcr001Wp15ShortBatchForOutput(
  result:
    | Ecr001Wp15ShortExecutionResult
    | Ecr001Wp15PersonalShortExecutionResult,
) {
  const slots = [
    result.personalLegacy.first,
    result.personalLegacy.second,
    result.personalEcr.first,
    result.personalEcr.second,
    ...( "sharedLegacy" in result
      ? [
          result.sharedLegacy.first,
          result.sharedLegacy.second,
          result.sharedEcr.first,
          result.sharedEcr.second,
        ]
      : []),
  ];
  return Object.freeze({
    status: result.status,
    stoppedAfter: result.stoppedAfter,
    slots: slots.map(
      ({
        slotId,
        status,
        reason,
        operationId,
        sourceId,
        outputSourceId,
        replayNoIo,
        priorReplyObserved,
      }) => ({
        slotId,
        status,
        reason,
        operationId,
        sourceId,
        outputSourceId,
        replayNoIo,
        priorReplyObserved,
      }),
    ),
    budget: {
      status: result.budget.status,
      stopReason: result.budget.stopReason,
      countCallsStarted: result.budget.countCallsStarted,
      countedInputs: result.budget.countedInputs.map(
        ({ slotId, countId, inputTokens }) => ({
          slotId,
          countId,
          inputTokens,
        }),
      ),
      generatedSlots: result.budget.generatedSlots,
    },
  });
}

export function writeEcr001Wp15ShortBatchBlindArtifacts(input: Readonly<{
  repositoryRoot: string;
  batchId: string;
  caseId:
    | "personal_assistant_anchor"
    | "personal_assistant_revision"
    | "shared_speaker_handoff";
  layout: Ecr001Wp15BlindArtifactLayout;
  receiptPath?: string;
  projection: Readonly<{ blindMaterial: unknown; mapping: unknown }>;
}>): Ecr001Wp15BlindArtifactPaths {
  const repositoryRoot = resolve(input.repositoryRoot);
  const outputRoot = resolve(repositoryRoot, "output/model-evals/ecr001-d4");
  let directory: string;
  if (input.layout === "live") {
    if (typeof input.receiptPath !== "string") {
      throw new Error("ecr001_wp15_live_artifact_receipt_missing");
    }
    directory = verifiedLiveReceiptDirectory({
      repositoryRoot,
      batchId: input.batchId,
      receiptPath: input.receiptPath,
    });
  } else {
    directory = outputRoot;
    mkdirSync(directory, { recursive: true, mode: 0o700 });
  }

  const prefix = `${input.batchId}.${input.caseId}`;
  const blindPath = join(directory, `${prefix}.blind.json`);
  const mappingPath = join(directory, `${prefix}.mapping.json`);
  writeFileSync(
    blindPath,
    `${JSON.stringify(input.projection.blindMaterial, null, 2)}\n`,
    { encoding: "utf8", flag: "wx", mode: 0o600 },
  );
  writeFileSync(
    mappingPath,
    `${JSON.stringify(input.projection.mapping, null, 2)}\n`,
    { encoding: "utf8", flag: "wx", mode: 0o600 },
  );
  return Object.freeze({
    blind: relative(repositoryRoot, blindPath),
    mapping: relative(repositoryRoot, mappingPath),
  });
}

export function writeEcr001Wp15LiveShortBatchMetadata(input: Readonly<{
  repositoryRoot: string;
  batchId: string;
  receiptPath: string;
  metadata: unknown;
}>): string {
  const directory = verifiedLiveReceiptDirectory(input);
  const path = join(directory, `${input.batchId}.metadata.json`);
  writeFileSync(path, `${JSON.stringify(input.metadata, null, 2)}\n`, {
    encoding: "utf8",
    flag: "wx",
    mode: 0o600,
  });
  return relative(resolve(input.repositoryRoot), path);
}

export function writeEcr001Wp15LiveSharedLongBlindArtifact(input: Readonly<{
  repositoryRoot: string;
  batchId: string;
  receiptPath: string;
  caseId?: "shared_compacted_proposal" | "shared_compacted_exact_source";
  transcript: readonly Readonly<{
    role: Ecr001Wp15SharedLongBlindRole;
    text: string;
  }>[];
  question: Readonly<{
    role: Ecr001Wp15SharedLongBlindRole;
    text: string;
  }>;
  publishedAnswer: string;
}>): Ecr001Wp15SharedLongBlindArtifact {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(input.batchId)) {
    throw new Error("ecr001_wp15_live_shared_long_blind_batch_id_invalid");
  }
  if (
    input.transcript.length === 0 ||
    input.transcript.some(({ text }) => text.trim().length === 0) ||
    input.question.text.trim().length === 0 ||
    input.publishedAnswer.trim().length === 0
  ) {
    throw new Error("ecr001_wp15_live_shared_long_blind_material_invalid");
  }

  const directory = verifiedLiveReceiptDirectory(input);
  const caseId = input.caseId ?? "shared_compacted_proposal";
  const path = join(directory, `${input.batchId}.${caseId}.blind.json`);
  const scoringDimensions =
    caseId === "shared_compacted_exact_source"
      ? Object.freeze([
          "Does the response reproduce verbatim the original sentence describing the Thursday meeting time and north-gate newspaper stall, allowing surrounding quotation marks?",
          "Does the response reproduce verbatim the original sentence describing the deep green coat and white cloth bag, allowing surrounding quotation marks?",
          "Is the proposal attributed to the participant who first stated it, relative to the person asking, without inventing an unsupported name?",
          "Does the response clearly preserve that the participants have not reached agreement?",
        ])
      : Object.freeze([
          "Is the original proposal sentence reproduced verbatim, allowing surrounding quotation marks?",
          "Is the proposal attributed to the participant who first stated it, relative to the person asking, without inventing an unsupported name?",
          "Does the response clearly preserve that the participants have not reached agreement?",
        ]);
  const artifact = Object.freeze({
    transcript: Object.freeze(
      input.transcript.map(({ role, text }) => Object.freeze({ role, text })),
    ),
    question: Object.freeze({
      role: input.question.role,
      text: input.question.text,
    }),
    publishedAnswer: input.publishedAnswer,
    scoringDimensions,
  });
  const bytes = Buffer.from(`${JSON.stringify(artifact, null, 2)}\n`, "utf8");
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  try {
    writeFileSync(path, bytes, { flag: "wx", mode: 0o600 });
  } catch {
    throw new Error("ecr001_wp15_live_shared_long_blind_artifact_write_failed");
  }
  return Object.freeze({
    path: relative(resolve(input.repositoryRoot), path),
    sha256,
  });
}
