import { createHash } from "node:crypto";
import {
  closeSync,
  fstatSync,
  lstatSync,
  openSync,
  readdirSync,
  realpathSync,
  readFileSync,
  constants as fsConstants,
} from "node:fs";
import { isAbsolute, join, resolve } from "node:path";

import {
  deriveCanonicalOpenAIProviderIdentityBinding,
  type CanonicalOpenAIProviderIdentityBinding,
} from "@/server/ai/openai/openai-provider-identity-binding";

import {
  ecr001Wp15PersonalAssistantAnchorMaterial,
  ecr001Wp15PersonalAssistantRevisionMaterial,
} from "./ecr001-wp15-personal-case-material";
import { ecr001Wp15ShortBatchSharedPrompts } from "./ecr001-wp15-short-batch";

export const ecr001Wp15LiveShortPriceVersion =
  "openai_standard_short_20261113_v1" as const;
export const ecr001Wp15LiveShortPriceExpiresAt =
  "2026-11-30T00:00:00.000Z" as const;

const sourceManifestSchemaVersion =
  "ecr001_wp15_live_source_manifest/1" as const;
const candidateSchemaVersion = "ecr001_wp15_live_short_candidate/1" as const;
const digestPattern = /^[a-f0-9]{64}$/;

const fixedSourcePaths = Object.freeze([
  "package.json",
  "pnpm-lock.yaml",
  "tsconfig.json",
  ".node-version",
  ".nvmrc",
  "scripts/database/fictional-test-database-attestation.ts",
  "scripts/database/postgresql-major-attestation.ts",
  "scripts/evaluation/ecr001-wp15-batch-receipt.ts",
  "scripts/evaluation/ecr001-wp15-budget.ts",
  "scripts/evaluation/ecr001-wp15-legacy-fetch.ts",
  "scripts/evaluation/ecr001-wp15-live-cli-common.ts",
  "scripts/evaluation/ecr001-wp15-live-short-candidate.ts",
  "scripts/evaluation/ecr001-wp15-live-short-preflight.ts",
  "scripts/evaluation/ecr001-wp15-live-short-runner.ts",
  "scripts/evaluation/ecr001-wp15-native-admission.ts",
  "scripts/evaluation/ecr001-wp15-native-fetch.ts",
  "scripts/evaluation/ecr001-wp15-outbound-fetch.ts",
  "scripts/evaluation/ecr001-wp15-personal-blind-material.ts",
  "scripts/evaluation/ecr001-wp15-personal-case-material.ts",
  "scripts/evaluation/ecr001-wp15-personal-pair.ts",
  "scripts/evaluation/ecr001-wp15-shared-pair.ts",
  "scripts/evaluation/ecr001-wp15-short-batch-output.ts",
  "scripts/evaluation/ecr001-wp15-short-batch-setup.ts",
  "scripts/evaluation/ecr001-wp15-short-batch.ts",
  "scripts/evaluation/ecr001-wp15-short-execution.ts",
  "scripts/evaluation/ecr001-wp15-short-provider-observation.ts",
  "scripts/evaluation/ecr001-wp15-wire.ts",
  "scripts/evaluation/run-ecr001-wp15-live-short-batch.ts",
  "tests/integration/support/active-room-harness.ts",
]);

const sharedLongSourcePaths = Object.freeze([
  "scripts/evaluation/ecr001-wp15-shared-long-case-material.ts",
  "scripts/evaluation/ecr001-wp15-shared-long-candidate.ts",
  "scripts/evaluation/ecr001-wp15-shared-long-execution.ts",
  "scripts/evaluation/ecr001-wp15-live-shared-long-runner.ts",
  "scripts/evaluation/ecr001-wp15-live-shared-long-preflight.ts",
  "scripts/evaluation/ecr001-wp15-shared-long-checkpoint-evidence.ts",
  "scripts/evaluation/run-ecr001-wp15-live-shared-long-batch.ts",
]);

export type Ecr001Wp15LiveTargetIdentity = Readonly<{
  organizationId: string;
  projectId: string;
  credentialProfileLocator: string;
}>;

export type Ecr001Wp15LiveShortCaseBinding = Readonly<{
  caseId: "personal_assistant_anchor" | "shared_speaker_handoff";
  materialDigest: string;
}>;

export type Ecr001Wp15LiveShortRevisionCaseBinding = Readonly<{
  caseId: "personal_assistant_revision";
  materialDigest: string;
}>;

export type Ecr001Wp15LiveShortMixedCaseBindings = readonly [
  Readonly<{
    caseId: "personal_assistant_anchor";
    materialDigest: string;
  }>,
  Readonly<{
    caseId: "shared_speaker_handoff";
    materialDigest: string;
  }>,
];

export type Ecr001Wp15LiveShortRevisionCaseBindings = readonly [
  Ecr001Wp15LiveShortRevisionCaseBinding,
];

export type Ecr001Wp15LiveShortCaseBindings =
  | Ecr001Wp15LiveShortMixedCaseBindings
  | Ecr001Wp15LiveShortRevisionCaseBindings;

type Ecr001Wp15LiveShortCandidateBase = Readonly<{
  schemaVersion: typeof candidateSchemaVersion;
  sourceManifestDigest: string;
  sourceFileCount: number;
  targetDigest: string;
  identityBinding: CanonicalOpenAIProviderIdentityBinding;
  priceVersion: typeof ecr001Wp15LiveShortPriceVersion;
  priceExpiresAt: typeof ecr001Wp15LiveShortPriceExpiresAt;
}>;

export type Ecr001Wp15LiveShortCandidate =
  | (Ecr001Wp15LiveShortCandidateBase &
      Readonly<{ caseBindings: Ecr001Wp15LiveShortMixedCaseBindings }>)
  | (Ecr001Wp15LiveShortCandidateBase &
      Readonly<{
        caseSelection: "personal_assistant_revision";
        caseBindings: Ecr001Wp15LiveShortRevisionCaseBindings;
      }>);

export type Ecr001Wp15LiveShortCandidateResult =
  | Readonly<{
      status: "ready";
      candidate: Ecr001Wp15LiveShortCandidate;
    }>
  | Readonly<{
      status: "blocked";
      reason:
        | "repository_root_invalid"
        | "source_inventory_invalid"
        | "provider_identity_invalid"
        | "source_digest_invalid"
        | "target_digest_invalid"
        | "credential_locator_digest_invalid"
        | "case_selection_invalid"
        | "price_window_closed";
    }>;

export type Ecr001Wp15LiveCandidateIdentity = Readonly<{
  sourceManifestDigest: string;
  sourceFileCount: number;
  targetDigest: string;
  identityBinding: CanonicalOpenAIProviderIdentityBinding;
  priceVersion: typeof ecr001Wp15LiveShortPriceVersion;
  priceExpiresAt: typeof ecr001Wp15LiveShortPriceExpiresAt;
}>;

export type Ecr001Wp15LiveCandidateIdentityResult =
  | Readonly<{
      status: "ready";
      identity: Ecr001Wp15LiveCandidateIdentity;
    }>
  | Readonly<{
      status: "blocked";
      reason:
        | "repository_root_invalid"
        | "source_inventory_invalid"
        | "provider_identity_invalid"
        | "source_digest_invalid"
        | "target_digest_invalid"
        | "credential_locator_digest_invalid"
        | "price_window_closed";
    }>;

export type Ecr001Wp15LiveShortExpectedIdentity = Readonly<{
  sourceManifestDigest: string;
  targetDigest: string;
  credentialProfileLocatorDigest: string;
}>;

export type Ecr001Wp15LiveShortIdentityCheck =
  | Readonly<{
      status: "matched";
      expectedScope: Readonly<{
        sourceManifestDigest: string;
        caseBindings: Ecr001Wp15LiveShortCandidate["caseBindings"];
        projectKeyDigest: string;
        credentialProfileLocatorDigest: string;
        priceVersion: typeof ecr001Wp15LiveShortPriceVersion;
      }>;
    }>
  | Readonly<{
      status: "blocked";
      reason:
        | "expected_identity_invalid"
        | "source_manifest_mismatch"
        | "target_mismatch"
        | "credential_locator_mismatch";
    }>;

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function isExcludedName(name: string): boolean {
  return (
    name === ".DS_Store" ||
    name === ".env" ||
    name.startsWith(".env.")
  );
}

function assertPhysicalRepositoryRoot(repositoryRoot: string): string {
  if (typeof repositoryRoot !== "string" || !isAbsolute(repositoryRoot)) {
    throw new Error("live_repository_root_invalid");
  }
  const resolvedRoot = resolve(repositoryRoot);
  const physicalRoot = realpathSync(resolvedRoot);
  const rootStat = lstatSync(physicalRoot);
  if (
    resolvedRoot !== physicalRoot ||
    rootStat.isSymbolicLink() ||
    !rootStat.isDirectory()
  ) {
    throw new Error("live_repository_root_invalid");
  }
  return physicalRoot;
}

function assertPhysicalPath(
  root: string,
  relativePath: string,
  finalKind: "directory" | "file",
): string {
  const segments = relativePath.split("/");
  let current = root;
  for (const [index, segment] of segments.entries()) {
    current = join(current, segment);
    const stat = lstatSync(current);
    if (stat.isSymbolicLink()) throw new Error("live_source_symlink_rejected");
    if (index < segments.length - 1 && !stat.isDirectory()) {
      throw new Error("live_source_path_invalid");
    }
    if (
      index === segments.length - 1 &&
      (finalKind === "file" ? !stat.isFile() : !stat.isDirectory())
    ) {
      throw new Error("live_source_file_invalid");
    }
    if (realpathSync(current) !== current) {
      throw new Error("live_source_symlink_rejected");
    }
  }
  return current;
}

function collectTreeFiles(root: string, relativeDirectory: string): string[] {
  const absoluteDirectory = assertPhysicalPath(
    root,
    relativeDirectory,
    "directory",
  );
  const files: string[] = [];
  for (const entry of readdirSync(absoluteDirectory, { withFileTypes: true })) {
    if (isExcludedName(entry.name)) continue;
    const relativeEntry = `${relativeDirectory}/${entry.name}`;
    const absoluteEntry = join(absoluteDirectory, entry.name);
    const stat = lstatSync(absoluteEntry);
    if (entry.isSymbolicLink() || stat.isSymbolicLink()) {
      throw new Error("live_source_symlink_rejected");
    }
    if (stat.isDirectory()) {
      files.push(...collectTreeFiles(root, relativeEntry));
    } else if (stat.isFile()) {
      files.push(relativeEntry);
    } else {
      throw new Error("live_source_file_type_rejected");
    }
  }
  return files;
}

function readExactFileSha256(root: string, relativePath: string): string {
  const absolutePath = assertPhysicalPath(root, relativePath, "file");
  let descriptor: number | null = null;
  try {
    descriptor = openSync(
      absolutePath,
      fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW,
    );
    if (!fstatSync(descriptor).isFile()) {
      throw new Error("live_source_file_invalid");
    }
    return sha256(readFileSync(descriptor));
  } finally {
    if (descriptor !== null) closeSync(descriptor);
  }
}

function sourceManifestDigest(
  repositoryRoot: string,
  sourceProfile: "short" | "shared_long",
): Readonly<{
  digest: string;
  fileCount: number;
}> {
  const treeFiles = [
    ...collectTreeFiles(repositoryRoot, "src"),
    ...collectTreeFiles(repositoryRoot, "drizzle"),
  ];
  const profilePaths =
    sourceProfile === "shared_long" ? sharedLongSourcePaths : [];
  const filePaths = [
    ...new Set([...treeFiles, ...fixedSourcePaths, ...profilePaths]),
  ].sort(
    (left, right) => (left < right ? -1 : left > right ? 1 : 0),
  );
  const files = filePaths.map((path) =>
    Object.freeze({ path, sha256: readExactFileSha256(repositoryRoot, path) }),
  );
  const manifest = Object.freeze({
    schemaVersion: sourceManifestSchemaVersion,
    files: Object.freeze(files),
  });
  return Object.freeze({
    digest: sha256(Buffer.from(JSON.stringify(manifest), "utf8")),
    fileCount: files.length,
  });
}

function revisionCaseBindings(): Ecr001Wp15LiveShortRevisionCaseBindings {
  const revisionMaterial = Object.freeze({
    schemaVersion: "ecr001_wp15_live_case_material/1",
    caseId: "personal_assistant_revision",
    humanTurns: Object.freeze([
      Object.freeze({
        turn: "first",
        author: "user",
        text: ecr001Wp15PersonalAssistantRevisionMaterial.first,
      }),
      Object.freeze({
        turn: "followup",
        author: "user",
        text: ecr001Wp15PersonalAssistantRevisionMaterial.followup,
      }),
    ]),
  });
  return Object.freeze([
    Object.freeze({
      caseId: "personal_assistant_revision",
      materialDigest: sha256(
        Buffer.from(JSON.stringify(revisionMaterial), "utf8"),
      ),
    }),
  ]);
}

function mixedCaseBindings(): Ecr001Wp15LiveShortMixedCaseBindings {
  const personalMaterial = Object.freeze({
    schemaVersion: "ecr001_wp15_live_case_material/1",
    caseId: "personal_assistant_anchor",
    humanTurns: Object.freeze([
      Object.freeze({ turn: "first", author: "user", text: ecr001Wp15PersonalAssistantAnchorMaterial.first }),
      Object.freeze({ turn: "followup", author: "user", text: ecr001Wp15PersonalAssistantAnchorMaterial.followup }),
    ]),
  });
  const sharedMaterial = Object.freeze({
    schemaVersion: "ecr001_wp15_live_case_material/1",
    caseId: "shared_speaker_handoff",
    ordinaryMessages: Object.freeze([
      Object.freeze({ author: "Maya", text: ecr001Wp15ShortBatchSharedPrompts.ordinaryMaya }),
      Object.freeze({ author: "Daniel", text: ecr001Wp15ShortBatchSharedPrompts.ordinaryDaniel }),
    ]),
    mentions: Object.freeze([
      Object.freeze({ author: "Maya", text: ecr001Wp15ShortBatchSharedPrompts.mentionMaya }),
      Object.freeze({ author: "Daniel", text: ecr001Wp15ShortBatchSharedPrompts.mentionDaniel }),
    ]),
  });
  return Object.freeze([
    Object.freeze({
      caseId: "personal_assistant_anchor",
      materialDigest: sha256(Buffer.from(JSON.stringify(personalMaterial), "utf8")),
    }),
    Object.freeze({
      caseId: "shared_speaker_handoff",
      materialDigest: sha256(Buffer.from(JSON.stringify(sharedMaterial), "utf8")),
    }),
  ]);
}

export function buildEcr001Wp15LiveCandidateIdentity(input: Readonly<{
  repositoryRoot: string;
  targetIdentity: Ecr001Wp15LiveTargetIdentity;
  now: Date;
  sourceProfile: "short" | "shared_long";
}>): Ecr001Wp15LiveCandidateIdentityResult {
  if (!(input.now instanceof Date) || !Number.isFinite(input.now.getTime())) {
    return Object.freeze({ status: "blocked", reason: "price_window_closed" });
  }
  if (input.now.getTime() >= Date.parse(ecr001Wp15LiveShortPriceExpiresAt)) {
    return Object.freeze({ status: "blocked", reason: "price_window_closed" });
  }

  let root: string;
  try {
    root = assertPhysicalRepositoryRoot(input.repositoryRoot);
  } catch {
    return Object.freeze({ status: "blocked", reason: "repository_root_invalid" });
  }

  let manifest: ReturnType<typeof sourceManifestDigest>;
  try {
    manifest = sourceManifestDigest(root, input.sourceProfile);
  } catch {
    return Object.freeze({ status: "blocked", reason: "source_inventory_invalid" });
  }

  let identityBinding: CanonicalOpenAIProviderIdentityBinding;
  try {
    identityBinding = deriveCanonicalOpenAIProviderIdentityBinding(
      input.targetIdentity,
    );
  } catch {
    return Object.freeze({ status: "blocked", reason: "provider_identity_invalid" });
  }

  if (!digestPattern.test(manifest.digest)) {
    return Object.freeze({ status: "blocked", reason: "source_digest_invalid" });
  }
  if (!digestPattern.test(identityBinding.projectKeyDigest)) {
    return Object.freeze({ status: "blocked", reason: "target_digest_invalid" });
  }
  if (!digestPattern.test(identityBinding.credentialProfileLocatorDigest)) {
    return Object.freeze({ status: "blocked", reason: "credential_locator_digest_invalid" });
  }

  return Object.freeze({
    status: "ready",
    identity: Object.freeze({
      sourceManifestDigest: manifest.digest,
      sourceFileCount: manifest.fileCount,
      targetDigest: identityBinding.projectKeyDigest,
      identityBinding,
      priceVersion: ecr001Wp15LiveShortPriceVersion,
      priceExpiresAt: ecr001Wp15LiveShortPriceExpiresAt,
    }),
  });
}

export function buildEcr001Wp15LiveShortCandidate(input: Readonly<{
  repositoryRoot: string;
  targetIdentity: Ecr001Wp15LiveTargetIdentity;
  now: Date;
  caseSelection?: "personal_assistant_revision";
}>): Ecr001Wp15LiveShortCandidateResult {
  if (
    input.caseSelection !== undefined &&
    input.caseSelection !== "personal_assistant_revision"
  ) {
    return Object.freeze({ status: "blocked", reason: "case_selection_invalid" });
  }
  const identity = buildEcr001Wp15LiveCandidateIdentity({
    ...input,
    sourceProfile: "short",
  });
  if (identity.status !== "ready") return identity;

  return Object.freeze({
    status: "ready",
    candidate: Object.freeze({
      schemaVersion: candidateSchemaVersion,
      sourceManifestDigest: identity.identity.sourceManifestDigest,
      sourceFileCount: identity.identity.sourceFileCount,
      ...(input.caseSelection === "personal_assistant_revision"
        ? {
            caseSelection: input.caseSelection,
            caseBindings: revisionCaseBindings(),
          }
        : { caseBindings: mixedCaseBindings() }),
      targetDigest: identity.identity.targetDigest,
      identityBinding: identity.identity.identityBinding,
      priceVersion: identity.identity.priceVersion,
      priceExpiresAt: identity.identity.priceExpiresAt,
    }),
  });
}

export function matchEcr001Wp15LiveShortExpectedIdentity(input: Readonly<{
  candidate: Ecr001Wp15LiveShortCandidate;
  expected: Ecr001Wp15LiveShortExpectedIdentity;
}>): Ecr001Wp15LiveShortIdentityCheck {
  if (
    !digestPattern.test(input.expected.sourceManifestDigest) ||
    !digestPattern.test(input.expected.targetDigest) ||
    !digestPattern.test(input.expected.credentialProfileLocatorDigest)
  ) {
    return Object.freeze({ status: "blocked", reason: "expected_identity_invalid" });
  }
  if (input.expected.sourceManifestDigest !== input.candidate.sourceManifestDigest) {
    return Object.freeze({ status: "blocked", reason: "source_manifest_mismatch" });
  }
  if (input.expected.targetDigest !== input.candidate.targetDigest) {
    return Object.freeze({ status: "blocked", reason: "target_mismatch" });
  }
  if (
    input.expected.credentialProfileLocatorDigest !==
    input.candidate.identityBinding.credentialProfileLocatorDigest
  ) {
    return Object.freeze({ status: "blocked", reason: "credential_locator_mismatch" });
  }
  return Object.freeze({
    status: "matched",
    expectedScope: Object.freeze({
      sourceManifestDigest: input.candidate.sourceManifestDigest,
      caseBindings: input.candidate.caseBindings,
      projectKeyDigest: input.candidate.identityBinding.projectKeyDigest,
      credentialProfileLocatorDigest:
        input.candidate.identityBinding.credentialProfileLocatorDigest,
      priceVersion: input.candidate.priceVersion,
    }),
  });
}
