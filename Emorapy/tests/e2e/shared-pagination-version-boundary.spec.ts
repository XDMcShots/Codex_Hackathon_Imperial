import { expect, test, type Browser } from "@playwright/test";

import type { RoomReadModel } from "@/shared/contracts/room";

import { createActiveRoom, startSession } from "./support/active-room";
import { openDetailsPath } from "./support/details-card";

async function setup(browser: Browser, baseURL: string, label: string) {
  const maya = await browser.newContext({ baseURL });
  const daniel = await browser.newContext({ baseURL });
  const page = await maya.newPage();
  const partner = await daniel.newPage();
  await Promise.all([
    startSession(page, "Maya"),
    startSession(partner, "Daniel"),
  ]);
  const identity = `page_version_${label}_${Date.now()}`;
  const { caseId } = await createActiveRoom(maya, daniel, identity);
  const initialResponse = await maya.request.get(`/api/cases/${caseId}/room`);
  expect(initialResponse.status()).toBe(200);
  let room = (await initialResponse.json()).data as RoomReadModel;
  const mayaId = (await (await maya.request.get("/api/me")).json()).data
    .id as string;
  const danielId = (await (await daniel.request.get("/api/me")).json()).data
    .id as string;
  const oldest = `Fictional oldest message for ${label}.`;
  const latest = `Fictional current head for ${label}.`;
  for (let index = 0; index < 51; index += 1) {
    const response = await maya.request.post(
      `/api/rooms/${room.roomId}/messages`,
      {
        headers: {
          "Idempotency-Key": `${identity}_${index}`,
          "X-Emorapy-Expected-Principal": mayaId,
        },
        data: {
          text:
            index === 0
              ? oldest
              : index === 50
                ? latest
                : `Fictional history ${index}.`,
          clientMessageId: crypto.randomUUID(),
          expectedRoomVersion: room.roomVersion,
          facilitatorRequested: false,
        },
      },
    );
    expect(response.status()).toBe(200);
    room = (await response.json()).data as RoomReadModel;
  }
  expect(room.olderCursor).toBeTruthy();
  await page.addInitScript(() => {
    class HeldEventSource extends EventTarget {
      onopen = null;
      onerror = null;
      close() {}
    }
    Object.defineProperty(window, "EventSource", { value: HeldEventSource });
  });
  await page.goto(`/rooms/${room.roomId}`);
  await expect(page.getByText(latest, { exact: true })).toBeVisible();
  await expect(page.getByText(oldest, { exact: true })).toHaveCount(0);
  const draft = `Fictional unsent human draft for ${label}.`;
  await page.getByLabel("Message the room").fill(draft);
  return {
    maya,
    daniel,
    page,
    room,
    danielId,
    oldest,
    latest,
    draft,
    identity,
  };
}

test("[EMO-ACTIVE-070] a newer history page is not mixed into the unchanged mounted head", async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(120_000);
  if (!baseURL) throw new Error("An isolated loopback test URL is required.");
  const state = await setup(browser, baseURL, "changed");
  const { maya, daniel, page, room, danielId, oldest, draft, identity } = state;
  let releaseHead = () => {};
  const headGate = new Promise<void>((resolve) => {
    releaseHead = resolve;
  });
  let heldHeads = 0;
  try {
    await page.route(`**/api/rooms/${room.roomId}**`, async (route) => {
      const url = new URL(route.request().url());
      if (
        route.request().method() === "GET" &&
        url.pathname === `/api/rooms/${room.roomId}` &&
        !url.searchParams.has("cursor")
      ) {
        heldHeads++;
        await headGate;
      }
      await route.continue();
    });
    const changed = await daniel.request.post(
      `/api/rooms/${room.roomId}/messages`,
      {
        headers: {
          "Idempotency-Key": `${identity}_partner`,
          "X-Emorapy-Expected-Principal": danielId,
        },
        data: {
          text: "Fictional newer partner message outside the mounted head.",
          clientMessageId: crypto.randomUUID(),
          expectedRoomVersion: room.roomVersion,
          facilitatorRequested: false,
        },
      },
    );
    expect(changed.status()).toBe(200);
    const changedRoom = (await changed.json()).data as RoomReadModel;
    expect(changedRoom.roomVersion).toBeGreaterThan(room.roomVersion);

    const olderResponse = page.waitForResponse((response) => {
      const url = new URL(response.url());
      return (
        response.request().method() === "GET" &&
        url.pathname === `/api/rooms/${room.roomId}` &&
        url.searchParams.has("cursor")
      );
    });
    await page.getByRole("button", { name: "Load older messages" }).click();
    const response = await olderResponse;
    expect(response.status()).toBe(200);
    const older = (await response.json()).data as RoomReadModel;
    expect(older.roomVersion).toBe(changedRoom.roomVersion);
    expect(older.roomVersion).not.toBe(room.roomVersion);
    await expect(
      page.getByText(
        "Room changed. Use Refresh messages in Room settings before loading older messages.",
        { exact: true },
      ),
    ).toBeVisible();
    await expect(page.getByText(oldest, { exact: true })).toHaveCount(0);
    await expect(page.getByLabel("Message the room")).toHaveValue(draft);
    const originalCursor = new URL(response.url()).searchParams.get("cursor");
    expect(originalCursor).toBeTruthy();

    const retryResponse = page.waitForResponse((candidate) => {
      const url = new URL(candidate.url());
      return (
        candidate.request().method() === "GET" &&
        url.pathname === `/api/rooms/${room.roomId}` &&
        url.searchParams.has("cursor")
      );
    });
    await page.getByRole("button", { name: "Load older messages" }).click();
    const retried = await retryResponse;
    expect(new URL(retried.url()).searchParams.get("cursor")).toBe(
      originalCursor,
    );
    await expect(page.getByText(oldest, { exact: true })).toHaveCount(0);
    await expect(page.getByLabel("Message the room")).toHaveValue(draft);
    await expect.poll(() => heldHeads).toBeGreaterThan(0);
    releaseHead();

    await expect(
      page.getByText(
        "Fictional newer partner message outside the mounted head.",
        {
          exact: true,
        },
      ),
    ).toBeVisible();
    await expect(page.getByLabel("Message the room")).toHaveValue(draft);
    const currentHeadResponse = await maya.request.get(
      `/api/rooms/${room.roomId}`,
    );
    expect(currentHeadResponse.status()).toBe(200);
    const currentHead = (await currentHeadResponse.json())
      .data as RoomReadModel;
    expect(currentHead.roomVersion).toBe(changedRoom.roomVersion);

    await openDetailsPath(page, "Room settings");
    await page.getByRole("button", { name: "Refresh messages" }).click();
    await page.getByRole("button", { name: "Close Room tools" }).click();
    await expect(
      page.getByText(
        "Fictional newer partner message outside the mounted head.",
        { exact: true },
      ),
    ).toBeVisible();
    await expect(page.getByLabel("Message the room")).toHaveValue(draft);
    const finalOlder = page.waitForResponse((candidate) => {
      const url = new URL(candidate.url());
      return (
        candidate.request().method() === "GET" &&
        url.pathname === `/api/rooms/${room.roomId}` &&
        url.searchParams.has("cursor")
      );
    });
    await page.getByRole("button", { name: "Load older messages" }).click();
    const finalResponse = await finalOlder;
    expect(finalResponse.status()).toBe(200);
    expect(new URL(finalResponse.url()).searchParams.get("cursor")).toBe(
      currentHead.olderCursor,
    );
    expect(
      ((await finalResponse.json()).data as RoomReadModel).roomVersion,
    ).toBe(changedRoom.roomVersion);
    await expect(page.getByText(oldest, { exact: true })).toBeVisible();
    await expect(page.getByLabel("Message the room")).toHaveValue(draft);
  } finally {
    releaseHead();
    await Promise.all([maya.close(), daniel.close()]);
  }
});

test("[EMO-ACTIVE-070] same-version history still loads without changing the draft", async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(120_000);
  if (!baseURL) throw new Error("An isolated loopback test URL is required.");
  const { maya, daniel, page, room, oldest, draft } = await setup(
    browser,
    baseURL,
    "same",
  );
  try {
    const olderResponse = page.waitForResponse((response) => {
      const url = new URL(response.url());
      return (
        response.request().method() === "GET" &&
        url.pathname === `/api/rooms/${room.roomId}` &&
        url.searchParams.has("cursor")
      );
    });
    await page.getByRole("button", { name: "Load older messages" }).click();
    const response = await olderResponse;
    expect(response.status()).toBe(200);
    expect(((await response.json()).data as RoomReadModel).roomVersion).toBe(
      room.roomVersion,
    );
    await expect(page.getByText(oldest, { exact: true })).toBeVisible();
    await expect(page.getByLabel("Message the room")).toHaveValue(draft);
  } finally {
    await Promise.all([maya.close(), daniel.close()]);
  }
});
