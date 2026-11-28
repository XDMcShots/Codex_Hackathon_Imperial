import { expect, test } from "@playwright/test";

import type { RoomReadModel } from "@/shared/contracts/room";
import {
  createActiveRoom,
  enableMention,
  startSession,
} from "./support/active-room";

test.skip(
  process.env.REPAIR_PLAN_CO_DESIGN_V1 !== "contextual",
  "Requires the contextual local profile.",
);

for (const scenario of [
  "accepted",
  "control",
  "202",
  "204",
  "abort",
  "denied",
] as const) {
  test(`[ACTIVE-076] pending command ${scenario} retains the appropriate recovery boundary`, async ({
    browser,
    baseURL,
  }) => {
    test.setTimeout(120_000);
    if (!baseURL) throw new Error("An isolated loopback test URL is required.");
    const maya = await browser.newContext({ baseURL });
    const daniel = await browser.newContext({ baseURL });
    const page = await maya.newPage();
    let release = () => {};
    let markHeld = () => {};
    const held = new Promise<void>((resolve) => {
      markHeld = resolve;
    });
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    try {
      await Promise.all([
        startSession(page, "Maya"),
        startSession(await daniel.newPage(), "Daniel"),
      ]);
      const identity = `plan_hidden_precommit_${scenario}_${Date.now()}`;
      const { caseId } = await createActiveRoom(maya, daniel, identity);
      const roomId = await enableMention(maya, daniel, caseId, identity);
      const room = (
        await (await maya.request.get(`/api/rooms/${roomId}`)).json()
      ).data as RoomReadModel;
      const frame = await maya.request.post(
        `/api/cases/${caseId}/frames/runs`,
        {
          headers: { "Idempotency-Key": `${identity}_frame` },
          data: {
            expectedRoomVersion: room.roomVersion,
            expectedCharterVersion: room.charter.version,
          },
        },
      );
      expect(frame.status()).toBe(200);
      const framed = (
        await (await maya.request.get(`/api/rooms/${roomId}`)).json()
      ).data as RoomReadModel;
      if (!framed.sharedFrame) throw new Error("Expected a Shared Frame.");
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
      await page.goto(`/cases/${caseId}/repair-plan`);
      await page.bringToFront();
      const start = page.getByRole("button", {
        name: "Review the shared options privately",
      });
      await expect(start).toBeVisible();
      const startPath = `/api/cases/${caseId}/repair-plan-design-sessions`;
      const designPath = `/api/cases/${caseId}/repair-plan-design`;
      let mutations = 0;
      let reads = 0;
      page.on("request", (request) => {
        if (["POST", "PUT", "PATCH", "DELETE"].includes(request.method()))
          mutations += 1;
        if (
          request.method() === "GET" &&
          new URL(request.url()).pathname === designPath
        )
          reads += 1;
      });
      let markReload = () => {};
      const reloadAttempt = new Promise<void>((resolve) => {
        markReload = resolve;
      });
      if (scenario === "denied") {
        await page.route(`**/cases/${caseId}/repair-plan`, async (route) => {
          markReload();
          await route.abort();
        });
      }
      await page.route(`**${startPath}`, async (route) => {
        if (route.request().method() !== "POST") return route.continue();
        markHeld();
        await gate;
        if (scenario === "accepted" || scenario === "control")
          return route.continue();
        if (scenario === "abort") return route.abort("failed");
        const status = scenario === "denied" ? 401 : Number(scenario);
        await route.fulfill({ status, body: status === 401 ? "{}" : "" });
      });
      const responsePromise = page
        .waitForResponse(
          (response) =>
            response.request().method() === "POST" &&
            new URL(response.url()).pathname === startPath,
        )
        .catch(() => null);
      await start.click();
      await held;
      if (scenario !== "control") {
        const before = await maya.request.get(designPath);
        expect((await before.json()).data.currentSession).toBeNull();
        const readsBefore = reads;
        await page.evaluate(() => {
          Object.defineProperty(document, "visibilityState", {
            configurable: true,
            value: "hidden",
          });
          document.dispatchEvent(new Event("visibilitychange"));
        });
        await page.evaluate(() => {
          Object.defineProperty(document, "visibilityState", {
            configurable: true,
            value: "visible",
          });
          document.dispatchEvent(new Event("visibilitychange"));
        });
        await expect
          .poll(() =>
            page.evaluate(() =>
              document.documentElement.hasAttribute(
                "data-authenticated-page-stale",
              ),
            ),
          )
          .toBe(false);
        const check = page.getByRole("button", {
          name: "Check current planning state",
        });
        await expect(check).toBeDisabled();
        await check.evaluate((button: HTMLButtonElement) => button.click());
        const opening = page.getByRole("button", { name: "Opening…" });
        await expect(opening).toBeDisabled();
        await opening.evaluate((button: HTMLButtonElement) => button.click());
        await page.waitForTimeout(300);
        expect(reads).toBe(readsBefore);
        expect(mutations).toBe(1);
      }
      release();
      if (scenario !== "abort") {
        const response = await responsePromise;
        expect(response?.status()).toBe(
          scenario === "accepted" || scenario === "control"
            ? 200
            : scenario === "denied"
              ? 401
              : Number(scenario),
        );
      }
      if (scenario === "denied") {
        await reloadAttempt;
        expect(mutations).toBe(1);
        return;
      }
      if (scenario === "control") {
        await expect(
          page.getByRole("heading", { name: "Choose your private fit" }),
        ).toBeVisible();
      } else if (scenario === "accepted") {
        const check = page.getByRole("button", {
          name: "Check current planning state",
        });
        await expect(check).toBeEnabled();
        const readsBefore = reads;
        await page.waitForTimeout(300);
        expect(reads).toBe(readsBefore);
        const read = page.waitForResponse(
          (response) =>
            response.request().method() === "GET" &&
            new URL(response.url()).pathname === designPath,
        );
        await check.click();
        expect((await read).status()).toBe(200);
        await expect(
          page.getByRole("heading", { name: "Choose your private fit" }),
        ).toBeVisible();
      } else {
        await expect(
          page.getByText(
            "The result is unconfirmed. Keep this page open and do not repeat the change.",
          ),
        ).toBeVisible();
        await expect(
          page.getByRole("button", { name: "Check current planning state" }),
        ).toHaveCount(0);
        const readsBefore = reads;
        await page.evaluate(() => window.dispatchEvent(new Event("focus")));
        await expect
          .poll(() =>
            page.evaluate(() =>
              document.documentElement.hasAttribute(
                "data-authenticated-page-stale",
              ),
            ),
          )
          .toBe(false);
        const independent = await maya.request.get(designPath);
        expect(independent.status()).toBe(200);
        expect((await independent.json()).data.currentSession).toBeNull();
        await page.waitForTimeout(300);
        expect(reads).toBe(readsBefore);
        await expect(
          page.getByText(
            "The result is unconfirmed. Keep this page open and do not repeat the change.",
          ),
        ).toBeVisible();
        await expect(
          page.getByRole("button", {
            name: "Review the shared options privately",
          }),
        ).toBeDisabled();
      }
      expect(mutations).toBe(1);
    } finally {
      release();
      await Promise.all([maya.close(), daniel.close()]);
    }
  });
}
