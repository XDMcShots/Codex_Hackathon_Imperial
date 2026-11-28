import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

import { createActiveRoom, startSession } from "./support/active-room";

test("[EMO-UX-007B] keeps private chrome quiet, activity lazy and exact message actions owner-private", async ({
  browser,
  baseURL,
}) => {
  if (!baseURL) throw new Error("A loopback test URL is required.");
  const maya = await browser.newContext({ baseURL });
  const daniel = await browser.newContext({ baseURL });
  try {
    const page = await maya.newPage(),
      other = await daniel.newPage();
    await Promise.all([
      startSession(page, "Maya"),
      startSession(other, "Daniel"),
    ]);
    let initial = (
      await (
        await maya.request.post("/api/private/threads", {
          headers: { "Idempotency-Key": `ux007-current-${Date.now()}` },
        })
      ).json()
    ).data;
    if (initial.messages.length) {
      const next = await maya.request.post("/api/private/threads", {
        headers: { "Idempotency-Key": `ux007-fresh-${Date.now()}` },
        data: {
          command: "new_conversation",
          expectedActiveThreadId: initial.id,
          expectedActiveThreadVersion: initial.version,
        },
      });
      expect(next.ok()).toBe(true);
      initial = (await next.json()).data;
    }
    let historyReads = 0,
      modelRequests = 0;
    page.on("request", (request) => {
      if (request.url().endsWith(`/api/private/threads/${initial.id}/runs`)) {
        if (request.method() === "GET") historyReads += 1;
        if (request.method() === "POST") modelRequests += 1;
      }
    });
    await page.goto(`/private?thread=${initial.id}`);
    await expect(
      page.getByRole("heading", { name: "Private conversation", exact: true }),
    ).toBeVisible();
    await expect(
      page.getByText("The newest bounded page is shown first.", {
        exact: false,
      }),
    ).toBeHidden();
    await expect(
      page.getByRole("dialog", { name: "AI activity", exact: true }),
    ).toBeHidden();
    const disclosure = page.getByLabel(
      "Your companion AI processing disclosure",
    );
    await expect(disclosure).toBeVisible();
    await expect(disclosure).toHaveAttribute("data-model-provider", "fake");
    expect(historyReads).toBe(0);
    expect(modelRequests).toBe(0);

    const composer = page.getByLabel("Message your companion");
    await composer.fill("UX007_OWNER_PRIVATE_DRAFT");
    const activityTrigger = page.getByRole("button", {
      name: "AI activity",
      exact: true,
    });
    await activityTrigger.click();
    const activity = page.getByRole("dialog", {
      name: "AI activity",
      exact: true,
    });
    await expect(activity).toBeVisible();
    await expect(
      activity.getByText("No AI activity is recorded", { exact: false }),
    ).toBeVisible();
    expect(historyReads).toBe(1);
    expect(modelRequests).toBe(0);
    await page.keyboard.press("Escape");
    await expect(activity).toBeHidden();
    await expect(activityTrigger).toBeFocused();
    await expect(composer).toHaveValue("UX007_OWNER_PRIVATE_DRAFT");

    await page
      .getByRole("button", { name: "Send privately", exact: true })
      .click();
    await expect(
      page.getByText("It sounds like the impact matters most right now.", {
        exact: false,
      }),
    ).toBeVisible();
    await expect(disclosure).toBeHidden();
    expect(modelRequests).toBe(1);
    await page
      .getByRole("button", { name: "Conversation details", exact: true })
      .click();
    await page
      .getByRole("button", { name: "About AI & privacy", exact: true })
      .click();
    await expect(disclosure).toBeVisible();
    await expect(
      page.getByRole("button", {
        name: "Close About AI & privacy",
        exact: true,
      }),
    ).toBeFocused();
    await page
      .getByRole("button", { name: "Close About AI & privacy", exact: true })
      .click();

    const message = page
      .locator("article")
      .filter({ hasText: "UX007_OWNER_PRIVATE_DRAFT" });
    const action = message.getByRole("button", {
      name: "Organize my thoughts",
      exact: true,
    });
    await expect(action).toBeHidden();
    await message.locator('summary[aria-label="Message actions"]').click();
    await expect(action).toBeVisible();
    expect(modelRequests).toBe(1);
    const reflection = page.waitForRequest(
      (request) =>
        request.method() === "POST" &&
        request.url().endsWith(`/api/private/threads/${initial.id}/runs`),
    );
    await action.click();
    const request = await reflection;
    expect(request.postDataJSON().taskId).toBe("AI-PRI-REFLECT-001");
    const current = (
      await (
        await maya.request.get(`/api/private/threads/${initial.id}`)
      ).json()
    ).data;
    expect(request.postDataJSON().sourceMessageId).toBe(
      current.messages.find(
        (item: { content: string }) =>
          item.content === "UX007_OWNER_PRIVATE_DRAFT",
      ).id,
    );
    await other.goto("/private");
    await expect(other.locator("body")).not.toContainText(
      "UX007_OWNER_PRIVATE_DRAFT",
    );
    expect(
      (await daniel.request.get(`/api/private/threads/${initial.id}`)).status(),
    ).toBe(404);
  } finally {
    await Promise.all([maya.close(), daniel.close()]);
  }
});

test("[EMO-UX-007B][NFR-A11Y-001] shares one Chats rail while preserving ordinary Room chat, drafts and governed support", async ({
  browser,
  baseURL,
}, testInfo) => {
  if (!baseURL) throw new Error("A loopback test URL is required.");
  const maya = await browser.newContext({ baseURL }),
    daniel = await browser.newContext({ baseURL });
  try {
    const page = await maya.newPage(),
      other = await daniel.newPage();
    await Promise.all([
      startSession(page, "Maya"),
      startSession(other, "Daniel"),
    ]);
    const { caseId } = await createActiveRoom(
      maya,
      daniel,
      `ux007-room-${Date.now()}`,
    );
    const room = (
      await (await maya.request.get(`/api/cases/${caseId}/room`)).json()
    ).data;
    let interventions = 0;
    page.on("request", (request) => {
      if (
        request.method() === "POST" &&
        request.url().includes("/interventions")
      )
        interventions += 1;
    });
    await page.bringToFront();
    await page.goto(`/rooms/${room.roomId}`);
    await expect(page.locator('[role="status"][data-state]')).toHaveAttribute(
      "data-state",
      "live",
    );
    const history = page.getByRole("navigation", {
      name: "Conversation history",
    });
    await expect(history).toBeVisible();
    await expect(history).not.toContainText("UX007_OWNER_PRIVATE_DRAFT");
    await expect(
      page.getByRole("complementary", { name: "Room support" }),
    ).toHaveCount(0);
    const composer = page.getByLabel("Message the room");
    await composer.fill("UX007 shared human conversation");
    const savedResponse = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname ===
          `/api/rooms/${room.roomId}/messages`,
    );
    await page
      .getByRole("button", { name: "Send message", exact: true })
      .click();
    expect((await savedResponse).status()).toBe(200);
    await expect(page.getByLabel("Room messages")).toContainText(
      "UX007 shared human conversation",
    );
    expect(interventions).toBe(0);
    // A newer Room projection may arrive before the matching saved receipt.
    // Both acknowledgements are valid; verify persistence and recovery as well.
    await expect(page.locator("#composer-status")).toHaveText(
      /^Message saved\.(?: Refresh messages to see the current Room\.)?$/,
    );
    const persistedResponse = await maya.request.get(
      `/api/rooms/${room.roomId}`,
    );
    expect(persistedResponse.status()).toBe(200);
    const persisted = (await persistedResponse.json()).data;
    expect(
      persisted.messages.filter(
        (message: { text: string }) =>
          message.text === "UX007 shared human conversation",
      ),
    ).toHaveLength(1);
    await page.reload();
    await expect(
      page
        .getByLabel("Room messages")
        .getByText("UX007 shared human conversation", {
          exact: true,
        }),
    ).toHaveCount(1);
    await expect(composer).toBeEnabled();
    expect(interventions).toBe(0);
    await expect(page.locator('[role="status"][data-state]')).toHaveAttribute(
      "data-state",
      "live",
    );

    await composer.fill("UX007 unsent Room draft");
    const tools = page.getByRole("button", {
      name: "Open Room tools",
      exact: true,
    });
    await tools.click();
    await expect(
      page.getByRole("dialog", { name: "Room tools", exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole("tab", { name: "Work together", exact: true }),
    ).toHaveAttribute("aria-selected", "true");
    await expect(composer).toBeEnabled();
    await page.getByRole("tab", { name: "Context", exact: true }).click();
    await expect(
      page.getByText("Emorapy in this Room", { exact: true }),
    ).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(tools).toBeFocused();
    await expect(composer).toHaveValue("UX007 unsent Room draft");
    await page
      .getByRole("button", { name: "Safety & leave", exact: true })
      .click();
    // UX-009P (PR-03): Work together also links to private preparation, so
    // the safety entry is matched by its exact link name.
    await expect(
      page.getByRole("link", { name: "Prepare privately", exact: true }),
    ).toBeVisible();
    await page.keyboard.press("Escape");
    expect(interventions).toBe(0);
    await expect(composer).toHaveValue("UX007 unsent Room draft");
    await composer.fill("");
    await page.screenshot({
      path: testInfo.outputPath("desktop-shared.png"),
      fullPage: true,
    });
    const axe = await new AxeBuilder({ page }).analyze();
    expect(
      axe.violations.filter((item) =>
        ["critical", "serious"].includes(item.impact ?? ""),
      ),
    ).toEqual([]);
    await page.setViewportSize({ width: 320, height: 900 });
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
    ).toBe(true);
    await page
      .getByRole("button", { name: "AI activity", exact: true })
      .click();
    await expect(
      page.getByRole("dialog", { name: "AI activity", exact: true }),
    ).toHaveAttribute("aria-modal", "true");
    await page.keyboard.press("Escape");
  } finally {
    await Promise.all([maya.close(), daniel.close()]);
  }
});
