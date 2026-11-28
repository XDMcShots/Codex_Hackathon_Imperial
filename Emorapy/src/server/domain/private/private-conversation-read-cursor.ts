import { createHmac, timingSafeEqual } from "node:crypto";

import { z } from "zod";

import { ApplicationError } from "@/shared/contracts/application-error";

const ownerScopeSchema = z.object({
  ownerUserId: z.string().uuid(),
  direction: z.literal("older"),
});

const threadListCursorSchema = ownerScopeSchema
  .extend({
    kind: z.literal("private_thread_list.v1"),
    status: z.enum(["active", "archived", "all"]),
    asOf: z.string().datetime({ offset: true }),
    boundaryUpdatedAt: z.string().datetime({ offset: true }),
    boundaryThreadId: z.string().uuid(),
  })
  .strict();

const transcriptCursorSchema = ownerScopeSchema
  .extend({
    kind: z.literal("private_transcript.v2"),
    threadId: z.string().uuid(),
    threadStatus: z.enum(["active", "archived"]),
    lifecycleVersion: z.number().int().positive(),
    eligibilityEpoch: z.number().int().positive(),
    asOfMessageSequence: z.number().int().positive(),
    boundaryMessageSequence: z.number().int().positive(),
    boundaryMessageId: z.string().uuid(),
  })
  .strict();

const runHistoryCursorSchema = ownerScopeSchema
  .extend({
    kind: z.literal("private_run_history.v2"),
    threadId: z.string().uuid(),
    threadStatus: z.enum(["active", "archived"]),
    lifecycleVersion: z.number().int().positive(),
    eligibilityEpoch: z.number().int().positive(),
    asOf: z.string().datetime({ offset: true }),
    boundarySourceSequence: z.number().int().positive(),
    boundaryCreatedAt: z.string().datetime({ offset: true }),
    boundaryRunId: z.string().uuid(),
  })
  .strict();

export type PrivateThreadListCursorPosition = Readonly<
  Omit<z.infer<typeof threadListCursorSchema>, "kind" | "direction">
>;
export type PrivateTranscriptCursorPosition = Readonly<
  Omit<z.infer<typeof transcriptCursorSchema>, "kind" | "direction">
>;
export type PrivateRunHistoryCursorPosition = Readonly<
  Omit<z.infer<typeof runHistoryCursorSchema>, "kind" | "direction">
>;

function signature(secret: string, body: string) {
  return createHmac("sha256", secret).update(body).digest("base64url");
}

function encode<T>(secret: string, schema: z.ZodType<T>, payload: T) {
  const parsed = schema.parse(payload);
  const body = Buffer.from(JSON.stringify(parsed)).toString("base64url");
  return `${body}.${signature(secret, body)}`;
}

function decode<T>(secret: string, schema: z.ZodType<T>, cursor: string): T {
  const [body, providedSignature, extra] = cursor.split(".");
  if (!body || !providedSignature || extra) {
    throw new ApplicationError("invalid_request");
  }

  const expected = Buffer.from(signature(secret, body));
  const provided = Buffer.from(providedSignature);
  if (
    expected.length !== provided.length ||
    !timingSafeEqual(expected, provided)
  ) {
    throw new ApplicationError("forbidden");
  }

  try {
    return schema.parse(
      JSON.parse(Buffer.from(body, "base64url").toString("utf8")),
    );
  } catch (error) {
    if (error instanceof ApplicationError) throw error;
    throw new ApplicationError("invalid_request", { cause: error });
  }
}

function requireOwner(expectedOwnerUserId: string, ownerUserId: string) {
  if (ownerUserId !== expectedOwnerUserId) {
    throw new ApplicationError("forbidden");
  }
}

export function encodePrivateThreadListCursor(
  secret: string,
  position: PrivateThreadListCursorPosition,
) {
  return encode(secret, threadListCursorSchema, {
    kind: "private_thread_list.v1" as const,
    direction: "older" as const,
    ...position,
  });
}

export function decodePrivateThreadListCursor(
  secret: string,
  ownerUserId: string,
  cursor: string,
): PrivateThreadListCursorPosition {
  const parsed = decode(secret, threadListCursorSchema, cursor);
  requireOwner(ownerUserId, parsed.ownerUserId);
  return {
    ownerUserId: parsed.ownerUserId,
    status: parsed.status,
    asOf: parsed.asOf,
    boundaryUpdatedAt: parsed.boundaryUpdatedAt,
    boundaryThreadId: parsed.boundaryThreadId,
  };
}

export function encodePrivateTranscriptCursor(
  secret: string,
  position: PrivateTranscriptCursorPosition,
) {
  return encode(secret, transcriptCursorSchema, {
    kind: "private_transcript.v2" as const,
    direction: "older" as const,
    ...position,
  });
}

export function decodePrivateTranscriptCursor(
  secret: string,
  ownerUserId: string,
  threadId: string,
  cursor: string,
): PrivateTranscriptCursorPosition {
  const parsed = decode(secret, transcriptCursorSchema, cursor);
  requireOwner(ownerUserId, parsed.ownerUserId);
  if (parsed.threadId !== threadId) throw new ApplicationError("forbidden");
  return {
    ownerUserId: parsed.ownerUserId,
    threadId: parsed.threadId,
    threadStatus: parsed.threadStatus,
    lifecycleVersion: parsed.lifecycleVersion,
    eligibilityEpoch: parsed.eligibilityEpoch,
    asOfMessageSequence: parsed.asOfMessageSequence,
    boundaryMessageSequence: parsed.boundaryMessageSequence,
    boundaryMessageId: parsed.boundaryMessageId,
  };
}

export function encodePrivateRunHistoryCursor(
  secret: string,
  position: PrivateRunHistoryCursorPosition,
) {
  return encode(secret, runHistoryCursorSchema, {
    kind: "private_run_history.v2" as const,
    direction: "older" as const,
    ...position,
  });
}

export function decodePrivateRunHistoryCursor(
  secret: string,
  ownerUserId: string,
  threadId: string,
  cursor: string,
): PrivateRunHistoryCursorPosition {
  const parsed = decode(secret, runHistoryCursorSchema, cursor);
  requireOwner(ownerUserId, parsed.ownerUserId);
  if (parsed.threadId !== threadId) throw new ApplicationError("forbidden");
  return {
    ownerUserId: parsed.ownerUserId,
    threadId: parsed.threadId,
    threadStatus: parsed.threadStatus,
    lifecycleVersion: parsed.lifecycleVersion,
    eligibilityEpoch: parsed.eligibilityEpoch,
    asOf: parsed.asOf,
    boundarySourceSequence: parsed.boundarySourceSequence,
    boundaryCreatedAt: parsed.boundaryCreatedAt,
    boundaryRunId: parsed.boundaryRunId,
  };
}
