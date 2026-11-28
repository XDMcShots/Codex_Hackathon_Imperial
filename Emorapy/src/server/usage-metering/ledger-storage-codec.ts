import { isDeepStrictEqual } from "node:util";

import { z } from "zod";

import { type Command } from "./ledger";
import { id } from "./observation";

const journalVersion = "ecr_usage_preview_journal_entry_v3_portable";
const factVersion = "ecr_usage_preview_fact_payload_v1_portable";
const digestSchema = z.string().regex(/^[a-f0-9]{64}$/);
export const eventIdentitySchema = z.object({ eventId: id }).passthrough();
const legacyJournalEntrySchema = z
  .object({
    schemaVersion: z.literal("ecr_usage_preview_journal_entry_v2"),
    explicitUndefinedCorrectionOf: z.boolean(),
    command: z.unknown(),
    fingerprint: digestSchema,
    result: z.unknown(),
  })
  .strict();

export type JournalEntry = Readonly<{
  command: Command;
  fingerprint: string;
  result: unknown;
}>;

const journalEnvelopeSchema = z
  .object({
    schemaVersion: z.literal(journalVersion),
    data: z.string(),
  })
  .strict();
const factEnvelopeSchema = z
  .object({
    schemaVersion: z.literal(factVersion),
    data: z.string(),
    record: z.object({ held: z.boolean() }).strict().optional(),
  })
  .strict();

interface JsonRecord {
  [key: string]: JsonTree;
}

type JsonTree = null | boolean | number | string | JsonTree[] | JsonRecord;
const hole = Symbol("portable array hole");

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function tagValue(
  tag: string,
  extra?: Readonly<Record<string, JsonTree>>,
): JsonRecord {
  return extra ? { tag, ...extra } : { tag };
}

function encodeTree(value: unknown): JsonTree {
  if (
    value === null ||
    typeof value === "boolean" ||
    typeof value === "string"
  ) {
    return value;
  }
  if (typeof value === "undefined") return tagValue("undefined");
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw new Error("Portable usage value must be finite");
    }
    return Object.is(value, -0) ? tagValue("negative_zero") : value;
  }
  if (Array.isArray(value)) {
    const keys = Object.keys(value);
    if (
      Object.getOwnPropertySymbols(value).length > 0 ||
      Object.getOwnPropertyNames(value).length !== keys.length + 1 ||
      keys.some((key) => {
        const index = Number(key);
        return (
          !Number.isSafeInteger(index) ||
          index < 0 ||
          index >= value.length ||
          String(index) !== key
        );
      })
    ) {
      throw new Error("Portable usage array has non-index properties");
    }
    const items = Array.from({ length: value.length }, (_, index) => {
      if (!Object.prototype.hasOwnProperty.call(value, index)) {
        return tagValue("hole");
      }
      const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
      if (!descriptor || !("value" in descriptor) || !descriptor.enumerable) {
        throw new Error("Portable usage array has a non-data element");
      }
      return encodeTree(descriptor.value);
    });
    return tagValue("array", { items });
  }
  if (typeof value === "object") {
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) {
      throw new Error("Portable usage value must be a plain object");
    }
    if (
      Object.getOwnPropertySymbols(value).length > 0 ||
      Object.getOwnPropertyNames(value).length !== Object.keys(value).length
    ) {
      throw new Error("Portable usage object has non-JSON properties");
    }
    const entries = Object.keys(value).map((key) => {
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (!descriptor || !("value" in descriptor)) {
        throw new Error("Portable usage object has an accessor");
      }
      return [key, encodeTree(descriptor.value)] as JsonTree;
    });
    return tagValue("object", { entries });
  }
  throw new Error("Unsupported portable usage value");
}

function escapeAsciiJson(value: JsonTree): string {
  const serialized = JSON.stringify(value);
  if (typeof serialized !== "string") {
    throw new Error("Portable usage tree is not serializable");
  }
  return serialized.replace(/[\u007f-\uffff]/g, (character) => {
    return `\\u${character.charCodeAt(0).toString(16).padStart(4, "0")}`;
  });
}

function encodeData(value: unknown): string {
  const asciiJson = escapeAsciiJson(encodeTree(value));
  const bytes = Buffer.from(asciiJson, "ascii");
  return bytes.toString("base64");
}

function hasExactKeys(
  value: Record<string, unknown>,
  keys: readonly string[],
): boolean {
  return isDeepStrictEqual(Object.keys(value).sort(), [...keys].sort());
}

function decodeLegacyJournalEntry(raw: unknown): JournalEntry {
  if (!isRecord(raw)) throw new Error("Invalid usage ledger event envelope");
  const envelope = legacyJournalEntrySchema.parse(raw);
  let command = envelope.command;
  const commandRecord = isRecord(command) ? command : null;
  if (!commandRecord) throw new Error("Invalid usage ledger command");
  if (envelope.explicitUndefinedCorrectionOf) {
    if (
      commandRecord.type !== "observe" ||
      Object.prototype.hasOwnProperty.call(commandRecord, "correctionOf")
    ) {
      throw new Error("Usage ledger correction envelope mismatch");
    }
    command = { ...commandRecord, correctionOf: undefined };
  }
  eventIdentitySchema.parse(command);
  return {
    command: command as Command,
    fingerprint: envelope.fingerprint,
    result: envelope.result,
  };
}

function decodeTree(value: unknown, allowHole = false): unknown {
  if (
    value === null ||
    typeof value === "boolean" ||
    typeof value === "string"
  ) {
    return value;
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value) || Object.is(value, -0)) {
      throw new Error("Invalid untagged portable usage number");
    }
    return value;
  }
  if (
    Array.isArray(value) ||
    !isRecord(value) ||
    typeof value.tag !== "string"
  ) {
    throw new Error("Invalid portable usage tagged value");
  }
  switch (value.tag) {
    case "undefined":
      if (!hasExactKeys(value, ["tag"]))
        throw new Error("Invalid undefined tag");
      return undefined;
    case "negative_zero":
      if (!hasExactKeys(value, ["tag"])) {
        throw new Error("Invalid negative-zero tag");
      }
      return -0;
    case "hole":
      if (!hasExactKeys(value, ["tag"]) || !allowHole) {
        throw new Error("Invalid array-hole tag");
      }
      return hole;
    case "array": {
      if (
        !hasExactKeys(value, ["tag", "items"]) ||
        !Array.isArray(value.items)
      ) {
        throw new Error("Invalid portable array tag");
      }
      const result = new Array(value.items.length) as unknown[];
      value.items.forEach((item, index) => {
        const decoded = decodeTree(item, true);
        if (decoded !== hole) result[index] = decoded;
      });
      return result;
    }
    case "object": {
      if (
        !hasExactKeys(value, ["tag", "entries"]) ||
        !Array.isArray(value.entries)
      ) {
        throw new Error("Invalid portable object tag");
      }
      const keys = new Set<string>();
      const entries = value.entries.map((entry) => {
        if (
          !Array.isArray(entry) ||
          entry.length !== 2 ||
          typeof entry[0] !== "string"
        ) {
          throw new Error("Invalid portable object entry");
        }
        if (keys.has(entry[0]))
          throw new Error("Duplicate portable object key");
        keys.add(entry[0]);
        return [entry[0], decodeTree(entry[1])] as const;
      });
      return Object.fromEntries(entries);
    }
    default:
      throw new Error("Unknown portable usage tag");
  }
}

function decodeData(encoded: string): unknown {
  if (
    encoded.length === 0 ||
    encoded.length % 4 !== 0 ||
    !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(
      encoded,
    )
  ) {
    throw new Error("Invalid portable usage base64");
  }
  const bytes = Buffer.from(encoded, "base64");
  if (
    bytes.toString("base64") !== encoded ||
    bytes.some((byte) => byte > 0x7f)
  ) {
    throw new Error("Noncanonical portable usage base64");
  }
  const asciiJson = bytes.toString("ascii");
  let parsed: unknown;
  try {
    parsed = JSON.parse(asciiJson) as unknown;
  } catch {
    throw new Error("Invalid portable usage JSON");
  }
  const decoded = decodeTree(parsed);
  if (encodeData(decoded) !== encoded) {
    throw new Error("Noncanonical portable usage data");
  }
  return decoded;
}

function decodePortableJournal(raw: unknown): JournalEntry {
  const envelope = journalEnvelopeSchema.parse(raw);
  const decoded = decodeData(envelope.data);
  if (
    !isRecord(decoded) ||
    !hasExactKeys(decoded, ["command", "fingerprint", "result"])
  ) {
    throw new Error("Invalid portable usage journal entry");
  }
  if (typeof decoded.fingerprint !== "string") {
    throw new Error("Invalid portable usage journal fingerprint");
  }
  digestSchema.parse(decoded.fingerprint);
  eventIdentitySchema.parse(decoded.command);
  return {
    command: decoded.command as JournalEntry["command"],
    fingerprint: decoded.fingerprint,
    result: decoded.result,
  };
}

export function encodePortableUsageJournalEntry(
  entry: JournalEntry,
): Readonly<{ serialized: string }> {
  const envelope = {
    schemaVersion: journalVersion,
    data: encodeData(entry),
  };
  const serialized = JSON.stringify(envelope);
  const decoded = decodePortableJournal(JSON.parse(serialized) as unknown);
  if (!isDeepStrictEqual(decoded, entry)) {
    throw new Error("Portable usage journal round-trip mismatch");
  }
  return { serialized };
}

export function decodePortableOrLegacyUsageJournalEntry(
  raw: unknown,
): JournalEntry {
  if (isRecord(raw) && raw.schemaVersion === journalVersion) {
    return decodePortableJournal(raw);
  }
  return decodeLegacyJournalEntry(raw);
}

export function encodePortableUsageFactPayload(
  kind: string,
  payload: unknown,
): Readonly<{ serialized: string }> {
  const envelope: Record<string, unknown> = {
    schemaVersion: factVersion,
    data: encodeData(payload),
  };
  if (kind === "operation") {
    if (
      !isRecord(payload) ||
      !isRecord(payload.record) ||
      typeof payload.record.held !== "boolean"
    ) {
      throw new Error("Portable operation fact lacks held marker");
    }
    envelope.record = { held: payload.record.held };
  }
  const serialized = JSON.stringify(envelope);
  const decoded = decodePortableOrLegacyUsageFactPayload(
    kind,
    JSON.parse(serialized) as unknown,
  );
  if (!isDeepStrictEqual(decoded, payload)) {
    throw new Error("Portable usage fact round-trip mismatch");
  }
  return { serialized };
}

export function decodePortableOrLegacyUsageFactPayload(
  kind: string,
  raw: unknown,
): unknown {
  if (
    !isRecord(raw) ||
    !Object.prototype.hasOwnProperty.call(raw, "schemaVersion")
  ) {
    return structuredClone(raw);
  }
  if (raw.schemaVersion !== factVersion) {
    throw new Error("Unknown usage fact codec");
  }
  const envelope = factEnvelopeSchema.parse(raw);
  const decoded = decodeData(envelope.data);
  if (kind === "operation") {
    if (
      !envelope.record ||
      !isRecord(decoded) ||
      !isRecord(decoded.record) ||
      typeof decoded.record.held !== "boolean" ||
      envelope.record.held !== decoded.record.held
    ) {
      throw new Error("Portable operation held marker mismatch");
    }
  } else if (envelope.record !== undefined) {
    throw new Error("Unexpected portable fact marker");
  }
  return decoded;
}
