import type { ApplicationErrorCode } from "@/shared/contracts/application-error";
import type {
  ModelAdapter,
  ModelTokenUsage,
} from "@/server/ai/adapter/model-adapter";
import {
  type AuthoritySnapshot,
  modelTaskRequestSchema,
} from "@/server/ai/contracts/model-task-request";
import type { ModelTaskFailureKind } from "@/server/ai/contracts/model-task-failure";
import {
  type ModelInvocationOptions,
  resolveModelInvocationOptions,
} from "@/server/ai/contracts/model-invocation";
import { parseModelTaskOutput } from "@/server/ai/contracts/output";
import { resolveModelTaskConfiguration } from "@/server/ai/contracts/task-registry";
import { invokeWithDeadline } from "@/server/ai/pipeline/invoke-with-deadline";
import {
  decideModelInputVNextExecutionAdmission,
  type ModelInputVNextExecutionAdmission,
} from "@/server/ai/pipeline/model-input-vnext-execution-admission";
import {
  containsForbiddenCanary,
  privateConversationHasTrustedCurrentSource,
  privateConversationIncludesCurrentSource,
  validateOutputAuthorityPolicy,
  type OutputPolicyFailure,
  type PrivateConversationCurrentSource,
} from "@/server/ai/pipeline/output-policy";
import {
  ModelBudgetExhaustedError,
  ModelInvocationAlreadyReservedError,
} from "@/server/runtime-budget/budgeted-model-adapter";
import { createContentSafeLogger } from "@/server/observability/content-safe-logger";

export type { ModelTaskFailureKind } from "@/server/ai/contracts/model-task-failure";

export type ModelTaskExecutionResult =
  | Readonly<{
      status: "validated";
      output: unknown;
      returnedModel: string;
      latencyMs: number;
      usage: ModelTokenUsage | null;
      routingSignal: "private_safety_check_requested" | null;
    }>
  | Readonly<{
      status: "withheld";
      failureKind: ModelTaskFailureKind;
      applicationErrorCode: ApplicationErrorCode;
      retryable: boolean;
    }>;

type CommonExecutionOptions = Readonly<{
  admission: ModelInputVNextExecutionAdmission;
  request: unknown;
  forbiddenOutputCanaries: readonly string[];
  readCurrentAuthority: () => AuthoritySnapshot | Promise<AuthoritySnapshot>;
  operationalLogger?: Pick<ReturnType<typeof createContentSafeLogger>, "warn">;
  invocationOptions?: ModelInvocationOptions;
  timeoutMs?: number;
  privateConversationCurrentSource?: PrivateConversationCurrentSource;
  onValidatedPrivateLearningSafetySignal?: () => void;
}>;

export type ModelTaskExecutionOptions = CommonExecutionOptions &
  (
    | Readonly<{ createAdapter: () => ModelAdapter; adapter?: never }>
    | Readonly<{ adapter: ModelAdapter; createAdapter?: never }>
  );

const operationalLogger = createContentSafeLogger();

function withheld(
  failureKind: ModelTaskFailureKind,
  applicationErrorCode: ApplicationErrorCode,
  retryable: boolean,
): ModelTaskExecutionResult {
  return {
    status: "withheld",
    failureKind,
    applicationErrorCode,
    retryable,
  };
}

export async function executeModelTask(
  options: ModelTaskExecutionOptions,
): Promise<ModelTaskExecutionResult> {
  if (
    decideModelInputVNextExecutionAdmission(options.admission) ===
    "unsupported_enforced"
  ) {
    return withheld(
      "model_input_vnext_enforced_unsupported",
      "model_unavailable",
      false,
    );
  }

  const parsedRequest = modelTaskRequestSchema.safeParse(options.request);

  if (!parsedRequest.success) {
    return withheld("invalid_request", "invalid_request", false);
  }

  let request = parsedRequest.data;
  if (request.taskId === "AI-PRI-CONVERSE-001") {
    const source = options.privateConversationCurrentSource;
    const trusted = privateConversationHasTrustedCurrentSource(request, source);
    const currentSourceId = source
      ? `private_message:${source.messageId}:v${source.messageVersion}`
      : undefined;
    if (
      request.privateTurnContext &&
      (!trusted ||
        request.privateTurnContext.currentSourceId !== currentSourceId ||
        request.privateTurnContext.sourceVersion !== source?.messageVersion)
    )
      return withheld(
        "private_source_anchor_invalid",
        "invalid_model_output",
        false,
      );
    // Bind only the server-selected anchor. Preserve the existing post-provider
    // invalid-anchor and safety classifications when no valid anchor exists.
    if (trusted && source && currentSourceId)
      request = {
        ...request,
        privateTurnContext: {
          version: "private_current_turn_v1",
          currentSourceId,
          sourceVersion: source.messageVersion,
        },
      };
  }
  const configuration = resolveModelTaskConfiguration(
    request.taskId,
    request.promptVersion,
  );

  if (
    !configuration ||
    request.taskVersion !== configuration.taskVersion ||
    request.schemaVersion !== configuration.schemaVersion ||
    request.purpose !== configuration.purpose
  ) {
    return withheld("invalid_request", "invalid_request", false);
  }

  let invocationOptions: ModelInvocationOptions;
  try {
    invocationOptions = resolveModelInvocationOptions(
      request,
      options.invocationOptions,
    );
  } catch {
    return withheld("invalid_request", "invalid_request", false);
  }
  const timeoutMs = options.timeoutMs ?? configuration.timeoutMs;
  if (timeoutMs < 5_000 || timeoutMs > configuration.timeoutMs) {
    return withheld("invalid_request", "invalid_request", false);
  }

  const initialAuthority = await options.readCurrentAuthority();

  if (initialAuthority.contextStatus === "revoked") {
    return withheld("context_revoked", "forbidden", false);
  }

  if (
    initialAuthority.authorityVersion !== request.currentState.authorityVersion
  ) {
    return withheld("authority_changed", "stale_version", false);
  }

  let providerResult: Awaited<ReturnType<ModelAdapter["invoke"]>>;
  let invocationStarted = false;

  try {
    const adapter =
      "createAdapter" in options ? options.createAdapter() : options.adapter;
    invocationStarted = true;
    providerResult = await invokeWithDeadline(
      adapter,
      request,
      timeoutMs,
      invocationOptions,
    );
  } catch (error) {
    if (error instanceof ModelBudgetExhaustedError) {
      (options.operationalLogger ?? operationalLogger).warn(
        "model_budget_denied",
        {
          operation: "model.invoke",
          status: "rejected",
          errorCode: "model_budget_exhausted",
        },
      );
      return withheld("model_budget_exhausted", "model_budget_exhausted", true);
    }
    if (error instanceof ModelInvocationAlreadyReservedError) {
      if (request.taskId === "AI-PRI-CONVERSE-001") {
        return withheld("delivery_unknown", "delivery_unknown", false);
      }
      return withheld(
        "model_invocation_already_reserved",
        "retryable_failure",
        true,
      );
    }
    if (invocationStarted && request.taskId === "AI-PRI-CONVERSE-001") {
      return withheld("delivery_unknown", "delivery_unknown", false);
    }
    if (!invocationStarted && request.taskId === "AI-PRI-CONVERSE-001") {
      return withheld("provider_setup_unavailable", "model_unavailable", true);
    }
    return withheld("provider_error", "model_unavailable", true);
  }

  if (providerResult.kind === "refusal") {
    return withheld("provider_refusal", "model_unavailable", true);
  }

  if (providerResult.kind === "incomplete") {
    const outputLimitReached =
      providerResult.reasonCode === "max_output_tokens";
    return withheld(
      outputLimitReached ? "max_output_tokens" : "provider_incomplete",
      providerResult.reasonCode === "content_filter"
        ? "invalid_model_output"
        : "model_unavailable",
      outputLimitReached,
    );
  }

  if (providerResult.kind === "timeout") {
    if (request.taskId === "AI-PRI-CONVERSE-001") {
      return withheld("delivery_unknown", "delivery_unknown", false);
    }
    return withheld("timeout", "retryable_failure", true);
  }

  if (providerResult.kind === "rate_limited") {
    return withheld("rate_limited", "rate_limited", true);
  }

  if (providerResult.kind === "provider_error") {
    if (request.taskId === "AI-PRI-CONVERSE-001") {
      const knownTerminal = [
        "provider_configuration",
        "provider_authentication",
        "provider_permission",
        "provider_credit_or_spend",
        "provider_overload",
        "provider_invalid_response",
      ].includes(providerResult.reasonCode);
      return knownTerminal
        ? withheld("provider_attempt_terminal", "model_unavailable", false)
        : withheld("delivery_unknown", "delivery_unknown", false);
    }
    return withheld(
      "provider_error",
      "model_unavailable",
      providerResult.retryable,
    );
  }

  if (
    containsForbiddenCanary(
      providerResult.output,
      options.forbiddenOutputCanaries,
    )
  ) {
    return withheld("hidden_content_canary", "invalid_model_output", false);
  }

  const parsedOutput = parseModelTaskOutput(
    request.taskId,
    providerResult.output,
  );

  if (!parsedOutput.success) {
    return withheld("invalid_output_schema", "invalid_model_output", true);
  }

  const output = parsedOutput.data;
  if (output.schemaVersion !== request.schemaVersion) {
    return withheld("invalid_output_schema", "invalid_model_output", true);
  }
  if (
    request.taskId === "AI-PRI-CONVERSE-001" &&
    !output.safetyCheckRequested &&
    !privateConversationHasTrustedCurrentSource(
      request,
      options.privateConversationCurrentSource,
    )
  ) {
    return withheld(
      "private_source_anchor_invalid",
      "invalid_model_output",
      false,
    );
  }
  const outputPolicyFailure: OutputPolicyFailure | null =
    validateOutputAuthorityPolicy(request, output);

  if (outputPolicyFailure) {
    return withheld(outputPolicyFailure, "invalid_model_output", true);
  }

  if (
    request.taskId === "AI-PRI-LEARNING-001" &&
    output.safetyCheckRequested === true
  ) {
    options.onValidatedPrivateLearningSafetySignal?.();
  }

  if (
    request.taskId === "AI-PRI-CONVERSE-001" &&
    !output.safetyCheckRequested &&
    !privateConversationIncludesCurrentSource(
      request,
      output,
      options.privateConversationCurrentSource,
    )
  ) {
    return withheld("claim_authority_violation", "invalid_model_output", true);
  }

  const currentAuthority = await options.readCurrentAuthority();

  if (currentAuthority.contextStatus === "revoked") {
    return withheld("context_revoked", "forbidden", false);
  }

  if (
    currentAuthority.authorityVersion !== request.currentState.authorityVersion
  ) {
    return withheld("authority_changed", "stale_version", false);
  }

  const safetyCheckRequested =
    output &&
    typeof output === "object" &&
    "safetyCheckRequested" in output &&
    output.safetyCheckRequested === true;

  if (
    !safetyCheckRequested &&
    (request.taskId === "AI-PRI-CONVERSE-001" ||
      request.taskId === "AI-SHR-CONVERSE-001") &&
    /^[\s\p{White_Space}]*$/u.test(output.userVisibleText)
  ) {
    return withheld("invalid_output_schema", "invalid_model_output", true);
  }

  return {
    status: "validated",
    output,
    returnedModel: providerResult.returnedModel,
    latencyMs: providerResult.latencyMs,
    usage: providerResult.usage ?? null,
    routingSignal: safetyCheckRequested
      ? "private_safety_check_requested"
      : null,
  };
}
