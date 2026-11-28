import { execFileSync } from "node:child_process";
import {
  closeSync,
  fstatSync,
  lstatSync,
  openSync,
  readFileSync,
  realpathSync,
  constants as fsConstants,
} from "node:fs";
import { isAbsolute, join, resolve } from "node:path";

import { deriveCanonicalOpenAIProviderIdentityBinding } from "@/server/ai/openai/openai-provider-identity-binding";
import { parseTestDatabaseEnvironment } from "@/server/config/database-environment";
import { parseSharedAiSourceTimeEnvironment } from "@/server/config/shared-ai-source-time-environment";
import type { Ecr001Wp15LiveTargetIdentity } from "./ecr001-wp15-live-short-candidate";

export type Ecr001Wp15LiveCliMode =
  | "--describe"
  | "--preflight"
  | "--execute";

export type Ecr001Wp15LiveCliExpectedIdentity = Readonly<{
  sourceManifestDigest: string;
  targetDigest: string;
  credentialProfileLocatorDigest: string;
}>;

export type Ecr001Wp15LiveCliExecutionEnvironment = Readonly<{
  environmentSource: Readonly<Record<string, string | undefined>>;
  expectedDatabaseSystemId: string;
  sourceTimeMode: string;
}>;

const digestPattern = /^[a-f0-9]{64}$/;
const keychainLocatorPattern =
  /^macos-keychain:\/\/login\/([a-z0-9]+(?:[._-][a-z0-9]+)*)\?account=([a-z0-9]+(?:[._-][a-z0-9]+)*)$/;

function fail(code: string): never {
  throw new Error(code);
}

export function requireEcr001Wp15LiveCliNode24(): void {
  if (Number(process.versions.node.split(".")[0]) !== 24) {
    throw new Error("ecr001_wp15_live_cli_node_major_rejected");
  }
}

export function parseEcr001Wp15LiveCliMode(
  args: readonly string[],
): Ecr001Wp15LiveCliMode {
  if (
    args.length !== 1 ||
    (args[0] !== "--describe" &&
      args[0] !== "--preflight" &&
      args[0] !== "--execute")
  ) {
    return fail("ecr001_wp15_live_cli_arguments_rejected");
  }
  return args[0];
}

export function requireEcr001Wp15LiveCliRepositoryRoot(
  candidate: string,
): string {
  const resolvedRoot = resolve(candidate);
  const physicalRoot = realpathSync(resolvedRoot);
  const rootStat = lstatSync(physicalRoot);
  const packageStat = lstatSync(join(physicalRoot, "package.json"));
  const journalStat = lstatSync(
    join(physicalRoot, "drizzle/meta/_journal.json"),
  );
  if (
    resolvedRoot !== physicalRoot ||
    rootStat.isSymbolicLink() ||
    !rootStat.isDirectory() ||
    packageStat.isSymbolicLink() ||
    !packageStat.isFile() ||
    journalStat.isSymbolicLink() ||
    !journalStat.isFile()
  ) {
    return fail("ecr001_wp15_live_cli_repository_root_rejected");
  }
  return physicalRoot;
}

export function readEcr001Wp15LiveCliRequiredEnvironment(name: string): string {
  const value = process.env[name];
  if (typeof value !== "string" || value.length === 0) {
    return fail("ecr001_wp15_live_cli_configuration_missing");
  }
  return value;
}

export function readEcr001Wp15LiveCliDigest(name: string): string {
  const value = readEcr001Wp15LiveCliRequiredEnvironment(name);
  if (!digestPattern.test(value)) {
    return fail("ecr001_wp15_live_cli_digest_invalid");
  }
  return value;
}

export function readEcr001Wp15LiveCliTargetIdentity(): Ecr001Wp15LiveTargetIdentity {
  const identity = Object.freeze({
    organizationId: readEcr001Wp15LiveCliRequiredEnvironment(
      "ECR001_WP15_LIVE_ORGANIZATION_ID",
    ),
    projectId: readEcr001Wp15LiveCliRequiredEnvironment(
      "ECR001_WP15_LIVE_PROJECT_ID",
    ),
    credentialProfileLocator: readEcr001Wp15LiveCliRequiredEnvironment(
      "ECR001_WP15_LIVE_CREDENTIAL_PROFILE_LOCATOR",
    ),
  });
  if (!keychainLocatorPattern.test(identity.credentialProfileLocator)) {
    return fail("ecr001_wp15_live_cli_credential_locator_invalid");
  }
  deriveCanonicalOpenAIProviderIdentityBinding(identity);
  return identity;
}

export function readEcr001Wp15LiveCliExpectedIdentity(): Ecr001Wp15LiveCliExpectedIdentity {
  return Object.freeze({
    sourceManifestDigest: readEcr001Wp15LiveCliDigest(
      "ECR001_WP15_LIVE_EXPECTED_SOURCE_MANIFEST_SHA256",
    ),
    targetDigest: readEcr001Wp15LiveCliDigest(
      "ECR001_WP15_LIVE_EXPECTED_PROJECT_KEY_DIGEST",
    ),
    credentialProfileLocatorDigest: readEcr001Wp15LiveCliDigest(
      "ECR001_WP15_LIVE_EXPECTED_CREDENTIAL_PROFILE_LOCATOR_DIGEST",
    ),
  });
}

export function readEcr001Wp15LiveCliApprovalBytes(path: string): Buffer {
  if (!isAbsolute(path)) return fail("ecr001_wp15_live_cli_approval_path_invalid");
  let descriptor: number | null = null;
  try {
    descriptor = openSync(path, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW);
    const stat = fstatSync(descriptor);
    if (!stat.isFile() || stat.size < 1 || stat.size > 32_768) {
      return fail("ecr001_wp15_live_cli_approval_file_invalid");
    }
    return readFileSync(descriptor);
  } catch {
    return fail("ecr001_wp15_live_cli_approval_read_failed");
  } finally {
    if (descriptor !== null) closeSync(descriptor);
  }
}

function keychainCredential(locator: string): Promise<string> {
  return Promise.resolve().then(() => {
    const match = keychainLocatorPattern.exec(locator);
    if (match === null) {
      throw new Error("ecr001_wp15_live_credential_locator_invalid");
    }
    const [, service, account] = match;
    if (service === undefined || account === undefined) {
      throw new Error("ecr001_wp15_live_credential_locator_invalid");
    }
    try {
      const value = execFileSync(
        "/usr/bin/security",
        [
          "find-generic-password",
          "-s",
          service,
          "-a",
          account,
          "-w",
          "login.keychain-db",
        ],
        {
          encoding: "utf8",
          maxBuffer: 8_192,
          stdio: ["ignore", "pipe", "ignore"],
        },
      );
      const secret = value.replace(/\r?\n$/, "");
      if (secret.length === 0) throw new Error("credential_missing");
      return secret;
    } catch {
      throw new Error("ecr001_wp15_live_credential_unavailable");
    }
  });
}

export function retrieveEcr001Wp15LiveCliCredential(
  locator: string,
  identity: Ecr001Wp15LiveTargetIdentity,
): Promise<string> {
  if (locator !== identity.credentialProfileLocator) {
    return Promise.reject(
      new Error("ecr001_wp15_live_cli_credential_locator_mismatch"),
    );
  }
  if (!keychainLocatorPattern.test(locator)) {
    return Promise.reject(
      new Error("ecr001_wp15_live_cli_credential_locator_invalid"),
    );
  }
  return keychainCredential(locator);
}

export function readEcr001Wp15LiveCliExecutionEnvironment(): Ecr001Wp15LiveCliExecutionEnvironment {
  const demoFixtureNamespace =
    process.env.DEMO_FIXTURE_NAMESPACE ?? "wp15-live-cli";
  const databaseEnvironment = parseTestDatabaseEnvironment({
    APP_ENV: process.env.APP_ENV,
    APP_BASE_URL: "http://127.0.0.1:3000",
    DATABASE_URL: process.env.DATABASE_URL,
    DEMO_FIXTURE_NAMESPACE: demoFixtureNamespace,
    LOG_LEVEL: "error",
  });
  const expectedDatabaseSystemId =
    readEcr001Wp15LiveCliRequiredEnvironment(
      "ECR001_WP15_TEST_DATABASE_SYSTEM_ID",
    );
  const sourceTime = parseSharedAiSourceTimeEnvironment({
    CTX_SHARED_AI_SOURCE_TIME_MODE: "enforced",
  });
  return Object.freeze({
    environmentSource: Object.freeze({
      APP_ENV: databaseEnvironment.APP_ENV,
      APP_BASE_URL: "http://127.0.0.1:3000",
      DATABASE_URL: databaseEnvironment.DATABASE_URL,
      DEMO_FIXTURE_NAMESPACE: demoFixtureNamespace,
      LOG_LEVEL: "error",
    }),
    expectedDatabaseSystemId,
    sourceTimeMode: sourceTime.mode,
  });
}

export function emitEcr001Wp15LiveCliOutput(
  value: unknown,
  error = false,
): void {
  const stream = error ? process.stderr : process.stdout;
  stream.write(`${JSON.stringify(value)}\n`);
}

export function safeEcr001Wp15LiveCliErrorCode(error: unknown): string {
  if (
    error instanceof Error &&
    /^ecr001_wp15_live_cli_[a-z0-9_]{1,80}$/.test(error.message)
  ) {
    return error.message;
  }
  return "ecr001_wp15_live_cli_failed";
}
