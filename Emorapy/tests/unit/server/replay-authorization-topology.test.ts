import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

function source(relativePath: string) {
  return readFileSync(resolve(process.cwd(), relativePath), "utf8");
}

function windowAfter(relativePath: string, marker: string, length = 3_200) {
  const fileSource = source(relativePath);
  const start = fileSource.indexOf(marker);
  expect(start, `${relativePath}: ${marker}`).toBeGreaterThanOrEqual(0);
  return fileSource.slice(start, start + length);
}

function expectOrder(
  relativePath: string,
  marker: string,
  orderedTokens: readonly string[],
  length?: number,
) {
  const window = windowAfter(relativePath, marker, length);
  let previous = -1;
  for (const token of orderedTokens) {
    const current = window.indexOf(token);
    expect(current, `${relativePath}: ${token}`).toBeGreaterThan(previous);
    previous = current;
  }
}

describe("content-bearing replay authorization topology", () => {
  it("authorizes the common shared-room receipt after candidate discovery and before fingerprint recovery", () => {
    expectOrder(
      "src/server/domain/room/perspective-exchange-service-contracts.ts",
      "export async function replayPerspectiveExchangeReceiptUsing",
      [
        "if (!receipt) return null;",
        "await authorizeRoomUsing",
        "receipt.requestFingerprint",
      ],
    );
  });

  it.each([
    [
      "src/server/domain/case/case-readiness-service.ts",
      "async function replay(",
      ["if (!receipt) return null;", "const readiness =", "receipt.targetId"],
    ],
    [
      "src/server/domain/closure/closure-service.ts",
      "async function replayUsing(",
      [
        "if (!receipt) return null;",
        "const closure =",
        "receipt.requestFingerprint",
      ],
    ],
    [
      "src/server/domain/memory/shared-memory-service.ts",
      "async function replay(",
      [
        "if (!receipt) return null;",
        "const memory =",
        "receipt.requestFingerprint",
      ],
    ],
    [
      "src/server/domain/room/agreement-draft-service.ts",
      "async function replay(",
      [
        "if (!run) return null;",
        "await authorizeRoomUsing",
        "run.requestFingerprint",
      ],
    ],
    [
      "src/server/domain/room/room-service.ts",
      "async function replayReceipt(",
      [
        "if (!receipt) return null;",
        "await authorizeRoomUsing",
        "receipt.targetId",
      ],
    ],
    [
      "src/server/domain/room/shared-frame-service.ts",
      "async function replayUsing(",
      [
        "if (!run) return null;",
        "await authorizeRoomUsing",
        "run.requestFingerprint",
      ],
    ],
    [
      "src/server/domain/room/shared-intervention-service.ts",
      "async function replayUsing(",
      [
        "if (!operation) return null;",
        "await authorizeRoomUsing",
        "operation.requestFingerprint",
      ],
    ],
    [
      "src/server/domain/room/shared-source-service.ts",
      "async function replayUsing(",
      [
        "if (!record) return null;",
        "await authorizeRoomUsing",
        "record.requestFingerprint",
      ],
    ],
    [
      "src/server/domain/safety/safety-service.ts",
      "async function replayUsing(",
      [
        "if (!receipt) return null;",
        "const safety =",
        "receipt.requestFingerprint",
      ],
    ],
  ] as const)(
    "keeps current domain authority ahead of replay recovery in %s",
    (relativePath, marker, orderedTokens) => {
      expectOrder(relativePath, marker, orderedTokens);
    },
  );

  it("keeps Guide candidate replay behind a fresh room compilation", () => {
    expectOrder(
      "src/server/domain/room/shared-guide-intervention-service.ts",
      "prepared = await options.database.transaction",
      [
        "const current = await readCurrentCompilation",
        "await readExistingCandidate",
      ],
      4_200,
    );
  });

  it("authorizes the Agreement-draft concurrent candidate before mismatch or status recovery", () => {
    expectOrder(
      "src/server/domain/room/agreement-draft-service.ts",
      "const [transactionExisting]",
      [
        "const authority = await readAuthority",
        "if (transactionExisting)",
        "transactionExisting.requestFingerprint",
      ],
      1_800,
    );
  });
});
