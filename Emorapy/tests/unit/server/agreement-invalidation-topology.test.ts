import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

function source(relativePath: string) {
  return readFileSync(resolve(process.cwd(), relativePath), "utf8");
}

function expectPendingAgreementInvalidationBeforeFrameUpdate(
  relativePath: string,
  marker: string,
) {
  const fileSource = source(relativePath);
  const start = fileSource.indexOf(marker);
  expect(start, `${relativePath}: ${marker}`).toBeGreaterThanOrEqual(0);
  const window = fileSource.slice(start, start + 8_000);
  const agreementInvalidation = window.indexOf(
    "invalidatePendingAgreementsForFramesUsing",
  );
  const frameUpdate = window.indexOf(".update(sharedFrames)");
  expect(agreementInvalidation, relativePath).toBeGreaterThanOrEqual(0);
  expect(frameUpdate, relativePath).toBeGreaterThan(agreementInvalidation);
}

describe("pending Agreement invalidation topology", () => {
  it.each([
    [
      "src/server/domain/room/shared-source-service.ts",
      "const frameRows = await transaction",
    ],
    [
      "src/server/domain/memory/shared-memory-invalidation.ts",
      "export async function invalidateFramesForSharedMemoryChange",
    ],
    [
      "src/server/domain/relationship/relationship-lifecycle-service.ts",
      "async function invalidateDerivedSharedAuthority",
    ],
    [
      "src/server/domain/safety/safety-service.ts",
      "async function invalidateSharedAiForCase",
    ],
    [
      "src/server/domain/closure/closure-service.ts",
      "async function invalidateSharedAuthority",
    ],
    [
      "src/server/domain/room/shared-frame-service.ts",
      "if (staleCurrentFrame)",
    ],
  ] as const)(
    "invalidates pending Agreements before current SharedFrames in %s",
    (relativePath, marker) => {
      expectPendingAgreementInvalidationBeforeFrameUpdate(relativePath, marker);
    },
  );

  it("preserves only proposed versions through the shared invalidation helper", () => {
    const helper = source("src/server/domain/room/agreement-invalidation.ts");
    expect(helper).toMatch(
      /eq\(agreementVersions\.status, "proposed"\)[\s\S]*status: "invalidated"/,
    );
    expect(helper).not.toMatch(/activeVersion: null/);
  });
});
