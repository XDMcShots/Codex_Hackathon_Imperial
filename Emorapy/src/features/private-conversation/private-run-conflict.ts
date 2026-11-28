import type {
  PrivateModelRunReadModel,
  PrivateMessageReadModel,
  PrivateThreadReadModel,
} from "@/shared/contracts/private-conversation";

type PrivateRunConflict = Readonly<{
  threadId: string;
  sourceMessageId: string;
  kind?: "stale" | "uncertain";
  runAtRequest: PrivateModelRunReadModel | null;
  sourceAtRequest?: PrivateMessageReadModel | undefined;
}>;

export type PrivateRunKeyBinding = Readonly<{
  threadId: string;
  sourceMessageId: string;
  key: string;
}>;

export function selectPrivateRunKey(
  current: PrivateRunKeyBinding | null,
  threadId: string,
  sourceMessageId: string,
  newOperation: boolean,
  createKey: () => string,
): PrivateRunKeyBinding {
  if (
    !newOperation &&
    current?.threadId === threadId &&
    current.sourceMessageId === sourceMessageId
  )
    return current;
  return { threadId, sourceMessageId, key: createKey() };
}

export function currentPrivateConversationRun(thread: PrivateThreadReadModel) {
  return thread.conversationStatusRun === undefined
    ? thread.latestRun
    : thread.conversationStatusRun;
}

export async function readPrivateRunFailure(response: Response) {
  const payload = (await response.json().catch(() => null)) as {
    error?: { code?: unknown; message?: unknown };
  } | null;
  return {
    code:
      typeof payload?.error?.code === "string" ? payload.error.code : undefined,
    message:
      typeof payload?.error?.message === "string" && payload.error.message
        ? payload.error.message
        : "The private action could not be completed.",
  };
}

export function privateRunHoldReason(status: number, code?: string) {
  if (
    status === 409 &&
    (code === "stale_version" || code === "invalid_transition")
  )
    return "stale" as const;
  if (
    status === 429 &&
    (code === "rate_limited" || code === "model_budget_exhausted")
  )
    return null;
  return "uncertain" as const;
}

export function privateRunReceiptId(
  envelope: unknown,
  commandType: "private_conversation.run" | "private_reflection.run",
  threadId: string,
) {
  if (!envelope || typeof envelope !== "object" || !("receipt" in envelope))
    return null;
  const receipt = envelope.receipt;
  if (!receipt || typeof receipt !== "object") return null;
  const value = receipt as Record<string, unknown>;
  if (
    value.commandType !== commandType ||
    value.targetId !== threadId ||
    (value.idempotencyStatus !== "created" &&
      value.idempotencyStatus !== "replayed") ||
    typeof value.operationId !== "string" ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      value.operationId,
    )
  )
    return null;
  return value.operationId;
}

export function reflectionHttpFailureIsUnconfirmed(
  status: number,
  code?: string,
) {
  return !(
    status === 429 &&
    (code === "rate_limited" || code === "model_budget_exhausted")
  );
}

const knownReflectionRetryableFailures = new Set([
  "provider_setup_unavailable",
  "provider_refusal",
  "max_output_tokens",
  "rate_limited",
  "model_budget_exhausted",
  "invalid_output_schema",
  "wrong_provenance",
  "unauthorized_action",
  "claim_authority_violation",
  "effect_authority_violation",
  "intervention_authority_violation",
  "learning_effect_authority_violation",
]);
const knownReflectionUnavailableFailures = new Set([
  "model_input_vnext_enforced_unsupported",
  "invalid_request",
  "provider_attempt_terminal",
  "provider_incomplete",
  "hidden_content_canary",
  "authority_changed",
  "context_revoked",
  "relationship_context_unavailable",
  "safety_signal",
]);

export function classifyReflectionOutcome(
  outcome: unknown,
  sourceMessageId: string,
  operationId: string,
): "validated" | "retryable" | "unavailable" | "unconfirmed" {
  if (!outcome || typeof outcome !== "object") return "unconfirmed";
  const value = outcome as Record<string, unknown>;
  if (
    value.id !== operationId ||
    value.sourceMessageId !== sourceMessageId ||
    value.taskId !== "AI-PRI-REFLECT-001" ||
    typeof value.retryable !== "boolean"
  )
    return "unconfirmed";
  if (value.status === "validated") {
    return value.failureKind === null && !value.retryable
      ? "validated"
      : "unconfirmed";
  }
  if (value.status !== "withheld" || typeof value.failureKind !== "string")
    return "unconfirmed";
  const failure = value.failureKind;
  if (
    [
      "pending_execution",
      "timeout",
      "provider_error",
      "model_invocation_already_reserved",
      "delivery_unknown",
    ].includes(failure)
  )
    return "unconfirmed";
  if (knownReflectionUnavailableFailures.has(failure)) return "unavailable";
  if (knownReflectionRetryableFailures.has(failure))
    return value.retryable ? "retryable" : "unavailable";
  return "unconfirmed";
}

export function matchesPrivateRunConflict(
  thread: PrivateThreadReadModel | null,
  conflict: PrivateRunConflict | null,
) {
  if (!thread || !conflict || thread.id !== conflict.threadId) return false;
  const run = currentPrivateConversationRun(thread);
  if (run !== conflict.runAtRequest) return false;
  if (run) {
    return (
      run.taskId === "AI-PRI-CONVERSE-001" &&
      run.status === "withheld" &&
      run.sourceMessageId === conflict.sourceMessageId
    );
  }
  const latestHuman = thread.messages.findLast(
    (message) => message.authorType === "human" && message.canStructure,
  );
  return (
    latestHuman !== undefined &&
    latestHuman === conflict.sourceAtRequest &&
    latestHuman.id === conflict.sourceMessageId
  );
}

export type { PrivateRunConflict };
