import { createHash } from "node:crypto";

import { z } from "zod";

export const sourceIdSchema = z
  .string()
  .min(1)
  .max(96)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/);

export const versionIdSchema = z
  .string()
  .min(1)
  .max(96)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/);

export const sha256Schema = z.string().regex(/^[a-f0-9]{64}$/);

export const causalCutoffKinds = [
  "private_trigger_ordinal",
  "shared_content_sequence",
] as const;

export const causalCutoffSchema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("private_trigger_ordinal"),
      value: z.number().int().nonnegative(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("shared_content_sequence"),
      value: z.number().int().nonnegative(),
    })
    .strict(),
]);

export type CausalCutoff = z.infer<typeof causalCutoffSchema>;

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value)
        .sort(([left], [right]) => (left === right ? 0 : left < right ? -1 : 1))
        .map(([key, child]) => [key, canonicalize(child)]),
    );
  }
  return value;
}

export function canonicalJson(value: unknown): string {
  return JSON.stringify(canonicalize(value));
}

export function sha256Utf8(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

export function isWellFormedUnicode(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const codeUnit = value.charCodeAt(index);
    if (codeUnit >= 0xd800 && codeUnit <= 0xdbff) {
      const next = value.charCodeAt(index + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return false;
      index += 1;
    } else if (codeUnit >= 0xdc00 && codeUnit <= 0xdfff) {
      return false;
    }
  }
  return true;
}

export function canonicalDigest(value: unknown): string {
  return sha256Utf8(canonicalJson(value));
}
