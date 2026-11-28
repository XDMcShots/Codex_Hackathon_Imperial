import { createHash } from "node:crypto";
import { appendFile, mkdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";

const enabled = process.env.EMORAPY_SHARED_BROWSER_PROVIDER_PRELOAD === "1";

if (enabled) {
  const receiptDirectory = process.env.EMORAPY_SHARED_BROWSER_RECEIPT_DIR;
  const scenario = process.env.EMORAPY_SHARED_BROWSER_SCENARIO ?? "c3a";
  const caseMemoryOption = process.env.ECR_SHARED_POLICY_CUTOVER_CASE_MEMORY;
  const expectedInstructionsDigest =
    process.env.EMORAPY_SHARED_BROWSER_EXPECTED_INSTRUCTIONS_DIGEST;
  const c3cRole = process.env.EMORAPY_SHARED_BROWSER_C3C_ROLE;
  if (!receiptDirectory) {
    throw new Error("Shared browser provider receipt directory is required.");
  }
  if (scenario !== "c3a" && scenario !== "c3b" && scenario !== "c3c") {
    throw new Error("Shared browser scenario was not recognized.");
  }
  if (caseMemoryOption !== undefined && caseMemoryOption !== "1") {
    throw new Error("Shared browser Case Memory option was not recognized.");
  }
  if (
    expectedInstructionsDigest !== undefined &&
    !/^[a-f0-9]{64}$/u.test(expectedInstructionsDigest)
  ) {
    throw new Error("Shared browser instruction digest was malformed.");
  }
  const caseMemoryCutover = caseMemoryOption === "1";
  if (!caseMemoryCutover && expectedInstructionsDigest !== undefined) {
    throw new Error("Shared browser instruction digest lacked its opt-in.");
  }
  if (
    (scenario === "c3c" && c3cRole !== "old" && c3cRole !== "recovery") ||
    (scenario !== "c3c" && c3cRole !== undefined)
  ) {
    throw new Error("Shared browser restart role was not recognized.");
  }

  const originalFetch = globalThis.fetch.bind(globalThis);
  const applicationOrigin = new URL(process.env.APP_BASE_URL ?? "").origin;
  const providerOrigin = "https://api.openai.com";
  const state = {
    countRequests: 0,
    generationRequests: 0,
    writeQueue: Promise.resolve(),
  };
  const applicationUrl = new URL(applicationOrigin);
  if (
    !["127.0.0.1", "localhost", "[::1]"].includes(
      applicationUrl.hostname.toLowerCase(),
    )
  ) {
    throw new Error("Shared browser application origin must be loopback.");
  }

  function requestUrl(input) {
    if (typeof input === "string" || input instanceof URL) {
      return new URL(input.toString());
    }
    return new URL(input.url);
  }

  function isApprovedApplicationRequest(url) {
    return url.origin === applicationOrigin;
  }

  function record(input) {
    const receiptPath = join(receiptDirectory, `pid-${process.pid}.jsonl`);
    state.writeQueue = state.writeQueue.then(async () => {
      await mkdir(dirname(receiptPath), { recursive: true });
      await appendFile(receiptPath, `${JSON.stringify(input)}\n`, "utf8");
    });
    return state.writeQueue;
  }

  async function requestBody(input, init) {
    const body = init?.body;
    if (typeof body === "string") return body;
    if (body instanceof Uint8Array) return Buffer.from(body).toString("utf8");
    if (input instanceof Request) return await input.clone().text();
    throw new Error("Synthetic provider request body was not serialized text.");
  }

  function safeRequestProjection(value) {
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
      throw new Error("Synthetic provider request body was malformed.");
    }
    const request = value;
    if (typeof request.model !== "string" || !Array.isArray(request.input)) {
      throw new Error("Synthetic provider request shape was unexpected.");
    }
    if (
      caseMemoryCutover &&
      (typeof request.instructions !== "string" ||
        request.instructions.length === 0)
    ) {
      throw new Error("Synthetic provider instructions were unavailable.");
    }
    return {
      model: request.model,
      input: request.input,
      ...(caseMemoryCutover
        ? {
            instructionsDigest: createHash("sha256")
              .update(request.instructions, "utf8")
              .digest("hex"),
          }
        : {}),
      ...(request.tools === undefined ? {} : { tools: request.tools }),
      ...(request.text === undefined ? {} : { text: request.text }),
      ...(request.max_output_tokens === undefined
        ? {}
        : { max_output_tokens: request.max_output_tokens }),
    };
  }

  function jsonResponse(payload, requestId) {
    return new Response(JSON.stringify(payload), {
      status: 200,
      headers: {
        "content-type": "application/json",
        "x-request-id": requestId,
      },
    });
  }

  function isSharedReplyRequest(request) {
    return (
      typeof request.text === "object" &&
      request.text !== null &&
      typeof request.text.format === "object" &&
      request.text.format !== null &&
      request.text.format.name === "emorapy_shared_result_v1"
    );
  }

  async function recordBlocked(kind, ordinal, reasonCode) {
    await record({
      schemaVersion: "shared_browser_provider_receipt/1",
      pid: process.pid,
      kind: "blocked",
      requestKind: kind,
      ordinal,
      reasonCode,
    });
  }

  async function recordInterrupted(ordinal, inputDigest, reasonCode) {
    await record({
      schemaVersion: "shared_browser_provider_receipt/1",
      pid: process.pid,
      kind: "interrupted",
      requestKind: "generation",
      ordinal,
      reasonCode,
      inputDigest,
    });
  }

  async function verifyInstructions(request, requestKind, ordinal) {
    if (!caseMemoryCutover) return;
    if (
      typeof request.instructionsDigest !== "string" ||
      (expectedInstructionsDigest !== undefined &&
        request.instructionsDigest !== expectedInstructionsDigest)
    ) {
      await recordBlocked(
        requestKind,
        ordinal,
        expectedInstructionsDigest === undefined
          ? "instructions_digest_missing"
          : "instructions_digest_mismatch",
      );
      throw new Error("Synthetic provider instruction digest did not match.");
    }
  }

  async function waitForRelease(
    ordinal,
    inputDigest,
    request,
    signal,
    expectedRelease = `release:c3b:${ordinal}\n`,
    timeoutMs = 35_000,
  ) {
    const signalPath = join(
      receiptDirectory,
      `release-${process.pid}-${ordinal}.signal`,
    );
    await record({
      schemaVersion: "shared_browser_provider_receipt/1",
      pid: process.pid,
      kind: "dispatch",
      ordinal,
      outputKind: "shared_reply",
      inputDigest,
      request,
    });
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (signal?.aborted) {
        if (scenario === "c3c" && c3cRole === "old") {
          let shutdownMarker = null;
          try {
            shutdownMarker = await readFile(
              join(receiptDirectory, `stop-${process.pid}.signal`),
              "utf8",
            );
          } catch (error) {
            if (
              typeof error !== "object" ||
              error === null ||
              !("code" in error) ||
              error.code !== "ENOENT"
            ) {
              throw error;
            }
          }
          if (shutdownMarker === "stop:c3c:old\n") {
            await recordInterrupted(ordinal, inputDigest, "old_child_stopping");
            throw new Error(
              "Shared browser old child stopped during its provider request.",
            );
          }
        }
        await recordBlocked("generation", ordinal, "barrier_request_aborted");
        throw new Error("Shared browser provider barrier request was aborted.");
      }
      try {
        const releaseContents = await readFile(signalPath, "utf8");
        if (releaseContents !== expectedRelease) {
          await recordBlocked("generation", ordinal, "barrier_signal_invalid");
          throw new Error("Shared browser barrier signal was invalid.");
        }
        await record({
          schemaVersion: "shared_browser_provider_receipt/1",
          pid: process.pid,
          kind: "released",
          ordinal,
          inputDigest,
        });
        return;
      } catch (error) {
        if (
          typeof error === "object" &&
          error !== null &&
          "code" in error &&
          error.code === "ENOENT"
        ) {
          await new Promise((resolvePromise) => setTimeout(resolvePromise, 50));
          continue;
        }
        throw error;
      }
    }
    await recordBlocked("generation", ordinal, "barrier_release_timeout");
    throw new Error("Shared browser provider barrier timed out.");
  }

  globalThis.fetch = async (input, init) => {
    const url = requestUrl(input);
    const method =
      typeof init?.method === "string"
        ? init.method.toUpperCase()
        : input instanceof Request
          ? input.method.toUpperCase()
          : "GET";
    if (url.origin === providerOrigin) {
      if (
        method !== "POST" ||
        (url.pathname !== "/v1/responses" &&
          url.pathname !== "/v1/responses/input_tokens")
      ) {
        await recordBlocked(
          "provider_request",
          0,
          "provider_route_not_allowed",
        );
        throw new Error("Blocked an unapproved synthetic provider request.");
      }

      const rawBody = await requestBody(input, init);
      if (Buffer.byteLength(rawBody, "utf8") > 2_000_000) {
        const requestKind = url.pathname.endsWith("/input_tokens")
          ? "count"
          : "generation";
        const ordinal =
          requestKind === "count"
            ? ++state.countRequests
            : ++state.generationRequests;
        await recordBlocked(requestKind, ordinal, "request_body_too_large");
        throw new Error(
          "Synthetic provider request exceeded the fixture bound.",
        );
      }
      let parsedBody;
      try {
        parsedBody = JSON.parse(rawBody);
      } catch {
        const requestKind = url.pathname.endsWith("/input_tokens")
          ? "count"
          : "generation";
        const ordinal =
          requestKind === "count"
            ? ++state.countRequests
            : ++state.generationRequests;
        await recordBlocked(requestKind, ordinal, "request_body_not_json");
        throw new Error("Synthetic provider request was not valid JSON.");
      }
      let request;
      try {
        request = safeRequestProjection(parsedBody);
      } catch {
        const requestKind = url.pathname.endsWith("/input_tokens")
          ? "count"
          : "generation";
        const ordinal =
          requestKind === "count"
            ? ++state.countRequests
            : ++state.generationRequests;
        await recordBlocked(requestKind, ordinal, "request_shape_not_allowed");
        throw new Error("Synthetic provider request shape was not allowed.");
      }
      const inputDigest = createHash("sha256").update(rawBody).digest("hex");
      const requestId = `req_shared_browser_${process.pid}_${Date.now()}`;

      if (url.pathname === "/v1/responses/input_tokens") {
        state.countRequests += 1;
        const countLimit = scenario === "c3c" ? 2 : 4;
        if (state.countRequests > countLimit) {
          await recordBlocked(
            "count",
            state.countRequests,
            "count_request_limit_exceeded",
          );
          throw new Error("Synthetic input-count request limit was exceeded.");
        }
        await verifyInstructions(request, "count", state.countRequests);
        const inputTokens = Math.max(
          1,
          Math.ceil(
            Buffer.byteLength(JSON.stringify(request.input), "utf8") / 4,
          ),
        );
        await record({
          schemaVersion: "shared_browser_provider_receipt/1",
          pid: process.pid,
          kind: "count",
          ordinal: state.countRequests,
          model: request.model,
          inputDigest,
          inputTokens,
          request,
        });
        return jsonResponse(
          {
            object: "response.input_tokens",
            input_tokens: inputTokens,
          },
          requestId,
        );
      }

      state.generationRequests += 1;
      const generationLimit =
        scenario === "c3c" ? 1 : scenario === "c3b" ? 3 : 2;
      if (state.generationRequests > generationLimit) {
        await recordBlocked(
          "generation",
          state.generationRequests,
          "generation_request_limit_exceeded",
        );
        throw new Error("Synthetic Shared generation limit was exceeded.");
      }
      await verifyInstructions(request, "generation", state.generationRequests);
      const isReply = isSharedReplyRequest(request);
      const isPlainSummary =
        request.text?.format?.type === "text" &&
        request.text.format.name === undefined;
      if (!isReply && !isPlainSummary) {
        await recordBlocked(
          "generation",
          state.generationRequests,
          "generation_format_not_allowed",
        );
        throw new Error("Synthetic Shared generation format was not allowed.");
      }
      const ordinal = state.generationRequests;
      if ((scenario === "c3b" || scenario === "c3c") && !isReply) {
        await recordBlocked("generation", ordinal, "reply_format_required");
        throw new Error(
          "This Shared scenario accepts only typed reply generations.",
        );
      }
      if (scenario === "c3b" && ordinal === 2 && isReply) {
        const signal = input instanceof Request ? input.signal : init?.signal;
        await waitForRelease(ordinal, inputDigest, request, signal);
      }
      if (scenario === "c3c" && c3cRole === "old" && ordinal === 1) {
        const signal = input instanceof Request ? input.signal : init?.signal;
        await waitForRelease(
          ordinal,
          inputDigest,
          request,
          signal,
          "release:c3c:1\n",
          85_000,
        );
      }
      const isC3bSafetySignal = scenario === "c3b" && ordinal === 1;
      const outputText = isReply
        ? JSON.stringify({
            userVisibleText: isC3bSafetySignal
              ? "   "
              : scenario === "c3c"
                ? "Synthetic Shared reply completed after the Next process restart."
                : scenario === "c3b"
                  ? ordinal === 2
                    ? "Synthetic Shared reply held while Human Only is enabled."
                    : "Synthetic Shared reply after Mention was restored."
                  : ordinal === 1
                    ? "Synthetic Shared reply one: I heard Maya's opening and request."
                    : "Synthetic Shared reply two: I can continue from both participants' earlier messages.",
            safetyCheckRequested: isC3bSafetySignal,
          })
        : "Synthetic Shared continuity summary for the eligible Room history.";
      const responseId = `resp_shared_browser_${process.pid}_${ordinal}`;
      await record({
        schemaVersion: "shared_browser_provider_receipt/1",
        pid: process.pid,
        kind: "generation",
        ordinal,
        model: request.model,
        outputKind: isC3bSafetySignal
          ? "shared_safety_signal"
          : isReply
            ? "shared_reply"
            : "plain_summary",
        inputDigest,
        request,
      });
      return jsonResponse(
        {
          id: responseId,
          object: "response",
          status: "completed",
          model: request.model,
          output: [
            {
              id: `message_${responseId}`,
              type: "message",
              role: "assistant",
              status: "completed",
              content: [
                { type: "output_text", text: outputText, annotations: [] },
              ],
            },
          ],
          usage: {
            input_tokens: 64,
            input_tokens_details: { cached_tokens: 0 },
            output_tokens: 18,
            output_tokens_details: { reasoning_tokens: 0 },
            total_tokens: 82,
          },
        },
        requestId,
      );
    }

    if (isApprovedApplicationRequest(url)) return originalFetch(input, init);
    await recordBlocked("network", 0, "external_origin_not_allowed");
    throw new Error(
      "Blocked external network access in the Shared browser child.",
    );
  };
}
