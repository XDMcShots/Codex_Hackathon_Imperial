import { z } from "zod";

const idSchema = z.string().min(1);
const decimalStringSchema = z.string().regex(/^(0|[1-9][0-9]*)$/);
const digestSchema = z.string().regex(/^[a-f0-9]{64}$/);

const sourceAuthorSchema = z
  .object({
    kind: z.enum(["human", "assistant", "tool"]),
    actorId: idSchema.nullable(),
  })
  .strict()
  .superRefine((author, context) => {
    if (author.kind === "human" && author.actorId === null) {
      context.addIssue({
        code: "custom",
        path: ["actorId"],
        message: "Human sources require an actor id.",
      });
    }
    if (author.kind !== "human" && author.actorId !== null) {
      context.addIssue({
        code: "custom",
        path: ["actorId"],
        message: "Non-human sources cannot have an actor id.",
      });
    }
  });

export const sourceRefSchema = z
  .object({
    threadId: idSchema,
    sourceId: idSchema,
    revision: decimalStringSchema,
    seq: decimalStringSchema,
    author: sourceAuthorSchema,
    eligibilityRevision: decimalStringSchema,
  })
  .strict();

export type SourceRef = z.infer<typeof sourceRefSchema>;

const triggerSchema = z
  .object({
    source: sourceRefSchema,
    kind: z.enum(["personal_send", "shared_direct_mention"]),
  })
  .strict();

const authoritySchema = z
  .object({
    membershipRevision: decimalStringSchema,
    eligibilityRevision: decimalStringSchema,
    continuityEpoch: decimalStringSchema,
    fence: decimalStringSchema,
  })
  .strict();

export const turnIdentitySchema = z
  .object({
    schemaVersion: z.literal("turn/1"),
    operationId: idSchema,
    operationKey: idSchema,
    requestDigest: digestSchema,
    threadId: idSchema,
    mode: z.enum(["personal", "shared"]),
    epoch: decimalStringSchema,
    trigger: triggerSchema,
    actorId: idSchema,
    participants: z.array(idSchema),
    readThroughSeq: decimalStringSchema,
    runtimeRevision: idSchema,
    policyRevision: idSchema,
    authority: authoritySchema,
  })
  .strict()
  .superRefine((turn, context) => {
    const requiredParticipantCount = turn.mode === "personal" ? 1 : 2;
    if (turn.participants.length !== requiredParticipantCount) {
      context.addIssue({
        code: "custom",
        path: ["participants"],
        message: "Participant count does not match turn mode.",
      });
    }
    if (new Set(turn.participants).size !== turn.participants.length) {
      context.addIssue({
        code: "custom",
        path: ["participants"],
        message: "Participants must be unique.",
      });
    }
    if (!turn.participants.includes(turn.actorId)) {
      context.addIssue({
        code: "custom",
        path: ["actorId"],
        message: "Actor must be one of the participants.",
      });
    }
    if (turn.trigger.source.threadId !== turn.threadId) {
      context.addIssue({
        code: "custom",
        path: ["trigger", "source", "threadId"],
        message: "Trigger source must belong to the turn thread.",
      });
    }
    if (
      turn.trigger.source.author.kind !== "human" ||
      turn.trigger.source.author.actorId !== turn.actorId
    ) {
      context.addIssue({
        code: "custom",
        path: ["trigger", "source", "author"],
        message: "Trigger source must be authored by the turn actor.",
      });
    }
    const requiredTriggerKind =
      turn.mode === "personal" ? "personal_send" : "shared_direct_mention";
    if (turn.trigger.kind !== requiredTriggerKind) {
      context.addIssue({
        code: "custom",
        path: ["trigger", "kind"],
        message: "Trigger kind does not match turn mode.",
      });
    }
    if (
      decimalStringSchema.safeParse(turn.trigger.source.seq).success &&
      decimalStringSchema.safeParse(turn.readThroughSeq).success &&
      BigInt(turn.trigger.source.seq) > BigInt(turn.readThroughSeq)
    ) {
      context.addIssue({
        code: "custom",
        path: ["readThroughSeq"],
        message: "Read watermark must include the trigger sequence.",
      });
    }
  });

export type TurnIdentity = z.infer<typeof turnIdentitySchema>;

export type TurnIdentityParseResult =
  | { ok: true; value: TurnIdentity }
  | {
      ok: false;
      error: {
        code: "unsupported_version" | "invalid_contract";
        paths: Array<Array<string | number>>;
      };
    };

export function parseTurnIdentity(input: unknown): TurnIdentityParseResult {
  if (
    typeof input === "object" &&
    input !== null &&
    !Array.isArray(input) &&
    "schemaVersion" in input &&
    typeof input.schemaVersion === "string" &&
    input.schemaVersion !== "turn/1"
  ) {
    return {
      ok: false,
      error: { code: "unsupported_version", paths: [["schemaVersion"]] },
    };
  }

  const parsed = turnIdentitySchema.safeParse(input);
  if (parsed.success) return { ok: true, value: parsed.data };

  return {
    ok: false,
    error: {
      code: "invalid_contract",
      paths: parsed.error.issues.map(({ path }) =>
        path.map((segment) =>
          typeof segment === "number" ? segment : String(segment),
        ),
      ),
    },
  };
}
