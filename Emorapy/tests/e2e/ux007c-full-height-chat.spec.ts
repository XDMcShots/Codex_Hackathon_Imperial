import { expect, test, type Page } from "@playwright/test";

import { createActiveRoom, startSession } from "./support/active-room";

async function expectBottomComposer(page: Page, inputLabel: string) {
  const form = page.locator("form").filter({
    has: page.getByLabel(inputLabel, { exact: true }),
  });
  await expect(form).toBeVisible();
  await expect(page.locator('meta[name="viewport"]')).toHaveAttribute(
    "content",
    /interactive-widget=resizes-content/,
  );
  await expect
    .poll(async () => {
      const box = await form.boundingBox();
      const gap = box ? page.viewportSize()!.height - box.y - box.height : 9999;
      return gap >= 0 && gap <= 48;
    })
    .toBe(true);
  const box = (await form.boundingBox())!;
  expect(box.y).toBeGreaterThan(0);
  expect(box.y + box.height).toBeLessThanOrEqual(page.viewportSize()!.height);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
}

test("[EMO-UX-007C] allocates tall and short Private viewports without losing disclosure, draft or source controls", async ({
  browser,
  baseURL,
}) => {
  if (!baseURL) throw new Error("An isolated loopback test URL is required.");
  const context = await browser.newContext({
    baseURL,
    viewport: { width: 1280, height: 1100 },
  });
  try {
    const page = await context.newPage();
    await startSession(page, "Maya");
    const existing = (
      await (
        await context.request.post("/api/private/threads", {
          headers: {
            "Idempotency-Key": `ux007c-viewport-current-${Date.now()}`,
          },
        })
      ).json()
    ).data;
    const response = await context.request.post("/api/private/threads", {
      headers: { "Idempotency-Key": `ux007c-viewport-fresh-${Date.now()}` },
      data: {
        command: "new_conversation",
        expectedActiveThreadId: existing.id,
        expectedActiveThreadVersion: existing.version,
      },
    });
    expect(response.ok()).toBe(true);
    const thread = (await response.json()).data;
    await page.goto(`/private?thread=${thread.id}`);
    const input = page.getByLabel("Message your companion", {
      exact: true,
    });
    await input.fill("I would like to explain what changed in our plans.");
    await page
      .getByRole("button", { name: "Send privately", exact: true })
      .click();
    await expect(
      page.getByText("It sounds like the impact matters most right now.", {
        exact: false,
      }),
    ).toBeVisible();
    for (const viewport of [
      { width: 1280, height: 1100 },
      { width: 1280, height: 600 },
      { width: 390, height: 900 },
      { width: 320, height: 600 },
    ]) {
      await page.setViewportSize(viewport);
      await expectBottomComposer(page, "Message your companion");
    }
    const initialInputHeight = (await input.boundingBox())!.height;
    await input.fill(
      "My draft stays here.\nA second line.\nA third line.\nA fourth line.",
    );
    await expect
      .poll(async () => (await input.boundingBox())!.height)
      .toBeGreaterThan(initialInputHeight);
    expect((await input.boundingBox())!.height).toBeLessThanOrEqual(150);
    await page
      .getByRole("button", { name: "About AI & privacy", exact: true })
      .click();
    await expect(
      page.getByLabel("Your companion AI processing disclosure"),
    ).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(input).toHaveValue(
      "My draft stays here.\nA second line.\nA third line.\nA fourth line.",
    );
    await expectBottomComposer(page, "Message your companion");
  } finally {
    await context.close();
  }
});

test("[EMO-UX-007C] preserves the exact Private reading anchor when an older page is prepended", async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(60_000);
  if (!baseURL) throw new Error("An isolated loopback test URL is required.");
  const context = await browser.newContext({
    baseURL,
    viewport: { width: 1280, height: 900 },
  });
  try {
    const page = await context.newPage();
    await startSession(page, "Maya");
    let thread = (
      await (
        await context.request.post("/api/private/threads", {
          headers: { "Idempotency-Key": `ux007c-history-${Date.now()}` },
        })
      ).json()
    ).data;
    for (let i = 0; i < 52; i++) {
      const response = await context.request.post(
        `/api/private/threads/${thread.id}/messages`,
        {
          data: {
            text: `A private note about our plans, number ${i + 1}.`,
            clientMessageId: `ux007c-history-${i}`,
            expectedThreadVersion: thread.version,
          },
        },
      );
      expect(response.ok()).toBe(true);
      thread = (await response.json()).data.thread;
    }
    await page.goto(`/private?thread=${thread.id}`);
    const transcript = page.getByLabel("Private messages", { exact: true });
    await expect(transcript).toBeVisible();
    await transcript.evaluate((e) => {
      e.scrollTop = 0;
    });
    const first = transcript.locator("[data-message-id]").first();
    const id = await first.getAttribute("data-message-id");
    const offset =
      (await first.boundingBox())!.y - (await transcript.boundingBox())!.y;
    await page
      .getByRole("button", { name: "Load older messages", exact: true })
      .click();
    await expect(
      page.getByText("A private note about our plans, number 1.", {
        exact: true,
      }),
    ).toBeVisible();
    await expect
      .poll(async () => {
        const box = await transcript
          .locator(`[data-message-id="${id}"]`)
          .boundingBox();
        return Math.abs(box!.y - (await transcript.boundingBox())!.y - offset);
      })
      .toBeLessThan(4);
  } finally {
    await context.close();
  }
});

test("[EMO-UX-007C] follows new Shared messages only at the end and preserves a draft while reading history", async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(60_000);
  if (!baseURL) throw new Error("An isolated loopback test URL is required.");
  const maya = await browser.newContext({
    baseURL,
    viewport: { width: 1280, height: 900 },
  });
  const daniel = await browser.newContext({ baseURL });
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
      `ux007c-follow-${Date.now()}`,
    );
    const room = (
      await (await maya.request.get(`/api/cases/${caseId}/room`)).json()
    ).data;
    const actor = (await (await daniel.request.get("/api/me")).json()).data;
    async function post(text: string) {
      const id = crypto.randomUUID();
      const response = await daniel.request.post(
        `/api/rooms/${room.roomId}/messages`,
        {
          headers: {
            "Idempotency-Key": `ux007c-${id}`,
            "X-Emorapy-Expected-Principal": actor.id,
          },
          data: {
            text,
            clientMessageId: id,
            facilitatorRequested: false,
            replyTo: null,
          },
        },
      );
      expect(response.ok()).toBe(true);
    }
    for (let i = 0; i < 12; i++)
      await post(`A shared update about our plans, number ${i + 1}.`);
    await page.goto(`/rooms/${room.roomId}`);
    const transcript = page.getByLabel("Room messages", { exact: true });
    await expect(transcript).toBeVisible();
    await expect
      .poll(() =>
        transcript.evaluate(
          (e) => e.scrollHeight - e.clientHeight - e.scrollTop,
        ),
      )
      .toBeLessThan(3);
    const input = page.getByLabel("Message the room", { exact: true });
    await input.fill("My draft remains separate from Daniel's new message.");
    await transcript.evaluate((e) => {
      e.scrollTop = 0;
    });
    await expect(
      page.getByRole("button", { name: "Latest messages", exact: true }),
    ).toBeVisible();
    await post("A new update while Maya is reading earlier messages.");
    await expect(transcript).toContainText(
      "A new update while Maya is reading earlier messages.",
    );
    expect(await transcript.evaluate((e) => e.scrollTop)).toBeLessThan(4);
    await expect(input).toHaveValue(
      "My draft remains separate from Daniel's new message.",
    );
    await page
      .getByRole("button", { name: "Latest messages", exact: true })
      .click();
    await post("Another update while Maya is at the end.");
    await expect(transcript).toContainText(
      "Another update while Maya is at the end.",
    );
    await expect
      .poll(() =>
        transcript.evaluate(
          (e) => e.scrollHeight - e.clientHeight - e.scrollTop,
        ),
      )
      .toBeLessThan(3);
  } finally {
    await Promise.all([maya.close(), daniel.close()]);
  }
});

test("[EMO-UX-007C] gives Shared chat the remaining height while retaining governed support and human Send", async ({
  browser,
  baseURL,
}) => {
  if (!baseURL) throw new Error("An isolated loopback test URL is required.");
  const maya = await browser.newContext({
    baseURL,
    viewport: { width: 1280, height: 1100 },
  });
  const daniel = await browser.newContext({ baseURL });
  try {
    const page = await maya.newPage();
    const other = await daniel.newPage();
    await Promise.all([
      startSession(page, "Maya"),
      startSession(other, "Daniel"),
    ]);
    const { caseId } = await createActiveRoom(
      maya,
      daniel,
      `ux007c-${Date.now()}`,
    );
    const room = (
      await (await maya.request.get(`/api/cases/${caseId}/room`)).json()
    ).data;
    await page.goto(`/rooms/${room.roomId}`);
    await expectBottomComposer(page, "Message the room");
    const input = page.getByLabel("Message the room", { exact: true });
    await input.fill("An unsent draft with an exact Room audience.");
    await page
      .getByRole("button", { name: "Open Room tools", exact: true })
      .click();
    await expect(
      page.getByRole("dialog", { name: "Room tools", exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Send message", exact: true }),
    ).toBeEnabled();
    await page.keyboard.press("Escape");
    await expect(input).toHaveValue(
      "An unsent draft with an exact Room audience.",
    );
    for (const viewport of [
      { width: 1280, height: 600 },
      { width: 390, height: 900 },
      { width: 320, height: 600 },
    ]) {
      await page.setViewportSize(viewport);
      await expectBottomComposer(page, "Message the room");
    }
    await page
      .getByRole("button", { name: "Safety & leave", exact: true })
      .click();
    // UX-009P (PR-03): Work together also links to private preparation, so
    // the safety entry is matched by its exact link name.
    await expect(
      page.getByRole("link", { name: "Prepare privately", exact: true }),
    ).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(input).toHaveValue(
      "An unsent draft with an exact Room audience.",
    );
  } finally {
    await Promise.all([maya.close(), daniel.close()]);
  }
});

test("[EMO-UX-007C] preserves the exact Shared reading anchor across older-message pagination", async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(60_000);
  if (!baseURL) throw new Error("An isolated loopback test URL is required.");
  const maya = await browser.newContext({
    baseURL,
    viewport: { width: 1280, height: 900 },
  });
  const daniel = await browser.newContext({ baseURL });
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
      `ux007c-pages-${Date.now()}`,
    );
    const room = (
      await (await maya.request.get(`/api/cases/${caseId}/room`)).json()
    ).data;
    const actor = (await (await maya.request.get("/api/me")).json()).data;
    for (let i = 0; i < 52; i++) {
      const id = crypto.randomUUID();
      const response = await maya.request.post(
        `/api/rooms/${room.roomId}/messages`,
        {
          headers: {
            "Idempotency-Key": `ux007c-${id}`,
            "X-Emorapy-Expected-Principal": actor.id,
          },
          data: {
            text: `A shared note about our plans, number ${i + 1}.`,
            clientMessageId: id,
            facilitatorRequested: false,
            replyTo: null,
          },
        },
      );
      expect(response.ok()).toBe(true);
    }
    await page.goto(`/rooms/${room.roomId}`);
    const transcript = page.getByLabel("Room messages", { exact: true });
    await expect(transcript).toBeVisible();
    await transcript.evaluate((e) => {
      e.scrollTop = 0;
    });
    const first = transcript.locator("[data-message-id]").first();
    const id = await first.getAttribute("data-message-id");
    const offset =
      (await first.boundingBox())!.y - (await transcript.boundingBox())!.y;
    await page
      .getByRole("button", { name: "Load older messages", exact: true })
      .click();
    await expect(transcript).toContainText(
      "A shared note about our plans, number 1.",
    );
    await expect
      .poll(async () =>
        Math.abs(
          (await transcript.locator(`[data-message-id="${id}"]`).boundingBox())!
            .y -
            (await transcript.boundingBox())!.y -
            offset,
        ),
      )
      .toBeLessThan(4);
  } finally {
    await Promise.all([maya.close(), daniel.close()]);
  }
});
