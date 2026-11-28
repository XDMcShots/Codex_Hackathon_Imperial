import { expect, test, type BrowserContext } from "@playwright/test";

import { startSession } from "./support/active-room";
import { resetToUnlinked } from "./support/relationship-state";

type Envelope<T> = Readonly<{ data: T }>;
type CaseSummary = Readonly<{
  roomId: string | null;
  archivedAt: string | null;
  archiveVersion: number;
}>;

async function caseSummaries(context: BrowserContext) {
  const response = await context.request.get("/api/cases");
  expect(response.status()).toBe(200);
  return ((await response.json()) as Envelope<CaseSummary[]>).data;
}

async function setRoomArchived(
  context: BrowserContext,
  roomId: string,
  archived: boolean,
) {
  const summary = (await caseSummaries(context)).find(
    (item) => item.roomId === roomId,
  );
  if (!summary || (summary.archivedAt !== null) === archived) return;
  const response = await context.request.patch(
    `/api/rooms/${roomId}/preferences`,
    { data: { archived, expectedVersion: summary.archiveVersion } },
  );
  expect(response.status()).toBe(200);
}

test("[EMO-TASK-UX-009][M-06][M-07][M-10][M-11] AI Memory reads plainly without a linked partner", async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(120_000);
  if (!baseURL) throw new Error("An isolated loopback test URL is required.");
  const identity = `ux009n_${Date.now()}`;
  const maya = await browser.newContext({
    baseURL,
    viewport: { width: 1280, height: 900 },
  });
  const daniel = await browser.newContext({ baseURL });
  // The suite shares one namespace: earlier specs leave Rooms in Maya's list.
  // They are archived for Maya only and restored afterwards.
  const archivedHere: string[] = [];
  try {
    const page = await maya.newPage();
    await Promise.all([
      startSession(page, "Maya"),
      startSession(await daniel.newPage(), "Daniel"),
    ]);
    await resetToUnlinked(maya, daniel, identity);
    for (const summary of await caseSummaries(maya)) {
      if (summary.roomId && summary.archivedAt === null) {
        await setRoomArchived(maya, summary.roomId, true);
        archivedHere.push(summary.roomId);
      }
    }

    await page.goto("/home");
    const shortcut = page.getByRole("link", { name: "Review AI Memory" });
    await expect(shortcut).toBeVisible();
    await shortcut.click();
    await expect(page).toHaveURL(/\/memory$/);
    const hero = page.locator("header").filter({
      has: page.getByRole("heading", { level: 1 }),
    });
    await expect(hero.getByText("AI Memory", { exact: true })).toBeVisible();
    await expect(hero.getByText("Context & memory")).toHaveCount(0);

    const map = page.locator(
      "section[aria-labelledby='context-boundary-title']",
    );
    await expect(
      map.getByText(
        "Shared context needs a linked partner. Nothing becomes Shared unless you choose a Shared step.",
      ),
    ).toBeVisible();
    for (const removed of [
      "Approved context capsules",
      "Long-history permission",
      "Shared authority",
    ]) {
      await expect(map.getByText(removed, { exact: false })).toHaveCount(0);
    }

    const coverage = page.locator("aside[aria-labelledby='coverage-title']");
    await expect(
      coverage.getByText("This is not a full list of everything stored.", {
        exact: false,
      }),
    ).toBeVisible();
    await expect(
      coverage.getByRole("link", { name: "Data requests" }),
    ).toHaveAttribute("href", "/privacy#data-requests");

    // Every text block in the map sits on a light plate at least 90% opaque
    // inside its zone, never directly on the illustration.
    const thinPlates = await map.evaluate((section) => {
      const alpha = (color: string) => {
        const inner = color.match(/rgba?\(([^)]+)\)/)?.[1];
        if (!inner) return 0;
        const parts = inner.split(/[\s,/]+/).filter(Boolean);
        return parts.length > 3 ? Number(parts[3]) : 1;
      };
      const failures: string[] = [];
      for (const text of section.querySelectorAll("*")) {
        const ownText = [...text.childNodes].some(
          (child) =>
            child.nodeType === Node.TEXT_NODE && child.textContent?.trim(),
        );
        if (!ownText || text.getBoundingClientRect().width <= 1) continue;
        let node: Element | null = text;
        let plate = 0;
        while (node && node !== section) {
          plate = Math.max(
            plate,
            alpha(getComputedStyle(node).backgroundColor),
          );
          node = node.parentElement;
        }
        if (plate < 0.9) failures.push(text.textContent ?? "");
      }
      return failures;
    });
    expect(thinPlates).toEqual([]);
  } finally {
    for (const roomId of archivedHere) {
      await setRoomArchived(maya, roomId, false);
    }
    await Promise.all([maya.close(), daniel.close()]);
  }
});
