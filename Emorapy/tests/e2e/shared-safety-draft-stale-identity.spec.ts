import { expect, test } from "@playwright/test";

import type { RoomReadModel } from "@/shared/contracts/room";

import { createActiveRoom, startSession } from "./support/active-room";

test.skip(true, "ACTIVE-068: safety draft recovery needs session authority.");

test("[EMO-ACTIVE-068] a delayed safety draft identity response cannot reveal the previous actor draft", async ({
  baseURL,
  browser,
}) => {
  test.setTimeout(120_000);
  if (!baseURL) throw new Error("Playwright base URL is required.");

  const identity = `safety_draft_identity_race_${Date.now()}`;
  const maya = await browser.newContext({ baseURL });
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
    const draft = "Fictional Maya draft during delayed identity check.";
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

    await page.addInitScript((expectedActorId) => {
      const originalJson = Response.prototype.json;
      Response.prototype.json = async function () {
        const value = await originalJson.call(this);
        const state = window as unknown as Record<string, unknown>;
        if (state.__awaitStaleIdentity && value?.data?.id === expectedActorId) {
          state.__staleIdentityBodyRead = true;
        }
        return value;
      };
    }, mayaId);
    let previousActorCaptured = false;
    const recoveryGate = new Promise<void>((resolve) => {
      releaseRecovery = resolve;
    });
    await page.route("**/api/me", async (route) => {
      if (route.request().headers()["x-emorapy-page-freshness"] === "1") {
        return route.continue();
      }
      const response = await route.fetch();
      expect(response.status()).toBe(200);
      const payload = await response.json();
      expect(payload.data.id).toBe(mayaId);
      previousActorCaptured = true;
      await recoveryGate;
      return route.fulfill({ response, json: payload });
    });
    const guardResponse = page.waitForResponse((response) => {
      return (
        new URL(response.url()).pathname === "/api/me" &&
        response.request().headers()["x-emorapy-page-freshness"] === "1"
      );
    });
    await page.goto(`/rooms/${room.roomId}`);
    expect((await guardResponse).status()).toBe(200);
    await expect.poll(() => previousActorCaptured).toBe(true);
    await expect(
      page.getByRole("heading", { name: "This shared space is unavailable." }),
    ).toBeVisible();
    await expect(page.getByLabel("Preserved unsent draft")).toHaveCount(0);

    // The guarded response was captured while Maya was current; change the
    // same browser session while the recovery response is still in flight.
    const switched = await maya.request.post("/api/demo/session", {
      data: { fictionalPrincipalKey: "daniel" },
    });
    expect(switched.status()).toBe(200);
    const current = await maya.request.get("/api/me");
    expect(current.status()).toBe(200);
    expect((await current.json()).data.id).toBe(danielId);
    const recoveryResponse = page.waitForResponse((response) => {
      return (
        new URL(response.url()).pathname === "/api/me" &&
        response.request().headers()["x-emorapy-page-freshness"] !== "1"
      );
    });
    await page.evaluate(() => {
      (window as unknown as Record<string, unknown>).__awaitStaleIdentity =
        true;
    });
    releaseRecovery();
    expect((await recoveryResponse).status()).toBe(200);
    await page.waitForFunction(
      () =>
        (window as unknown as Record<string, unknown>).__staleIdentityBodyRead,
      null,
      { timeout: 5_000 },
    );
    await page.evaluate(
      () =>
        new Promise<void>((resolve) => {
          requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
        }),
    );
    await expect(page.getByLabel("Preserved unsent draft")).toHaveCount(0);
    await expect(page.getByText(draft, { exact: false })).toHaveCount(0);
  } finally {
    releaseRecovery();
    await Promise.all([maya.close(), daniel.close()]);
  }
});
