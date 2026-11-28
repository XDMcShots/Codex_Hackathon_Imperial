import { expect, test, type BrowserContext } from "@playwright/test";

import type { RoomReadModel } from "@/shared/contracts/room";

import {
  createActiveRoom,
  enableMention,
  startSession,
} from "./support/active-room";
import { openDetailsPath } from "./support/details-card";

async function preparePlan(
  maya: BrowserContext,
  daniel: BrowserContext,
  caseId: string,
  identity: string,
) {
  const roomId = await enableMention(maya, daniel, caseId, identity);
  const roomResponse = await maya.request.get(`/api/rooms/${roomId}`);
  expect(roomResponse.status()).toBe(200);
  const room = (await roomResponse.json()).data as RoomReadModel;
  const frame = await maya.request.post(`/api/cases/${caseId}/frames/runs`, {
    headers: { "Idempotency-Key": `${identity}_frame` },
    data: {
      expectedRoomVersion: room.roomVersion,
      expectedCharterVersion: room.charter.version,
    },
  });
  expect(frame.status()).toBe(200);
  const framedResponse = await maya.request.get(`/api/cases/${caseId}/room`);
  expect(framedResponse.status()).toBe(200);
  const framed = (await framedResponse.json()).data as RoomReadModel;
  if (!framed.sharedFrame) throw new Error("Expected a fictional frame.");
  const skip = await maya.request.post(
    `/api/cases/${caseId}/agreements/actions`,
    {
      headers: { "Idempotency-Key": `${identity}_skip` },
      data: {
        action: "skip",
        expectedRoomVersion: framed.roomVersion,
        expectedLatestAgreementVersion: 0,
        sourceFrameId: framed.sharedFrame.id,
        sourceFrameVersion: framed.sharedFrame.version,
        sourceManifestHash: framed.sharedFrame.manifestHash,
      },
    },
  );
  expect(skip.status()).toBe(200);
  return roomId;
}

for (const entry of ["direct", "room", "existing_focus"] as const) {
  test(`[ACTIVE-077] Repair Plan focus waits for authorized presentation: ${entry}`, async ({
    browser,
    baseURL,
  }) => {
    test.setTimeout(90_000);
    if (
      !baseURL ||
      process.env.APP_ENV !== "test" ||
      process.env.MODEL_PROVIDER !== "fake"
    ) {
      throw new Error("An isolated local fake test profile is required.");
    }
    const identity = `plan_focus_${entry}_${Date.now()}`;
    const maya = await browser.newContext({ baseURL });
    const daniel = await browser.newContext({ baseURL });
    const page = await maya.newPage();
    let releaseFreshness = () => {};
    let freshnessHeld = false;
    try {
      await Promise.all([
        startSession(page, "Maya"),
        startSession(await daniel.newPage(), "Daniel"),
      ]);
      const { caseId } = await createActiveRoom(maya, daniel, identity);
      const roomId =
        entry === "room"
          ? await preparePlan(maya, daniel, caseId, identity)
          : null;
      if (roomId) {
        await page.goto(`/rooms/${roomId}`);
      }
      if (entry === "existing_focus") {
        await page.addInitScript(() => {
          if (!window.location.pathname.endsWith("/repair-plan")) return;
          const selectAfterPresentation = () => {
            if (
              document.documentElement.hasAttribute(
                "data-authenticated-page-stale",
              ) ||
              document.querySelector(
                '[data-authenticated-page-freshness="pending"]',
              )
            )
              return;
            const link = [...document.querySelectorAll("a")].find((element) =>
              element.textContent?.trim().endsWith("Return to conversation"),
            );
            if (!link || getComputedStyle(link).visibility !== "visible")
              return;
            link.focus();
            document.documentElement.setAttribute(
              "data-test-existing-focus-selected",
              "true",
            );
            observer.disconnect();
          };
          const observer = new MutationObserver(selectAfterPresentation);
          document.addEventListener(
            "DOMContentLoaded",
            () => {
              observer.observe(document.documentElement, {
                attributes: true,
                childList: true,
                subtree: true,
              });
              selectAfterPresentation();
            },
            { once: true },
          );
        });
      }
      const gate = new Promise<void>((resolve) => {
        releaseFreshness = resolve;
      });
      await page.route("**/api/me", async (route) => {
        if (
          route.request().headers()["x-emorapy-page-freshness"] === "1" &&
          new URL(route.request().frame().url()).pathname.endsWith(
            "/repair-plan",
          )
        ) {
          freshnessHeld = true;
          const response = await route.fetch();
          await gate;
          await route.fulfill({ response });
          return;
        }
        await route.continue();
      });
      if (roomId) {
        const card = await openDetailsPath(page, "Repair Plan");
        await card.getByRole("link", { name: "Open Repair Plan" }).click();
      } else {
        await page.goto(`/cases/${caseId}/repair-plan`);
      }
      await expect.poll(() => freshnessHeld).toBe(true);
      const heading = page.getByRole("heading", {
        name: "Repair Plan",
        exact: true,
        includeHidden: true,
      });
      await expect(heading).toBeAttached();
      expect(
        await page.evaluate(() => getComputedStyle(document.body).visibility),
      ).toBe("hidden");
      releaseFreshness();
      await expect(heading).toBeVisible();
      if (entry === "existing_focus") {
        await expect(page.locator("html")).toHaveAttribute(
          "data-test-existing-focus-selected",
          "true",
        );
        await expect(
          page.getByRole("link", { name: "Return to conversation" }),
        ).toBeFocused();
      } else {
        await expect(heading).toBeFocused();
      }
    } finally {
      releaseFreshness();
      await Promise.all([maya.close(), daniel.close()]);
    }
  });
}
