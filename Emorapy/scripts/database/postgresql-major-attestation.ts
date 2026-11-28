import { Client } from "pg";

export const CANONICAL_TEST_POSTGRESQL_MAJOR = 18 as const;

type AttestationFailureReason =
  | "connection_failed"
  | "query_failed"
  | "malformed_version"
  | "major_mismatch"
  | "connection_close_failed";

export class TestDatabaseTargetAttestationError extends Error {
  readonly reason: AttestationFailureReason;

  constructor(reason: AttestationFailureReason) {
    super("Test database target attestation failed.");
    this.name = "TestDatabaseTargetAttestationError";
    this.reason = reason;
  }
}

type VersionQueryResult = Readonly<{
  rows: readonly unknown[];
}>;

export type TestDatabaseTargetClient = Readonly<{
  connect: () => Promise<unknown>;
  query: (statement: string) => Promise<VersionQueryResult>;
  end: () => Promise<void>;
}>;

export type TestDatabaseTargetClientFactory = (
  databaseUrl: string,
) => TestDatabaseTargetClient;

const defaultClientFactory: TestDatabaseTargetClientFactory = (databaseUrl) =>
  new Client({
    connectionString: databaseUrl,
    application_name: "emorapy-test-target-attestation",
    connectionTimeoutMillis: 5_000,
    query_timeout: 5_000,
  });

function readServerVersionNumber(result: VersionQueryResult): string {
  if (result.rows.length !== 1) {
    throw new TestDatabaseTargetAttestationError("malformed_version");
  }

  const row = result.rows[0];
  if (typeof row !== "object" || row === null) {
    throw new TestDatabaseTargetAttestationError("malformed_version");
  }

  const value = Reflect.get(row, "server_version_num");
  if (typeof value !== "string" || !/^\d{6}$/.test(value)) {
    throw new TestDatabaseTargetAttestationError("malformed_version");
  }

  return value;
}

function requireCanonicalMajor(result: VersionQueryResult) {
  const versionNumber = Number(readServerVersionNumber(result));
  const major = Math.trunc(versionNumber / 10_000);

  if (major !== CANONICAL_TEST_POSTGRESQL_MAJOR) {
    throw new TestDatabaseTargetAttestationError("major_mismatch");
  }

  return CANONICAL_TEST_POSTGRESQL_MAJOR;
}

export async function attestTestDatabaseTarget(
  databaseUrl: string,
  clientFactory: TestDatabaseTargetClientFactory = defaultClientFactory,
): Promise<Readonly<{ databaseMajor: 18 }>> {
  let client: TestDatabaseTargetClient;

  try {
    client = clientFactory(databaseUrl);
  } catch {
    throw new TestDatabaseTargetAttestationError("connection_failed");
  }

  let connected = false;
  let databaseMajor: 18 | undefined;
  let failure: TestDatabaseTargetAttestationError | undefined;

  try {
    await client.connect();
    connected = true;

    let result: VersionQueryResult;
    try {
      result = await client.query("SHOW server_version_num");
    } catch {
      throw new TestDatabaseTargetAttestationError("query_failed");
    }

    databaseMajor = requireCanonicalMajor(result);
  } catch (error) {
    failure =
      error instanceof TestDatabaseTargetAttestationError
        ? error
        : new TestDatabaseTargetAttestationError("connection_failed");
  }

  if (connected) {
    try {
      await client.end();
    } catch {
      failure ??= new TestDatabaseTargetAttestationError(
        "connection_close_failed",
      );
    }
  }

  if (failure !== undefined) {
    throw failure;
  }

  if (databaseMajor !== CANONICAL_TEST_POSTGRESQL_MAJOR) {
    throw new TestDatabaseTargetAttestationError("malformed_version");
  }

  return Object.freeze({ databaseMajor });
}
