import { expect, test } from "@playwright/test";
import type { RoomReadModel } from "@/shared/contracts/room";
import {
  createActiveRoom,
  enableMention,
  startSession,
} from "./support/active-room";
import { openDetailsPath } from "./support/details-card";

for (const mode of ["get-real-401", "get-controlled-403"] as const) {
  test(`[ACTIVE-076/082] Room Repair Plan Design ${mode} read keeps correct workspace scope`, async ({
    baseURL,
    browser,
  }) => {
    test.setTimeout(90_000);
    if (
      !baseURL ||
      process.env.APP_ENV !== "test" ||
      process.env.MODEL_PROVIDER !== "fake" ||
      process.env.REPAIR_PLAN_CO_DESIGN_V1 !== "contextual"
    )
      throw new Error("isolated contextual fake required");
    const identity = `plan_read_sidebar_${mode.replaceAll("-", "_")}_${Date.now()}`;
    const maya = await browser.newContext({ baseURL });
    const daniel = await browser.newContext({ baseURL });
    const observer = await browser.newContext({ baseURL });
    const page = await maya.newPage();
    let releaseRoomRead = () => {};
    try {
      await Promise.all([
        startSession(page, "Maya"),
        startSession(await daniel.newPage(), "Daniel"),
        startSession(await observer.newPage(), "Maya"),
      ]);
      const { caseId } = await createActiveRoom(maya, daniel, identity, {
        neutralTopic: "A communication difficulty",
      });
      const roomId = await enableMention(maya, daniel, caseId, identity);
      const current = (
        await (await maya.request.get(`/api/rooms/${roomId}`)).json()
      ).data as RoomReadModel;
      const frame = await maya.request.post(
        `/api/cases/${caseId}/frames/runs`,
        {
          headers: { "Idempotency-Key": `${identity}_frame` },
          data: {
            expectedRoomVersion: current.roomVersion,
            expectedCharterVersion: current.charter.version,
          },
        },
      );
      expect(frame.status()).toBe(200);
      const framed = (
        await (await maya.request.get(`/api/rooms/${roomId}`)).json()
      ).data as RoomReadModel;
      if (!framed.sharedFrame) throw new Error("Expected shared frame.");
      const skip = await maya.request.post(
        `/api/cases/${caseId}/agreements/actions`,
        {
          headers: { "Idempotency-Key": `${identity}_skip` },
          data: {
            action: "skip",
            expectedRoomVersion: framed.roomVersion,
            expectedLatestAgreementVersion:
              framed.agreement?.latestVersion ?? 0,
            sourceFrameId: framed.sharedFrame.id,
            sourceFrameVersion: framed.sharedFrame.version,
            sourceManifestHash: framed.sharedFrame.manifestHash,
          },
        },
      );
      expect(skip.status()).toBe(200);
      const actor = (await (await maya.request.get("/api/me")).json()).data
        .id as string;
      const other = (await (await daniel.request.get("/api/me")).json()).data
        .id as string;
      expect(
        (
          await maya.request.post("/api/private/threads", {
            headers: { "Idempotency-Key": `${identity}_thread` },
          })
        ).status(),
      ).toBe(200);
      const beforeResponse = await observer.request.get(
        `/api/cases/${caseId}/repair-plan-design`,
      );
      expect(beforeResponse.status()).toBe(200);
      const before = (await beforeResponse.json()).data;
      expect(before.currentSession).toBeNull();
      await page.addInitScript(() => {
        class OpenEventSource extends EventTarget {
          static OPEN = 1;
          readyState = 0;
          onopen: ((event: Event) => void) | null = null;
          onerror = null;
          constructor() {
            super();
            (
              window as unknown as { testPlanRoomSource: EventTarget }
            ).testPlanRoomSource = this;
            queueMicrotask(() => {
              if (this.readyState === 2) return;
              this.readyState = 1;
              this.onopen?.(new Event("open"));
            });
          }
          close() {
            this.readyState = 2;
          }
        }
        Object.defineProperty(window, "EventSource", {
          value: OpenEventSource,
        });
      });
      await page.goto(`/rooms/${roomId}`);
      const composer = page.getByLabel("Message the room");
      const draft = "FICTIONAL_PLAN_SUPPORT_SIDEBAR_DRAFT";
      await composer.fill(draft);
      const storageKey = `emorapy:room-draft:v1:${actor}:${roomId}`;
      const storedDraft = () =>
        page.evaluate(
          (key) => JSON.parse(sessionStorage.getItem(key) ?? "null")?.text,
          storageKey,
        );
      await expect.poll(storedDraft).toBe(draft);
      const metadata = page
        .getByRole("navigation", { name: "Conversation history" })
        .locator("[data-thread-id]")
        .first();
      await expect(metadata).toBeVisible();
      const plan = await openDetailsPath(page, "Repair Plan");
      const start = plan.getByRole("button", {
        name: "Review the shared options privately",
      });
      await expect(start).toBeEnabled();
      const currentRoomResponse = await observer.request.get(
        `/api/rooms/${roomId}`,
      );
      expect(currentRoomResponse.status()).toBe(200);
      const currentRoom = (await currentRoomResponse.json())
        .data as RoomReadModel;
      let parentReadHeld = false;
      const roomReadGate = new Promise<void>((resolve) => {
        releaseRoomRead = resolve;
      });
      await page.route(
        (url) =>
          url.pathname === `/api/rooms/${roomId}` &&
          !url.searchParams.has("cursor"),
        async (route) => {
          if (route.request().method() !== "GET") return route.continue();
          parentReadHeld = true;
          await roomReadGate;
          await route.continue().catch(() => undefined);
        },
      );
      if (mode === "get-real-401") {
        expect(
          (
            await maya.request.post("/api/demo/session", {
              data: { fictionalPrincipalKey: "daniel" },
            })
          ).status(),
        ).toBe(200);
        expect((await (await maya.request.get("/api/me")).json()).data.id).toBe(
          other,
        );
      } else {
        await page.route(
          `**/api/cases/${caseId}/repair-plan-design`,
          (route) =>
            route.fulfill({
              status: 403,
              json: { error: { code: "forbidden" } },
            }),
          { times: 1 },
        );
      }
      let designWrites = 0;
      page.on("request", (request) => {
        if (
          request.method() !== "GET" &&
          new URL(request.url()).pathname.includes("repair-plan-design")
        )
          designWrites++;
      });
      const response = page.waitForResponse(
        (candidate) =>
          candidate.request().method() === "GET" &&
          new URL(candidate.url()).pathname ===
            `/api/cases/${caseId}/repair-plan-design`,
      );
      // Controlled Room stream event isolates the real child GET from foreground identity revalidation.
      await page.evaluate(
        ({ eventCaseId, version }) => {
          const source = (
            window as unknown as { testPlanRoomSource: EventTarget }
          ).testPlanRoomSource;
          source.dispatchEvent(
            new MessageEvent("room.snapshot_changed", {
              data: JSON.stringify({
                eventType: "room.snapshot_changed",
                caseId: eventCaseId,
                caseVersion: version,
                payload: { reason: "repair_plan_design_changed" },
              }),
            }),
          );
        },
        { eventCaseId: caseId, version: currentRoom.roomVersion },
      );
      const denied = await response;
      expect(denied.status()).toBe(mode === "get-real-401" ? 401 : 403);
      expect(denied.request().headers()["x-emorapy-expected-principal"]).toBe(
        actor,
      );
      await expect.poll(() => parentReadHeld).toBe(true);
      expect(designWrites).toBe(0);
      const afterResponse = await observer.request.get(
        `/api/cases/${caseId}/repair-plan-design`,
      );
      expect(afterResponse.status()).toBe(200);
      expect((await afterResponse.json()).data.currentSession).toBeNull();
      await expect.poll(storedDraft).toBe(draft);
      if (mode === "get-real-401") {
        await expect(
          page.getByRole("heading", { name: "Reload this room to continue." }),
        ).toBeVisible();
        await expect(composer).toBeHidden();
        await expect.soft(metadata).toBeHidden({ timeout: 2_000 });
      } else {
        await expect(metadata).toBeVisible();
        await expect(composer).toHaveValue(draft);
        await expect(
          page.getByRole("heading", { name: "Reload this room to continue." }),
        ).toHaveCount(0);
      }
    } finally {
      releaseRoomRead();
      await Promise.all([maya.close(), daniel.close(), observer.close()]);
    }
  });
}
