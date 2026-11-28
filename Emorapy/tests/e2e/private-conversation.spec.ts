import { expect, test, type Page, type Locator } from "@playwright/test";

type Thread = Readonly<{
  id: string;
  status: "active" | "archived";
  version: number;
  continuityEpoch: number;
  eligibilityEpoch: number;
  currentContextSegmentId: string;
  contextMode: "ordinary" | "current_segment_only";
  contextModeVersion: number;
  lifecycleCapabilities: Readonly<{
    canStartNewConversation: boolean;
    canArchive: boolean;
    canReopen: boolean;
    canResetContinuity: boolean;
    canEnterCurrentSegmentOnly: boolean;
  }>;
  messages: readonly Readonly<{
    id: string;
    version: number;
    content: string;
    canStructure: boolean;
    futureModelUseState: "eligible" | "withdrawn" | "legacy_unknown";
    futureModelUseVersion: number;
    canWithdrawFutureUse: boolean;
  }>[];
  transcriptAsOfMessageSequence?: number | null;
  olderMessagesCursor?: string | null;
  latestRun: Readonly<{ status: string }> | null;
}>;

type Command<T> = Readonly<{ data: T }>;

async function startSession(page: Page, name: "Maya" | "Daniel") {
  await page.goto("/local/session");
  await page.getByRole("button", { name: `Open ${name}'s account` }).click();
  await expect(page).toHaveURL(/\/home$/);
}

async function openPrivateDetails(page: Page) {
  const details = page.getByRole("dialog", {
    name: "Conversation details",
    exact: true,
  });
  if (!(await details.isVisible()))
    await page
      .getByRole("button", { name: "Conversation details", exact: true })
      .click();
}
async function openMessageActions(message: Locator) {
  const menu = message.locator("details").filter({
    has: message.page().locator('summary[aria-label="Message actions"]'),
  });
  if ((await menu.getAttribute("open")) === null)
    await menu.locator("summary").click();
}

async function horizontalOverflowDiagnostics(page: Page) {
  return page.evaluate(() => {
    const viewportWidth = window.innerWidth;
    const elements = Array.from(
      document.body.querySelectorAll<HTMLElement>("*"),
    )
      .map((element) => {
        const rect = element.getBoundingClientRect();
        return {
          className: element.className,
          clientWidth: element.clientWidth,
          left: rect.left,
          nodeName: element.nodeName,
          right: rect.right,
          scrollWidth: element.scrollWidth,
        };
      })
      .filter(
        ({ clientWidth, left, right, scrollWidth }) =>
          left < -0.5 ||
          right > viewportWidth + 0.5 ||
          scrollWidth > clientWidth,
      )
      .slice(0, 20);

    return {
      bodyScrollWidth: document.body.scrollWidth,
      documentScrollWidth: document.documentElement.scrollWidth,
      elements,
      viewportWidth,
    };
  });
}

test("[EMO-PRI-CHAT-007][FR-PRI-001][FR-PRI-005][NFR-PRIV-001] keeps chat owner-private and recovers after withheld AI", async ({
  baseURL,
  browser,
}) => {
  if (!baseURL) throw new Error("Playwright base URL is required.");

  const mayaContext = await browser.newContext({ baseURL });
  const danielContext = await browser.newContext({ baseURL });
  const mayaPage = await mayaContext.newPage();
  const danielPage = await danielContext.newPage();

  try {
    await Promise.all([
      startSession(mayaPage, "Maya"),
      startSession(danielPage, "Daniel"),
    ]);

    await mayaPage.goto("/private");
    const companionDisclosure = mayaPage.getByLabel(
      "Your companion AI processing disclosure",
    );
    await expect(companionDisclosure).toHaveAttribute(
      "data-model-provider",
      "fake",
    );
    await expect(companionDisclosure).toContainText(
      "automatically requests an AI response",
    );
    await expect(companionDisclosure).toContainText("not sent to OpenAI");
    await mayaPage
      .getByLabel("Message your companion")
      .fill(
        "MAYA_BROWSER_PRIVATE_CANARY: I felt hurt, but intent remains unknown.",
      );
    await mayaPage.getByRole("button", { name: "Send privately" }).click();
    await expect(
      mayaPage.getByText("MAYA_BROWSER_PRIVATE_CANARY", { exact: false }),
    ).toBeVisible();
    await expect(
      mayaPage.getByText(
        "It sounds like the impact matters most right now. What would you want the other person to understand first?",
      ),
    ).toBeVisible();
    await mayaPage.locator('summary[aria-label="Message actions"]').click();
    await mayaPage
      .getByRole("button", { name: "Organize my thoughts" })
      .click();
    await expect(
      mayaPage.getByText(
        "The impact is clear, while the other person's intent remains unknown.",
      ),
    ).toBeVisible();

    const mayaThreadResponse = await mayaContext.request.post(
      "/api/private/threads",
      {
        headers: { "Idempotency-Key": "maya-thread-read-007" },
      },
    );
    const mayaThread = (await mayaThreadResponse.json()) as Command<Thread>;
    expect(mayaThread.data.messages).toHaveLength(3);

    const forbiddenRead = await danielContext.request.get(
      `/api/private/threads/${mayaThread.data.id}`,
    );
    expect(forbiddenRead.status()).toBe(404);
    await danielPage.goto("/private");
    await expect(
      danielPage.getByText("MAYA_BROWSER_PRIVATE_CANARY", { exact: false }),
    ).toHaveCount(0);

    const danielThreadResponse = await danielContext.request.post(
      "/api/private/threads",
      {
        headers: { "Idempotency-Key": "daniel-thread-create-007" },
      },
    );
    const danielThread = (await danielThreadResponse.json()) as Command<Thread>;
    const humanResponse = await danielContext.request.post(
      `/api/private/threads/${danielThread.data.id}/messages`,
      {
        data: {
          text: "Keep this message even if AI fails.",
          clientMessageId: "daniel-browser-message-007",
          expectedThreadVersion: danielThread.data.version,
        },
      },
    );
    expect(humanResponse.status()).toBe(200);
    const human = (await humanResponse.json()) as Command<{
      thread: Thread;
      messageId: string;
    }>;
    const failedRun = await danielContext.request.post(
      `/api/private/threads/${danielThread.data.id}/runs`,
      {
        headers: {
          "Idempotency-Key": "daniel-invalid-run-007",
          "X-Emorapy-Fake-Outcome": "invalid_schema",
        },
        data: { sourceMessageId: human.data.messageId },
      },
    );
    expect(failedRun.status()).toBe(200);
    const failed = (await failedRun.json()) as Command<Thread>;
    expect(failed.data.messages).toHaveLength(1);
    expect(failed.data.latestRun?.status).toBe("withheld");

    await danielPage.reload();
    await expect(
      danielPage.getByText("Keep this message even if AI fails."),
    ).toBeVisible();
    await expect(danielPage.getByText("Your message is saved.")).toBeVisible();
    await danielPage.getByRole("button", { name: "Retry response" }).click();
    await expect(
      danielPage.getByText(
        "It sounds like the impact matters most right now. What would you want the other person to understand first?",
      ),
    ).toBeVisible();
  } finally {
    await mayaContext.close();
    await danielContext.close();
  }
});

test("[EMO-CTX-PRI-026][FR-PRI-009] previews, cancels, and confirms New Conversation without importing transcript", async ({
  baseURL,
  browser,
}) => {
  if (!baseURL) throw new Error("Playwright base URL is required.");

  const context = await browser.newContext({ baseURL });
  const page = await context.newPage();
  try {
    await startSession(page, "Maya");
    await page.goto("/private");
    const originalResponse = await context.request.post(
      "/api/private/threads",
      { headers: { "Idempotency-Key": "a3-browser-original-thread" } },
    );
    const original = (await originalResponse.json()) as Command<Thread>;
    expect(original.data.lifecycleCapabilities.canStartNewConversation).toBe(
      true,
    );

    await page
      .getByLabel("Message your companion")
      .fill("A3_BROWSER_ARCHIVED_TRANSCRIPT_CANARY");
    await page.getByRole("button", { name: "Send privately" }).click();
    await expect(
      page.getByText("A3_BROWSER_ARCHIVED_TRANSCRIPT_CANARY"),
    ).toBeVisible();

    await openPrivateDetails(page);
    const newConversation = page.getByRole("button", {
      name: "New conversation",
      exact: true,
    });
    await newConversation.click();
    const confirmation = page.getByRole("group", {
      name: "Start a new conversation?",
    });
    await expect(confirmation).toContainText(
      "Your current conversation will be archived.",
    );
    await expect(confirmation).toContainText(
      "Confirmed memory and How I want support remain separately available.",
    );
    await expect(confirmation).toContainText(
      "This does not delete the archived conversation.",
    );
    await expect(confirmation).toContainText(
      "You can open it anytime from Chats, under Archived.",
    );
    await expect(
      page.getByRole("button", { name: "Start new conversation" }),
    ).toBeFocused();

    await page.getByRole("button", { name: "Cancel" }).click();
    await expect(newConversation).toBeFocused();
    await newConversation.click();
    await page.getByRole("button", { name: "Start new conversation" }).click();

    await expect(
      page.getByText("A3_BROWSER_ARCHIVED_TRANSCRIPT_CANARY"),
    ).toHaveCount(0);
    await expect(page.getByLabel("Message your companion")).toBeFocused();
    await openPrivateDetails(page);
    await expect(newConversation).toBeVisible();

    const activeResponse = await context.request.post("/api/private/threads", {
      headers: { "Idempotency-Key": "a3-browser-active-thread" },
    });
    const active = (await activeResponse.json()) as Command<Thread>;
    expect(active.data).toMatchObject({
      status: "active",
      messages: [],
      lifecycleCapabilities: { canStartNewConversation: true },
    });
    expect(active.data.id).not.toBe(original.data.id);

    const archivedResponse = await context.request.get(
      `/api/private/threads/${original.data.id}`,
    );
    const archived = (await archivedResponse.json()) as Command<Thread>;
    expect(archived.data).toMatchObject({
      status: "archived",
      lifecycleCapabilities: { canStartNewConversation: false },
    });
    expect(
      archived.data.messages.some(
        (message) =>
          message.content === "A3_BROWSER_ARCHIVED_TRANSCRIPT_CANARY",
      ),
    ).toBe(true);
    expect(archived.data.transcriptAsOfMessageSequence).toBeGreaterThan(0);
    expect(archived.data.olderMessagesCursor).toBeNull();

    const archivedListResponse = await context.request.get(
      "/api/private/threads?status=archived",
    );
    expect(archivedListResponse.status()).toBe(200);
    const archivedList = (await archivedListResponse.json()) as Command<{
      threads: readonly Readonly<{
        id: string;
        status: string;
        updatedAt: string;
      }>[];
      olderCursor: string | null;
    }>;
    expect(archivedList.data.threads).toContainEqual(
      expect.objectContaining({
        id: original.data.id,
        status: "archived",
        updatedAt: expect.any(String),
      }),
    );
    expect(JSON.stringify(archivedList)).not.toContain(
      "A3_BROWSER_ARCHIVED_TRANSCRIPT_CANARY",
    );

    const runsResponse = await context.request.get(
      `/api/private/threads/${original.data.id}/runs`,
    );
    expect(runsResponse.status()).toBe(200);
    const runs = (await runsResponse.json()) as Command<{
      runs: readonly Readonly<{ status: string }>[];
      olderCursor: string | null;
    }>;
    expect(runs.data.runs.length).toBeGreaterThan(0);
    expect(JSON.stringify(runs)).not.toContain(
      "A3_BROWSER_ARCHIVED_TRANSCRIPT_CANARY",
    );

    expect(
      (
        await context.request.get(
          "/api/private/threads?status=archived&unknown=true",
        )
      ).status(),
    ).toBe(400);
  } finally {
    await context.close();
  }
});

test("[EMO-CTX-PRI-050][FR-PRI-009] confirms Archive and reopens into a fresh continuity segment", async ({
  baseURL,
  browser,
}) => {
  if (!baseURL) throw new Error("Playwright base URL is required.");

  const context = await browser.newContext({ baseURL });
  const page = await context.newPage();
  try {
    await startSession(page, "Maya");
    await page.goto("/private");
    await page
      .getByLabel("Message your companion")
      .fill("A6_BROWSER_ARCHIVE_REOPEN_CANARY");
    await page.getByRole("button", { name: "Send privately" }).click();
    await expect(
      page.getByText("A6_BROWSER_ARCHIVE_REOPEN_CANARY"),
    ).toBeVisible();

    await openPrivateDetails(page);
    const archive = page.getByRole("button", {
      name: "Archive conversation",
      exact: true,
    });
    await archive.click();
    const archiveConfirmation = page.getByRole("group", {
      name: "Archive this conversation?",
    });
    await expect(archiveConfirmation).toContainText(
      "Archiving stops new messages and AI work here.",
    );
    await expect(archiveConfirmation).toContainText(
      "Your history remains visible and is not deleted.",
    );
    await expect(archiveConfirmation).toContainText(
      "Confirmed memory and How I want support remain separately governed.",
    );
    await expect(
      archiveConfirmation.getByRole("button", {
        name: "Archive conversation",
      }),
    ).toBeFocused();
    await archiveConfirmation.getByRole("button", { name: "Cancel" }).click();
    await expect(archive).toBeFocused();
    await archive.click();
    await page
      .getByRole("group", { name: "Archive this conversation?" })
      .getByRole("button", { name: "Archive conversation" })
      .click();

    await expect(
      page.getByRole("heading", { name: "Archived conversation" }),
    ).toBeFocused();
    await expect(page.getByLabel("Message your companion")).toHaveCount(0);
    const reopen = page.getByRole("button", {
      name: "Reopen conversation",
      exact: true,
    });
    await openPrivateDetails(page);
    await expect(reopen).toBeVisible();
    await reopen.click();
    const reopenConfirmation = page.getByRole("group", {
      name: "Reopen this conversation?",
    });
    await expect(reopenConfirmation).toContainText(
      "Reopening starts a new continuity segment.",
    );
    await expect(reopenConfirmation).toContainText(
      "they are not automatically used as current conversation history",
    );
    await expect(reopenConfirmation).toContainText(
      "Confirmed memory and How I want support remain separately available under their own controls.",
    );
    await reopenConfirmation
      .getByRole("button", { name: "Reopen conversation" })
      .click();

    await expect(page.getByLabel("Message your companion")).toBeFocused();
    await expect(
      page.getByText("A6_BROWSER_ARCHIVE_REOPEN_CANARY"),
    ).toBeVisible();
    await expect(
      page.getByRole("button", {
        name: "Archive conversation",
        exact: true,
        includeHidden: true,
      }),
    ).toBeAttached();
    await page.setViewportSize({ width: 390, height: 844 });
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
    ).toBe(true);
  } finally {
    await context.close();
  }
});

test("[EMO-CTX-PRI-059][FR-PRI-009] previews and confirms Reset Continuity without an erasure claim", async ({
  baseURL,
  browser,
}) => {
  if (!baseURL) throw new Error("Playwright base URL is required.");

  const context = await browser.newContext({ baseURL });
  const page = await context.newPage();
  try {
    await startSession(page, "Maya");
    await page.goto("/private");
    await page
      .getByLabel("Message your companion")
      .fill("A7_BROWSER_RESET_VISIBLE_HISTORY_CANARY");
    await page.getByRole("button", { name: "Send privately" }).click();
    await expect(
      page.getByText("A7_BROWSER_RESET_VISIBLE_HISTORY_CANARY"),
    ).toBeVisible();

    const beforeResponse = await context.request.post("/api/private/threads", {
      headers: { "Idempotency-Key": "a7-browser-before-reset" },
    });
    const before = (await beforeResponse.json()) as Command<Thread>;
    expect(before.data.lifecycleCapabilities.canResetContinuity).toBe(true);

    await openPrivateDetails(page);
    const reset = page.getByRole("button", {
      name: "Reset continuity",
      exact: true,
    });
    await reset.click();
    const confirmation = page.getByRole("group", {
      name: "Reset conversation continuity?",
    });
    await expect(confirmation).toContainText(
      "Earlier messages remain visible, but they will not be used as current conversation history.",
    );
    await expect(confirmation).toContainText(
      "Confirmed memory and How I want support remain separately available.",
    );
    await expect(confirmation).toContainText(
      "This does not delete provider copies or withdraw those separate sources.",
    );
    await expect(
      confirmation.getByRole("button", { name: "Reset continuity" }),
    ).toBeFocused();
    await confirmation.getByRole("button", { name: "Cancel" }).click();
    await expect(reset).toBeFocused();

    await reset.click();
    await page
      .getByRole("group", { name: "Reset conversation continuity?" })
      .getByRole("button", { name: "Reset continuity" })
      .click();
    await expect(page.getByLabel("Message your companion")).toBeFocused();
    await expect(
      page.getByText("A7_BROWSER_RESET_VISIBLE_HISTORY_CANARY"),
    ).toBeVisible();

    const afterResponse = await context.request.post("/api/private/threads", {
      headers: { "Idempotency-Key": "a7-browser-after-reset" },
    });
    const after = (await afterResponse.json()) as Command<Thread>;
    expect(after.data).toMatchObject({
      id: before.data.id,
      status: "active",
      continuityEpoch: before.data.continuityEpoch + 1,
      eligibilityEpoch: before.data.eligibilityEpoch + 1,
      lifecycleCapabilities: { canResetContinuity: true },
    });
    expect(
      after.data.messages.some(
        ({ content }) => content === "A7_BROWSER_RESET_VISIBLE_HISTORY_CANARY",
      ),
    ).toBe(true);
    await page.setViewportSize({ width: 390, height: 844 });
    const overflow = await horizontalOverflowDiagnostics(page);
    expect(
      overflow.documentScrollWidth,
      JSON.stringify(overflow, null, 2),
    ).toBeLessThanOrEqual(overflow.viewportWidth);
  } finally {
    await context.close();
  }
});

test("[EMO-CTX-PRI-036][037][038][039][040][042][FR-PRI-009] browses bounded archived history without reopening writes", async ({
  baseURL,
  browser,
}) => {
  if (!baseURL) throw new Error("Playwright base URL is required.");

  const context = await browser.newContext({ baseURL });
  const page = await context.newPage();
  try {
    await startSession(page, "Maya");
    const existingResponse = await context.request.post(
      "/api/private/threads",
      {
        headers: { "Idempotency-Key": "a5-browser-existing-thread" },
      },
    );
    const existing = (await existingResponse.json()) as Command<Thread>;
    const seedResponse = await context.request.post("/api/private/threads", {
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": "a5-browser-seed-conversation",
      },
      data: {
        command: "new_conversation",
        expectedActiveThreadId: existing.data.id,
        expectedActiveThreadVersion: existing.data.version,
      },
    });
    let target = ((await seedResponse.json()) as Command<Thread>).data;

    for (let index = 0; index < 52; index += 1) {
      const messageResponse = await context.request.post(
        `/api/private/threads/${target.id}/messages`,
        {
          data: {
            text: `A5_BROWSER_BOUNDED_MESSAGE_${String(index).padStart(2, "0")}`,
            clientMessageId: `a5-browser-message-${String(index).padStart(3, "0")}`,
            expectedThreadVersion: target.version,
          },
        },
      );
      expect(messageResponse.status()).toBe(200);
      target = ((await messageResponse.json()) as Command<{ thread: Thread }>)
        .data.thread;
    }
    expect(target.messages).toHaveLength(50);
    expect(target.olderMessagesCursor).toEqual(expect.any(String));

    const archiveTargetResponse = await context.request.post(
      "/api/private/threads",
      {
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": "a5-browser-archive-target",
        },
        data: {
          command: "new_conversation",
          expectedActiveThreadId: target.id,
          expectedActiveThreadVersion: target.version,
        },
      },
    );
    let active = ((await archiveTargetResponse.json()) as Command<Thread>).data;

    for (let index = 0; index < 20; index += 1) {
      const nextResponse = await context.request.post("/api/private/threads", {
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": `a5-browser-list-${String(index).padStart(3, "0")}`,
        },
        data: {
          command: "new_conversation",
          expectedActiveThreadId: active.id,
          expectedActiveThreadVersion: active.version,
        },
      });
      active = ((await nextResponse.json()) as Command<Thread>).data;
    }

    await page.goto("/private");
    await expect(
      page.getByRole("navigation", { name: "Conversation history" }),
    ).toContainText("Only you");
    await expect(
      page.getByRole("navigation", { name: "Conversation history" }),
    ).not.toContainText("A5_BROWSER_BOUNDED_MESSAGE");
    await page
      .getByRole("button", { name: "Load older conversations" })
      .click();
    await page
      .getByRole("combobox", { name: "Filter conversations" })
      .selectOption("archived");
    const targetButton = page.locator(`[data-thread-id="${target.id}"]`);
    await expect(targetButton).toBeVisible();
    await targetButton.click();

    const archivedHeading = page.getByRole("heading", {
      name: "Archived conversation",
    });
    await expect(archivedHeading).toBeFocused();
    await expect(page.getByText("Archive is not deletion.")).toBeVisible();
    await expect(page.getByText("A5_BROWSER_BOUNDED_MESSAGE_51")).toBeVisible();
    await expect(page.getByText("A5_BROWSER_BOUNDED_MESSAGE_00")).toHaveCount(
      0,
    );
    await page.getByRole("button", { name: "Load older messages" }).click();
    await expect(page.getByText("A5_BROWSER_BOUNDED_MESSAGE_00")).toBeVisible();
    await expect(page.getByLabel("Message your companion")).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "Organize my thoughts" }),
    ).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "New conversation", exact: true }),
    ).toHaveCount(0);

    await page
      .getByRole("button", { name: "AI activity", exact: true })
      .click();
    const activity = page.getByRole("dialog", {
      name: "AI activity",
      exact: true,
    });
    await expect(activity.getByText("Response not shown")).toHaveCount(20);
    await activity
      .getByRole("button", { name: "Load older AI activity" })
      .click();
    await expect(activity.getByText("Response not shown")).toHaveCount(40);
    await activity
      .getByRole("button", { name: "Load older AI activity" })
      .click();
    await expect(activity.getByText("Response not shown")).toHaveCount(52);
    await expect(activity).not.toContainText("pending_execution");
    await expect(activity).not.toContainText("A5_BROWSER_BOUNDED_MESSAGE");

    await page
      .getByRole("button", { name: "Close AI activity", exact: true })
      .click();
    await page
      .getByRole("button", { name: "Return to current conversation" })
      .click();
    await expect(
      page.getByRole("heading", { name: "Private conversation" }),
    ).toBeFocused();
    await expect(page.getByLabel("Message your companion")).toBeVisible();
    await expect(
      page.getByRole("button", {
        name: "New conversation",
        exact: true,
        includeHidden: true,
      }),
    ).toBeAttached();
    await page.setViewportSize({ width: 390, height: 844 });
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
    ).toBe(true);
  } finally {
    await context.close();
  }
});

test("[EMO-CTX-PRI-063][064][066][068][FR-PRI-009] confirms and preserves the restrictive Private context mode", async ({
  baseURL,
  browser,
}) => {
  if (!baseURL) throw new Error("Playwright base URL is required.");

  const context = await browser.newContext({ baseURL });
  const page = await context.newPage();
  try {
    await startSession(page, "Maya");
    const existingResponse = await context.request.post(
      "/api/private/threads",
      { headers: { "Idempotency-Key": "a10-browser-existing-thread" } },
    );
    const existing = (await existingResponse.json()) as Command<Thread>;
    const isolatedResponse = await context.request.post(
      "/api/private/threads",
      {
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": "a10-browser-isolated-thread",
        },
        data: {
          command: "new_conversation",
          expectedActiveThreadId: existing.data.id,
          expectedActiveThreadVersion: existing.data.version,
        },
      },
    );
    const isolated = (await isolatedResponse.json()) as Command<Thread>;
    expect(isolated.data).toMatchObject({
      contextMode: "ordinary",
      contextModeVersion: 1,
      lifecycleCapabilities: { canEnterCurrentSegmentOnly: true },
    });

    await page.goto("/private");
    const olderText = "A10_BROWSER_VISIBLE_OUTSIDE_CONTEXT_CANARY";
    await page.getByLabel("Message your companion").fill(olderText);
    await page.getByRole("button", { name: "Send privately" }).click();
    const olderMessage = page.locator("article").filter({ hasText: olderText });
    await expect(olderMessage).toBeVisible();
    await openMessageActions(olderMessage);
    await expect(
      olderMessage.getByRole("button", { name: "Organize my thoughts" }),
    ).toBeVisible();

    await openPrivateDetails(page);
    const restrict = page.getByRole("button", {
      name: "Use current conversation only",
      exact: true,
    });
    await restrict.click();
    const confirmation = page.getByRole("group", {
      name: "Use current conversation only?",
    });
    await expect(confirmation).toContainText(
      "Earlier messages remain visible but outside current model context.",
    );
    await expect(confirmation).toContainText(
      "Confirmed memory and How I want support are not deleted or withdrawn, but they will not be used in this conversation.",
    );
    await expect(confirmation).toContainText(
      "Broader continuity cannot currently be restored inside this conversation.",
    );
    await expect(
      confirmation.getByRole("button", {
        name: "Use current conversation only",
      }),
    ).toBeFocused();
    await confirmation.getByRole("button", { name: "Cancel" }).click();
    await expect(restrict).toBeFocused();

    await restrict.click();
    await page
      .getByRole("group", { name: "Use current conversation only?" })
      .getByRole("button", { name: "Use current conversation only" })
      .click();
    const indicator = page.getByRole("status").filter({
      hasText: "Current conversation only",
    });
    await expect(indicator).toContainText(
      "Earlier history remains visible. Confirmed memory and How I want support remain saved but are not used in this conversation.",
    );
    await expect(page.getByLabel("Message your companion")).toBeFocused();
    await expect(olderMessage).toBeVisible();
    await expect(
      olderMessage.getByRole("button", { name: "Organize my thoughts" }),
    ).toHaveCount(0);
    await expect(restrict).toHaveCount(0);

    const restrictedResponse = await context.request.post(
      "/api/private/threads",
      { headers: { "Idempotency-Key": "a10-browser-restricted-read" } },
    );
    const restricted = (await restrictedResponse.json()) as Command<Thread>;
    expect(restricted.data).toMatchObject({
      id: isolated.data.id,
      contextMode: "current_segment_only",
      contextModeVersion: 2,
      continuityEpoch: isolated.data.continuityEpoch + 1,
      eligibilityEpoch: isolated.data.eligibilityEpoch + 1,
      lifecycleCapabilities: { canEnterCurrentSegmentOnly: false },
    });
    expect(
      restricted.data.messages.find(({ content }) => content === olderText),
    ).toMatchObject({ canStructure: false });

    const currentText = "A10_BROWSER_CURRENT_SEGMENT_CANARY";
    await page.getByLabel("Message your companion").fill(currentText);
    await page.getByRole("button", { name: "Send privately" }).click();
    const currentMessage = page
      .locator("article")
      .filter({ hasText: currentText });
    await expect(currentMessage).toBeVisible();
    await openMessageActions(currentMessage);
    await expect(
      currentMessage.getByRole("button", { name: "Organize my thoughts" }),
    ).toBeVisible();
    await expect(indicator).toBeVisible();

    await openPrivateDetails(page);
    await page
      .getByRole("button", { name: "Archive conversation", exact: true })
      .click();
    await page
      .getByRole("group", { name: "Archive this conversation?" })
      .getByRole("button", { name: "Archive conversation" })
      .click();
    await expect(indicator).toBeVisible();
    await expect(page.getByLabel("Message your companion")).toHaveCount(0);
    await page.setViewportSize({ width: 390, height: 844 });
    const overflow = await horizontalOverflowDiagnostics(page);
    expect(
      overflow.documentScrollWidth,
      JSON.stringify(overflow, null, 2),
    ).toBeLessThanOrEqual(overflow.viewportWidth);
  } finally {
    await context.close();
  }
});

test("[EMO-CTX-PRI-071][072][077][078][FR-PRI-009] withdraws future AI use while retaining active and archived transcript", async ({
  baseURL,
  browser,
}) => {
  if (!baseURL) throw new Error("Playwright base URL is required.");

  const context = await browser.newContext({ baseURL });
  const page = await context.newPage();
  try {
    await startSession(page, "Maya");
    const existingResponse = await context.request.post(
      "/api/private/threads",
      { headers: { "Idempotency-Key": "a11-browser-existing-thread" } },
    );
    const existing = (await existingResponse.json()) as Command<Thread>;
    const isolatedResponse = await context.request.post(
      "/api/private/threads",
      {
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": "a11-browser-isolated-thread",
        },
        data: {
          command: "new_conversation",
          expectedActiveThreadId: existing.data.id,
          expectedActiveThreadVersion: existing.data.version,
        },
      },
    );
    const isolated = (await isolatedResponse.json()) as Command<Thread>;
    expect(isolated.data.messages).toEqual([]);

    await page.goto("/private");
    const activeText = "A11_BROWSER_ACTIVE_WITHDRAWAL_CANARY";
    await page.getByLabel("Message your companion").fill(activeText);
    await page.getByRole("button", { name: "Send privately" }).click();
    const activeMessage = page
      .locator("article")
      .filter({ hasText: activeText });
    await openMessageActions(activeMessage);
    const activeWithdrawal = activeMessage.getByRole("button", {
      name: "Stop future AI use",
    });
    await expect(activeWithdrawal).toBeVisible();
    await activeWithdrawal.click();
    const activeConfirmation = activeMessage.getByRole("group", {
      name: "Stop future AI use of this message?",
    });
    await expect(activeConfirmation).toContainText(
      "The message stays visible, but it will not be used in later AI work.",
    );
    await expect(activeConfirmation).toContainText(
      "This does not hide the message, prevent the same topic from appearing elsewhere",
    );
    await expect(activeConfirmation).toContainText(
      "change Confirmed memory or How I want support, delete provider copies, or erase stored data",
    );
    await expect(
      activeConfirmation.getByRole("button", {
        name: "Stop future AI use",
      }),
    ).toBeFocused();
    await activeConfirmation.getByRole("button", { name: "Cancel" }).click();
    await expect(activeWithdrawal).toBeFocused();

    await activeWithdrawal.click();
    await activeConfirmation
      .getByRole("button", { name: "Stop future AI use" })
      .click();
    await expect(activeMessage.getByRole("status")).toHaveText(
      "Not used for future AI",
    );
    await expect(activeMessage).toContainText(activeText);
    await expect(
      activeMessage.getByRole("button", { name: "Stop future AI use" }),
    ).toHaveCount(0);
    await expect(
      activeMessage.getByRole("button", { name: "Organize my thoughts" }),
    ).toHaveCount(0);
    await expect(
      page.getByRole("heading", { name: "Private conversation" }),
    ).toBeFocused();

    const activeReadResponse = await context.request.get(
      `/api/private/threads/${isolated.data.id}`,
    );
    const activeRead = (await activeReadResponse.json()) as Command<Thread>;
    expect(
      activeRead.data.messages.find(({ content }) => content === activeText),
    ).toMatchObject({
      futureModelUseState: "withdrawn",
      futureModelUseVersion: 2,
      canWithdrawFutureUse: false,
      canStructure: false,
    });

    const archivedText = "A11_BROWSER_ARCHIVED_WITHDRAWAL_CANARY";
    await page.getByLabel("Message your companion").fill(archivedText);
    await page.getByRole("button", { name: "Send privately" }).click();
    const archivedMessage = page
      .locator("article")
      .filter({ hasText: archivedText });
    await openMessageActions(archivedMessage);
    await expect(
      archivedMessage.getByRole("button", { name: "Stop future AI use" }),
    ).toBeVisible();
    await openPrivateDetails(page);
    await page
      .getByRole("button", { name: "Archive conversation", exact: true })
      .click();
    await page
      .getByRole("group", { name: "Archive this conversation?" })
      .getByRole("button", { name: "Archive conversation" })
      .click();
    await expect(
      page.getByRole("heading", { name: "Archived conversation" }),
    ).toBeFocused();
    await openMessageActions(archivedMessage);
    const archivedWithdrawal = archivedMessage.getByRole("button", {
      name: "Stop future AI use",
    });
    await expect(archivedWithdrawal).toBeVisible();
    await archivedWithdrawal.click();
    const archivedConfirmation = archivedMessage.getByRole("group", {
      name: "Stop future AI use of this message?",
    });
    await archivedConfirmation
      .getByRole("button", { name: "Stop future AI use" })
      .click();
    await expect(archivedMessage.getByRole("status")).toHaveText(
      "Not used for future AI",
    );
    await expect(archivedMessage).toContainText(archivedText);
    await expect(page.getByLabel("Message your companion")).toHaveCount(0);

    await page.setViewportSize({ width: 390, height: 844 });
    const overflow = await horizontalOverflowDiagnostics(page);
    expect(
      overflow.documentScrollWidth,
      JSON.stringify(overflow, null, 2),
    ).toBeLessThanOrEqual(overflow.viewportWidth);
  } finally {
    await context.close();
  }
});
