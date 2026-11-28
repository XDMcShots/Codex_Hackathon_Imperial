import {
  captureSessionDenials,
  expectCapturedSessionDenial,
} from "./support/capture-session-denial";
import { test } from "./support/isolated-fictional-app";
import { expect, type BrowserContext, type Page } from "@playwright/test";
import { parseTestDatabaseEnvironment } from "../../src/server/config/database-environment";
import { parseDemoSessionEnvironment } from "../../src/server/config/demo-session-environment";
import { createDatabaseConnection } from "../../src/server/data/database";
import { createDemoSessionService } from "../../src/server/auth/demo-session-service";
import {
  sessionCookieName,
  signSessionReference,
} from "../../src/server/auth/session-cookie";
import { attestTestDatabaseTarget } from "../../scripts/database/postgresql-major-attestation";

import { startSession } from "./support/active-room";

test.beforeEach(async ({ page }) => {
  await captureSessionDenials(page);
});

async function setupUnconfirmedReadback(
  page: Page,
  context: BrowserContext,
  label: string,
) {
  await startSession(page, "Maya");
  const created = await context.request.post("/api/private/threads", {
    headers: { "Idempotency-Key": `readback-${label}-${Date.now()}` },
  });
  expect(created.status()).toBe(200);
  const thread = (await created.json()).data;
  const sourceText = `Fictional saved readback source ${label}.`;
  const saved = await context.request.post(
    `/api/private/threads/${thread.id}/messages`,
    {
      data: {
        text: sourceText,
        clientMessageId: `readback-${label}-${Date.now()}`,
        expectedThreadVersion: thread.version,
      },
    },
  );
  expect(saved.status()).toBe(200);
  const sourceId = (await saved.json()).data.messageId as string;
  await page.goto("/private");
  await expect(page.getByText(sourceText)).toBeVisible();
  const runPath = `**/api/private/threads/${thread.id}/runs`;
  let setupPosts = 0;
  await page.route(runPath, async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    setupPosts += 1;
    expect(route.request().postDataJSON().sourceMessageId).toBe(sourceId);
    await route.fulfill({
      status: 409,
      json: {
        error: {
          code: "conflict",
          message: "The action conflicts with current state.",
        },
      },
    });
  });
  await page.getByRole("button", { name: "Retry response" }).click();
  await expect(
    page.getByRole("button", { name: "Check for updates" }),
  ).toBeVisible();
  expect(setupPosts).toBe(1);
  await page.unroute(runPath);
  return { threadId: thread.id as string, sourceId, sourceText };
}

test("[EMO-ACTIVE-063] actual unauthenticated check hides the current Private snapshot", async ({
  page,
  context,
  browser,
  baseURL,
}) => {
  if (!baseURL) throw new Error("An isolated loopback test URL is required.");
  const observer = await browser.newContext({ baseURL });
  try {
    await startSession(await observer.newPage(), "Maya");
    const { threadId, sourceId, sourceText } = await setupUnconfirmedReadback(
      page,
      context,
      "check-401",
    );
    await page
      .getByLabel("Message your companion")
      .fill("Unsent fictional draft.");
    let posts = 0;
    page.on("request", (request) => {
      if (
        request.method() === "POST" &&
        new URL(request.url()).pathname ===
          `/api/private/threads/${threadId}/runs`
      )
        posts += 1;
    });
    await context.clearCookies();
    const responsePromise = page.waitForResponse(
      (response) =>
        response.request().method() === "GET" &&
        new URL(response.url()).pathname === `/api/private/threads/${threadId}`,
    );
    await page.getByRole("button", { name: "Check for updates" }).click();
    const response = await responsePromise;
    expect(response.status()).toBe(401);
    expectCapturedSessionDenial(page, response);
    await expect(
      page.getByRole("heading", { name: "Sign in to continue" }),
    ).toBeVisible();
    await expect(page.getByText(sourceText)).toBeHidden();
    const composer = page.getByLabel("Message your companion");
    await expect(composer).toBeHidden();
    await expect(composer).toHaveValue("Unsent fictional draft.");
    await expect(composer.locator("xpath=ancestor::div[@inert]")).toHaveCount(
      1,
    );
    expect(posts).toBe(0);
    const readback = await observer.request.get(
      `/api/private/threads/${threadId}`,
    );
    expect(readback.status()).toBe(200);
    expect((await readback.json()).data.messages).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: sourceId, content: sourceText }),
      ]),
    );
  } finally {
    await observer.close();
  }
});

for (const listStatus of [401, 500] as const) {
  test(`[EMO-ACTIVE-063] empty Private thread list refresh ${listStatus} handles the first message correctly`, async ({
    page,
    context,
    browser,
    baseURL,
    isolatedFixture,
  }) => {
    if (!baseURL) throw new Error("An isolated loopback test URL is required.");
    const databaseEnvironment = parseTestDatabaseEnvironment({
      ...process.env,
      DEMO_FIXTURE_NAMESPACE: isolatedFixture.namespace,
    });
    await attestTestDatabaseTarget(databaseEnvironment.DATABASE_URL);
    const environment = parseDemoSessionEnvironment({
      ...process.env,
      APP_BASE_URL: isolatedFixture.origin,
      DEMO_FIXTURE_NAMESPACE: isolatedFixture.namespace,
    });
    const connection = createDatabaseConnection(databaseEnvironment);
    const observer = await browser.newContext({ baseURL });
    try {
      // Each run gets a distinct fictional principal, so no prior test's
      // conversation is archived or removed to manufacture an empty state.
      const session = await createDemoSessionService({
        database: connection.database,
        environment,
      }).replaceReviewerRunSession(null, "daniel");
      const cookie = {
        name: sessionCookieName,
        value: signSessionReference(
          session.sessionId,
          environment.APP_ENV,
          environment.SESSION_SIGNING_SECRET,
        ),
        url: baseURL,
        httpOnly: true,
        sameSite: "Lax" as const,
      };
      await context.addCookies([cookie]);
      await observer.addCookies([cookie]);
      const initialList = await context.request.get(
        "/api/private/threads?status=all",
      );
      expect(initialList.status()).toBe(200);
      expect((await initialList.json()).data.threads).toHaveLength(0);
      await page.goto("/private");
      const draft = "Fictional first Private message after empty entry.";
      await page.getByLabel("Message your companion").fill(draft);

      let threadId = "";
      let threadPosts = 0;
      let messagePosts = 0;
      let runPosts = 0;
      page.on("request", (request) => {
        const path = new URL(request.url()).pathname;
        if (request.method() !== "POST") return;
        if (/^\/api\/private\/threads\/[^/]+\/messages$/.test(path))
          messagePosts += 1;
        if (/^\/api\/private\/threads\/[^/]+\/runs$/.test(path)) runPosts += 1;
      });
      await page.route("**/api/private/threads", async (route) => {
        if (route.request().method() !== "POST") return route.continue();
        threadPosts += 1;
        const response = await route.fetch();
        expect(response.status()).toBe(200);
        threadId = (await response.json()).data.id as string;
        if (listStatus === 401) await context.clearCookies();
        await route.fulfill({ response });
      });
      if (listStatus === 500) {
        await page.route(
          (url) =>
            url.pathname === "/api/private/threads" &&
            url.searchParams.get("status") === "all",
          (route) =>
            route.fulfill({
              status: 500,
              json: { error: { message: "Fictional list failure." } },
            }),
        );
      }
      const listResponse = page.waitForResponse((response) => {
        const url = new URL(response.url());
        return (
          response.request().method() === "GET" &&
          url.pathname === "/api/private/threads" &&
          url.searchParams.get("status") === "all"
        );
      });
      await page.getByRole("button", { name: "Send privately" }).click();
      const list = await listResponse;
      expect(list.status()).toBe(listStatus);
      expect(threadId).toBeTruthy();
      expect(threadPosts).toBe(1);
      if (listStatus === 401) {
        expectCapturedSessionDenial(page, list);
        await expect(page.locator('section[role="alert"]')).toContainText(
          "Sign in to continue",
        );
        await expect(
          page.getByLabel("Message your companion"),
        ).not.toBeVisible();
        await expect(
          page
            .locator("div[hidden][inert]")
            .filter({ has: page.getByLabel("Message your companion") }),
        ).toHaveCount(1);
        expect(messagePosts).toBe(0);
        expect(runPosts).toBe(0);
      } else {
        await expect(
          page.getByText(
            "Your conversation was returned, but its history could not be confirmed.",
          ),
        ).toBeVisible();
        await expect(page.getByLabel("Original unsent message")).toHaveValue(
          draft,
        );
        await expect(
          page.getByRole("button", { name: "Send privately" }),
        ).toBeDisabled();
        expect(messagePosts).toBe(0);
        expect(runPosts).toBe(0);
      }
      const readback = await observer.request.get(
        `/api/private/threads/${threadId}`,
      );
      expect(readback.status()).toBe(200);
      const messages = (await readback.json()).data.messages;
      expect(messages).toHaveLength(0);
    } finally {
      await observer.close();
      await connection.close();
    }
  });
}

test("[EMO-ACTIVE-063] actual unauthenticated thread-list refresh hides the newly started Private snapshot", async ({
  page,
  context,
  browser,
  baseURL,
}) => {
  if (!baseURL) throw new Error("An isolated loopback test URL is required.");
  const observer = await browser.newContext({ baseURL });
  try {
    await startSession(await observer.newPage(), "Maya");
    await startSession(page, "Maya");
    const created = await context.request.post("/api/private/threads", {
      headers: { "Idempotency-Key": `readback-new-thread-${Date.now()}` },
    });
    expect(created.status()).toBe(200);
    const thread = (await created.json()).data;
    const sourceText =
      "Fictional saved source before starting a new conversation.";
    const saved = await context.request.post(
      `/api/private/threads/${thread.id}/messages`,
      {
        data: {
          text: sourceText,
          clientMessageId: `readback-new-thread-${Date.now()}`,
          expectedThreadVersion: thread.version,
        },
      },
    );
    expect(saved.status()).toBe(200);
    const sourceId = (await saved.json()).data.messageId as string;
    await page.goto("/private");
    await expect(page.getByText(sourceText)).toBeVisible();

    let newThreadId = "";
    let lifecyclePosts = 0;
    let runPosts = 0;
    page.on("request", (request) => {
      const path = new URL(request.url()).pathname;
      if (request.method() === "POST" && path.endsWith("/runs")) runPosts += 1;
    });
    await page.route("**/api/private/threads", async (route) => {
      if (route.request().method() !== "POST") return route.continue();
      expect(route.request().postDataJSON().command).toBe("new_conversation");
      lifecyclePosts += 1;
      const response = await route.fetch();
      expect(response.status()).toBe(200);
      newThreadId = (await response.json()).data.id as string;
      await context.clearCookies();
      await route.fulfill({ response });
    });
    await page
      .getByRole("button", { name: "Conversation details", exact: true })
      .click();
    await page
      .getByRole("dialog", { name: "Conversation details", exact: true })
      .getByRole("button", { name: "New conversation", exact: true })
      .click();
    const listResponse = page.waitForResponse((response) => {
      const url = new URL(response.url());
      return (
        response.request().method() === "GET" &&
        url.pathname === "/api/private/threads" &&
        url.searchParams.get("status") === "all"
      );
    });
    await page.getByRole("button", { name: "Start new conversation" }).click();
    const response = await listResponse;
    expect(response.status()).toBe(401);
    expectCapturedSessionDenial(page, response);
    await expect(page.locator('section[role="alert"]')).toContainText(
      "Sign in to continue",
    );
    await expect(page.getByText(sourceText)).not.toBeVisible();
    await expect(page.getByLabel("Message your companion")).not.toBeVisible();
    expect(newThreadId).toBeTruthy();
    expect(newThreadId).not.toBe(thread.id);
    expect(lifecyclePosts).toBe(1);
    expect(runPosts).toBe(0);

    const newThread = await observer.request.get(
      `/api/private/threads/${newThreadId}`,
    );
    expect(newThread.status()).toBe(200);
    expect((await newThread.json()).data).toMatchObject({
      id: newThreadId,
      status: "active",
    });
    const previous = await observer.request.get(
      `/api/private/threads/${thread.id}`,
    );
    expect(previous.status()).toBe(200);
    expect((await previous.json()).data).toMatchObject({
      status: "archived",
      messages: expect.arrayContaining([
        expect.objectContaining({ id: sourceId, content: sourceText }),
      ]),
    });
  } finally {
    await observer.close();
  }
});

test("[EMO-ACTIVE-063] actual unauthenticated AI activity read hides the current Private snapshot", async ({
  page,
  context,
  browser,
  baseURL,
}) => {
  if (!baseURL) throw new Error("An isolated loopback test URL is required.");
  const observer = await browser.newContext({ baseURL });
  try {
    await startSession(await observer.newPage(), "Maya");
    await startSession(page, "Maya");
    const created = await context.request.post("/api/private/threads", {
      headers: { "Idempotency-Key": `readback-activity-${Date.now()}` },
    });
    expect(created.status()).toBe(200);
    const thread = (await created.json()).data;
    const sourceText = "Fictional saved AI activity readback source.";
    const saved = await context.request.post(
      `/api/private/threads/${thread.id}/messages`,
      {
        data: {
          text: sourceText,
          clientMessageId: `readback-activity-${Date.now()}`,
          expectedThreadVersion: thread.version,
        },
      },
    );
    expect(saved.status()).toBe(200);
    const sourceId = (await saved.json()).data.messageId as string;
    await page.goto("/private");
    await expect(page.getByText(sourceText)).toBeVisible();
    await page
      .getByLabel("Message your companion")
      .fill("Unsent fictional activity draft.");
    let posts = 0;
    const path = `/api/private/threads/${thread.id}/runs`;
    page.on("request", (request) => {
      if (
        request.method() === "POST" &&
        new URL(request.url()).pathname === path
      )
        posts += 1;
    });
    await context.clearCookies();
    const responsePromise = page.waitForResponse(
      (response) =>
        response.request().method() === "GET" &&
        new URL(response.url()).pathname === path,
    );
    await page
      .getByRole("button", { name: "AI activity", exact: true })
      .click();
    const response = await responsePromise;
    expect(response.status()).toBe(401);
    expectCapturedSessionDenial(page, response);
    await expect(
      page.getByRole("heading", { name: "Sign in to continue" }),
    ).toBeVisible();
    await expect(page.getByText(sourceText)).toBeHidden();
    const composer = page.getByLabel("Message your companion");
    await expect(composer).toBeHidden();
    await expect(composer).toHaveValue("Unsent fictional activity draft.");
    await expect(composer.locator("xpath=ancestor::div[@inert]")).toHaveCount(
      1,
    );
    await expect(
      page.getByRole("dialog", { name: "AI activity", exact: true }),
    ).toHaveCount(0);
    expect(posts).toBe(0);
    const readback = await observer.request.get(
      `/api/private/threads/${thread.id}`,
    );
    expect(readback.status()).toBe(200);
    expect((await readback.json()).data.messages).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: sourceId, content: sourceText }),
      ]),
    );
  } finally {
    await observer.close();
  }
});

test("[EMO-ACTIVE-063] actual unauthenticated older-page read hides the current Private snapshot", async ({
  page,
  context,
  browser,
  baseURL,
}) => {
  test.setTimeout(120_000);
  if (!baseURL) throw new Error("An isolated loopback test URL is required.");
  const observer = await browser.newContext({ baseURL });
  try {
    await startSession(await observer.newPage(), "Maya");
    await startSession(page, "Maya");
    const created = await context.request.post("/api/private/threads", {
      headers: { "Idempotency-Key": `readback-older-${Date.now()}` },
    });
    expect(created.status()).toBe(200);
    const thread = (await created.json()).data;
    let version = thread.version;
    let sourceId = "";
    const sourceText = "Fictional saved latest pagination source.";
    for (let index = 0; index < 51; index += 1) {
      const saved = await context.request.post(
        `/api/private/threads/${thread.id}/messages`,
        {
          data: {
            text:
              index === 50
                ? sourceText
                : `Fictional pagination source ${index}.`,
            clientMessageId: `readback-older-${Date.now()}-${index}`,
            expectedThreadVersion: version,
          },
        },
      );
      expect(saved.status()).toBe(200);
      const result = (await saved.json()).data;
      version = result.thread.version;
      if (index === 50) sourceId = result.messageId;
    }
    await page.goto("/private");
    await expect(page.getByText(sourceText)).toBeVisible();
    await page
      .getByLabel("Message your companion")
      .fill("Unsent fictional pagination draft.");
    const older = page.getByRole("button", { name: "Load older messages" });
    await expect(older).toBeVisible();
    let posts = 0;
    page.on("request", (request) => {
      if (
        request.method() === "POST" &&
        new URL(request.url()).pathname ===
          `/api/private/threads/${thread.id}/runs`
      )
        posts += 1;
    });
    await context.clearCookies();
    const responsePromise = page.waitForResponse((response) => {
      const url = new URL(response.url());
      return (
        response.request().method() === "GET" &&
        url.pathname === `/api/private/threads/${thread.id}` &&
        url.searchParams.has("cursor")
      );
    });
    await older.click();
    const response = await responsePromise;
    expect(response.status()).toBe(401);
    expectCapturedSessionDenial(page, response);
    await expect(
      page.getByRole("heading", { name: "Sign in to continue" }),
    ).toBeVisible();
    await expect(page.getByText(sourceText)).toBeHidden();
    const composer = page.getByLabel("Message your companion");
    await expect(composer).toBeHidden();
    await expect(composer).toHaveValue("Unsent fictional pagination draft.");
    await expect(composer.locator("xpath=ancestor::div[@inert]")).toHaveCount(
      1,
    );
    expect(posts).toBe(0);
    const readback = await observer.request.get(
      `/api/private/threads/${thread.id}`,
    );
    expect(readback.status()).toBe(200);
    expect((await readback.json()).data.messages).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: sourceId, content: sourceText }),
      ]),
    );
  } finally {
    await observer.close();
  }
});

for (const status of [403, 500] as const) {
  test(`[EMO-ACTIVE-063] readback ${status} preserves the previously authorized Private snapshot`, async ({
    page,
    context,
  }) => {
    const { threadId, sourceText } = await setupUnconfirmedReadback(
      page,
      context,
      `control-${status}`,
    );
    const composer = page.getByLabel("Message your companion");
    await composer.fill("Unsent fictional readback control draft.");
    let posts = 0;
    page.on("request", (request) => {
      if (
        request.method() === "POST" &&
        new URL(request.url()).pathname ===
          `/api/private/threads/${threadId}/runs`
      )
        posts += 1;
    });
    await page.route(`**/api/private/threads/${threadId}`, async (route) => {
      if (route.request().method() !== "GET") return route.continue();
      await route.fulfill({
        status,
        json: { error: { message: `Fictional readback ${status}.` } },
      });
    });
    await page.getByRole("button", { name: "Check for updates" }).click();
    await expect(page.getByText(`Fictional readback ${status}.`)).toBeVisible();
    await expect(page.getByText(sourceText)).toBeVisible();
    await expect(composer).toHaveValue(
      "Unsent fictional readback control draft.",
    );
    expect(posts).toBe(0);
  });
}

test("[EMO-ACTIVE-062] a persisted claimed operation is not retried and can be checked", async ({
  page,
  context,
  isolatedFixture,
}) => {
  const environment = parseTestDatabaseEnvironment({
    ...process.env,
    DEMO_FIXTURE_NAMESPACE: isolatedFixture.namespace,
  });
  await attestTestDatabaseTarget(environment.DATABASE_URL);
  const connection = createDatabaseConnection(environment);
  try {
    await startSession(page, "Maya");
    const response = await context.request.post("/api/private/threads", {
      headers: { "Idempotency-Key": `claimed-thread-${Date.now()}` },
    });
    expect(response.status()).toBe(200);
    const thread = (await response.json()).data;
    const saved = await context.request.post(
      `/api/private/threads/${thread.id}/messages`,
      {
        data: {
          text: "This fictional claimed message remains saved.",
          clientMessageId: `claimed-message-${Date.now()}`,
          expectedThreadVersion: thread.version,
        },
      },
    );
    expect(saved.status()).toBe(200);
    const human = (await saved.json()).data;
    // Simulate an interrupted claim in the isolated fictional Test DB; this is
    // not a real process-crash or provider-delivery test.
    const claimed = await connection.pool.query(
      `update private_model_runs set started_at = now(), idempotency_key = $1, input_manifest_hash = $4 where source_message_id = $2 and fixture_namespace = $3 and failure_kind = 'pending_execution' and started_at is null returning id`,
      [
        "browser-claimed-key",
        human.messageId,
        environment.DEMO_FIXTURE_NAMESPACE,
        "0".repeat(64),
      ],
    );
    expect(claimed.rowCount).toBe(1);
    const duplicate = await context.request.post(
      `/api/private/threads/${thread.id}/runs`,
      {
        headers: { "Idempotency-Key": "browser-claimed-key" },
        data: { sourceMessageId: human.messageId },
      },
    );
    expect(duplicate.status()).toBe(409);
    expect((await duplicate.json()).error.code).toBe("conflict");
    await page.goto("/private");
    await expect(
      page.getByText("This fictional claimed message remains saved."),
    ).toBeVisible();
    await expect(
      page.getByText(
        "The AI response may still be processing or could not be confirmed.",
        { exact: false },
      ),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Retry response" }),
    ).toHaveCount(0);
    const finished = await connection.pool.query(
      `update private_model_runs set failure_kind = 'rate_limited', completed_at = now() where id = $1 and fixture_namespace = $2 and failure_kind = 'pending_execution' returning id`,
      [claimed.rows[0].id, environment.DEMO_FIXTURE_NAMESPACE],
    );
    expect(finished.rowCount).toBe(1);
    await page.getByRole("button", { name: "Check for updates" }).click();
    await expect(
      page.getByRole("button", { name: "Retry response" }),
    ).toBeVisible();
  } finally {
    await connection.close();
  }
});

test("[EMO-ACTIVE-062] unknown delivery preserves the message and does not offer a duplicate retry", async ({
  page,
  context,
}) => {
  await startSession(page, "Maya");
  const threadResponse = await context.request.post("/api/private/threads", {
    headers: { "Idempotency-Key": `unknown-thread-${Date.now()}` },
  });
  expect(threadResponse.status()).toBe(200);
  const thread = (await threadResponse.json()).data;
  const humanResponse = await context.request.post(
    `/api/private/threads/${thread.id}/messages`,
    {
      data: {
        text: "This fictional message stays saved.",
        clientMessageId: `unknown-message-${Date.now()}`,
        expectedThreadVersion: thread.version,
      },
    },
  );
  expect(humanResponse.status()).toBe(200);
  const human = (await humanResponse.json()).data;
  const runPath = `/api/private/threads/${thread.id}/runs`;
  const key = `unknown-run-${Date.now()}`;
  const runOptions = {
    headers: {
      "Idempotency-Key": key,
      "X-Emorapy-Fake-Outcome": "timeout",
    },
    data: { sourceMessageId: human.messageId },
  };
  const first = await context.request.post(runPath, runOptions);
  expect(first.status()).toBe(200);
  const firstResult = await first.json();
  expect(firstResult.data.latestRun).toMatchObject({
    status: "withheld",
    failureKind: "delivery_unknown",
    retryable: false,
  });

  const replay = await context.request.post(runPath, runOptions);
  expect(replay.status()).toBe(200);
  expect((await replay.json()).receipt).toMatchObject({
    operationId: firstResult.receipt.operationId,
    idempotencyStatus: "replayed",
  });
  const newKey = await context.request.post(runPath, {
    ...runOptions,
    headers: { ...runOptions.headers, "Idempotency-Key": `${key}-new` },
  });
  expect(newKey.status()).toBe(503);
  expect((await newKey.json()).error.code).toBe("delivery_unknown");

  await page.goto("/private");
  await expect(
    page.getByText("This fictional message stays saved."),
  ).toBeVisible();
  await expect(page.getByText("Your message is saved.")).toBeVisible();
  await expect(
    page.getByText("The conversation response could not be confirmed.", {
      exact: false,
    }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Retry response" }),
  ).toHaveCount(0);
  const composer = page.getByLabel("Message your companion");
  await composer.fill("I can continue with a new message.");
  await page.getByRole("button", { name: "Send privately" }).click();
  await expect(
    page.getByText("I can continue with a new message.", { exact: true }),
  ).toBeVisible();
});

test("[EMO-ACTIVE-062] conflict remains uncertain until a successful current readback", async ({
  page,
  context,
}) => {
  await startSession(page, "Maya");
  const threadResponse = await context.request.post("/api/private/threads", {
    headers: { "Idempotency-Key": `conflict-thread-${Date.now()}` },
  });
  expect(threadResponse.status()).toBe(200);
  const thread = (await threadResponse.json()).data;
  const humanResponse = await context.request.post(
    `/api/private/threads/${thread.id}/messages`,
    {
      data: {
        text: "This fictional pending message remains saved.",
        clientMessageId: `conflict-message-${Date.now()}`,
        expectedThreadVersion: thread.version,
      },
    },
  );
  expect(humanResponse.status()).toBe(200);
  const human = (await humanResponse.json()).data;
  await page.goto("/private");
  await expect(
    page.getByText("This fictional pending message remains saved."),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Retry response" }),
  ).toBeVisible();

  let runRequests = 0;
  await page.route(
    `**/api/private/threads/${thread.id}/runs`,
    async (route) => {
      if (route.request().method() !== "POST") return route.continue();
      runRequests += 1;
      await route.fulfill({
        status: 409,
        json: {
          error: {
            code: "conflict",
            message: "The action conflicts with current state.",
          },
        },
      });
    },
  );
  await page.getByRole("button", { name: "Retry response" }).click();
  await expect(
    page.getByText(
      "The AI response may still be processing or could not be confirmed.",
      { exact: false },
    ),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Retry response" }),
  ).toHaveCount(0);
  await expect(
    page.getByText(
      "Checking loads the latest messages; earlier messages can be loaded again.",
    ),
  ).toBeVisible();

  let readCount = 0;
  let signalRead: () => void = () => {};
  let releaseRead: () => void = () => {};
  const readStarted = new Promise<void>((resolve) => {
    signalRead = resolve;
  });
  const readRelease = new Promise<void>((resolve) => {
    releaseRead = resolve;
  });
  const originalRun =
    human.thread.conversationStatusRun ?? human.thread.latestRun;
  expect(originalRun).not.toBeNull();
  await page.route(`**/api/private/threads/${thread.id}`, async (route) => {
    if (route.request().method() !== "GET") return route.continue();
    readCount += 1;
    if (readCount === 1) {
      await route.fulfill({
        status: 503,
        json: { error: { message: "Fictional readback failure." } },
      });
      return;
    }
    if (readCount === 2) {
      signalRead();
      await readRelease;
    }
    const run =
      readCount === 2
        ? {
            ...originalRun,
            failureKind: "pending_execution",
            pendingClaimed: true,
            retryable: false,
          }
        : {
            ...originalRun,
            failureKind: "rate_limited",
            pendingClaimed: undefined,
            retryable: true,
          };
    await route.fulfill({
      status: 200,
      json: {
        data: { ...human.thread, latestRun: run, conversationStatusRun: run },
      },
    });
  });

  const check = page.getByRole("button", { name: "Check for updates" });
  await check.click();
  await expect(page.getByText("Fictional readback failure.")).toBeVisible();
  await expect(check).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Retry response" }),
  ).toHaveCount(0);

  const composer = page.getByLabel("Message your companion");
  await composer.fill("My unsent draft remains available.");
  await check.click();
  await readStarted;
  try {
    await expect(
      page.getByRole("button", { name: "Checking…" }),
    ).toBeDisabled();
    await expect(
      page.getByRole("button", { name: "Send privately" }),
    ).toBeDisabled();
    await expect(composer).toHaveValue("My unsent draft remains available.");
  } finally {
    releaseRead();
  }
  await expect(check).toBeEnabled();
  await expect(
    page.getByRole("button", { name: "Retry response" }),
  ).toHaveCount(0);
  await expect(composer).toHaveValue("My unsent draft remains available.");

  await check.click();
  await expect(
    page.getByRole("button", { name: "Retry response" }),
  ).toBeVisible();
  await expect(composer).toHaveValue("My unsent draft remains available.");

  await page.getByRole("button", { name: "Send privately" }).click();
  await expect(
    page.getByText("My unsent draft remains available.", { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByText(
      "The AI response may still be processing or could not be confirmed.",
      { exact: false },
    ),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Retry response" }),
  ).toHaveCount(0);
  expect(runRequests).toBe(2);
});

for (const scenario of [
  { name: "network failure", status: 0, code: "", uncertain: true },
  { name: "request timeout", status: 408, code: "", uncertain: true },
  {
    name: "unclassified client failure",
    status: 400,
    code: "",
    uncertain: true,
  },
  {
    name: "sign in required",
    status: 401,
    code: "unauthenticated",
    uncertain: true,
  },
  {
    name: "permission denied",
    status: 403,
    code: "forbidden",
    uncertain: true,
  },
  {
    name: "unknown server failure",
    status: 500,
    code: "internal_failure",
    uncertain: true,
  },
  {
    name: "unreadable success",
    status: 200,
    code: "malformed",
    uncertain: true,
  },
  {
    name: "mismatched success",
    status: 200,
    code: "wrong_thread",
    uncertain: true,
  },
  {
    name: "incomplete success",
    status: 200,
    code: "partial",
    uncertain: true,
  },
  {
    name: "success without a receipt",
    status: 200,
    code: "missing_receipt",
    uncertain: true,
  },
  {
    name: "success with a mismatched receipt",
    status: 200,
    code: "wrong_receipt",
    uncertain: true,
  },
  {
    name: "known rate limit",
    status: 429,
    code: "rate_limited",
    uncertain: false,
  },
  {
    name: "known budget denial",
    status: 429,
    code: "model_budget_exhausted",
    uncertain: false,
  },
] as const) {
  test(`[EMO-ACTIVE-062] ${scenario.name} uses the correct Private retry state`, async ({
    page,
    context,
  }) => {
    await startSession(page, "Maya");
    const threadResponse = await context.request.post("/api/private/threads", {
      headers: { "Idempotency-Key": `failure-thread-${Date.now()}` },
    });
    expect(threadResponse.status()).toBe(200);
    const thread = (await threadResponse.json()).data;
    const messageResponse = await context.request.post(
      `/api/private/threads/${thread.id}/messages`,
      {
        data: {
          text: `Fictional ${scenario.name} message.`,
          clientMessageId: `failure-message-${Date.now()}`,
          expectedThreadVersion: thread.version,
        },
      },
    );
    expect(messageResponse.status()).toBe(200);
    const human = (await messageResponse.json()).data;
    await page.goto("/private");
    await expect(
      page.getByText(`Fictional ${scenario.name} message.`),
    ).toBeVisible();
    await page.route(
      `**/api/private/threads/${thread.id}/runs`,
      async (route) => {
        if (route.request().method() !== "POST") return route.continue();
        if (scenario.status === 0) return route.abort("failed");
        if (scenario.code === "malformed") {
          return route.fulfill({
            status: 200,
            contentType: "application/json",
            body: "not-json",
          });
        }
        if (scenario.code === "wrong_thread") {
          return route.fulfill({
            status: 200,
            json: { data: { id: "wrong-thread" } },
          });
        }
        if (scenario.code === "partial") {
          return route.fulfill({
            status: 200,
            json: { data: { id: thread.id } },
          });
        }
        if (
          scenario.code === "missing_receipt" ||
          scenario.code === "wrong_receipt"
        ) {
          return route.fulfill({
            status: 200,
            json: {
              data: human.thread,
              ...(scenario.code === "wrong_receipt"
                ? {
                    receipt: {
                      operationId: "11111111-1111-4111-8111-111111111111",
                      commandType: "private_reflection.run",
                      targetId: thread.id,
                      idempotencyStatus: "created",
                    },
                  }
                : {}),
            },
          });
        }
        await route.fulfill({
          status: scenario.status,
          json: {
            error: {
              ...(scenario.code ? { code: scenario.code } : {}),
              message:
                scenario.code === "unauthenticated"
                  ? "Sign in to continue"
                  : scenario.code === "forbidden"
                    ? "This action is not available."
                    : "Fictional failure.",
            },
          },
        });
      },
    );
    await page.getByRole("button", { name: "Retry response" }).click();
    if (scenario.code === "unauthenticated") {
      await expect(page.locator('section[role="alert"]')).toContainText(
        "Sign in to continue",
      );
      await expect(
        page.getByText(`Fictional ${scenario.name} message.`),
      ).not.toBeVisible();
      await expect(page.getByLabel("Message your companion")).not.toBeVisible();
      await expect(
        page.getByRole("button", { name: "Retry response" }),
      ).not.toBeVisible();
    } else if (scenario.uncertain) {
      await expect(
        page.getByText(
          "The AI response may still be processing or could not be confirmed.",
          { exact: false },
        ),
      ).toBeVisible();
      await expect(
        page.getByRole("button", { name: "Retry response" }),
      ).toHaveCount(0);
      await expect(
        page.getByRole("button", { name: "Check for updates" }),
      ).toBeVisible();
      if (scenario.code === "forbidden") {
        await expect(
          page.getByText("This action is not available.", { exact: false }),
        ).toBeVisible();
      }
    } else {
      await expect(
        page.getByText("Fictional failure.", { exact: false }),
      ).toBeVisible();
      await expect(
        page.getByRole("button", { name: "Retry response" }),
      ).toBeVisible();
      await expect(
        page.getByRole("button", { name: "Check for updates" }),
      ).toHaveCount(0);
    }
  });
}

test("[EMO-ACTIVE-063] a real expired fictional session hides Private content after retry", async ({
  page,
  context,
  browser,
  baseURL,
}) => {
  if (!baseURL) throw new Error("An isolated loopback test URL is required.");
  const observer = await browser.newContext({ baseURL });
  try {
    await startSession(await observer.newPage(), "Maya");
    await startSession(page, "Maya");
    const threadResponse = await context.request.post("/api/private/threads", {
      headers: { "Idempotency-Key": `expired-retry-thread-${Date.now()}` },
    });
    expect(threadResponse.status()).toBe(200);
    const thread = (await threadResponse.json()).data;
    const sourceText = "Fictional saved Private source before session expiry.";
    const saved = await context.request.post(
      `/api/private/threads/${thread.id}/messages`,
      {
        data: {
          text: sourceText,
          clientMessageId: `expired-retry-message-${Date.now()}`,
          expectedThreadVersion: thread.version,
        },
      },
    );
    expect(saved.status()).toBe(200);
    const sourceId = (await saved.json()).data.messageId;
    await page.goto("/private");
    await expect(page.getByText(sourceText)).toBeVisible();
    const composer = page.getByLabel("Message your companion");
    await composer.fill("Fictional unsent draft before session expiry.");
    const retry = page.getByRole("button", { name: "Retry response" });
    await expect(retry).toBeVisible();
    let posts = 0;
    await page.route(
      `**/api/private/threads/${thread.id}/runs`,
      async (route) => {
        if (route.request().method() === "POST") posts += 1;
        await route.fallback();
      },
    );
    await context.clearCookies();
    const responsePromise = page.waitForResponse(
      (response) =>
        response.url().endsWith(`/api/private/threads/${thread.id}/runs`) &&
        response.request().method() === "POST",
    );
    await retry.click();
    const response = await responsePromise;
    expect(response.status()).toBe(401);
    expectCapturedSessionDenial(page, response);
    await expect(page.locator('section[role="alert"]')).toContainText(
      "Sign in to continue",
    );
    await expect(page.getByText(sourceText)).not.toBeVisible();
    await expect(composer).not.toBeVisible();
    await expect(retry).not.toBeVisible();
    expect(posts).toBe(1);

    const readback = await observer.request.get(
      `/api/private/threads/${thread.id}`,
    );
    expect(readback.status()).toBe(200);
    const messages = (await readback.json()).data.messages;
    expect(messages).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: sourceId, content: sourceText }),
      ]),
    );
  } finally {
    await observer.close();
  }
});

test("[EMO-ACTIVE-063] a real expired fictional session hides a just-saved Private message after run denial", async ({
  page,
  context,
  browser,
  baseURL,
}) => {
  if (!baseURL) throw new Error("An isolated loopback test URL is required.");
  const observer = await browser.newContext({ baseURL });
  try {
    await startSession(await observer.newPage(), "Maya");
    await startSession(page, "Maya");
    const threadResponse = await context.request.post("/api/private/threads", {
      headers: { "Idempotency-Key": `expired-send-thread-${Date.now()}` },
    });
    expect(threadResponse.status()).toBe(200);
    const thread = (await threadResponse.json()).data;
    await page.goto("/private");
    const sourceText = "Fictional Private message saved before session expiry.";
    await page.getByLabel("Message your companion").fill(sourceText);
    let sourceId = "";
    let posts = 0;
    await page.route(
      `**/api/private/threads/${thread.id}/messages`,
      async (route) => {
        if (route.request().method() !== "POST") return route.continue();
        const saved = await route.fetch();
        expect(saved.status()).toBe(200);
        sourceId = (await saved.json()).data.messageId;
        await context.clearCookies();
        await route.fulfill({ response: saved });
      },
    );
    await page.route(
      `**/api/private/threads/${thread.id}/runs`,
      async (route) => {
        if (route.request().method() === "POST") posts += 1;
        await route.fallback();
      },
    );
    const responsePromise = page.waitForResponse(
      (response) =>
        response.url().endsWith(`/api/private/threads/${thread.id}/runs`) &&
        response.request().method() === "POST",
    );
    await page.getByRole("button", { name: "Send privately" }).click();
    const response = await responsePromise;
    expect(response.status()).toBe(401);
    expectCapturedSessionDenial(page, response);
    await expect(page.locator('section[role="alert"]')).toContainText(
      "Sign in to continue",
    );
    await expect(page.getByText(sourceText)).not.toBeVisible();
    await expect(page.getByLabel("Message your companion")).not.toBeVisible();
    expect(sourceId).toBeTruthy();
    expect(posts).toBe(1);

    const readback = await observer.request.get(
      `/api/private/threads/${thread.id}`,
    );
    expect(readback.status()).toBe(200);
    const messages = (await readback.json()).data.messages;
    expect(messages).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: sourceId, content: sourceText }),
      ]),
    );
  } finally {
    await observer.close();
  }
});

test("[EMO-ACTIVE-062] stale retry requires reviewing current messages", async ({
  page,
  context,
}) => {
  await startSession(page, "Maya");
  const threadResponse = await context.request.post("/api/private/threads", {
    headers: { "Idempotency-Key": `stale-thread-${Date.now()}` },
  });
  expect(threadResponse.status()).toBe(200);
  const thread = (await threadResponse.json()).data;
  const firstResponse = await context.request.post(
    `/api/private/threads/${thread.id}/messages`,
    {
      data: {
        text: "Fictional earlier message before stale retry.",
        clientMessageId: `stale-first-${Date.now()}`,
        expectedThreadVersion: thread.version,
      },
    },
  );
  expect(firstResponse.status()).toBe(200);
  const first = (await firstResponse.json()).data;
  await page.goto("/private");
  await expect(
    page.getByText("Fictional earlier message before stale retry."),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Retry response" }),
  ).toBeVisible();
  const newerResponse = await context.request.post(
    `/api/private/threads/${thread.id}/messages`,
    {
      data: {
        text: "Fictional newer message from another session.",
        clientMessageId: `stale-newer-${Date.now()}`,
        expectedThreadVersion: first.thread.version,
      },
    },
  );
  expect(newerResponse.status()).toBe(200);
  const newer = (await newerResponse.json()).data;
  const sources: string[] = [];
  await page.route(
    `**/api/private/threads/${thread.id}/runs`,
    async (route) => {
      if (route.request().method() !== "POST") return route.continue();
      sources.push(route.request().postDataJSON().sourceMessageId);
      await route.fulfill(
        sources.length === 1
          ? {
              status: 409,
              json: {
                error: {
                  code: "stale_version",
                  message: "This item changed. Refresh it before continuing.",
                },
              },
            }
          : {
              status: 429,
              json: {
                error: {
                  code: "rate_limited",
                  message: "Fictional rate limit.",
                },
              },
            },
      );
    },
  );
  await page.getByRole("button", { name: "Retry response" }).click();
  await expect(
    page.getByText(
      "Check the latest messages before requesting another response.",
    ),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Retry response" }),
  ).toHaveCount(0);
  expect(sources).toEqual([first.messageId]);
  const composer = page.getByLabel("Message your companion");
  await composer.fill("A fictional unsent draft remains.");
  let readCount = 0;
  await page.route(`**/api/private/threads/${thread.id}`, async (route) => {
    if (route.request().method() !== "GET") return route.continue();
    readCount += 1;
    if (readCount === 1) {
      return route.fulfill({
        status: 503,
        json: { error: { message: "Fictional stale read failure." } },
      });
    }
    return route.continue();
  });
  const check = page.getByRole("button", { name: "Check for updates" });
  await check.click();
  await expect(page.getByText("Fictional stale read failure.")).toBeVisible();
  await expect(check).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Retry response" }),
  ).toHaveCount(0);
  await expect(composer).toHaveValue("A fictional unsent draft remains.");
  await check.click();
  await expect(
    page.getByText("Fictional newer message from another session."),
  ).toBeVisible();
  await expect(composer).toHaveValue("A fictional unsent draft remains.");
  expect(sources).toEqual([first.messageId]);
  await page.getByRole("button", { name: "Retry response" }).click();
  await expect.poll(() => sources).toEqual([first.messageId, newer.messageId]);
});

test("[EMO-ACTIVE-062] stale after send keeps the saved message and offers review", async ({
  page,
  context,
}) => {
  await startSession(page, "Maya");
  const threadResponse = await context.request.post("/api/private/threads", {
    headers: { "Idempotency-Key": `stale-send-thread-${Date.now()}` },
  });
  expect(threadResponse.status()).toBe(200);
  const thread = (await threadResponse.json()).data;
  await page.goto("/private");
  let sentSource: string | null = null;
  let newerSource: string | null = null;
  await page.route(
    `**/api/private/threads/${thread.id}/runs`,
    async (route) => {
      if (route.request().method() !== "POST") return route.continue();
      sentSource = route.request().postDataJSON().sourceMessageId;
      const currentResponse = await context.request.get(
        `/api/private/threads/${thread.id}`,
      );
      expect(currentResponse.status()).toBe(200);
      const current = (await currentResponse.json()).data;
      const newer = await context.request.post(
        `/api/private/threads/${thread.id}/messages`,
        {
          data: {
            text: "Fictional concurrent message after send.",
            clientMessageId: `stale-send-newer-${Date.now()}`,
            expectedThreadVersion: current.version,
          },
        },
      );
      expect(newer.status()).toBe(200);
      newerSource = (await newer.json()).data.messageId;
      await route.fulfill({
        status: 409,
        json: {
          error: {
            code: "stale_version",
            message: "This item changed. Refresh it before continuing.",
          },
        },
      });
    },
  );
  const composer = page.getByLabel("Message your companion");
  await composer.fill("Fictional message submitted before stale conflict.");
  await page.getByRole("button", { name: "Send privately" }).click();
  await expect(
    page.getByText("Fictional message submitted before stale conflict."),
  ).toBeVisible();
  await expect(
    page.getByText(
      "Check the latest messages before requesting another response.",
    ),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Retry response" }),
  ).toHaveCount(0);
  expect(sentSource).toBeTruthy();
  expect(newerSource).toBeTruthy();
  expect(sentSource).not.toBe(newerSource);
  await composer.fill("Another unsent fictional draft.");
  await page.getByRole("button", { name: "Check for updates" }).click();
  await expect(
    page.getByText("Fictional concurrent message after send."),
  ).toBeVisible();
  await expect(composer).toHaveValue("Another unsent fictional draft.");
});

test("[EMO-ACTIVE-062] a newly visible Reflection blocks an outdated Conversation retry", async ({
  page,
  context,
}) => {
  await startSession(page, "Maya");
  const threadResponse = await context.request.post("/api/private/threads", {
    headers: { "Idempotency-Key": `visible-reply-thread-${Date.now()}` },
  });
  expect(threadResponse.status()).toBe(200);
  const thread = (await threadResponse.json()).data;
  const humanResponse = await context.request.post(
    `/api/private/threads/${thread.id}/messages`,
    {
      data: {
        text: "Fictional message before another session's Reflection.",
        clientMessageId: `visible-reply-message-${Date.now()}`,
        expectedThreadVersion: thread.version,
      },
    },
  );
  expect(humanResponse.status()).toBe(200);
  const human = (await humanResponse.json()).data;
  const failed = await context.request.post(
    `/api/private/threads/${thread.id}/runs`,
    {
      headers: {
        "Idempotency-Key": `visible-reply-failed-${Date.now()}`,
        "X-Emorapy-Fake-Outcome": "rate_limited",
      },
      data: { sourceMessageId: human.messageId },
    },
  );
  expect(failed.status()).toBe(200);
  expect((await failed.json()).data.conversationStatusRun).toMatchObject({
    failureKind: "rate_limited",
    retryable: true,
  });
  await page.goto("/private");
  await expect(
    page.getByRole("button", { name: "Retry response" }),
  ).toBeVisible();
  const reflectionResponse = await context.request.post(
    `/api/private/threads/${thread.id}/runs`,
    {
      headers: { "Idempotency-Key": `visible-reply-reflection-${Date.now()}` },
      data: { taskId: "AI-PRI-REFLECT-001", sourceMessageId: human.messageId },
    },
  );
  expect(reflectionResponse.status()).toBe(200);
  const reflection = (await reflectionResponse.json()).data;
  const visibleReply = reflection.messages.at(-1);
  expect(visibleReply.authorType).toBe("private_ai");
  await page.route(
    `**/api/private/threads/${thread.id}/runs`,
    async (route) => {
      if (route.request().method() !== "POST") return route.continue();
      await route.fulfill({
        status: 409,
        json: {
          error: {
            code: "invalid_transition",
            message: "This action is not available in the current state.",
          },
        },
      });
    },
  );
  await page.getByRole("button", { name: "Retry response" }).click();
  await expect(
    page.getByText(
      "Check the latest messages before requesting another response.",
    ),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Retry response" }),
  ).toHaveCount(0);
  const composer = page.getByLabel("Message your companion");
  await composer.fill("A fictional unsent draft after Reflection.");
  await page.getByRole("button", { name: "Check for updates" }).click();
  await expect(
    page.getByText(visibleReply.content, { exact: true }).last(),
  ).toBeVisible();
  await expect(composer).toHaveValue(
    "A fictional unsent draft after Reflection.",
  );
  await expect(
    page.getByRole("button", { name: "Retry response" }),
  ).toHaveCount(0);
});

for (const scenario of [
  "safety_signal",
  "provider_attempt_terminal",
  "provider_error",
  "timeout",
  "model_invocation_already_reserved",
] as const) {
  test(`[EMO-ACTIVE-062] ${scenario} explains an unavailable response and allows a new message`, async ({
    page,
    context,
  }) => {
    await startSession(page, "Maya");
    const threadResponse = await context.request.post("/api/private/threads", {
      headers: { "Idempotency-Key": `terminal-thread-${Date.now()}` },
    });
    expect(threadResponse.status()).toBe(200);
    const thread = (await threadResponse.json()).data;
    const humanResponse = await context.request.post(
      `/api/private/threads/${thread.id}/messages`,
      {
        data: {
          text: "Fictional message before an unavailable response.",
          clientMessageId: `terminal-message-${Date.now()}`,
          expectedThreadVersion: thread.version,
        },
      },
    );
    expect(humanResponse.status()).toBe(200);
    const human = (await humanResponse.json()).data;
    if (scenario === "safety_signal") {
      const result = await context.request.post(
        `/api/private/threads/${thread.id}/runs`,
        {
          headers: {
            "Idempotency-Key": `terminal-run-${Date.now()}`,
            "X-Emorapy-Fake-Outcome": "safety_signal",
          },
          data: {
            taskId: "AI-PRI-CONVERSE-001",
            sourceMessageId: human.messageId,
          },
        },
      );
      expect(result.status()).toBe(200);
      expect((await result.json()).data.conversationStatusRun).toMatchObject({
        failureKind: "safety_signal",
        retryable: false,
      });
    }
    await page.goto("/private");
    if (scenario !== "safety_signal") {
      const run = {
        ...human.thread.conversationStatusRun,
        failureKind: scenario,
        retryable: false,
        pendingClaimed: undefined,
      };
      await page.route(
        `**/api/private/threads/${thread.id}/runs`,
        async (route) => {
          if (route.request().method() !== "POST") return route.continue();
          await route.fulfill({
            status: 200,
            json: {
              data: {
                ...human.thread,
                latestRun: run,
                conversationStatusRun: run,
              },
              receipt: {
                operationId: run.id,
                commandType: "private_conversation.run",
                targetId: thread.id,
                idempotencyStatus: "created",
              },
            },
          });
        },
      );
      await page.getByRole("button", { name: "Retry response" }).click();
    }
    const statusText =
      scenario === "provider_error" ||
      scenario === "timeout" ||
      scenario === "model_invocation_already_reserved"
        ? "The conversation response could not be confirmed."
        : "The conversation response is unavailable.";
    await expect(
      page.getByText(statusText, {
        exact: false,
      }),
    ).toBeVisible();
    if (scenario !== "safety_signal") {
      await page.unroute(`**/api/private/threads/${thread.id}/runs`);
    }
    await expect(page.getByText("Your message is saved.")).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Retry response" }),
    ).toHaveCount(0);
    await expect(page.getByText("safety_signal")).toHaveCount(0);
    const composer = page.getByLabel("Message your companion");
    const continuation =
      scenario === "safety_signal"
        ? "I can continue with a new fictional thought."
        : scenario === "provider_attempt_terminal"
          ? "I can continue with another fictional thought."
          : `I can continue despite an older uncertain result (${scenario}).`;
    await composer.fill(continuation);
    await page.getByRole("button", { name: "Send privately" }).click();
    await expect(
      page.getByText(continuation, {
        exact: true,
      }),
    ).toBeVisible();
    await expect(
      page.getByText(statusText, {
        exact: false,
      }),
    ).toHaveCount(0);
  });
}
