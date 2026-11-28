import { describe, expect, it, vi } from "vitest";

import {
  attestTestDatabaseTarget,
  TestDatabaseTargetAttestationError,
  type TestDatabaseTargetClient,
} from "../../../scripts/database/postgresql-major-attestation";

const privateDatabaseUrl =
  "postgresql://emorapy:private-value@127.0.0.1:54329/emorapy_test";

function createClient(
  overrides: Partial<TestDatabaseTargetClient> = {},
): TestDatabaseTargetClient {
  return {
    connect: vi.fn().mockResolvedValue(undefined),
    query: vi.fn().mockResolvedValue({
      rows: [{ server_version_num: "180004" }],
    }),
    end: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  };
}

async function expectSafeRejection(
  promise: Promise<unknown>,
  reason: TestDatabaseTargetAttestationError["reason"],
) {
  try {
    await promise;
    throw new Error("Expected attestation to reject.");
  } catch (error) {
    expect(error).toBeInstanceOf(TestDatabaseTargetAttestationError);
    expect(error).toMatchObject({ reason });
    expect((error as Error).message).not.toContain(privateDatabaseUrl);
    expect((error as Error).message).not.toContain("private-value");
  }
}

describe("attestTestDatabaseTarget", () => {
  it("accepts PostgreSQL 18 and closes the connection", async () => {
    const client = createClient();

    await expect(
      attestTestDatabaseTarget(privateDatabaseUrl, () => client),
    ).resolves.toEqual({ databaseMajor: 18 });
    expect(client.connect).toHaveBeenCalledOnce();
    expect(client.query).toHaveBeenCalledWith("SHOW server_version_num");
    expect(client.end).toHaveBeenCalledOnce();
  });

  it.each(["unreachable target", "authentication failure"])(
    "rejects a %s without querying or closing an unconnected client",
    async () => {
      const client = createClient({
        connect: vi.fn().mockRejectedValue(new Error("private-value")),
      });

      await expectSafeRejection(
        attestTestDatabaseTarget(privateDatabaseUrl, () => client),
        "connection_failed",
      );
      expect(client.query).not.toHaveBeenCalled();
      expect(client.end).not.toHaveBeenCalled();
    },
  );

  it("rejects PostgreSQL 17 and closes the connection", async () => {
    const client = createClient({
      query: vi.fn().mockResolvedValue({
        rows: [{ server_version_num: "170010" }],
      }),
    });

    await expectSafeRejection(
      attestTestDatabaseTarget(privateDatabaseUrl, () => client),
      "major_mismatch",
    );
    expect(client.end).toHaveBeenCalledOnce();
  });

  it.each([
    { rows: [] },
    { rows: [{ server_version_num: "18.4" }] },
    { rows: [{ server_version_num: 180_004 }] },
    { rows: [{ unexpected: "180004" }] },
  ])("rejects malformed version response %#", async (result) => {
    const client = createClient({
      query: vi.fn().mockResolvedValue(result),
    });

    await expectSafeRejection(
      attestTestDatabaseTarget(privateDatabaseUrl, () => client),
      "malformed_version",
    );
    expect(client.end).toHaveBeenCalledOnce();
  });

  it("rejects a query failure and closes the connection", async () => {
    const client = createClient({
      query: vi.fn().mockRejectedValue(new Error("private-value")),
    });

    await expectSafeRejection(
      attestTestDatabaseTarget(privateDatabaseUrl, () => client),
      "query_failed",
    );
    expect(client.end).toHaveBeenCalledOnce();
  });

  it("rejects a connection-close failure after a valid response", async () => {
    const client = createClient({
      end: vi.fn().mockRejectedValue(new Error("private-value")),
    });

    await expectSafeRejection(
      attestTestDatabaseTarget(privateDatabaseUrl, () => client),
      "connection_close_failed",
    );
  });
});
