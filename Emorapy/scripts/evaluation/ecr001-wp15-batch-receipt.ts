import {
  closeSync,
  fsyncSync,
  openSync,
  writeSync,
} from "node:fs";
import { isAbsolute } from "node:path";

const digestPattern = /^[a-f0-9]{64}$/;
const slotPattern = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

type GenerationReservation = Readonly<{
  slotId: string;
  requestDigest: string;
  reservedNanoUsd: number;
}>;

type GenerationOutcome<Value> =
  | Readonly<{ status: "completed"; value: Value }>
  | Readonly<{ status: "unknown" }>;

type BatchReceiptRecord =
  | Readonly<{
      schemaVersion: "ecr001_wp15_batch_receipt/1";
      event: "batch_opened";
      batchId: string;
      sourceDigest: string;
    }>
  | Readonly<{
      schemaVersion: "ecr001_wp15_batch_receipt/1";
      event: "generation_reserved";
      sequence: number;
      slotId: string;
      requestDigest: string;
      reservedNanoUsd: number;
    }>
  | Readonly<{
      schemaVersion: "ecr001_wp15_batch_receipt/1";
      event: "generation_result";
      sequence: number;
      slotId: string;
      requestDigest: string;
      outcome: "completed" | "unknown";
    }>;

type BatchReceiptFailure = Readonly<{
  status: "blocked";
  reason: "batch_stopped" | "busy" | "receipt_closed" | "slot_replayed" | "invalid_reservation";
}>;

export type Ecr001Wp15BatchReceipt = Readonly<{
  runReservedGeneration: <Value>(
    reservation: GenerationReservation,
    generate: () => Promise<GenerationOutcome<Value>>,
  ) => Promise<
    | Readonly<{ status: "completed"; value: Value }>
    | Readonly<{ status: "unknown" }>
    | BatchReceiptFailure
  >;
  close: () => void;
}>;

export type Ecr001Wp15BatchReceiptOptions = Readonly<{
  path: string;
  batchId: string;
  sourceDigest: string;
  /** Test seam for deterministic fsync failures; production defaults to fsyncSync. */
  syncFile?: (descriptor: number) => void;
}>;

function writeLine(
  descriptor: number,
  record: BatchReceiptRecord,
  syncFile: (descriptor: number) => void,
): void {
  const bytes = Buffer.from(`${JSON.stringify(record)}\n`, "utf8");
  let offset = 0;
  while (offset < bytes.length) {
    const written = writeSync(
      descriptor,
      bytes,
      offset,
      bytes.length - offset,
    );
    if (written <= 0) throw new Error("batch_receipt_write_failed");
    offset += written;
  }
  syncFile(descriptor);
}

function isValidReservation(
  reservation: GenerationReservation,
): boolean {
  return (
    typeof reservation === "object" &&
    reservation !== null &&
    typeof reservation.slotId === "string" &&
    typeof reservation.requestDigest === "string" &&
    typeof reservation.reservedNanoUsd === "number" &&
    slotPattern.test(reservation.slotId) &&
    digestPattern.test(reservation.requestDigest) &&
    Number.isSafeInteger(reservation.reservedNanoUsd) &&
    reservation.reservedNanoUsd > 0
  );
}

export function openEcr001Wp15BatchReceipt(
  options: Ecr001Wp15BatchReceiptOptions,
): Ecr001Wp15BatchReceipt {
  if (
    !isAbsolute(options.path) ||
    typeof options.batchId !== "string" ||
    !slotPattern.test(options.batchId) ||
    typeof options.sourceDigest !== "string" ||
    !digestPattern.test(options.sourceDigest) ||
    (options.syncFile !== undefined && typeof options.syncFile !== "function")
  ) {
    throw new Error("invalid_batch_receipt_options");
  }

  let descriptor: number;
  try {
    descriptor = openSync(options.path, "wx", 0o600);
  } catch {
    throw new Error("batch_receipt_create_failed");
  }

  const syncFile = options.syncFile ?? fsyncSync;
  const header: BatchReceiptRecord = Object.freeze({
    schemaVersion: "ecr001_wp15_batch_receipt/1",
    event: "batch_opened",
    batchId: options.batchId,
    sourceDigest: options.sourceDigest,
  });
  try {
    writeLine(descriptor, header, syncFile);
  } catch {
    try {
      closeSync(descriptor);
    } catch {
      // Preserve the original safe failure classification.
    }
    throw new Error("batch_receipt_initialize_failed");
  }

  const reservedSlots = new Set<string>();
  let sequence = 0;
  let busy = false;
  let stopped = false;
  let closed = false;

  async function runReservedGeneration<Value>(
    reservation: GenerationReservation,
    generate: () => Promise<GenerationOutcome<Value>>,
  ): Promise<
    | Readonly<{ status: "completed"; value: Value }>
    | Readonly<{ status: "unknown" }>
    | BatchReceiptFailure
  > {
    if (closed) return Object.freeze({ status: "blocked", reason: "receipt_closed" });
    if (stopped) return Object.freeze({ status: "blocked", reason: "batch_stopped" });
    if (busy) return Object.freeze({ status: "blocked", reason: "busy" });
    if (!isValidReservation(reservation)) {
      return Object.freeze({ status: "blocked", reason: "invalid_reservation" });
    }
    if (reservedSlots.has(reservation.slotId)) {
      return Object.freeze({ status: "blocked", reason: "slot_replayed" });
    }

    busy = true;
    sequence += 1;
    const currentSequence = sequence;
    const safeReservation = Object.freeze({
      slotId: reservation.slotId,
      requestDigest: reservation.requestDigest,
      reservedNanoUsd: reservation.reservedNanoUsd,
    });
    reservedSlots.add(safeReservation.slotId);
    try {
      try {
        writeLine(
          descriptor,
          Object.freeze({
            schemaVersion: "ecr001_wp15_batch_receipt/1",
            event: "generation_reserved",
            sequence: currentSequence,
            ...safeReservation,
          }),
          syncFile,
        );
      } catch {
        stopped = true;
        throw new Error("batch_receipt_reservation_write_failed");
      }

      let outcome: GenerationOutcome<Value>;
      try {
        outcome = await generate();
      } catch {
        outcome = { status: "unknown" };
      }

      if (outcome.status !== "completed") {
        stopped = true;
        try {
          writeLine(
            descriptor,
            Object.freeze({
              schemaVersion: "ecr001_wp15_batch_receipt/1",
              event: "generation_result",
              sequence: currentSequence,
              slotId: safeReservation.slotId,
              requestDigest: safeReservation.requestDigest,
              outcome: "unknown",
            }),
            syncFile,
          );
        } catch {
          // The durable reservation still prevents an unsafe retry.
        }
        return Object.freeze({ status: "unknown" });
      }

      try {
        writeLine(
          descriptor,
          Object.freeze({
            schemaVersion: "ecr001_wp15_batch_receipt/1",
            event: "generation_result",
            sequence: currentSequence,
            slotId: safeReservation.slotId,
            requestDigest: safeReservation.requestDigest,
            outcome: "completed",
          }),
          syncFile,
        );
      } catch {
        stopped = true;
        return Object.freeze({ status: "unknown" });
      }

      return Object.freeze({ status: "completed", value: outcome.value });
    } finally {
      busy = false;
    }
  }

  function close(): void {
    if (closed) return;
    if (busy) throw new Error("batch_receipt_generation_in_flight");
    closed = true;
    try {
      closeSync(descriptor);
    } catch {
      throw new Error("batch_receipt_close_failed");
    }
  }

  return Object.freeze({ runReservedGeneration, close });
}
