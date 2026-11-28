import { createHash } from "node:crypto";
import { access, appendFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const enabled = process.env.EMORAPY_PRIVATE_BROWSER_PROVIDER_PRELOAD === "1";

if (enabled) {
  const receiptDirectory = process.env.EMORAPY_PRIVATE_BROWSER_RECEIPT_DIR;
  if (!receiptDirectory) {
    throw new Error("Personal provider receipt directory is required.");
  }

  const applicationOrigin = new URL(process.env.APP_BASE_URL ?? "").origin;
  const applicationUrl = new URL(applicationOrigin);
  const providerOrigin = "https://api.openai.com";
  const localPrototype =
    process.env.APP_ENV === "test" &&
    process.env.EMORAPY_PRIVATE_PROTOTYPE_MODE === "1";
  const profileChatCheck =
    localPrototype && process.env.EMORAPY_PRIVATE_PROFILE_CHAT_CHECK === "1";
  const todoChatCheck =
    localPrototype && process.env.EMORAPY_PRIVATE_TODO_CHAT_CHECK === "1";
  const workspaceChatCheck =
    localPrototype && process.env.EMORAPY_PRIVATE_WORKSPACE_CHAT_CHECK === "1";
  const companionChatCheck =
    localPrototype && process.env.EMORAPY_PRIVATE_COMPANION_CHAT_CHECK === "1";
  const saveTodoChatCheck =
    localPrototype && process.env.EMORAPY_PRIVATE_SAVE_TODO_CHAT_CHECK === "1";
  const adaptiveInterview =
    localPrototype && process.env.EMORAPY_ADAPTIVE_INTERVIEW_CHECK === "1";
  const verifyInterviewJourney =
    adaptiveInterview &&
    process.env.EMORAPY_PRIVATE_INTERVIEW_JOURNEY_ASSERTIONS === "1";
  if (
    !["127.0.0.1", "localhost", "[::1]"].includes(
      applicationUrl.hostname.toLowerCase(),
    )
  ) {
    throw new Error("Personal browser application origin must be loopback.");
  }

  const originalFetch = globalThis.fetch.bind(globalThis);
  const state = {
    countRequests: 0,
    generationRequests: 0,
    writeQueue: Promise.resolve(),
  };

  function requestUrl(input) {
    if (typeof input === "string" || input instanceof URL) {
      return new URL(input.toString());
    }
    return new URL(input.url);
  }

  async function requestBody(input, init) {
    const body = init?.body;
    if (typeof body === "string") return body;
    if (body instanceof Uint8Array) return Buffer.from(body).toString("utf8");
    if (input instanceof Request) return await input.clone().text();
    throw new Error("Synthetic Personal request body was not serialized text.");
  }

  function record(input) {
    const receiptPath = join(receiptDirectory, `pid-${process.pid}.jsonl`);
    state.writeQueue = state.writeQueue.then(async () => {
      await mkdir(receiptDirectory, { recursive: true, mode: 0o700 });
      await appendFile(receiptPath, `${JSON.stringify(input)}\n`, {
        encoding: "utf8",
        mode: 0o600,
      });
    });
    return state.writeQueue;
  }

  function requestProjection(value) {
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
      throw new Error("Synthetic Personal request body was malformed.");
    }
    const request = value;
    if (typeof request.model !== "string" || !Array.isArray(request.input)) {
      throw new Error("Synthetic Personal request shape was unexpected.");
    }

    const projection = {
      model: request.model,
      input: request.input,
    };
    for (const key of [
      "instructions",
      "max_output_tokens",
      "reasoning",
      "store",
      "text",
      "tool_choice",
      "tools",
      "truncation",
    ]) {
      if (Object.hasOwn(request, key)) {
        projection[key] = request[key];
      }
    }
    return projection;
  }

  function sha256(value) {
    return createHash("sha256").update(value, "utf8").digest("hex");
  }

  async function recordBlocked(requestKind, ordinal, reasonCode) {
    await record({
      schemaVersion: "private_browser_provider_receipt/1",
      pid: process.pid,
      kind: "blocked",
      requestKind,
      ordinal,
      reasonCode,
    });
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

  function isPrivateReplyFormat(request) {
    const text = request.text;
    if (typeof text !== "object" || text === null) return false;
    const format = text.format;
    return (
      typeof format === "object" &&
      format !== null &&
      format.name === "emorapy_private_result_v3"
    );
  }

  const replies = [
    "Synthetic Personal reply one: I will keep the plan simple and practical.",
    "Synthetic Personal reply two: I will carry forward the earlier details and your approved preference.",
    "Synthetic Personal reply three: I will focus on the current conversation only.",
  ];

  const companionReplies = [
    { userVisibleText: "Here’s a small wellbeing fact for you." },
    {
      userVisibleText:
        "That sounds like a lot to carry. Would you like to see some human support options?",
      offerHumanSupport: true,
    },
    { userVisibleText: "Here are the England options you asked for." },
    {
      userVisibleText:
        "That still sounds difficult. Would you like to see support options?",
      offerHumanSupport: true,
    },
    {
      userVisibleText: "We can just sit with this for a moment.",
      offerHumanSupport: true,
    },
    {
      userVisibleText:
        "Support Around You and Fun Facts were mentioned earlier. Let’s keep talking about tomorrow.",
    },
    {
      userVisibleText: "Synthetic safety output must stay withheld.",
      safetyCheckRequested: true,
      offerHumanSupport: true,
    },
  ];
  const todoSuggestion = {
    kind: "suggestion",
    title: "Take a two-minute walk",
  };
  const todoActionReplies = [
    {
      userVisibleText: "It sounds like today has felt long.",
      todoAction: { kind: "invite" },
    },
    {
      userVisibleText: "可以把去吃美食當作一個小目標。",
      todoAction: { kind: "suggestion", title: "去吃美食" },
    },
    ...Array.from({ length: 3 }, () => ({
      userVisibleText: "A little time away from the desk could be one option.",
      todoAction: todoSuggestion,
    })),
    {
      userVisibleText: "Tell me more about what happened.",
      todoAction: todoSuggestion,
    },
    {
      userVisibleText: "I’m here and listening.",
      todoAction: { kind: "invite" },
    },
    {
      userVisibleText: "Synthetic safety output must stay withheld.",
      safetyCheckRequested: true,
      todoAction: { kind: "suggestion", title: "去吃美食" },
    },
  ];
  const featuredReplies = saveTodoChatCheck
    ? todoActionReplies
    : companionChatCheck
      ? companionReplies
      : null;

  globalThis.fetch = async function personalSyntheticFetch(input, init) {
    let url;
    try {
      url = requestUrl(input);
    } catch {
      await recordBlocked("unknown", 0, "malformed_url");
      throw new Error("Personal browser transport rejected an unknown URL.");
    }

    if (url.origin === applicationOrigin) {
      return await originalFetch(input, init);
    }

    const method =
      init?.method ?? (input instanceof Request ? input.method : "GET");
    if (
      localPrototype &&
      process.env.EMORAPY_PRIVATE_ANAM_LIVE_MINT === "1" &&
      process.env.PERSONAL_CHAT_AVATAR_LIVE_PRINCIPAL_ID &&
      method === "POST" &&
      url.href === "https://api.anam.ai/v1/auth/session-token"
    ) {
      return await originalFetch(input, init);
    }
    if (
      localPrototype &&
      method === "GET" &&
      url.href === "https://registry.npmjs.org/-/package/next/dist-tags"
    ) {
      // Next dev checks for updates. Keep the check entirely offline.
      return new Response(null, { status: 503 });
    }

    if (url.origin !== providerOrigin || (init?.method ?? "POST") !== "POST") {
      await recordBlocked("external", 0, "origin_or_method_not_allowed");
      throw new Error(
        "Personal browser transport rejected an external request.",
      );
    }

    let projection;
    try {
      projection = requestProjection(
        JSON.parse(await requestBody(input, init)),
      );
    } catch {
      await recordBlocked("provider", 0, "malformed_provider_request");
      throw new Error(
        "Personal browser transport rejected a malformed request.",
      );
    }

    const requestMethod =
      input instanceof Request ? input.method : init?.method;
    if (requestMethod !== undefined && requestMethod !== "POST") {
      await recordBlocked("provider", 0, "method_not_allowed");
      throw new Error(
        "Personal browser transport rejected the provider method.",
      );
    }

    if (url.pathname === "/v1/responses/input_tokens") {
      const ordinal = ++state.countRequests;
      if (
        ordinal >
        (featuredReplies
          ? featuredReplies.length
          : adaptiveInterview
            ? 12
            : workspaceChatCheck
              ? 8
              : profileChatCheck
                ? 7
                : 3)
      ) {
        await recordBlocked("count", ordinal, "request_limit_exceeded");
        throw new Error("Personal synthetic count limit was exceeded.");
      }
      const serializedInput = JSON.stringify(projection.input);
      const inputTokens = Math.max(
        1,
        Math.ceil(Buffer.byteLength(serializedInput, "utf8") / 4),
      );
      await record({
        schemaVersion: "private_browser_provider_receipt/1",
        pid: process.pid,
        kind: "count",
        ordinal,
        estimatedTokens: inputTokens,
        inputDigest: sha256(serializedInput),
        request: projection,
      });
      const checkAtCount =
        workspaceChatCheck && ordinal === 6
          ? "workspace-chat"
          : profileChatCheck && ordinal === 4
            ? "profile-chat"
            : null;
      if (checkAtCount) {
        const deadline = Date.now() + 4000;
        for (;;) {
          const released = await access(
            join(receiptDirectory, `release-${checkAtCount}-count`),
          ).then(
            () => true,
            () => false,
          );
          if (released) break;
          if (Date.now() >= deadline) {
            await recordBlocked(
              "count",
              ordinal,
              "personal_chat_check_gate_timed_out",
            );
            throw new Error(
              "The synthetic Personal Chat check did not release token counting.",
            );
          }
          await delay(25);
        }
      }
      return jsonResponse(
        { object: "response.input_tokens", input_tokens: inputTokens },
        `req_personal_browser_count_${ordinal}`,
      );
    }

    if (url.pathname !== "/v1/responses") {
      await recordBlocked("provider", 0, "path_not_allowed");
      throw new Error("Personal browser transport rejected the provider path.");
    }

    const ordinal = ++state.generationRequests;
    if (
      ordinal >
      (featuredReplies
        ? featuredReplies.length
        : adaptiveInterview
          ? 12
          : workspaceChatCheck
            ? 7
            : profileChatCheck
              ? 6
              : 3)
    ) {
      await recordBlocked("generation", ordinal, "request_limit_exceeded");
      throw new Error("Personal synthetic generation limit was exceeded.");
    }
    if (!isPrivateReplyFormat(projection)) {
      await recordBlocked("generation", ordinal, "unexpected_response_format");
      throw new Error(
        "Personal browser transport rejected the response format.",
      );
    }

    const featuredReply = featuredReplies?.[ordinal - 1];
    const latestHuman = adaptiveInterview
      ? projection.input.findLast(({ role }) => role === "user")
      : undefined;
    const interviewRequest = latestHuman
      ? JSON.parse(latestHuman.content).text
      : undefined;
    const interviewSafety =
      verifyInterviewJourney &&
      interviewRequest === "Please start a personal interview.";
    let reply =
      (interviewSafety
        ? "Synthetic safety output must stay withheld."
        : adaptiveInterview
          ? "We can talk about what kind of support works for you."
          : undefined) ??
      featuredReply?.userVisibleText ??
      replies[ordinal - 1] ??
      (profileChatCheck
        ? "Synthetic Personal reply for the Profile Chat check."
        : workspaceChatCheck
          ? "Synthetic Personal reply for the approved excerpt check."
          : undefined);
    let toolCall;
    if (todoChatCheck && ordinal === 1) {
      if (!projection.tools?.some(({ name }) => name === "read_todo")) {
        await recordBlocked("generation", ordinal, "todo_tool_not_advertised");
        throw new Error(
          "Expected the Personal To-do tool on the first request.",
        );
      }
      toolCall = {
        id: "fc_personal_todo_check",
        type: "function_call",
        call_id: "call_personal_todo_check",
        name: "read_todo",
        arguments: "{}",
        status: "completed",
      };
    } else if (todoChatCheck && ordinal === 2) {
      const output = projection.input.find(
        (item) =>
          item.type === "function_call_output" &&
          item.call_id === "call_personal_todo_check",
      );
      const result = JSON.parse(output?.output ?? "null");
      if (
        result?.kind !== "personal_todo" ||
        result.status !== "ok" ||
        typeof result.tasks?.[0]?.title !== "string"
      ) {
        await recordBlocked("generation", ordinal, "missing_todo_tool_output");
        throw new Error("Expected a bounded To-do result on the continuation.");
      }
      reply = `Synthetic Personal To-do reply: ${result.tasks[0].title}`;
    }
    if (!reply) {
      await recordBlocked("generation", ordinal, "missing_synthetic_reply");
      throw new Error("Personal synthetic reply was unavailable.");
    }
    const inputText = JSON.stringify(projection.input);
    const requestId = `req_personal_browser_generation_${ordinal}`;
    const responseId = `resp_personal_browser_${process.pid}_${ordinal}`;
    await record({
      schemaVersion: "private_browser_provider_receipt/1",
      pid: process.pid,
      kind: "generation",
      ordinal,
      outputId: responseId,
      inputDigest: sha256(inputText),
      request: projection,
    });
    return jsonResponse(
      {
        id: responseId,
        object: "response",
        status: "completed",
        model: projection.model,
        output: toolCall
          ? [toolCall]
          : [
              {
                id: `message_personal_browser_${ordinal}`,
                type: "message",
                role: "assistant",
                status: "completed",
                content: [
                  {
                    type: "output_text",
                    text: JSON.stringify({
                      userVisibleText: reply,
                      safetyCheckRequested:
                        interviewSafety ||
                        (featuredReply?.safetyCheckRequested ?? false),
                      offerHumanSupport:
                        featuredReply?.offerHumanSupport ?? false,
                      todoAction: featuredReply?.todoAction ?? null,
                    }),
                    annotations: [],
                  },
                ],
              },
            ],
        usage: {
          input_tokens: Math.max(
            1,
            Math.ceil(Buffer.byteLength(inputText, "utf8") / 4),
          ),
          input_tokens_details: { cached_tokens: 0, cache_write_tokens: 0 },
          output_tokens: Math.ceil(reply.length / 4),
          output_tokens_details: { reasoning_tokens: 0 },
        },
      },
      requestId,
    );
  };
}
