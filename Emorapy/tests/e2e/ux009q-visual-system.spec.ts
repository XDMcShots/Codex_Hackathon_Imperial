import { expect, test, type Page } from "@playwright/test";

import {
  createActiveRoom,
  enableMention,
  startSession,
} from "./support/active-room";

const ink = "rgb(38, 51, 47)";

async function headingSize(page: Page) {
  const heading = page.getByRole("heading", { level: 1 }).first();
  await expect(heading).toBeVisible();
  return heading.evaluate((element) =>
    Number.parseFloat(getComputedStyle(element).fontSize),
  );
}

test("[EMO-TASK-UX-009][X3-01][X3-03][X3-04][X3-05][R-05][RPL-04] authenticated pages share one heading scale, one primary color and quiet focus", async ({
  page,
}) => {
  await startSession(page, "Maya");
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 900 });
    for (const path of ["/home", "/chats", "/memory", "/plans"]) {
      await page.goto(path);
      expect(await headingSize(page), path).toBeLessThanOrEqual(48);
    }
    for (const path of [
      "/private/context",
      "/relationship",
      "/cases/new",
      "/ux009q-missing-page",
    ]) {
      await page.goto(path);
      expect(await headingSize(page), path).toBeLessThanOrEqual(40);
    }
  }

  await page.setViewportSize({ width: 1280, height: 900 });
  // UX-010B removed Home's own New chat button; the Home hero action's ink
  // fill is checked in ux010b-home-layout.spec.ts.

  await page.goto("/ux009q-missing-page");
  const notFoundAction = page.locator("main a").filter({ hasText: /Home/ });
  await expect(notFoundAction.first()).toHaveCSS("background-color", ink);

  await page.goto("/plans");
  await expect(page.getByText("Shared by explicit choice.")).toHaveCount(0);

  // Programmatic focus on a heading moves the reading position quietly.
  for (const path of ["/home", "/memory", "/plans"]) {
    await page.goto(path);
    const outline = await page
      .getByRole("heading", { level: 1 })
      .first()
      .evaluate((element) => {
        (element as HTMLElement).focus();
        return getComputedStyle(element).outlineStyle;
      });
    expect(outline, path).toBe("none");
  }
});

test("[EMO-TASK-UX-009][X3-07] the Emorapy reply has its own parchment tint", async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(120_000);
  if (!baseURL) throw new Error("An isolated loopback test URL is required.");
  const maya = await browser.newContext({
    baseURL,
    viewport: { width: 1280, height: 900 },
  });
  const daniel = await browser.newContext({ baseURL });
  try {
    const page = await maya.newPage();
    await Promise.all([
      startSession(page, "Maya"),
      startSession(await daniel.newPage(), "Daniel"),
    ]);
    const identity = `ux009q-${Date.now()}`;
    const { caseId } = await createActiveRoom(maya, daniel, identity);
    await enableMention(maya, daniel, caseId, identity);
    const roomId: string = (
      await (await maya.request.get(`/api/cases/${caseId}/room`)).json()
    ).data.roomId;
    await page.goto(`/rooms/${roomId}`);
    await page
      .getByLabel("Message the room")
      .fill("@Emorapy, help us see both views.");
    await page.getByRole("button", { name: "@ Emorapy" }).click();
    await page.getByRole("button", { name: "Send message" }).click();
    const reply = page.locator(
      'article[data-author-type="shared-facilitator"]',
    );
    await expect(reply).toHaveCount(1, { timeout: 30_000 });
    const tint = await reply
      .locator("p")
      .first()
      .locator("..")
      .evaluate((element) => getComputedStyle(element).backgroundColor);
    expect(tint).not.toBe("rgba(0, 0, 0, 0)");
    expect(tint).not.toBe("rgb(247, 239, 228)");
  } finally {
    await Promise.all([maya.close(), daniel.close()]);
  }
});
