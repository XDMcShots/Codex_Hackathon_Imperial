import { expect, test } from "@playwright/test";

import type { RoomReadModel } from "@/shared/contracts/room";

import { createActiveRoom, startSession } from "./support/active-room";

test.skip(true, "ACTIVE-068: safety draft recovery needs session authority.");

test("[EMO-ACTIVE-068] safety hold restores only the current actor's local Room draft", async ({
  baseURL,
  browser,
}) => {
  test.setTimeout(120_000);
  if (!baseURL) throw new Error("Playwright base URL is required.");

  const identity = `safety_draft_recovery_${Date.now()}`;
  const maya = await browser.newContext({
    baseURL,
    viewport: { width: 390, height: 844 },
  });
  const daniel = await browser.newContext({ baseURL });
  const page = await maya.newPage();
  const other = await daniel.newPage();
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

    // Isolate the safety page navigation from live Room recovery and replace
    // clipboard writes with a local observable test double.
    await page.addInitScript(() => {
      class HeldEventSource extends EventTarget {
        onopen = null;
        onerror = null;
        close() {}
      }
      Object.defineProperty(window, "EventSource", { value: HeldEventSource });
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: {
          writeText: async (value: string) => {
            (window as unknown as Record<string, unknown>).__copiedDraft =
              value;
          },
        },
      });
    });
    await page.goto(`/rooms/${room.roomId}`);
    const mayaDraft = "Fictional Maya draft before safety hold.";
    const danielDraft = "Fictional Daniel draft before safety hold.";
    const mayaKey = `emorapy:room-draft:v1:${mayaId}:${room.roomId}`;
    const danielKey = `emorapy:room-draft:v1:${danielId}:${room.roomId}`;
    await page.getByLabel("Message the room").fill(mayaDraft);
    await expect
      .poll(() =>
        page.evaluate((key) => {
          const value = sessionStorage.getItem(key);
          return value ? JSON.parse(value).text : null;
        }, mayaKey),
      )
      .toBe(mayaDraft);
    await page.evaluate(
      ({ key, text }) => {
        sessionStorage.setItem(
          key,
          JSON.stringify({
            version: 3,
            text,
            requestKind: null,
            replyTo: null,
          }),
        );
      },
      { key: danielKey, text: danielDraft },
    );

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
    const blocked = await maya.request.get(`/api/rooms/${room.roomId}`);
    expect(blocked.status()).toBe(423);
    expect((await blocked.json()).error.code).toBe("safety_hold");

    await page.goto(`/rooms/${room.roomId}`);
    await expect(
      page.getByRole("heading", { name: "This shared space is unavailable." }),
    ).toBeVisible();
    await expect(page.getByLabel("Preserved unsent draft")).toHaveValue(
      mayaDraft,
    );
    await expect(page.getByText(danielDraft, { exact: false })).toHaveCount(0);
    await page.getByRole("button", { name: "Copy draft" }).click();
    await expect(page.getByRole("status")).toHaveText("Draft copied.");
    expect(
      await page.evaluate(
        () => (window as unknown as Record<string, unknown>).__copiedDraft,
      ),
    ).toBe(mayaDraft);

    // Use the test session API, not the demo chooser that clears Room drafts.
    const switchToDaniel = await maya.request.post("/api/demo/session", {
      data: { fictionalPrincipalKey: "daniel" },
    });
    expect(switchToDaniel.status()).toBe(200);
    const switchedMe = await maya.request.get("/api/me");
    expect(switchedMe.status()).toBe(200);
    expect((await switchedMe.json()).data.id).toBe(danielId);
    await page.goto(`/rooms/${room.roomId}`);
    await expect(page.getByLabel("Preserved unsent draft")).toHaveValue(
      danielDraft,
    );
    await expect(page.getByText(mayaDraft, { exact: false })).toHaveCount(0);
    await page.getByRole("button", { name: "Clear draft" }).click();
    await expect(page.getByLabel("Preserved unsent draft")).toHaveCount(0);
    expect(
      await page.evaluate((key) => sessionStorage.getItem(key), danielKey),
    ).toBeNull();
    expect(
      await page.evaluate((key) => {
        const value = sessionStorage.getItem(key);
        return value ? JSON.parse(value).text : null;
      }, mayaKey),
    ).toBe(mayaDraft);

    const switchToMaya = await maya.request.post("/api/demo/session", {
      data: { fictionalPrincipalKey: "maya" },
    });
    expect(switchToMaya.status()).toBe(200);
    await page.goto(`/rooms/${room.roomId}`);
    await expect(page.getByLabel("Preserved unsent draft")).toHaveValue(
      mayaDraft,
    );
    await page.getByRole("button", { name: "Clear draft" }).click();
    await expect(page.getByLabel("Preserved unsent draft")).toHaveCount(0);
    expect(
      await page.evaluate((key) => sessionStorage.getItem(key), mayaKey),
    ).toBeNull();
    await expect(
      page.getByRole("link", { name: "Continue in your private companion" }),
    ).toHaveAttribute("href", "/private");
  } finally {
    await Promise.all([maya.close(), daniel.close()]);
  }
});
