import { expect, test } from "@playwright/test";
import type { RoomReadModel } from "@/shared/contracts/room";
import {
  createActiveRoom,
  enableMention,
  startSession,
} from "./support/active-room";
import { openDetailsPath } from "./support/details-card";

for (const mode of ["session-401", "lifecycle-423"] as const) {
  test(`[ACTIVE-082 diagnostic] Agreement decision ${mode} and sibling sidebar`, async ({
    browser,
    baseURL,
  }) => {
    test.setTimeout(60_000);
    if (
      !baseURL ||
      process.env.APP_ENV !== "test" ||
      process.env.MODEL_PROVIDER !== "fake"
    )
      throw new Error("isolated fake required");
    const identity = `agreement_decision_sidebar_${mode.replace("-", "_")}_${Date.now()}`;
    const maya = await browser.newContext({
      baseURL,
      viewport: { width: 390, height: 844 },
    });
    const daniel = await browser.newContext({ baseURL });
    const page = await maya.newPage();
    try {
      await Promise.all([
        startSession(page, "Maya"),
        startSession(await daniel.newPage(), "Daniel"),
      ]);
      const { caseId } = await createActiveRoom(maya, daniel, identity);
      const roomId = await enableMention(maya, daniel, caseId, identity);
      const initial = (
        await (await maya.request.get(`/api/rooms/${roomId}`)).json()
      ).data as RoomReadModel;
      expect(
        (
          await maya.request.post(`/api/cases/${caseId}/frames/runs`, {
            headers: { "Idempotency-Key": `${identity}_frame` },
            data: {
              expectedRoomVersion: initial.roomVersion,
              expectedCharterVersion: initial.charter.version,
            },
          })
        ).status(),
      ).toBe(200);
      const room = (
        await (await maya.request.get(`/api/rooms/${roomId}`)).json()
      ).data as RoomReadModel;
      if (!room.sharedFrame) throw new Error("Expected fictional shared frame");
      const proposal = await maya.request.post(
        `/api/cases/${caseId}/agreements`,
        {
          headers: { "Idempotency-Key": `${identity}_proposal` },
          data: {
            expectedRoomVersion: room.roomVersion,
            expectedLatestAgreementVersion: 0,
            expectedPendingAgreementVersion: null,
            expectedActiveAgreementVersion: null,
            exactText: "FICTIONAL_AGREEMENT",
            purpose: "Fictional purpose",
            responsibilityKind: "both",
            responsibleUserId: null,
            responsibilities: ["Both act"],
            expectedAction: "Update",
            trigger: "Plans change",
            exceptions: [],
            fallback: "Update later",
            reviewCondition: "Review later",
            unresolvedItems: [],
            sourceFrameId: room.sharedFrame.id,
            sourceFrameVersion: room.sharedFrame.version,
            sourceManifestHash: room.sharedFrame.manifestHash,
            aiRunId: null,
          },
        },
      );
      expect(proposal.status()).toBe(200);
      const actor = (await (await maya.request.get("/api/me")).json()).data
        .id as string;
      const storageKey = `emorapy:room-draft:v1:${actor}:${room.roomId}`;
      expect(
        (
          await maya.request.post("/api/private/threads", {
            headers: { "Idempotency-Key": `${identity}_thread` },
          })
        ).status(),
      ).toBe(200);
      await page.addInitScript(() => {
        class OpenEventSource extends EventTarget {
          static OPEN = 1;
          readyState = 0;
          onopen: ((event: Event) => void) | null = null;
          onerror = null;
          constructor() {
            super();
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
      await page.goto(`/rooms/${room.roomId}`);
      const draft = "FICTIONAL_ROOM_MESSAGE_NOT_SENT";
      const composer = page.getByLabel("Message the room");
      await expect(composer).toBeEnabled();
      await composer.fill(draft);
      const storedDraft = () =>
        page.evaluate((key) => {
          const value = sessionStorage.getItem(key);
          return value ? JSON.parse(value).text : null;
        }, storageKey);
      await expect.poll(storedDraft).toBe(draft);
      await page.getByRole("button", { name: "Show chats" }).click();
      const metadata = page
        .getByRole("navigation", { name: "Conversation history" })
        .locator("[data-thread-id]")
        .first();
      await expect(metadata).toBeVisible();
      await page.getByRole("button", { name: "Hide chats" }).click();
      await openDetailsPath(page, "Agreement", "Proposal · version 1");
      if (mode === "session-401") await maya.clearCookies();
      else
        await page.route(
          `**/api/cases/${caseId}/agreements/*/versions/1/decisions`,
          (route) =>
            route.fulfill({
              status: 423,
              json: { error: { code: "relationship_paused" } },
            }),
          { times: 1 },
        );
      const response = page.waitForResponse(
        (r) =>
          r.request().method() === "POST" &&
          new URL(r.url()).pathname.endsWith("/versions/1/decisions"),
      );
      await page.getByRole("button", { name: "Accept exact v1" }).click();
      const status = (await response).status();
      expect(status).toBe(mode === "session-401" ? 401 : 423);
      await expect(
        page.getByRole("heading", {
          name: /reload this room to continue|sign in to continue/i,
        }),
      ).toBeVisible();
      await expect.poll(storedDraft).toBe(draft);
      const showChats = page.getByRole("button", { name: "Show chats" });
      if (await showChats.count()) await showChats.click();
      const visible = await metadata.isVisible();
      console.log(
        JSON.stringify({
          mode,
          status,
          sidebarMetadataVisible: visible,
          humanDraftPreserved: (await storedDraft()) === draft,
        }),
      );
      if (mode === "session-401")
        await expect(metadata).toBeHidden({ timeout: 2_000 });
      else {
        await expect(metadata).toBeVisible();
        await expect(
          page.getByRole("heading", { name: "Sign in to continue" }),
        ).toHaveCount(0);
      }
    } finally {
      await Promise.all([maya.close(), daniel.close()]);
    }
  });
}
