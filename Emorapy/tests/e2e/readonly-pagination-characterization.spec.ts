import { expect } from "@playwright/test";
import { test } from "./support/isolated-fictional-app";

import { attestTestDatabaseTarget } from "../../scripts/database/postgresql-major-attestation";
import { parseTestDatabaseEnvironment } from "../../src/server/config/database-environment";
import type { RoomReadModel } from "@/shared/contracts/room";
import { createActiveRoom, startSession } from "./support/active-room";

test("[ACTIVE-070] paused read-only pagination after a real partner closure", async ({
  browser,
  isolatedFixture: { origin: baseURL },
}) => {
  test.setTimeout(90_000);
  if (
    !baseURL ||
    process.env.APP_ENV !== "test" ||
    process.env.MODEL_PROVIDER !== "fake" ||
    !process.env.DATABASE_URL
  )
    throw new Error("isolated fake required");
  await attestTestDatabaseTarget(
    parseTestDatabaseEnvironment(process.env).DATABASE_URL,
  );
  const maya = await browser.newContext({ baseURL });
  const daniel = await browser.newContext({
    baseURL,
    viewport: { width: 390, height: 844 },
  });
  const page = await daniel.newPage();
  try {
    await Promise.all([
      startSession(await maya.newPage(), "Maya"),
      startSession(page, "Daniel"),
    ]);
    const identity = `readonly_pagination_${Date.now()}`;
    const { caseId } = await createActiveRoom(maya, daniel, identity);
    const roomResponse = await maya.request.get(`/api/cases/${caseId}/room`);
    expect(roomResponse.status()).toBe(200);
    let current = (await roomResponse.json()).data as RoomReadModel;
    const roomId = current.roomId;
    const mayaId = (await (await maya.request.get("/api/me")).json()).data
      .id as string;
    for (let index = 0; index < 51; index += 1) {
      const posted = await maya.request.post(`/api/rooms/${roomId}/messages`, {
        headers: {
          "Idempotency-Key": `${identity}_message_${index}`,
          "X-Emorapy-Expected-Principal": mayaId,
        },
        data: {
          text: `Fictional historical human message ${index}.`,
          clientMessageId: crypto.randomUUID(),
          expectedRoomVersion: current.roomVersion,
          facilitatorRequested: false,
        },
      });
      expect(posted.status()).toBe(200);
      current = (await posted.json()).data as RoomReadModel;
    }
    await page.goto(`/rooms/${roomId}`);
    const composer = page.getByLabel("Message the room");
    await expect(composer).toBeVisible();
    const draft = "Fictional unsent human draft before pause.";
    await composer.fill(draft);
    const lifecycleResponse = await maya.request.get(
      `/api/relationships/${current.relationshipId}/lifecycle`,
    );
    expect(lifecycleResponse.status()).toBe(200);
    const lifecycle = (await lifecycleResponse.json()).data;
    const pause = await maya.request.post(
      `/api/relationships/${current.relationshipId}/pause`,
      {
        headers: { "Idempotency-Key": `${identity}_pause` },
        data: { expectedVersion: lifecycle.version },
      },
    );
    expect(pause.status()).toBe(200);
    await page.goto(`/rooms/${roomId}`);
    await expect(
      page.getByText("Read-only history", { exact: true }),
    ).toBeVisible();
    await expect(page.getByLabel("Preserved unsent draft")).toHaveValue(draft);
    const pausedResponse = await daniel.request.get(`/api/rooms/${roomId}`);
    expect(pausedResponse.status()).toBe(200);
    const paused = (await pausedResponse.json()).data as RoomReadModel;
    expect(paused.interaction).toBe("read_only");
    expect(paused.olderCursor).toBeTruthy();
    const closed = await maya.request.post(`/api/cases/${caseId}/closure`, {
      headers: { "Idempotency-Key": `${identity}_close` },
      data: { expectedCaseVersion: paused.roomVersion },
    });
    expect(closed.status()).toBe(200);
    const currentResponse = await maya.request.get(`/api/rooms/${roomId}`);
    expect(currentResponse.status()).toBe(200);
    const afterClose = (await currentResponse.json()).data as RoomReadModel;
    expect(afterClose.roomVersion).toBe(paused.roomVersion + 1);
    expect(afterClose.interaction).toBe("read_only");
    expect(afterClose.readOnlyReason).toBe("case_closed");
    let headGets = 0;
    const olderVersions: number[] = [];
    await page.route(
      (url) => url.pathname === `/api/rooms/${roomId}`,
      async (route) => {
        if (route.request().method() !== "GET") return route.continue();
        if (!new URL(route.request().url()).searchParams.has("cursor"))
          headGets += 1;
        const response = await route.fetch();
        if (
          new URL(route.request().url()).searchParams.has("cursor") &&
          response.status() === 200
        ) {
          olderVersions.push(
            ((await response.json()).data as RoomReadModel).roomVersion,
          );
        }
        await route.fulfill({ response });
      },
    );
    await page.getByRole("button", { name: "Load older messages" }).click();
    await expect.poll(() => olderVersions.length).toBe(1);
    expect(olderVersions[0]).toBe(afterClose.roomVersion);
    await expect(
      page.getByText(
        "Room changed. Use Refresh messages in Room settings before loading older messages.",
      ),
    ).toBeVisible();
    await expect(
      page.locator("[data-connection-reconciliation='pending']"),
    ).toBeVisible();
    await expect(
      page.getByRole("link", { name: "Reload Room tools" }),
    ).toBeVisible();
    await expect(page.getByLabel("Preserved unsent draft")).toHaveValue(draft);
    expect(headGets).toBe(0);
    await page.getByRole("button", { name: "Tools" }).click();
    await page.getByRole("button", { name: "Refresh messages" }).click();
    await expect(
      page.getByRole("heading", { name: "Reload this room to continue." }),
    ).toBeVisible();
    expect(headGets).toBe(1);
    await page.getByRole("link", { name: "Reload room" }).click();
    await expect(
      page.getByText("This Room is closed.", { exact: true }),
    ).toBeVisible();
    await expect(page.getByLabel("Preserved unsent draft")).toHaveValue(draft);
  } finally {
    await Promise.all([maya.close(), daniel.close()]);
  }
});
