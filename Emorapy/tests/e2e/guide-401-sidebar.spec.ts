import { expect, test } from "@playwright/test";
import type { RoomReadModel } from "@/shared/contracts/room";
import {
  createActiveRoom,
  enableMention,
  startSession,
} from "./support/active-room";

for (const mode of ["real-401", "controlled-403"] as const) {
  test(`[ACTIVE-082] Guide clarification ${mode} applies correct sidebar scope`, async ({
    browser,
    baseURL,
  }) => {
    test.setTimeout(90_000);
    if (
      !baseURL ||
      process.env.APP_ENV !== "test" ||
      process.env.MODEL_PROVIDER !== "fake"
    )
      throw new Error("isolated fake required");
    const identity = `guide_sidebar_${mode.replaceAll("-", "_")}_${Date.now()}`;
    const maya = await browser.newContext({ baseURL });
    const daniel = await browser.newContext({ baseURL });
    const observer = await browser.newContext({ baseURL });
    const page = await maya.newPage();
    try {
      await Promise.all([
        startSession(page, "Maya"),
        startSession(await daniel.newPage(), "Daniel"),
        startSession(await observer.newPage(), "Maya"),
      ]);
      const { caseId } = await createActiveRoom(maya, daniel, identity);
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
      const proposedResponse = await maya.request.post(
        `/api/rooms/${roomId}/charters`,
        {
          headers: { "Idempotency-Key": `${identity}_guide` },
          data: {
            mode: "guide",
            triggerIds: ["clarify_fact_perspective_boundary"],
            expectedRoomVersion: framed.roomVersion,
            expectedEffectiveCharterVersion: framed.charter.version,
            expectedPendingCharterVersion: null,
          },
        },
      );
      expect(proposedResponse.status()).toBe(200);
      const proposed = (await proposedResponse.json()).data as RoomReadModel;
      if (!proposed.pendingCharter) throw new Error("Expected Guide proposal.");
      const approvedResponse = await daniel.request.post(
        `/api/rooms/${roomId}/charters/${proposed.pendingCharter.version}/decisions`,
        {
          headers: { "Idempotency-Key": `${identity}_guide_approve` },
          data: {
            decision: "approve",
            expectedRoomVersion: proposed.roomVersion,
            expectedEffectiveCharterVersion: proposed.charter.version,
            expectedPendingCharterVersion: proposed.pendingCharter.version,
          },
        },
      );
      expect(approvedResponse.status()).toBe(200);
      const approved = (await approvedResponse.json()).data as RoomReadModel;
      const actor = (await (await maya.request.get("/api/me")).json()).data
        .id as string;
      const targetId = crypto.randomUUID();
      const target = await maya.request.post(`/api/rooms/${roomId}/messages`, {
        headers: {
          "Idempotency-Key": `${identity}_selected`,
          "X-Emorapy-Expected-Principal": actor,
        },
        data: {
          text: "Fictional selected source.",
          clientMessageId: targetId,
          expectedRoomVersion: approved.roomVersion,
          facilitatorRequested: false,
        },
      });
      expect(target.status()).toBe(200);
      const selected = (await target.json()).data as RoomReadModel;
      const sourceId = crypto.randomUUID();
      const mention = await maya.request.post(`/api/rooms/${roomId}/messages`, {
        headers: {
          "Idempotency-Key": `${identity}_mention`,
          "X-Emorapy-Expected-Principal": actor,
        },
        data: {
          text: "@Emorapy, clarify this fictional message.",
          clientMessageId: sourceId,
          expectedRoomVersion: selected.roomVersion,
          facilitatorRequested: true,
          requestKind: "selected_message_clarification",
          replyTo: { messageId: targetId, messageVersion: 1 },
        },
      });
      expect(mention.status()).toBe(200);
      const prepared = (await mention.json()).data as RoomReadModel;
      expect(
        prepared.messages.find((message) => message.id === sourceId),
      ).toMatchObject({
        facilitatorRequestKind: "selected_message_clarification",
        facilitatorRequestStatus: "pending",
      });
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
      await page.goto(`/rooms/${roomId}`);
      const resume = page.getByRole("button", { name: "Resume AI response" });
      await expect(resume).toBeVisible();
      const composer = page.getByLabel("Message the room");
      const draft = "FICTIONAL_GUIDE_SIDEBAR_HUMAN_DRAFT";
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
      let guidePosts = 0;
      page.on("request", (request) => {
        if (
          request.method() === "POST" &&
          new URL(request.url()).pathname ===
            `/api/cases/${caseId}/interventions/guide`
        )
          guidePosts++;
      });
      if (mode === "real-401") await maya.clearCookies();
      else
        await page.route(
          `**/api/cases/${caseId}/interventions/guide`,
          (route) =>
            route.fulfill({
              status: 403,
              json: {
                error: {
                  code: "forbidden",
                  message: "Fictional Guide action control.",
                },
              },
            }),
          { times: 1 },
        );
      const response = page.waitForResponse(
        (candidate) =>
          candidate.request().method() === "POST" &&
          new URL(candidate.url()).pathname ===
            `/api/cases/${caseId}/interventions/guide`,
      );
      await resume.click();
      const denied = await response;
      expect(denied.status()).toBe(mode === "real-401" ? 401 : 403);
      expect(denied.request().headers()["x-emorapy-expected-principal"]).toBe(
        actor,
      );
      expect(denied.request().postDataJSON()).toMatchObject({
        directMentionMessageId: sourceId,
        selectedMessageId: targetId,
      });
      const after = (
        await (await observer.request.get(`/api/rooms/${roomId}`)).json()
      ).data as RoomReadModel;
      expect(after.roomVersion).toBe(prepared.roomVersion);
      expect(
        after.messages.filter(
          (message) => message.authorType === "shared_facilitator",
        ),
      ).toHaveLength(0);
      await expect.poll(storedDraft).toBe(draft);
      expect(guidePosts).toBe(1);
      if (mode === "real-401") {
        await expect(
          page.getByRole("heading", { name: "Reload this room to continue." }),
        ).toBeVisible();
        await expect.soft(metadata).toBeHidden({ timeout: 2_000 });
        await expect(composer).toBeHidden();
      } else {
        await expect(metadata).toBeVisible();
        await expect(composer).toHaveValue(draft);
        await expect(
          page.getByRole("heading", { name: "Reload this room to continue." }),
        ).toHaveCount(0);
      }
    } finally {
      await Promise.all([maya.close(), daniel.close(), observer.close()]);
    }
  });
}
