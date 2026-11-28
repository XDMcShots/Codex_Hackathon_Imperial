import { expect, test } from "@playwright/test";
import { attestTestDatabaseTarget } from "../../scripts/database/postgresql-major-attestation";
import { parseTestDatabaseEnvironment } from "@/server/config/database-environment";
import type { RoomReadModel } from "@/shared/contracts/room";
import { createActiveRoom, startSession } from "./support/active-room";

for (const mode of ["real-401", "controlled-403", "same-actor-200"] as const) {
  test(`[ACTIVE-089] automatic closure readback ${mode}`, async ({
    browser,
    baseURL,
  }) => {
    test.setTimeout(60_000);
    if (
      !baseURL ||
      process.env.APP_ENV !== "test" ||
      process.env.MODEL_PROVIDER !== "fake"
    )
      throw new Error("Isolated fake profile required.");
    const db = parseTestDatabaseEnvironment(process.env);
    await attestTestDatabaseTarget(db.DATABASE_URL);
    const maya = await browser.newContext({ baseURL });
    const daniel = await browser.newContext({ baseURL });
    const page = await maya.newPage();
    try {
      await Promise.all([
        startSession(page, "Maya"),
        startSession(await daniel.newPage(), "Daniel"),
      ]);
      const identity = `closure_auto_${mode}_${Date.now()}`;
      const { caseId } = await createActiveRoom(maya, daniel, identity);
      const initialRoom = (
        await (await maya.request.get(`/api/cases/${caseId}/room`)).json()
      ).data as RoomReadModel;
      const actor = (await (await maya.request.get("/api/me")).json()).data
        .id as string;
      const message = await maya.request.post(
        `/api/rooms/${initialRoom.roomId}/messages`,
        {
          headers: {
            "Idempotency-Key": `${identity}_message`,
            "X-Emorapy-Expected-Principal": actor,
          },
          data: {
            text: "Fictional shared history before closure.",
            clientMessageId: crypto.randomUUID(),
            expectedRoomVersion: initialRoom.roomVersion,
            facilitatorRequested: false,
          },
        },
      );
      expect(message.status()).toBe(200);
      const room = (
        await (await maya.request.get(`/api/cases/${caseId}/room`)).json()
      ).data as RoomReadModel;
      const draftKey = `emorapy:room-draft:v1:${actor}:${room.roomId}`;
      expect(
        (
          await maya.request.post("/api/private/threads", {
            headers: { "Idempotency-Key": `${identity}_thread` },
          })
        ).status(),
      ).toBe(200);
      await page.goto(`/rooms/${room.roomId}`);
      const draft = "Fictional draft before automatic closure readback.";
      await page.getByLabel("Message the room").fill(draft);
      const stored = () =>
        page.evaluate(
          (key) => JSON.parse(sessionStorage.getItem(key) ?? "null")?.text,
          draftKey,
        );
      await expect.poll(stored).toBe(draft);
      const closed = await daniel.request.post(`/api/cases/${caseId}/closure`, {
        headers: { "Idempotency-Key": `${identity}_close` },
        data: { expectedCaseVersion: room.roomVersion },
      });
      expect(closed.status()).toBe(200);
      const path = `/api/cases/${caseId}/closure`;
      await page.route(`**${path}`, async (route) => {
        if (route.request().method() !== "GET") return route.continue();
        if (mode === "real-401") {
          await maya.clearCookies();
          const response = await route.fetch({
            headers: { ...route.request().headers(), cookie: "" },
          });
          return route.fulfill({ response });
        }
        if (mode === "controlled-403")
          return route.fulfill({
            status: 403,
            json: {
              error: { code: "forbidden", message: "Fictional read denied." },
            },
          });
        return route.continue();
      });
      const responsePromise = page.waitForResponse(
        (response) =>
          response.request().method() === "GET" &&
          new URL(response.url()).pathname === path,
      );
      await page.goto(`/rooms/${room.roomId}`);
      const response = await responsePromise;
      expect(response.status()).toBe(
        mode === "real-401" ? 401 : mode === "controlled-403" ? 403 : 200,
      );
      expect(response.request().headers()["x-emorapy-expected-principal"]).toBe(
        actor,
      );
      await expect.poll(stored).toBe(draft);
      const metadata = page
        .getByRole("navigation", { name: "Conversation history" })
        .locator("[data-thread-id]")
        .first();
      if (mode === "real-401") {
        await expect(
          page.getByRole("heading", {
            name: /reload this room to continue|sign in to continue/i,
          }),
        ).toBeVisible();
        await expect(metadata).toBeHidden();
      } else {
        await expect(metadata).toBeVisible();
        await expect(
          page.getByRole("heading", {
            name: /reload this room to continue|sign in to continue/i,
          }),
        ).toHaveCount(0);
        if (mode === "same-actor-200")
          await expect(
            page.getByRole("region", { name: "Closure controls" }),
          ).toBeVisible();
      }
    } finally {
      await Promise.all([maya.close(), daniel.close()]);
    }
  });
}
