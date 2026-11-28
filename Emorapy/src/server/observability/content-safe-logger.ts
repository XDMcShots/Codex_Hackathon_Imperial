import { z } from "zod";

import { applicationErrorCodes } from "@/shared/contracts/application-error";

const logLevelSchema = z.enum(["debug", "info", "warn", "error"]);
const logEventSchema = z.enum([
  "health_check_succeeded",
  "health_check_failed",
  "readiness_check_succeeded",
  "readiness_check_failed",
  "session_created",
  "session_resolved",
  "session_revoked",
  "session_rejected",
  "relationship_query_succeeded",
  "relationship_command_succeeded",
  "relationship_request_rejected",
  "model_budget_denied",
  "database_connection_lost",
]);
const operationSchema = z.enum([
  "health.check",
  "readiness.check",
  "session.create",
  "session.resolve",
  "session.revoke",
  "relationship.overview",
  "relationship.candidate.resolve",
  "relationship.proposal.read",
  "relationship.proposal.create",
  "relationship.proposal.edit",
  "relationship.proposal.decide",
  "relationship.lifecycle",
  "relationship.pause",
  "relationship.resume_proposal.create",
  "relationship.resume_proposal.decide",
  "relationship.resume_proposal.withdraw",
  "relationship.unlink",
  "model.invoke",
]);
const statusSchema = z.enum([
  "ok",
  "ready",
  "unavailable",
  "failed",
  "created",
  "resolved",
  "revoked",
  "rejected",
  "succeeded",
]);
const safeIdentifierSchema = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z0-9_-]+$/);

const logContextSchema = z
  .object({
    requestId: safeIdentifierSchema.optional(),
    operation: operationSchema.optional(),
    environment: z
      .enum(["local", "test", "preview", "hosted_demo", "production"])
      .optional(),
    status: statusSchema.optional(),
    errorCode: z.enum(applicationErrorCodes).optional(),
    durationMs: z.number().nonnegative().finite().optional(),
    principalId: safeIdentifierSchema.optional(),
    relationshipId: safeIdentifierSchema.optional(),
    caseId: safeIdentifierSchema.optional(),
    operationId: safeIdentifierSchema.optional(),
    targetId: safeIdentifierSchema.optional(),
  })
  .strict();

export type SafeLogContext = z.input<typeof logContextSchema>;
export type SafeLogEvent = z.infer<typeof logEventSchema>;
export type SafeLogLevel = z.infer<typeof logLevelSchema>;

export type LogSink = (serializedRecord: string) => void;

type LoggerOptions = Readonly<{
  sink?: LogSink;
  now?: () => Date;
}>;

export function createContentSafeLogger(options: LoggerOptions = {}) {
  const sink = options.sink ?? console.log;
  const now = options.now ?? (() => new Date());

  function write(
    level: SafeLogLevel,
    event: SafeLogEvent,
    context: SafeLogContext = {},
  ) {
    const safeEvent = logEventSchema.parse(event);
    const safeContext = logContextSchema.parse(context);
    const safeLevel = logLevelSchema.parse(level);

    sink(
      JSON.stringify({
        timestamp: now().toISOString(),
        level: safeLevel,
        event: safeEvent,
        ...safeContext,
      }),
    );
  }

  return {
    debug: (event: SafeLogEvent, context?: SafeLogContext) =>
      write("debug", event, context),
    info: (event: SafeLogEvent, context?: SafeLogContext) =>
      write("info", event, context),
    warn: (event: SafeLogEvent, context?: SafeLogContext) =>
      write("warn", event, context),
    error: (event: SafeLogEvent, context?: SafeLogContext) =>
      write("error", event, context),
  };
}
