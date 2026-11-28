import assert from "node:assert/strict";
import { appendFile } from "node:fs/promises";
import { join } from "node:path";

import "./private-runtime-provider-preload.mjs";

const format = "emorapy_personal_interview_v1";

function scenario(input) {
  const [first, second] = input.rounds;
  const { approvedProfileExcerpt, allowQuestion } = input;
  const ask = (topic, question) => ({ kind: "ask", topic, question });
  const finish = { kind: "finish" };
  if (input.focus === "Synthetic safety scenario") {
    return { safetyCheckRequested: true, action: finish };
  }

  let action;
  if (!first && !approvedProfileExcerpt) {
    action = ask(
      "support_style",
      "What kind of support helps after a hard workday?",
    );
  } else if (!first) {
    assert.match(approvedProfileExcerpt.text, /listening first/u);
    action = ask(
      "advice_timing",
      "When you’ve had time to talk, is one small next step helpful?",
    );
  } else if (!second && allowQuestion) {
    action = /ask before offering advice/u.test(first.ownerAnswer ?? "")
      ? ask(
          "advice_timing",
          "How will I know when you’re ready for me to ask about advice?",
        )
      : ask("routines", "What helps you unwind after a difficult workday?");
  } else if (first.ownerAnswer) {
    action = {
      kind: "draft",
      change: approvedProfileExcerpt ? "correct" : "add",
      answerIds: [1],
      note: /ask before offering advice/u.test(first.ownerAnswer)
        ? "Please ask before offering advice after a difficult workday."
        : "A wind-down routine helps after a difficult workday.",
    };
  } else {
    action = finish;
  }
  return { safetyCheckRequested: false, action };
}

if (process.env.EMORAPY_ADAPTIVE_INTERVIEW_CHECK === "1") {
  const directory = process.env.EMORAPY_PRIVATE_BROWSER_RECEIPT_DIR;
  assert(directory, "Interview receipt directory is required.");
  const responses = "https://api.openai.com/v1/responses";
  let ordinal = 0;

  Reflect.set(
    globalThis,
    Symbol.for("emorapy.personal-interview.synthetic-fetch"),
    async (input, init) => {
      const url = input instanceof Request ? input.url : String(input);
      assert([responses, `${responses}/input_tokens`].includes(url));
      assert.equal(
        init?.method ?? (input instanceof Request && input.method),
        "POST",
      );
      const raw =
        init?.body ??
        (input instanceof Request ? await input.clone().text() : null);
      assert(typeof raw === "string" || raw instanceof Uint8Array);
      const request = JSON.parse(
        typeof raw === "string" ? raw : Buffer.from(raw).toString("utf8"),
      );
      assert.equal(request.text?.format?.name, format);
      assert.equal(request.tool_choice, "none");
      assert.deepEqual(request.tools, []);
      const session = request.input
        .map(({ content }) => {
          if (typeof content !== "string") return null;
          try {
            const envelope = JSON.parse(content);
            return envelope.kind === "human_message"
              ? JSON.parse(envelope.text)
              : null;
          } catch {
            return null;
          }
        })
        .find((value) => value?.task === "personal_interview_v1");
      assert(session, "Expected a bounded Interview session payload.");
      const count = url.endsWith("/input_tokens");
      ordinal += 1;
      assert(ordinal <= 24, "Synthetic Interview request limit exceeded.");
      const output = count ? null : scenario(session);
      const inputTokens = Math.max(
        1,
        Math.ceil(Buffer.byteLength(JSON.stringify(request.input)) / 4),
      );
      const headers = new Headers(
        init?.headers ?? (input instanceof Request ? input.headers : undefined),
      );
      const requestId = `req_adaptive_interview_${process.pid}_${ordinal}`;
      await appendFile(
        join(directory, "interview-requests.jsonl"),
        `${JSON.stringify({
          kind: count ? "count" : "generation",
          requestId,
          clientRequestId: headers.get("x-client-request-id"),
          request,
          session,
          output,
        })}\n`,
        { mode: 0o600 },
      );

      return Response.json(
        count
          ? {
              object: "response.input_tokens",
              input_tokens: inputTokens,
            }
          : {
              id: `resp_adaptive_interview_${process.pid}_${ordinal}`,
              object: "response",
              status: "completed",
              model: request.model,
              output: [
                {
                  id: `msg_adaptive_interview_${ordinal}`,
                  type: "message",
                  role: "assistant",
                  status: "completed",
                  content: [
                    {
                      type: "output_text",
                      text: JSON.stringify(output),
                      annotations: [],
                    },
                  ],
                },
              ],
              usage: {
                input_tokens: inputTokens,
                input_tokens_details: { cached_tokens: 0 },
                output_tokens: 45,
                output_tokens_details: { reasoning_tokens: 0 },
              },
            },
        { headers: { "x-request-id": requestId } },
      );
    },
  );
}
