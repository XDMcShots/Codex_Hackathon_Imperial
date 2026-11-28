import { expect, test, type Page } from "@playwright/test";

import { createActiveRoom, startSession } from "./support/active-room";
import {
  decideOpenProposal,
  proposeRelationship,
  relationshipOverview,
  resetToUnlinked,
} from "./support/relationship-state";

function sharedColumn(page: Page) {
  return page.locator("section[aria-labelledby='shared-title']");
}

async function expectState(
  page: Page,
  heading: string,
  title: string,
  sentence: string,
  action: string | null,
) {
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/home");
    const column = sharedColumn(page);
    await expect(
      column.getByRole("heading", { level: 2, name: heading }),
    ).toBeVisible();
    // A Room row may carry the same status, so read the state box itself.
    const state = column.locator("[data-shared-state]");
    await expect(state.getByText(title, { exact: true })).toBeVisible();
    await expect(state.getByText(sentence, { exact: true })).toBeVisible();
    // One title and one sentence: the old room-gate line is gone.
    await expect(
      column.getByText("A shared Room can start once you are both linked."),
    ).toHaveCount(0);
    const links = column.locator("[data-shared-action]");
    if (action) {
      await expect(links).toHaveText([action]);
      await expect(links).toHaveAttribute("href", "/relationship");
    } else {
      await expect(links).toHaveCount(0);
    }
    await expect(column.getByRole("link", { name: "New Room" })).toHaveCount(0);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
    ).toBe(true);
  }
}

test("[EMO-TASK-UX-010] an open request reads once on each side of the shared column", async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(120_000);
  if (!baseURL) throw new Error("An isolated loopback test URL is required.");
  const identity = `ux010d_request_${Date.now()}`;
  const maya = await browser.newContext({ baseURL });
  const daniel = await browser.newContext({ baseURL });
  try {
    const mayaPage = await maya.newPage();
    const danielPage = await daniel.newPage();
    await Promise.all([
      startSession(mayaPage, "Maya"),
      startSession(danielPage, "Daniel"),
    ]);
    await resetToUnlinked(maya, daniel, identity);
    await proposeRelationship(maya, identity);
    await decideOpenProposal(maya, "accept");

    await expectState(
      mayaPage,
      "With Daniel",
      "Waiting for Daniel to confirm",
      "Nothing is shared until you both confirm.",
      "View request",
    );
    // The hero carries Review request, so the column adds no second action.
    await expectState(
      danielPage,
      "With Maya",
      "Your confirmation is needed",
      "Nothing is shared until you both confirm.",
      null,
    );
    await expect(
      danielPage
        .getByRole("region", { name: "Needs you" })
        .getByRole("link", { name: "Review request" }),
    ).toBeVisible();
  } finally {
    await resetToUnlinked(maya, daniel, `${identity}_cleanup`);
    await Promise.all([maya.close(), daniel.close()]);
  }
});

test("[EMO-TASK-UX-010] a paused link keeps its shared rows above one plain state", async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(120_000);
  if (!baseURL) throw new Error("An isolated loopback test URL is required.");
  const identity = `ux010d_pause_${Date.now()}`;
  const maya = await browser.newContext({ baseURL });
  const daniel = await browser.newContext({ baseURL });
  try {
    const page = await maya.newPage();
    await Promise.all([
      startSession(page, "Maya"),
      startSession(await daniel.newPage(), "Daniel"),
    ]);
    await createActiveRoom(maya, daniel, identity);
    const { lifecycle } = await relationshipOverview(maya);
    const paused = await daniel.request.post(
      `/api/relationships/${lifecycle!.id}/pause`,
      {
        headers: { "Idempotency-Key": `${identity}_pause` },
        data: { expectedVersion: lifecycle!.version },
      },
    );
    expect(paused.status()).toBe(200);

    await expectState(
      page,
      "With Daniel",
      "Shared activity paused",
      "A new Room can't start until it resumes.",
      "View relationship",
    );
    const column = sharedColumn(page);
    const rows = column.getByRole("list").first();
    await expect(rows.getByRole("link").first()).toBeVisible();
    const rowsBottom = await rows.evaluate(
      (element) => element.getBoundingClientRect().bottom,
    );
    const titleTop = await column
      .locator("[data-shared-state]")
      .evaluate((element) => element.getBoundingClientRect().top);
    expect(rowsBottom).toBeLessThanOrEqual(titleTop);
  } finally {
    await resetToUnlinked(maya, daniel, `${identity}_cleanup`);
    await Promise.all([maya.close(), daniel.close()]);
  }
});
