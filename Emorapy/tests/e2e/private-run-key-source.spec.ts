import {
  captureSessionDenials,
  expectCapturedSessionDenial,
} from "./support/capture-session-denial";
import { test } from "./support/isolated-fictional-app";
import { expect } from "@playwright/test";

import { startSession } from "./support/active-room";

test.beforeEach(async ({ page }) => {
  await captureSessionDenials(page);
});

test("[EMO-ACTIVE-063] a new human source uses a new run key after an unconfirmed response", async ({
  page,
}) => {
  await startSession(page, "Maya");
  await page.goto("/private");
  const attempts: Array<{ source: string; key: string }> = [];
  await page.route("**/api/private/threads/*/runs", async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    attempts.push({
      source: route.request().postDataJSON().sourceMessageId,
      key: route.request().headers()["idempotency-key"] ?? "",
    });
    await route.abort("failed");
  });
  const composer = page.getByLabel("Message your companion");
  await composer.fill("Fictional first source with an unconfirmed response.");
  await page.getByRole("button", { name: "Send privately" }).click();
  await expect(
    page.getByText(
      "The AI response may still be processing or could not be confirmed.",
      { exact: false },
    ),
  ).toBeVisible();
  await composer.fill(
    "Fictional second source after the first response was unconfirmed.",
  );
  await page.getByRole("button", { name: "Send privately" }).click();
  await expect.poll(() => attempts.length).toBe(2);
  expect(attempts[0]?.source).toBeTruthy();
  expect(attempts[1]?.source).toBeTruthy();
  expect(attempts[0]?.source).not.toBe(attempts[1]?.source);
  expect(attempts[0]?.key).toBeTruthy();
  expect(attempts[1]?.key).toBeTruthy();
  expect(attempts[0]?.key).not.toBe(attempts[1]?.key);
});

test("[EMO-ACTIVE-063] an explicit safe retry uses a new key for the same source", async ({
  page,
}) => {
  await startSession(page, "Maya");
  await page.goto("/private");
  const attempts: Array<{ source: string; key: string }> = [];
  await page.route("**/api/private/threads/*/runs", async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    const request = route.request();
    attempts.push({
      source: request.postDataJSON().sourceMessageId,
      key: request.headers()["idempotency-key"] ?? "",
    });
    if (attempts.length === 1) {
      return route.continue({
        headers: {
          ...request.headers(),
          "x-emorapy-fake-outcome": "rate_limited",
        },
      });
    }
    await route.abort("failed");
  });
  const composer = page.getByLabel("Message your companion");
  await composer.fill("Fictional source with a known rate-limited response.");
  await page.getByRole("button", { name: "Send privately" }).click();
  await expect(
    page.getByRole("button", { name: "Retry response" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Retry response" }).click();
  await expect.poll(() => attempts.length).toBe(2);
  expect(attempts[0]?.source).toBeTruthy();
  expect(attempts[0]?.source).toBe(attempts[1]?.source);
  expect(attempts[0]?.key).toBeTruthy();
  expect(attempts[1]?.key).toBeTruthy();
  expect(attempts[0]?.key).not.toBe(attempts[1]?.key);
});

test("[EMO-ACTIVE-063] unconfirmed Reflection is held only for its source in this session", async ({
  page,
  context,
}) => {
  await startSession(page, "Maya");
  const response = await context.request.post("/api/private/threads", {
    headers: { "Idempotency-Key": `reflection-thread-${Date.now()}` },
  });
  expect(response.status()).toBe(200);
  const thread = (await response.json()).data;
  const firstResponse = await context.request.post(
    `/api/private/threads/${thread.id}/messages`,
    {
      data: {
        text: "Fictional first source for Reflection.",
        clientMessageId: `reflection-first-${Date.now()}`,
        expectedThreadVersion: thread.version,
      },
    },
  );
  expect(firstResponse.status()).toBe(200);
  const first = (await firstResponse.json()).data;
  const secondResponse = await context.request.post(
    `/api/private/threads/${thread.id}/messages`,
    {
      data: {
        text: "Fictional second source for Reflection.",
        clientMessageId: `reflection-second-${Date.now()}`,
        expectedThreadVersion: first.thread.version,
      },
    },
  );
  expect(secondResponse.status()).toBe(200);
  const second = (await secondResponse.json()).data;
  await page.goto("/private");
  const attempts: Array<{ source: string; key: string }> = [];
  await page.route(
    `**/api/private/threads/${thread.id}/runs`,
    async (route) => {
      if (route.request().method() !== "POST") return route.continue();
      const request = route.request();
      expect(request.postDataJSON().taskId).toBe("AI-PRI-REFLECT-001");
      attempts.push({
        source: request.postDataJSON().sourceMessageId,
        key: request.headers()["idempotency-key"] ?? "",
      });
      await route.abort("failed");
    },
  );
  const firstMessage = page
    .locator("article")
    .filter({ hasText: "Fictional first source for Reflection." });
  await firstMessage.locator('summary[aria-label="Message actions"]').click();
  const firstAction = firstMessage.getByRole("button", {
    name: "Organize my thoughts",
  });
  await firstAction.click();
  await expect.poll(() => attempts.length).toBe(1);
  await expect(
    firstMessage.getByText("The reflection could not be confirmed.", {
      exact: false,
    }),
  ).toBeVisible();
  await expect(firstAction).toBeDisabled();
  await expect(
    firstMessage.getByText(
      "Checking messages does not confirm the reflection.",
    ),
  ).toBeVisible();
  const composer = page.getByLabel("Message your companion");
  await composer.fill("Fictional unsent draft while checking.");
  const check = firstMessage.getByRole("button", {
    name: "Check latest messages",
  });
  let headReads = 0;
  let signalRead = () => {};
  let releaseRead = () => {};
  const started = new Promise<void>((resolve) => {
    signalRead = resolve;
  });
  const release = new Promise<void>((resolve) => {
    releaseRead = resolve;
  });
  const headRoute = `**/api/private/threads/${thread.id}`;
  await page.route(headRoute, async (route) => {
    if (route.request().method() !== "GET") return route.continue();
    headReads += 1;
    signalRead();
    await release;
    await route.continue();
  });
  const read = page.waitForResponse(
    (response) =>
      response.request().method() === "GET" &&
      response.url().endsWith(`/api/private/threads/${thread.id}`),
  );
  await check.click();
  await started;
  const checking = firstMessage.getByRole("button", { name: "Checking…" });
  try {
    await expect(checking).toBeDisabled();
    await checking.evaluate((button: HTMLButtonElement) => button.click());
    expect(headReads).toBe(1);
  } finally {
    releaseRead();
  }
  expect((await read).status()).toBe(200);
  await page.unroute(headRoute);
  await expect(
    firstMessage.getByText("The reflection could not be confirmed.", {
      exact: false,
    }),
  ).toBeVisible();
  await expect(firstAction).toBeDisabled();
  await expect(composer).toHaveValue("Fictional unsent draft while checking.");
  expect(attempts).toHaveLength(1);
  await composer.fill("");
  const secondMessage = page
    .locator("article")
    .filter({ hasText: "Fictional second source for Reflection." });
  await secondMessage.locator('summary[aria-label="Message actions"]').click();
  await secondMessage
    .getByRole("button", { name: "Organize my thoughts" })
    .click();
  await expect.poll(() => attempts.length).toBe(2);
  expect(attempts.map((attempt) => attempt.source)).toEqual([
    first.messageId,
    second.messageId,
  ]);
  expect(attempts[0]?.key).toBeTruthy();
  expect(attempts[1]?.key).toBeTruthy();
  expect(attempts[1]?.key).not.toBe(attempts[0]?.key);
  await expect(firstAction).toBeDisabled();
  await page.getByRole("button", { name: "Conversation details" }).click();
  await page
    .getByRole("button", { name: "Archive conversation", exact: true })
    .click();
  await page
    .getByRole("group", { name: "Archive this conversation?" })
    .getByRole("button", { name: "Archive conversation" })
    .click();
  await expect(
    page.getByRole("heading", { name: "Archived conversation" }),
  ).toBeVisible();
  await expect(
    firstMessage.getByText("The reflection could not be confirmed.", {
      exact: false,
    }),
  ).toBeVisible();
  await expect(
    firstMessage.getByText("You can continue writing.", { exact: false }),
  ).toHaveCount(0);
});

test("[EMO-ACTIVE-063] a lost completed reply can be refreshed before a new source succeeds", async ({
  page,
}) => {
  await startSession(page, "Maya");
  await page.goto("/private");
  const attempts: Array<{
    source: string;
    key: string;
    status: number;
    runStatus: string | null;
  }> = [];
  await page.route("**/api/private/threads/*/runs", async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    const request = route.request();
    const response = await route.fetch();
    const result = await response.json();
    attempts.push({
      source: request.postDataJSON().sourceMessageId,
      key: request.headers()["idempotency-key"] ?? "",
      status: response.status(),
      runStatus:
        result.data?.conversationStatusRun?.status ??
        result.data?.latestRun?.status ??
        null,
    });
    if (attempts.length === 1) return route.abort("failed");
    await route.fulfill({ response });
  });
  const composer = page.getByLabel("Message your companion");
  await composer.fill("Fictional source whose completed response is lost.");
  await page.getByRole("button", { name: "Send privately" }).click();
  await expect(
    page.getByText(
      "The AI response may still be processing or could not be confirmed.",
      { exact: false },
    ),
  ).toBeVisible();
  expect(attempts).toHaveLength(1);
  expect(attempts[0]).toMatchObject({ status: 200, runStatus: "validated" });

  const nextText = "Fictional next source after the lost response.";
  await composer.fill(nextText);
  await page.getByRole("button", { name: "Send privately" }).click();
  await expect(
    page.getByText(
      "Your message was not sent because the conversation changed.",
      {
        exact: false,
      },
    ),
  ).toBeVisible();
  await expect(composer).toHaveValue(nextText);
  expect(attempts).toHaveLength(1);

  await expect(
    page.getByRole("button", { name: "Send privately" }),
  ).toBeDisabled();
  await page.getByRole("button", { name: "Review latest messages" }).click();
  expect(attempts).toHaveLength(1);
  await expect(composer).toHaveValue(nextText);
  await expect(
    page.getByRole("button", { name: "Check for updates" }),
  ).toHaveCount(0);
  await page.getByRole("button", { name: "Send privately" }).click();
  await expect(page.getByText(nextText, { exact: true })).toBeVisible();
  await expect.poll(() => attempts.length).toBe(2);
  expect(attempts[1]).toMatchObject({ status: 200, runStatus: "validated" });
  expect(attempts[1]?.source).not.toBe(attempts[0]?.source);
  expect(attempts[1]?.key).not.toBe(attempts[0]?.key);
});

test("[EMO-ACTIVE-063] an owner-safe Reflection 404 can check access without revealing stale content", async ({
  page,
  context,
}) => {
  await startSession(page, "Maya");
  const response = await context.request.post("/api/private/threads", {
    headers: { "Idempotency-Key": `reflection-check-thread-${Date.now()}` },
  });
  expect(response.status()).toBe(200);
  const thread = (await response.json()).data;
  const saved = await context.request.post(
    `/api/private/threads/${thread.id}/messages`,
    {
      data: {
        text: "Fictional owner-safe Reflection source.",
        clientMessageId: `reflection-check-message-${Date.now()}`,
        expectedThreadVersion: thread.version,
      },
    },
  );
  expect(saved.status()).toBe(200);
  await page.goto("/private");
  const privateDraft = "Fictional unsent Reflection check draft.";
  const privateComposer = page.locator("#private-message");
  await privateComposer.fill(privateDraft);
  let postCount = 0;
  await page.route(
    `**/api/private/threads/${thread.id}/runs`,
    async (route) => {
      if (route.request().method() !== "POST") return route.continue();
      postCount += 1;
      await route.fulfill({
        status: 404,
        json: {
          error: {
            code: "not_found",
            message: "The requested item was not found.",
          },
        },
      });
    },
  );
  const message = page
    .locator("article")
    .filter({ hasText: "Fictional owner-safe Reflection source." });
  await message.locator('summary[aria-label="Message actions"]').click();
  await message.getByRole("button", { name: "Organize my thoughts" }).click();
  await expect(
    message.getByText("The reflection could not be confirmed.", {
      exact: false,
    }),
  ).toBeVisible();
  await page.route(`**/api/private/threads/${thread.id}`, async (route) => {
    if (route.request().method() !== "GET") return route.continue();
    await route.fulfill({
      status: 401,
      json: {
        error: { code: "unauthenticated", message: "Sign in to continue." },
      },
    });
  });
  await message.getByRole("button", { name: "Check latest messages" }).click();
  await expect(
    page.getByRole("heading", { name: "Sign in to continue" }),
  ).toBeVisible();
  await expect(message).toBeHidden();
  await expect(privateComposer).toBeHidden();
  await expect(privateComposer).toHaveValue(privateDraft);
  expect(postCount).toBe(1);
});

for (const scenario of [
  "http_500",
  "http_408",
  "unauthenticated",
  "forbidden",
  "conflict",
  "invalid_body",
  "missing_receipt",
  "missing_outcome",
  "unknown_failure",
  "retryable_withheld",
  "timeout",
  "provider_error",
  "wrong_source",
  "safety_signal",
  "context_revoked",
  "provider_incomplete",
  "provider_attempt_terminal",
  "rate_limited",
] as const) {
  test(`[EMO-ACTIVE-063] Reflection ${scenario} uses the correct session hold`, async ({
    page,
    context,
  }) => {
    await startSession(page, "Maya");
    const threadResponse = await context.request.post("/api/private/threads", {
      headers: { "Idempotency-Key": `reflection-outcome-thread-${Date.now()}` },
    });
    expect(threadResponse.status()).toBe(200);
    const thread = (await threadResponse.json()).data;
    const humanResponse = await context.request.post(
      `/api/private/threads/${thread.id}/messages`,
      {
        data: {
          text: `Fictional Reflection outcome ${scenario}.`,
          clientMessageId: `reflection-outcome-message-${Date.now()}`,
          expectedThreadVersion: thread.version,
        },
      },
    );
    expect(humanResponse.status()).toBe(200);
    const human = (await humanResponse.json()).data;
    await page.goto("/private");
    const requests: Array<{ source: string; key: string }> = [];
    await page.route(
      `**/api/private/threads/${thread.id}/runs`,
      async (route) => {
        if (route.request().method() !== "POST") return route.continue();
        const request = route.request();
        expect(request.postDataJSON().taskId).toBe("AI-PRI-REFLECT-001");
        requests.push({
          source: request.postDataJSON().sourceMessageId,
          key: request.headers()["idempotency-key"] ?? "",
        });
        if (scenario === "unauthenticated") return route.fallback();
        if (scenario === "timeout") {
          return route.continue({
            headers: {
              ...request.headers(),
              "x-emorapy-fake-outcome": "timeout",
            },
          });
        }
        if (scenario === "invalid_body")
          return route.fulfill({
            status: 200,
            body: "not-json",
            contentType: "application/json",
          });
        if (
          scenario === "provider_error" ||
          scenario === "wrong_source" ||
          scenario === "missing_receipt" ||
          scenario === "missing_outcome" ||
          scenario === "unknown_failure" ||
          scenario === "retryable_withheld" ||
          scenario === "safety_signal" ||
          scenario === "context_revoked" ||
          scenario === "provider_incomplete" ||
          scenario === "provider_attempt_terminal"
        ) {
          const run = {
            id: "11111111-1111-4111-8111-111111111111",
            sourceMessageId:
              scenario === "wrong_source" ? "other-source" : human.messageId,
            taskId: "AI-PRI-REFLECT-001",
            status: "withheld",
            failureKind:
              scenario === "wrong_source"
                ? "provider_error"
                : scenario === "retryable_withheld"
                  ? "rate_limited"
                  : scenario === "unknown_failure"
                    ? "future_unknown_failure"
                    : scenario === "missing_receipt" ||
                        scenario === "missing_outcome"
                      ? "rate_limited"
                      : scenario,
            retryable: true,
          };
          return route.fulfill({
            status: 200,
            json: {
              data: {
                ...human.thread,
                ...(scenario === "context_revoked"
                  ? {
                      messages: human.thread.messages.map(
                        (item: { id: string }) =>
                          item.id === human.messageId
                            ? {
                                ...item,
                                futureModelUseState: "withdrawn",
                                canStructure: false,
                              }
                            : item,
                      ),
                    }
                  : {}),
                latestRun: run,
                ...(scenario === "missing_outcome"
                  ? {}
                  : { operationOutcome: run }),
              },
              ...(scenario === "missing_receipt"
                ? {}
                : {
                    receipt: {
                      operationId: run.id,
                      commandType: "private_reflection.run",
                      targetId: thread.id,
                      idempotencyStatus: "created",
                    },
                  }),
            },
          });
        }
        const status =
          scenario === "http_500"
            ? 500
            : scenario === "http_408"
              ? 408
              : scenario === "forbidden"
                ? 403
                : scenario === "conflict"
                  ? 409
                  : 429;
        const code =
          scenario === "conflict"
            ? "conflict"
            : scenario === "forbidden"
              ? "forbidden"
              : scenario === "rate_limited"
                ? "rate_limited"
                : "internal_failure";
        await route.fulfill({
          status,
          json: {
            error: {
              code,
              message:
                scenario === "forbidden"
                  ? "This action is not available."
                  : "Fictional Reflection failure.",
            },
          },
        });
      },
    );
    const message = page
      .locator("article")
      .filter({ hasText: `Fictional Reflection outcome ${scenario}.` });
    await message.locator('summary[aria-label="Message actions"]').click();
    const action = message.getByRole("button", {
      name: "Organize my thoughts",
    });
    if (scenario === "unauthenticated") {
      await page
        .getByLabel("Message your companion")
        .fill("Unsent fictional draft.");
      await context.clearCookies();
    }
    const authResponse =
      scenario === "unauthenticated"
        ? page.waitForResponse(
            (response) =>
              response
                .url()
                .endsWith(`/api/private/threads/${thread.id}/runs`) &&
              response.request().method() === "POST",
          )
        : null;
    await action.click();
    await expect.poll(() => requests.length).toBe(1);
    if (scenario === "unauthenticated") {
      const response = await authResponse!;
      expect(response.status()).toBe(401);
      expectCapturedSessionDenial(page, response);
      await expect(
        page.getByRole("heading", { name: "Sign in to continue" }),
      ).toBeVisible();
      await expect(message).toBeHidden();
      const composer = page.locator("#private-message");
      await expect(composer).toBeHidden();
      await expect(composer).toHaveValue("Unsent fictional draft.");
      expect(requests).toHaveLength(1);
    } else if (
      scenario === "rate_limited" ||
      scenario === "retryable_withheld"
    ) {
      await expect(message.getByRole("status")).toContainText(
        "The reflection was not completed.",
      );
      await expect(action).toBeEnabled();
      await action.click();
      await expect.poll(() => requests.length).toBe(2);
      expect(requests[1]?.source).toBe(requests[0]?.source);
      if (scenario === "rate_limited")
        expect(requests[1]?.key).toBe(requests[0]?.key);
      else expect(requests[1]?.key).not.toBe(requests[0]?.key);
    } else {
      const unavailable = [
        "safety_signal",
        "context_revoked",
        "provider_incomplete",
        "provider_attempt_terminal",
      ].includes(scenario);
      const notice = message
        .getByRole("status")
        .filter({ hasText: "The reflection" });
      await expect(notice).toContainText(
        unavailable
          ? "The reflection is unavailable."
          : "The reflection could not be confirmed.",
      );
      await expect(notice).toContainText("You can continue writing.");
      await expect(notice).not.toContainText("safety");
      if (scenario === "context_revoked") {
        await expect(message.getByText("Not used for future AI")).toBeVisible();
        await expect(action).toHaveCount(0);
      } else await expect(action).toBeDisabled();
      if (scenario === "forbidden")
        await expect(
          page.getByText("This action is not available."),
        ).toBeVisible();
      expect(requests).toHaveLength(1);
      if (scenario === "provider_attempt_terminal") {
        await page
          .getByRole("button", { name: "Conversation details" })
          .click();
        await page
          .getByRole("button", { name: "Archive conversation", exact: true })
          .click();
        await page
          .getByRole("group", { name: "Archive this conversation?" })
          .getByRole("button", { name: "Archive conversation" })
          .click();
        await expect(
          page.getByRole("heading", { name: "Archived conversation" }),
        ).toBeVisible();
        await expect(notice).toHaveText("The reflection is unavailable.");
      }
    }
  });
}

test("[EMO-ACTIVE-063] a confirmed Reflection permits a later explicit action with a new key", async ({
  page,
  context,
}) => {
  await startSession(page, "Maya");
  const threadResponse = await context.request.post("/api/private/threads", {
    headers: { "Idempotency-Key": `reflection-confirmed-thread-${Date.now()}` },
  });
  expect(threadResponse.status()).toBe(200);
  const thread = (await threadResponse.json()).data;
  const humanResponse = await context.request.post(
    `/api/private/threads/${thread.id}/messages`,
    {
      data: {
        text: "Fictional source for a confirmed Reflection.",
        clientMessageId: `reflection-confirmed-message-${Date.now()}`,
        expectedThreadVersion: thread.version,
      },
    },
  );
  expect(humanResponse.status()).toBe(200);
  const human = (await humanResponse.json()).data;
  await page.goto("/private");
  const attempts: Array<{
    source: string;
    key: string;
    status: number;
    runStatus: string;
  }> = [];
  await page.route(
    `**/api/private/threads/${thread.id}/runs`,
    async (route) => {
      if (route.request().method() !== "POST") return route.continue();
      const request = route.request();
      const response = await route.fetch();
      const result = await response.json();
      attempts.push({
        source: request.postDataJSON().sourceMessageId,
        key: request.headers()["idempotency-key"] ?? "",
        status: response.status(),
        runStatus: result.data?.latestRun?.status ?? "missing",
      });
      await route.fulfill({ response });
    },
  );
  const message = page
    .locator("article")
    .filter({ hasText: "Fictional source for a confirmed Reflection." });
  await message.locator('summary[aria-label="Message actions"]').click();
  const action = message.getByRole("button", { name: "Organize my thoughts" });
  await action.click();
  await expect.poll(() => attempts.length).toBe(1);
  await expect(action).toBeEnabled();
  await expect(message.getByRole("status")).toHaveCount(0);
  await action.click();
  await expect.poll(() => attempts.length).toBe(2);
  expect(attempts.map((attempt) => attempt.source)).toEqual([
    human.messageId,
    human.messageId,
  ]);
  expect(
    attempts.map((attempt) => [attempt.status, attempt.runStatus]),
  ).toEqual([
    [200, "validated"],
    [200, "validated"],
  ]);
  expect(attempts[0]?.key).toBeTruthy();
  expect(attempts[1]?.key).toBeTruthy();
  expect(attempts[0]?.key).not.toBe(attempts[1]?.key);
});

test("[EMO-ACTIVE-063] Reflection replay accepts the requested old source while latestRun is newer", async ({
  page,
  context,
}) => {
  await startSession(page, "Maya");
  const threadResponse = await context.request.post("/api/private/threads", {
    headers: { "Idempotency-Key": `reflection-replay-thread-${Date.now()}` },
  });
  expect(threadResponse.status()).toBe(200);
  const thread = (await threadResponse.json()).data;
  const firstResponse = await context.request.post(
    `/api/private/threads/${thread.id}/messages`,
    {
      data: {
        text: "Fictional earlier Reflection source.",
        clientMessageId: `reflection-replay-first-${Date.now()}`,
        expectedThreadVersion: thread.version,
      },
    },
  );
  expect(firstResponse.status()).toBe(200);
  const first = (await firstResponse.json()).data;
  const firstKey = `reflection-replay-key-${Date.now()}`;
  const firstRun = await context.request.post(
    `/api/private/threads/${thread.id}/runs`,
    {
      headers: { "Idempotency-Key": firstKey },
      data: { taskId: "AI-PRI-REFLECT-001", sourceMessageId: first.messageId },
    },
  );
  expect(firstRun.status()).toBe(200);
  const firstData = await firstRun.json();
  const secondResponse = await context.request.post(
    `/api/private/threads/${thread.id}/messages`,
    {
      data: {
        text: "Fictional newer Reflection source.",
        clientMessageId: `reflection-replay-second-${Date.now()}`,
        expectedThreadVersion: firstData.data.version,
      },
    },
  );
  expect(secondResponse.status()).toBe(200);
  const second = (await secondResponse.json()).data;
  const secondRun = await context.request.post(
    `/api/private/threads/${thread.id}/runs`,
    {
      headers: { "Idempotency-Key": `reflection-replay-newer-${Date.now()}` },
      data: { taskId: "AI-PRI-REFLECT-001", sourceMessageId: second.messageId },
    },
  );
  expect(secondRun.status()).toBe(200);
  await page.goto("/private");
  let replayChecked = false;
  await page.route(
    `**/api/private/threads/${thread.id}/runs`,
    async (route) => {
      const request = route.request();
      if (request.method() !== "POST") return route.continue();
      const response = await route.fetch({
        headers: { ...request.headers(), "idempotency-key": firstKey },
      });
      const result = await response.json();
      expect(response.status()).toBe(200);
      expect(result.receipt.operationId).toBe(firstData.receipt.operationId);
      expect(result.receipt.idempotencyStatus).toBe("replayed");
      expect(result.data.operationOutcome.sourceMessageId).toBe(
        first.messageId,
      );
      expect(result.data.latestRun.sourceMessageId).toBe(second.messageId);
      replayChecked = true;
      await route.fulfill({ response });
    },
  );
  const message = page
    .locator("article")
    .filter({ hasText: "Fictional earlier Reflection source." });
  await message.locator('summary[aria-label="Message actions"]').click();
  const action = message.getByRole("button", { name: "Organize my thoughts" });
  await action.click();
  await expect.poll(() => replayChecked).toBe(true);
  await expect(action).toBeEnabled();
  await expect(message.getByRole("status")).toHaveCount(0);
});
