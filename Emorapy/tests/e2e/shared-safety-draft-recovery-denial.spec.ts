import { expect, test } from "@playwright/test";

import type { RoomReadModel } from "@/shared/contracts/room";

import { createActiveRoom, startSession } from "./support/active-room";

test.skip(true, "ACTIVE-068: safety draft recovery needs session authority.");

for (const failure of ["unavailable", "different_principal"] as const) {
  test(`[EMO-ACTIVE-068] safety draft recovery stays hidden when its identity check is ${failure}`, async ({
    baseURL,
    browser,
  }) => {
    test.setTimeout(120_000);
    if (!baseURL) throw new Error("Playwright base URL is required.");

    const identity = `safety_draft_denial_${failure}_${Date.now()}`;
    const maya = await browser.newContext({
      baseURL,
      viewport: { width: 390, height: 844 },
    });
    const daniel = await browser.newContext({ baseURL });
    const page = await maya.newPage();
    const other = await daniel.newPage();
    let releaseRecovery = () => {};
    try {
      await Promise.all([
        startSession(page, "Maya"),
        startSession(other, "Daniel"),
      ]);
      const { caseId } = await createActiveRoom(maya, daniel, identity);
      const roomResponse = await maya.request.get(`/api/cases/${caseId}/room`);
      expect(roomResponse.status()).toBe(200);
      const room = (await roomResponse.json()).data as RoomReadModel;
      const mayaMe = await maya.request.get("/api/me");
      const danielMe = await daniel.request.get("/api/me");
      expect(mayaMe.status()).toBe(200);
      expect(danielMe.status()).toBe(200);
      const mayaId = (await mayaMe.json()).data.id as string;
      const danielId = (await danielMe.json()).data.id as string;
      expect(mayaId).not.toBe(danielId);
      const draft = "Fictional owner draft under a failed recovery check.";
      const storageKey = `emorapy:room-draft:v1:${mayaId}:${room.roomId}`;
      await page.goto(`/rooms/${room.roomId}`);
      await page.getByLabel("Message the room").fill(draft);
      await expect
        .poll(() =>
          page.evaluate((key) => {
            const value = sessionStorage.getItem(key);
            return value ? JSON.parse(value).text : null;
          }, storageKey),
        )
        .toBe(draft);

      const openedResponse = await daniel.request.post(
        `/api/cases/${caseId}/safety/checks`,
        {
          headers: { "Idempotency-Key": `${identity}_open` },
          data: { expectedCaseVersion: room.roomVersion },
        },
      );
      expect(openedResponse.status()).toBe(200);
      const opened = (await openedResponse.json()).data as {
        caseVersion: number;
        check: { id: string; version: number };
      };
      const heldResponse = await daniel.request.post(
        `/api/cases/${caseId}/safety/checks/${opened.check.id}/actions`,
        {
          headers: { "Idempotency-Key": `${identity}_hold` },
          data: {
            expectedCheckVersion: opened.check.version,
            expectedCaseVersion: opened.caseVersion,
            action: "activate_hold",
          },
        },
      );
      expect(heldResponse.status()).toBe(200);
      expect((await heldResponse.json()).data.state).toBe("safety_hold");

      let recoveryChecks = 0;
      let guardChecks = 0;
      const recoveryGate = new Promise<void>((resolve) => {
        releaseRecovery = resolve;
      });
      await page.route("**/api/me", async (route) => {
        if (route.request().headers()["x-emorapy-page-freshness"] === "1") {
          guardChecks += 1;
          return route.continue();
        }
        recoveryChecks += 1;
        await recoveryGate;
        return route.fulfill(
          failure === "unavailable"
            ? { status: 503, json: { error: { code: "internal_failure" } } }
            : { status: 200, json: { data: { id: danielId } } },
        );
      });
      const guardResponse = page.waitForResponse((response) => {
        return (
          new URL(response.url()).pathname === "/api/me" &&
          response.request().headers()["x-emorapy-page-freshness"] === "1"
        );
      });
      await page.goto(`/rooms/${room.roomId}`);
      expect((await guardResponse).status()).toBe(200);
      expect(guardChecks).toBeGreaterThan(0);
      await expect.poll(() => recoveryChecks).toBeGreaterThan(0);
      await expect(
        page.getByRole("heading", {
          name: "This shared space is unavailable.",
        }),
      ).toBeVisible();
      await expect(page.getByLabel("Preserved unsent draft")).toHaveCount(0);
      await expect(page.getByText(draft, { exact: false })).toHaveCount(0);

      const recoveryResponse = page.waitForResponse((response) => {
        return (
          new URL(response.url()).pathname === "/api/me" &&
          response.request().headers()["x-emorapy-page-freshness"] !== "1"
        );
      });
      releaseRecovery();
      const completed = await recoveryResponse;
      expect(completed.status()).toBe(failure === "unavailable" ? 503 : 200);
      await completed.finished();
      await page.evaluate(
        () =>
          new Promise<void>((resolve) => {
            requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
          }),
      );
      await expect(page.getByLabel("Preserved unsent draft")).toHaveCount(0);
      await expect(page.getByText(draft, { exact: false })).toHaveCount(0);
      await expect(
        page.getByRole("link", { name: "Continue in your private companion" }),
      ).toHaveAttribute("href", "/private");
      expect(
        await page.evaluate((key) => {
          const value = sessionStorage.getItem(key);
          return value ? JSON.parse(value).text : null;
        }, storageKey),
      ).toBe(draft);
    } finally {
      releaseRecovery();
      await Promise.all([maya.close(), daniel.close()]);
    }
  });
}
