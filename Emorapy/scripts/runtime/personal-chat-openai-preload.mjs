import { AsyncLocalStorage } from "node:async_hooks";
import { appendFileSync } from "node:fs";
import { join } from "node:path";

if (process.env.EMORAPY_PRIVATE_OPENAI_LIVE === "1") {
  const env = process.env;
  const origin = env.APP_BASE_URL;
  const receipts = env.EMORAPY_PRIVATE_BROWSER_RECEIPT_DIR;
  if (
    env.NODE_ENV !== "development" ||
    env.APP_ENV !== "test" ||
    env.AUTH_PROVIDER !== "demo" ||
    env.PRIVATE_CONVERSATION_RUNTIME_MODE !== "ecr_v1" ||
    env.EMORAPY_PRIVATE_PROTOTYPE_MODE !== "1" ||
    env.EMORAPY_PRIVATE_BROWSER_PROVIDER_PRELOAD === "1" ||
    !/^http:\/\/localhost:\d{1,5}$/u.test(origin ?? "") ||
    !env.PERSONAL_CHAT_AVATAR_LIVE_PRINCIPAL_ID ||
    !receipts
  ) {
    throw new Error("OpenAI Personal transport requires the isolated loopback prototype.");
  }

  const turn = new AsyncLocalStorage();
  globalThis.mentalSupportRunLocalOpenAI = (sourceMessageId, run) =>
    turn.run(sourceMessageId, run);
  globalThis.mentalSupportIsLocalOpenAITurn = () => Boolean(turn.getStore());
  const transcription = new AsyncLocalStorage();
  if (env.EMORAPY_PRIVATE_DICTATION === "1") {
    globalThis.mentalSupportTranscribeLocalOpenAI = (work) =>
      transcription.run(true, work);
  }
  const providerPaths = new Map([
    ["https://api.openai.com/v1/responses/input_tokens", "count"],
    ["https://api.openai.com/v1/responses", "generation"],
    ["https://api.openai.com/v1/audio/transcriptions", "transcription"],
  ]);
  const originalFetch = globalThis.fetch.bind(globalThis);
  const receiptFile = join(receipts, `openai-${process.pid}.jsonl`);
  const safeCode = (value) =>
    typeof value === "string" && /^[\w.-]{1,160}$/u.test(value) ? value : undefined;
  const record = (value) =>
    appendFileSync(receiptFile, `${JSON.stringify(value)}\n`, { mode: 0o600 });

  globalThis.fetch = async function personalOpenAIFetch(input, init) {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.origin === origin) return originalFetch(input, init);

    const method = init?.method ?? (input instanceof Request ? input.method : "GET");
    if (method === "GET" && url.href === "https://registry.npmjs.org/-/package/next/dist-tags") {
      return new Response(null, { status: 503 });
    }
    if (
      env.EMORAPY_PRIVATE_ANAM_LIVE_MINT === "1" &&
      method === "POST" &&
      url.href === "https://api.anam.ai/v1/auth/session-token"
    ) {
      return originalFetch(input, { ...init, redirect: "error" });
    }

    const kind = providerPaths.get(url.href);
    const sourceMessageId = turn.getStore();
    const scoped = kind === "transcription"
      ? transcription.getStore()
      : sourceMessageId;
    if (!kind || method !== "POST" || !scoped) {
      throw new Error("The local OpenAI transport rejected an unscoped request.");
    }
    const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
    const base = { provider: "openai", kind, sourceMessageId, clientRequestId: safeCode(headers.get("X-Client-Request-Id")) };
    let response;
    try {
      response = await originalFetch(input, { ...init, redirect: "error" });
    } catch (error) {
      record({ ...base, outcome: "transport_failure", code: safeCode(error?.cause?.code ?? error?.name) });
      throw error;
    }
    const data = await response.clone().json().catch(() => undefined);
    record({
      ...base,
      status: response.status,
      requestId: safeCode(response.headers.get("x-request-id")),
      responseId: safeCode(data?.id),
      model: safeCode(
        kind === "transcription" && init?.body instanceof FormData
          ? init.body.get("model")
          : data?.model,
      ),
      inputTokens: Number.isSafeInteger(data?.input_tokens) ? data.input_tokens : undefined,
      code: safeCode(data?.error?.code ?? data?.incomplete_details?.reason),
      outcome: safeCode(data?.status) ?? (response.ok ? "ok" : "http_error"),
    });
    return response;
  };
}
