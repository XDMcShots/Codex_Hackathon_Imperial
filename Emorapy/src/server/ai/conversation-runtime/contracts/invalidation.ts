import { z } from "zod";

import type {
  ContextSnapshot,
  ScopeProjection,
} from "@/server/ai/conversation-runtime/contracts/context";
import {
  sourceRefSchema,
  type SourceRef,
  type TurnIdentity,
} from "@/server/ai/conversation-runtime/contracts/turn";

const idSchema = z.string().min(1);
const decimalStringSchema = z.string().regex(/^(0|[1-9][0-9]*)$/);
const digestSchema = z.string().regex(/^[a-f0-9]{64}$/);

function isUtcRfc3339Timestamp(value: string): boolean {
  const match =
    /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?Z$/.exec(
      value,
    );
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  if (
    year < 1 ||
    month < 1 ||
    month > 12 ||
    hour > 23 ||
    minute > 59 ||
    second > 59
  ) {
    return false;
  }
  const leapYear = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const daysInMonth = [
    31,
    leapYear ? 29 : 28,
    31,
    30,
    31,
    30,
    31,
    31,
    30,
    31,
    30,
    31,
  ][month - 1];
  return daysInMonth !== undefined && day >= 1 && day <= daysInMonth;
}

const utcRfc3339Schema = z.string().refine(isUtcRfc3339Timestamp, {
  message: "Expected a valid UTC RFC3339 timestamp ending in Z.",
});

export const invalidationSchema = z
  .object({
    schemaVersion: z.literal("invalidate/1"),
    id: idSchema,
    threadId: idSchema,
    reason: z.enum([
      "source_withdrawn",
      "source_corrected",
      "profile_changed",
      "membership_changed",
      "epoch_reset",
      "archived",
      "policy_changed",
    ]),
    changedRefs: z.array(sourceRefSchema),
    oldRevision: decimalStringSchema,
    newRevision: decimalStringSchema,
    occurredAt: utcRfc3339Schema,
  })
  .strict();

const machineReasonSchema = z.string().regex(/^[a-z][a-z0-9_]*$/);

export const scopeRevalidationResultSchema = z.discriminatedUnion("status", [
  z
    .object({ status: z.literal("unchanged"), scopeDigest: digestSchema })
    .strict(),
  z
    .object({ status: z.literal("changed"), invalidation: invalidationSchema })
    .strict(),
  z
    .object({ status: z.literal("unavailable"), reason: machineReasonSchema })
    .strict(),
]);

export type Invalidation = z.infer<typeof invalidationSchema>;
export type ScopeRevalidationResult = z.infer<
  typeof scopeRevalidationResultSchema
>;
export type ScopeRevalidationInput = Readonly<{
  turn: TurnIdentity;
  scope: ScopeProjection;
  snapshot: ContextSnapshot;
}>;

/** A revalidation observation is not a publication fence or commit ticket. */
export interface ScopeRevalidationPort {
  revalidate(input: ScopeRevalidationInput): Promise<ScopeRevalidationResult>;
}

export type { SourceRef };
