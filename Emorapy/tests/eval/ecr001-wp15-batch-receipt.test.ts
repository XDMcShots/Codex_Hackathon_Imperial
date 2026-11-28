import {
  existsSync,
  fsyncSync,
  mkdtempSync,
  readFileSync,
  rmdirSync,
  statSync,
  unlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it, vi } from "vitest";

import { openEcr001Wp15BatchReceipt } from "../../scripts/evaluation/ecr001-wp15-batch-receipt";

const sourceDigest = "a".repeat(64);
const requestDigest = "b".repeat(64);

function temporaryReceiptPath() {
  const directory = mkdtempSync(join(tmpdir(), "ecr001-wp15-batch-receipt-"));
  const path = join(directory, "batch.jsonl");
  return Object.freeze({
    path,
    cleanup: () => {
      if (existsSync(path)) unlinkSync(path);
      rmdirSync(directory);
    },
  });
}

function readRecords(path: string): Record<string, unknown>[] {
  return readFileSync(path, "utf8")
    .trimEnd()
    .split("\n")
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}

describe("WP15 D4 A1b.3a one-shot batch receipt", () => {
  it("durably records a reservation before one callback and refuses path reuse", async () => {
    const temporary = temporaryReceiptPath();
    let receipt: ReturnType<typeof openEcr001Wp15BatchReceipt> | undefined;
    try {
      receipt = openEcr001Wp15BatchReceipt({
        path: temporary.path,
        batchId: "wp15-batch-success",
        sourceDigest,
      });
      expect(statSync(temporary.path).mode & 0o777).toBe(0o600);
      expect(readRecords(temporary.path)).toEqual([
        {
          schemaVersion: "ecr001_wp15_batch_receipt/1",
          event: "batch_opened",
          batchId: "wp15-batch-success",
          sourceDigest,
        },
      ]);

      const generate = vi.fn(async () => {
        expect(readRecords(temporary.path)).toEqual([
          {
            schemaVersion: "ecr001_wp15_batch_receipt/1",
            event: "batch_opened",
            batchId: "wp15-batch-success",
            sourceDigest,
          },
          {
            schemaVersion: "ecr001_wp15_batch_receipt/1",
            event: "generation_reserved",
            sequence: 1,
            slotId: "personal_ecr_1",
            requestDigest,
            reservedNanoUsd: 16_000_000,
          },
        ]);
        return {
          status: "completed",
          value: "synthetic response body",
        } as const;
      });
      const reservationWithUntrustedFields = {
        slotId: "personal_ecr_1",
        requestDigest,
        reservedNanoUsd: 16_000_000,
        event: "caller_event",
        schemaVersion: "caller_schema",
        apiKey: "unsafe marker",
      } as const;
      expect(
        await receipt.runReservedGeneration(
          reservationWithUntrustedFields,
          generate,
        ),
      ).toEqual({ status: "completed", value: "synthetic response body" });
      expect(generate).toHaveBeenCalledTimes(1);
      expect(readRecords(temporary.path)).toEqual([
        {
          schemaVersion: "ecr001_wp15_batch_receipt/1",
          event: "batch_opened",
          batchId: "wp15-batch-success",
          sourceDigest,
        },
        {
          schemaVersion: "ecr001_wp15_batch_receipt/1",
          event: "generation_reserved",
          sequence: 1,
          slotId: "personal_ecr_1",
          requestDigest,
          reservedNanoUsd: 16_000_000,
        },
        {
          schemaVersion: "ecr001_wp15_batch_receipt/1",
          event: "generation_result",
          sequence: 1,
          slotId: "personal_ecr_1",
          requestDigest,
          outcome: "completed",
        },
      ]);
      expect(readFileSync(temporary.path, "utf8")).not.toContain(
        "synthetic response body",
      );
      expect(readFileSync(temporary.path, "utf8")).not.toContain(
        "unsafe marker",
      );

      receipt.close();
      expect(() =>
        openEcr001Wp15BatchReceipt({
          path: temporary.path,
          batchId: "wp15-batch-reopen",
          sourceDigest,
        }),
      ).toThrow("batch_receipt_create_failed");
      expect(readRecords(temporary.path)).toHaveLength(3);
    } finally {
      receipt?.close();
      temporary.cleanup();
    }
  });

  it("does not call generation when reservation sync fails and keeps the path", async () => {
    const temporary = temporaryReceiptPath();
    let syncCalls = 0;
    const receipt = openEcr001Wp15BatchReceipt({
      path: temporary.path,
      batchId: "wp15-batch-sync-failure",
      sourceDigest,
      syncFile: (descriptor) => {
        syncCalls += 1;
        if (syncCalls === 2) throw new Error("synthetic_sync_failure");
        fsyncSync(descriptor);
      },
    });
    try {
      const generate = vi.fn(
        async () => ({ status: "completed", value: "never" }) as const,
      );
      await expect(
        receipt.runReservedGeneration(
          {
            slotId: "personal_ecr_1",
            requestDigest,
            reservedNanoUsd: 16_000_000,
          },
          generate,
        ),
      ).rejects.toThrow("batch_receipt_reservation_write_failed");
      expect(syncCalls).toBe(2);
      expect(generate).not.toHaveBeenCalled();
      expect(existsSync(temporary.path)).toBe(true);
      expect(() =>
        openEcr001Wp15BatchReceipt({
          path: temporary.path,
          batchId: "wp15-batch-sync-reopen",
          sourceDigest,
        }),
      ).toThrow("batch_receipt_create_failed");
    } finally {
      receipt.close();
      temporary.cleanup();
    }
  });

  it("keeps callback failure unknown and stops subsequent sends", async () => {
    const temporary = temporaryReceiptPath();
    const receipt = openEcr001Wp15BatchReceipt({
      path: temporary.path,
      batchId: "wp15-batch-unknown",
      sourceDigest,
    });
    try {
      const failedGenerate = vi.fn(async () => {
        throw new Error("synthetic provider failure");
      });
      expect(
        await receipt.runReservedGeneration(
          {
            slotId: "personal_ecr_1",
            requestDigest,
            reservedNanoUsd: 16_000_000,
          },
          failedGenerate,
        ),
      ).toEqual({ status: "unknown" });
      expect(failedGenerate).toHaveBeenCalledTimes(1);
      expect(readRecords(temporary.path)).toEqual([
        {
          schemaVersion: "ecr001_wp15_batch_receipt/1",
          event: "batch_opened",
          batchId: "wp15-batch-unknown",
          sourceDigest,
        },
        {
          schemaVersion: "ecr001_wp15_batch_receipt/1",
          event: "generation_reserved",
          sequence: 1,
          slotId: "personal_ecr_1",
          requestDigest,
          reservedNanoUsd: 16_000_000,
        },
        {
          schemaVersion: "ecr001_wp15_batch_receipt/1",
          event: "generation_result",
          sequence: 1,
          slotId: "personal_ecr_1",
          requestDigest,
          outcome: "unknown",
        },
      ]);
      expect(readFileSync(temporary.path, "utf8")).not.toContain(
        "synthetic provider failure",
      );

      const laterGenerate = vi.fn(
        async () => ({ status: "completed", value: "later" }) as const,
      );
      expect(
        await receipt.runReservedGeneration(
          {
            slotId: "personal_ecr_2",
            requestDigest: "c".repeat(64),
            reservedNanoUsd: 16_000_000,
          },
          laterGenerate,
        ),
      ).toEqual({ status: "blocked", reason: "batch_stopped" });
      expect(laterGenerate).not.toHaveBeenCalled();
      expect(readRecords(temporary.path)).toHaveLength(3);
    } finally {
      receipt.close();
      temporary.cleanup();
    }
  });
});
