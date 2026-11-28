import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { privateFutureUseWithdrawalEffectPreviewVersion } from "../../src/shared/contracts/private-conversation";

import { startSession } from "./support/active-room";

async function setupOlderSource(
  page: Page,
  context: BrowserContext,
  label: string,
) {
  await startSession(page, "Maya");
  const created = await context.request.post("/api/private/threads", {
    headers: { "Idempotency-Key": `paging-thread-${label}-${Date.now()}` },
  });
  expect(created.status()).toBe(200);
  const thread = (await created.json()).data;
  let version = thread.version;
  let sourceId = "";
  let eligibilityEpoch = 0;
  const sourceText = `Fictional pagination ${label} source 00.`;
  for (let index = 0; index < 51; index++) {
    const response = await context.request.post(
      `/api/private/threads/${thread.id}/messages`,
      {
        data: {
          text: `Fictional pagination ${label} source ${String(index).padStart(2, "0")}.`,
          clientMessageId: `paging-msg-${label}-${Date.now()}-${index}`,
          expectedThreadVersion: version,
        },
      },
    );
    expect(response.status()).toBe(200);
    const result = (await response.json()).data;
    version = result.thread.version;
    if (index === 0) {
      sourceId = result.messageId;
      eligibilityEpoch = result.thread.eligibilityEpoch;
    }
  }
  await page.goto("/private");
  const old = page.locator("article").filter({ hasText: sourceText });
  await expect(old).toHaveCount(0);
  await page.getByRole("button", { name: "Load older messages" }).click();
  await expect(old).toBeVisible();
  const composer = page.getByLabel("Message your companion");
  await composer.fill("Fictional unsent pagination draft.");
  return {
    threadId: thread.id as string,
    sourceId,
    sourceText,
    eligibilityEpoch,
    old,
    composer,
  };
}

async function mockRevokedReflection(
  page: Page,
  threadId: string,
  sourceId: string,
  revokedOutcome = true,
) {
  let calls = 0;
  await page.route(`**/api/private/threads/${threadId}/runs`, async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    const request = route.request();
    calls += 1;
    expect(request.postDataJSON().sourceMessageId).toBe(sourceId);
    expect(request.postDataJSON().taskId).toBe("AI-PRI-REFLECT-001");
    const response = await route.fetch({
      headers: {
        ...request.headers(),
        "x-emorapy-fake-outcome": "rate_limited",
      },
    });
    expect(response.status()).toBe(200);
    const payload = await response.json();
    expect(payload.data.operationOutcome.sourceMessageId).toBe(sourceId);
    expect(
      payload.data.messages.some(
        (item: { id: string }) => item.id === sourceId,
      ),
    ).toBe(false);
    // Synthetic UI outcome; this test does not claim a real withdrawal occurred.
    if (revokedOutcome) {
      payload.data.operationOutcome.failureKind = "context_revoked";
      payload.data.operationOutcome.retryable = false;
    }
    await route.fulfill({ response, json: payload });
  });
  return () => calls;
}

test("[EMO-ACTIVE-063] Reflection restores the expanded range from current authorized pages", async ({
  page,
  context,
}) => {
  test.setTimeout(120_000);
  const { threadId, sourceId, old, composer } = await setupOlderSource(
    page,
    context,
    "success",
  );
  const calls = await mockRevokedReflection(page, threadId, sourceId);
  await old.locator('summary[aria-label="Message actions"]').click();
  const action = old.getByRole("button", { name: "Organize my thoughts" });
  await action.scrollIntoViewIfNeeded();
  const offsetBefore = await old.evaluate(
    (element) =>
      element.getBoundingClientRect().top -
      element
        .closest('[aria-label="Private messages"]')!
        .getBoundingClientRect().top,
  );
  await action.click();
  await expect(old).toBeVisible();
  await expect(old.getByRole("status")).toContainText(
    "The reflection is unavailable.",
  );
  await expect(
    old.getByRole("button", { name: "Organize my thoughts" }),
  ).toBeDisabled();
  await expect(composer).toHaveValue("Fictional unsent pagination draft.");
  const offsetAfter = await old.evaluate(
    (element) =>
      element.getBoundingClientRect().top -
      element
        .closest('[aria-label="Private messages"]')!
        .getBoundingClientRect().top,
  );
  expect(Math.abs(offsetAfter - offsetBefore)).toBeLessThanOrEqual(40);
  expect(calls()).toBe(1);
});

for (const scenario of [
  "page_failure",
  "withdrawal",
  "withdrawal_retryable",
  "unauthenticated",
] as const) {
  test(`[EMO-ACTIVE-063] Reflection pagination handles ${scenario} without using stale pages`, async ({
    page,
    context,
  }) => {
    test.setTimeout(120_000);
    const { threadId, sourceId, eligibilityEpoch, old, composer } =
      await setupOlderSource(page, context, scenario);
    const calls = await mockRevokedReflection(
      page,
      threadId,
      sourceId,
      scenario !== "withdrawal_retryable",
    );
    const olderRoute = new RegExp(`/api/private/threads/${threadId}\\?cursor=`);
    let olderReads = 0;
    await page.route(olderRoute, async (route) => {
      olderReads += 1;
      if (scenario === "page_failure")
        return route.fulfill({
          status: 500,
          json: { error: { message: "Fictional page failure." } },
        });
      if (scenario === "unauthenticated")
        return route.fulfill({
          status: 401,
          json: { error: { message: "Sign in to continue." } },
        });
      const withdrawn = await context.request.post(
        `/api/private/messages/${sourceId}/future-use-withdrawals`,
        {
          headers: { "Idempotency-Key": `pagination-withdraw-${Date.now()}` },
          data: {
            effectPreviewVersion:
              privateFutureUseWithdrawalEffectPreviewVersion,
            expectedThreadId: threadId,
            expectedMessageVersion: 1,
            expectedFutureModelUseState: "eligible",
            expectedFutureModelUseVersion: 1,
            expectedEligibilityEpoch: eligibilityEpoch,
          },
        },
      );
      expect(withdrawn.status()).toBe(200);
      return route.continue();
    });
    await old.locator('summary[aria-label="Message actions"]').click();
    await old.getByRole("button", { name: "Organize my thoughts" }).click();
    if (scenario === "unauthenticated") {
      await expect(
        page.getByRole("heading", { name: "Sign in to continue" }),
      ).toBeVisible();
      await expect(old).toBeHidden();
      const hiddenComposer = page.locator("#private-message");
      await expect(hiddenComposer).toBeHidden();
      await expect(hiddenComposer).toHaveValue(
        "Fictional unsent pagination draft.",
      );
    } else {
      await expect(
        page.getByText(
          "Earlier messages could not be reloaded. Use Load older messages.",
          { exact: false },
        ),
      ).toBeVisible();
      await expect(old).toHaveCount(0);
      await expect(composer).toHaveValue("Fictional unsent pagination draft.");
      await page.unroute(olderRoute);
      await page.getByRole("button", { name: "Load older messages" }).click();
      await expect(old).toBeVisible();
      await expect(
        old.getByText(
          scenario === "withdrawal_retryable"
            ? "The reflection was not completed."
            : "The reflection is unavailable.",
          { exact: false },
        ),
      ).toBeVisible();
      if (scenario === "withdrawal" || scenario === "withdrawal_retryable") {
        await expect(old.getByText("Not used for future AI")).toBeVisible();
        await expect(
          old.getByText("You can try again.", { exact: false }),
        ).toHaveCount(0);
        await expect(
          old.getByRole("button", { name: "Organize my thoughts" }),
        ).toHaveCount(0);
      } else {
        await old.locator('summary[aria-label="Message actions"]').click();
        await expect(
          old.getByRole("button", { name: "Organize my thoughts" }),
        ).toBeDisabled();
      }
    }
    expect(olderReads).toBe(1);
    expect(calls()).toBe(1);
  });
}

test("[EMO-ACTIVE-063] a late older-page response cannot replace a later navigation", async ({
  page,
  context,
}) => {
  test.setTimeout(120_000);
  const { threadId, sourceId, sourceText, old } = await setupOlderSource(
    page,
    context,
    "late",
  );
  const calls = await mockRevokedReflection(page, threadId, sourceId);
  const olderRoute = new RegExp(`/api/private/threads/${threadId}\\?cursor=`);
  let signalRead = () => {};
  let releaseRead = () => {};
  const started = new Promise<void>((resolve) => {
    signalRead = resolve;
  });
  const release = new Promise<void>((resolve) => {
    releaseRead = resolve;
  });
  await page.route(olderRoute, async (route) => {
    signalRead();
    await release;
    await route.continue().catch(() => undefined);
  });
  try {
    await old.locator('summary[aria-label="Message actions"]').click();
    await old.getByRole("button", { name: "Organize my thoughts" }).click();
    await started;
    await page.goto("/chats");
    await expect(
      page.getByRole("heading", { name: "Your conversations" }),
    ).toBeVisible();
    releaseRead();
    await expect(page.getByText(sourceText)).toHaveCount(0);
    expect(calls()).toBe(1);
  } finally {
    releaseRead();
  }
});

test("[EMO-ACTIVE-063] checking an unconfirmed older Reflection re-reads its range without resending", async ({
  page,
  context,
}) => {
  test.setTimeout(120_000);
  const { threadId, sourceId, old, composer } = await setupOlderSource(
    page,
    context,
    "check",
  );
  let posts = 0;
  const reads: string[] = [];
  page.on("request", (request) => {
    if (
      request.method() === "GET" &&
      request.url().includes(`/api/private/threads/${threadId}`)
    )
      reads.push(request.url());
  });
  await page.route(`**/api/private/threads/${threadId}/runs`, async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    expect(route.request().postDataJSON().sourceMessageId).toBe(sourceId);
    posts += 1;
    await route.abort("failed");
  });
  await old.locator('summary[aria-label="Message actions"]').click();
  const action = old.getByRole("button", { name: "Organize my thoughts" });
  await action.click();
  await expect(
    old.getByText("The reflection could not be confirmed.", { exact: false }),
  ).toBeVisible();
  const check = old.getByRole("button", { name: "Check latest messages" });
  await check.click();
  await expect.poll(() => reads.length).toBe(2);
  await expect(check).toBeEnabled();
  await expect(
    old.getByText("The reflection could not be confirmed.", { exact: false }),
  ).toBeVisible();
  await expect(action).toBeDisabled();
  await expect(composer).toHaveValue("Fictional unsent pagination draft.");
  expect(posts).toBe(1);
  expect(reads).toHaveLength(2);
  expect(reads[0]).not.toContain("?cursor=");
  expect(reads[1]).toContain("?cursor=");
});

test("[EMO-ACTIVE-063] a late Reflection check cannot replace a later navigation", async ({
  page,
  context,
}) => {
  test.setTimeout(120_000);
  const { threadId, sourceId, sourceText, old } = await setupOlderSource(
    page,
    context,
    "checklate",
  );
  let posts = 0;
  await page.route(`**/api/private/threads/${threadId}/runs`, async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    expect(route.request().postDataJSON().sourceMessageId).toBe(sourceId);
    posts += 1;
    await route.abort("failed");
  });
  await old.locator('summary[aria-label="Message actions"]').click();
  await old.getByRole("button", { name: "Organize my thoughts" }).click();
  await expect(
    old.getByText("The reflection could not be confirmed.", { exact: false }),
  ).toBeVisible();
  let signal = () => {};
  let release = () => {};
  const started = new Promise<void>((resolve) => {
    signal = resolve;
  });
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(`**/api/private/threads/${threadId}`, async (route) => {
    if (route.request().method() !== "GET") return route.continue();
    signal();
    await gate;
    await route.continue().catch(() => undefined);
  });
  try {
    await old.getByRole("button", { name: "Check latest messages" }).click();
    await started;
    await page.goto("/chats");
    await expect(
      page.getByRole("heading", { name: "Your conversations" }),
    ).toBeVisible();
    release();
    await expect(page.getByText(sourceText)).toHaveCount(0);
    expect(posts).toBe(1);
  } finally {
    release();
  }
});
