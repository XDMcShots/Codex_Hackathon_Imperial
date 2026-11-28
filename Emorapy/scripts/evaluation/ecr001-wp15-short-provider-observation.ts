import { createHash } from "node:crypto";

const responsesUrl = "https://api.openai.com/v1/responses";
const requestIdPattern = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/;
const safeValuePattern = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const serviceTiers = new Set(["auto", "default", "flex", "scale", "priority"]);
const responseStatuses = new Set([
  "completed",
  "failed",
  "in_progress",
  "cancelled",
  "queued",
  "incomplete",
]);
const defaultObservationDrainTimeoutMs = 5_000;
const maxObservedResponseBytes = 1_000_000;

export type Ecr001Wp15ShortProviderObservationRecord = Readonly<{
  sequence: number;
  clientRequestId: string | null;
  requestDigest: string | null;
  requestedModel: string | null;
  providerRequestId: string | null;
  httpStatus: number | null;
  elapsedMs: number;
  responseKind: "http_response" | "transport_throw" | "unparseable_response";
  providerStatus: string | null;
  returnedModel: string | null;
  serviceTier: string | null;
  usage: Readonly<{
    inputTokens: number | null;
    cachedInputTokens: number | null;
    cacheWriteTokens: number | null;
    cacheWrite30mTokens: number | null;
    cacheWrite12hTokens: number | null;
    outputTokens: number | null;
    reasoningTokens: number | null;
    totalTokens: number | null;
  }> | null;
}>;

export type Ecr001Wp15ShortProviderObservation = Readonly<{
  fetch: typeof globalThis.fetch;
  waitForObservations: () => Promise<
    readonly Ecr001Wp15ShortProviderObservationRecord[]
  >;
}>;

type RequestMetadata = Readonly<{
  requestDigest: string | null;
  requestedModel: string | null;
}>;

type ResponseMetadata = Readonly<{
  responseKind: "http_response" | "unparseable_response";
  providerStatus: string | null;
  returnedModel: string | null;
  serviceTier: string | null;
  usage: Ecr001Wp15ShortProviderObservationRecord["usage"];
}>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function safeValue(value: unknown): string | null {
  return typeof value === "string" && safeValuePattern.test(value)
    ? value
    : null;
}

function safeCount(value: unknown): number | null {
  return typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value >= 0
    ? value
    : null;
}

function safeEnum(value: unknown, allowed: ReadonlySet<string>): string | null {
  return typeof value === "string" && allowed.has(value) ? value : null;
}

function usageFrom(value: unknown): NonNullable<
  Ecr001Wp15ShortProviderObservationRecord["usage"]
> {
  const usage = isRecord(value) ? value : {};
  const inputDetails = isRecord(usage.input_tokens_details)
    ? usage.input_tokens_details
    : {};
  const cacheWriteDetails = isRecord(inputDetails.cache_write_tokens_details)
    ? inputDetails.cache_write_tokens_details
    : {};
  const outputDetails = isRecord(usage.output_tokens_details)
    ? usage.output_tokens_details
    : {};

  return Object.freeze({
    inputTokens: safeCount(usage.input_tokens),
    cachedInputTokens: safeCount(inputDetails.cached_tokens),
    cacheWriteTokens: safeCount(inputDetails.cache_write_tokens),
    cacheWrite30mTokens: safeCount(cacheWriteDetails.ttl_30m_tokens),
    cacheWrite12hTokens: safeCount(cacheWriteDetails.ttl_12h_tokens),
    outputTokens: safeCount(usage.output_tokens),
    reasoningTokens: safeCount(outputDetails.reasoning_tokens),
    totalTokens: safeCount(usage.total_tokens),
  });
}

function readClock(monotonicNow: () => number): number {
  try {
    const value = monotonicNow();
    return Number.isFinite(value) && value >= 0 ? value : 0;
  } catch {
    return 0;
  }
}

async function requestMetadata(request: Request): Promise<RequestMetadata> {
  try {
    const bytes = Buffer.from(await request.clone().arrayBuffer());
    let requestedModel: string | null = null;
    try {
      const body: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
      if (isRecord(body)) requestedModel = safeValue(body.model);
    } catch {
      // The outbound guard owns request validity; observations only retain safe metadata.
    }
    return Object.freeze({
      requestDigest: createHash("sha256").update(bytes).digest("hex"),
      requestedModel,
    });
  } catch {
    return Object.freeze({ requestDigest: null, requestedModel: null });
  }
}

function beginResponseBodyRead(response: Response): Readonly<{
  promise: Promise<unknown>;
  cancel: () => void;
}> {
  const reader = response.clone().body?.getReader();
  if (!reader) throw new Error("ecr001_wp15_observation_body_missing");
  const promise = (async (): Promise<unknown> => {
    const chunks: Buffer[] = [];
    let byteLength = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        byteLength += value.byteLength;
        if (byteLength > maxObservedResponseBytes) {
          void reader.cancel().catch(() => undefined);
          throw new Error("ecr001_wp15_observation_body_too_large");
        }
        chunks.push(Buffer.from(value));
      }
      const bytes = Buffer.concat(chunks, byteLength);
      const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      return JSON.parse(text) as unknown;
    } finally {
      try {
        reader.releaseLock();
      } catch {
        // A bounded cancellation may still be settling a read from the clone.
      }
    }
  })();
  return Object.freeze({
    promise,
    cancel: () => {
      void reader.cancel().catch(() => undefined);
    },
  });
}

async function responseMetadata(
  response: Response,
  signal: AbortSignal,
  observationDrainTimeoutMs: number,
): Promise<ResponseMetadata> {
  let removeAbortListener = (): void => undefined;
  let timeout: ReturnType<typeof setTimeout> | null = null;
  let responseBodyRead: ReturnType<typeof beginResponseBodyRead> | null = null;
  try {
    responseBodyRead = beginResponseBodyRead(response);
    const interrupted = Symbol("response_observation_interrupted");
    const aborted = new Promise<typeof interrupted>((resolve) => {
      if (signal.aborted) {
        resolve(interrupted);
        return;
      }
      const onAbort = (): void => resolve(interrupted);
      signal.addEventListener("abort", onAbort, { once: true });
      removeAbortListener = () => signal.removeEventListener("abort", onAbort);
    });
    const timedOut = new Promise<typeof interrupted>((resolve) => {
      timeout = setTimeout(() => resolve(interrupted), observationDrainTimeoutMs);
    });
    const body = await Promise.race([
      responseBodyRead.promise,
      aborted,
      timedOut,
    ]);
    if (body === interrupted) responseBodyRead.cancel();
    if (!isRecord(body)) {
      return Object.freeze({
        responseKind: "unparseable_response",
        providerStatus: null,
        returnedModel: null,
        serviceTier: null,
        usage: null,
      });
    }
    return Object.freeze({
      responseKind: "http_response",
      providerStatus: safeEnum(body.status, responseStatuses),
      returnedModel: safeValue(body.model),
      serviceTier: safeEnum(body.service_tier, serviceTiers),
      usage: usageFrom(body.usage),
    });
  } catch {
    return Object.freeze({
      responseKind: "unparseable_response",
      providerStatus: null,
      returnedModel: null,
      serviceTier: null,
      usage: null,
    });
  } finally {
    removeAbortListener();
    if (timeout !== null) clearTimeout(timeout);
  }
}

export function createEcr001Wp15ShortProviderObservation(options: Readonly<{
  downstreamFetch: typeof globalThis.fetch;
  monotonicNow?: () => number;
  observationDrainTimeoutMs?: number;
}>): Ecr001Wp15ShortProviderObservation {
  const monotonicNow = options.monotonicNow ?? (() => performance.now());
  const observationDrainTimeoutMs =
    Number.isSafeInteger(options.observationDrainTimeoutMs) &&
    options.observationDrainTimeoutMs !== undefined &&
    options.observationDrainTimeoutMs > 0 &&
    options.observationDrainTimeoutMs <= defaultObservationDrainTimeoutMs
      ? options.observationDrainTimeoutMs
      : defaultObservationDrainTimeoutMs;
  const records: Ecr001Wp15ShortProviderObservationRecord[] = [];
  const pending = new Set<Promise<void>>();
  let sequence = 0;

  const addPending = (task: Promise<void>): void => {
    const safeTask = task.catch(() => undefined);
    pending.add(safeTask);
    void safeTask.then(() => pending.delete(safeTask));
  };

  const fetch: typeof globalThis.fetch = async (requestInput, init) => {
    let request: Request;
    try {
      request =
        requestInput instanceof Request && init === undefined
          ? requestInput
          : new Request(requestInput, init);
    } catch {
      return options.downstreamFetch(requestInput, init);
    }

    if (request.method !== "POST" || request.url !== responsesUrl) {
      return options.downstreamFetch(requestInput, init);
    }

    const currentSequence = ++sequence;
    const clientRequestIdValue = request.headers.get("x-client-request-id");
    const clientRequestId =
      clientRequestIdValue && requestIdPattern.test(clientRequestIdValue)
        ? clientRequestIdValue
        : null;
    const startedAt = readClock(monotonicNow);
    const requestFacts = requestMetadata(request);

    let response: Response;
    try {
      response = await options.downstreamFetch(requestInput, init);
    } catch (error) {
      const elapsedMs = Math.max(0, readClock(monotonicNow) - startedAt);
      addPending(
        requestFacts.then((facts) => {
          records.push(
            Object.freeze({
              sequence: currentSequence,
              clientRequestId,
              ...facts,
              providerRequestId: null,
              httpStatus: null,
              elapsedMs,
              responseKind: "transport_throw",
              providerStatus: null,
              returnedModel: null,
              serviceTier: null,
              usage: null,
            }),
          );
        }),
      );
      throw error;
    }

    const elapsedMs = Math.max(0, readClock(monotonicNow) - startedAt);
    const providerRequestIdValue = response.headers.get("x-request-id");
    const providerRequestId = safeValue(providerRequestIdValue);
    const responseFacts = responseMetadata(
      response,
      request.signal,
      observationDrainTimeoutMs,
    );
    addPending(
      Promise.all([requestFacts, responseFacts]).then(([requestData, responseData]) => {
        records.push(
          Object.freeze({
            sequence: currentSequence,
            clientRequestId,
            ...requestData,
            providerRequestId,
            httpStatus: response.status,
            elapsedMs,
            ...responseData,
          }),
        );
      }),
    );
    return response;
  };

  return Object.freeze({
    fetch,
    waitForObservations: async () => {
      while (pending.size > 0) await Promise.all([...pending]);
      return Object.freeze(
        [...records]
          .sort((left, right) => left.sequence - right.sequence)
          .map((record) => Object.freeze({ ...record })),
      );
    },
  });
}
