import { test } from "./support/isolated-fictional-app";
import { expect, type BrowserContext } from "@playwright/test";

import type { RoomReadModel } from "@/shared/contracts/room";

import {
  createActiveRoom,
  enableMention,
  startSession,
} from "./support/active-room";
import { signOut } from "./support/account-menu";
import { openDetailsPath } from "./support/details-card";

async function createGuideRoom(
  maya: BrowserContext,
  daniel: BrowserContext,
  identity: string,
) {
  const { caseId } = await createActiveRoom(maya, daniel, identity);
  const roomId = await enableMention(maya, daniel, caseId, identity);
  const currentResponse = await maya.request.get(`/api/rooms/${roomId}`);
  expect(currentResponse.status()).toBe(200);
  const current = (await currentResponse.json()).data as RoomReadModel;
  const frame = await maya.request.post(`/api/cases/${caseId}/frames/runs`, {
    headers: { "Idempotency-Key": `${identity}_frame` },
    data: {
      expectedRoomVersion: current.roomVersion,
      expectedCharterVersion: current.charter.version,
    },
  });
  expect(frame.status()).toBe(200);
  const framedResponse = await maya.request.get(`/api/rooms/${roomId}`);
  expect(framedResponse.status()).toBe(200);
  const framed = (await framedResponse.json()).data as RoomReadModel;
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
  if (!proposed.pendingCharter)
    throw new Error("Expected pending Guide charter.");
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
  return { caseId, roomId, approved };
}

test("[EMO-ACTIVE-067] status projections cannot revive a previously dispatched direct Mention", async ({
  baseURL,
  browser,
}) => {
  test.setTimeout(90_000);
  if (!baseURL) throw new Error("Playwright base URL is required.");
  const identity = `resume_authority_${Date.now()}`;
  const maya = await browser.newContext({
    baseURL,
    viewport: { width: 390, height: 844 },
  });
  const daniel = await browser.newContext({
    baseURL,
    viewport: { width: 390, height: 844 },
  });
  const mayaPage = await maya.newPage();
  const danielPage = await daniel.newPage();
  try {
    await Promise.all([
      startSession(mayaPage, "Maya"),
      startSession(danielPage, "Daniel"),
    ]);
    const { caseId } = await createActiveRoom(maya, daniel, identity);
    const roomId = await enableMention(maya, daniel, caseId, identity);
    for (const page of [mayaPage, danielPage]) {
      await page.addInitScript(() => {
        class HeldEventSource extends EventTarget {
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
          value: HeldEventSource,
        });
      });
      await page.goto(`/rooms/${roomId}`);
    }

    let posts = 0;
    let mentionId = "";
    await mayaPage.route(
      `**/api/cases/${caseId}/interventions`,
      async (route) => {
        if (route.request().method() === "POST") {
          posts += 1;
          mentionId = route.request().postDataJSON().directMentionMessageId;
        }
        await route.continue({
          headers: {
            ...route.request().headers(),
            "X-Emorapy-Fake-Outcome": "invalid_schema",
          },
        });
      },
    );
    await mayaPage
      .getByLabel("Message the room")
      .fill("@Emorapy, help us compare these fictional options.");
    await mayaPage.getByRole("button", { name: "@ Emorapy" }).click();
    await mayaPage.getByRole("button", { name: "Send message" }).click();
    await expect(mayaPage.getByLabel("AI response status")).toHaveAttribute(
      "data-ai-request-status",
      "withheld",
    );
    expect(posts).toBe(1);
    expect(mentionId).toBeTruthy();
    const actual = await maya.request.get(`/api/rooms/${roomId}`);
    expect(actual.status()).toBe(200);
    const actualRoom = (await actual.json()).data;
    expect(
      actualRoom.messages.find(
        (message: { id: string }) => message.id === mentionId,
      ),
    ).toMatchObject({
      facilitatorRequestKind: "direct_conversation",
      facilitatorRequestStatus: "withheld",
      facilitatorRequestRecoverable: false,
    });
    expect(actualRoom.aiOperations.directConversation.state).toBe("available");
    await mayaPage
      .getByLabel("Message the room")
      .fill("Fictional unsent draft remains intact.");

    let variation:
      | "actual"
      | "withheld_true"
      | "not_started"
      | "pending"
      | "false"
      | "missing"
      | "kind_missing"
      | "unavailable" = "actual";
    for (const page of [mayaPage, danielPage]) {
      await page.route(
        (url) => url.pathname === `/api/rooms/${roomId}`,
        async (route) => {
          if (route.request().method() !== "GET") return route.continue();
          const response = await route.fetch();
          expect(response.status()).toBe(200);
          const payload = await response.json();
          const source = payload.data.messages.find(
            (message: { id: string }) => message.id === mentionId,
          );
          expect(source).toBeTruthy();
          if (variation !== "actual") {
            source.facilitatorRequestStatus =
              variation === "withheld_true"
                ? "withheld"
                : variation === "pending"
                  ? "pending"
                  : "not_started";
            source.facilitatorRequestRecoverable = true;
          }
          if (variation === "missing")
            delete source.facilitatorRequestRecoverable;
          if (variation === "kind_missing")
            delete source.facilitatorRequestKind;
          if (variation === "false")
            source.facilitatorRequestRecoverable = false;
          if (variation === "unavailable") {
            payload.data.aiOperations.directConversation = {
              state: "not_available",
              reason: "execution_path_unavailable",
            };
          }
          await route.fulfill({ response, json: payload });
        },
      );
    }
    for (variation of [
      "actual",
      "withheld_true",
      "not_started",
      "pending",
      "false",
      "not_started",
      "missing",
      "pending",
      "kind_missing",
      "not_started",
      "unavailable",
      "pending",
    ] as const) {
      for (const page of [mayaPage, danielPage]) {
        await openDetailsPath(page, "Room settings");
        const refreshed = page.waitForResponse(
          (response) =>
            response.request().method() === "GET" &&
            new URL(response.url()).pathname === `/api/rooms/${roomId}`,
        );
        await page.getByRole("button", { name: "Refresh messages" }).click();
        expect((await refreshed).status()).toBe(200);
        await page.keyboard.press("Escape");
        const resume = page.getByRole("button", { name: "Resume AI response" });
        await expect(resume).toHaveCount(0);
      }
      await expect(mayaPage.getByLabel("Message the room")).toHaveValue(
        "Fictional unsent draft remains intact.",
      );
      expect(posts).toBe(1);
    }
  } finally {
    await Promise.all([maya.close(), daniel.close()]);
  }
});

test("[EMO-ACTIVE-067] Guide Resume requires its exact reply link and uses the Guide endpoint", async ({
  baseURL,
  browser,
}) => {
  test.setTimeout(90_000);
  if (!baseURL) throw new Error("Playwright base URL is required.");
  const identity = `guide_resume_${Date.now()}`;
  const maya = await browser.newContext({
    baseURL,
    viewport: { width: 390, height: 844 },
  });
  const daniel = await browser.newContext({ baseURL });
  const mayaPage = await maya.newPage();
  const danielPage = await daniel.newPage();
  try {
    await Promise.all([
      startSession(mayaPage, "Maya"),
      startSession(danielPage, "Daniel"),
    ]);
    const { caseId, roomId, approved } = await createGuideRoom(
      maya,
      daniel,
      identity,
    );
    const meResponse = await maya.request.get("/api/me");
    expect(meResponse.status()).toBe(200);
    const principalId = (await meResponse.json()).data.id as string;
    const selectedId = crypto.randomUUID();
    const sourceResponse = await maya.request.post(
      `/api/rooms/${roomId}/messages`,
      {
        headers: {
          "Idempotency-Key": `${identity}_source`,
          "X-Emorapy-Expected-Principal": principalId,
        },
        data: {
          text: "I felt uncertain when the plan changed.",
          clientMessageId: selectedId,
          expectedRoomVersion: approved.roomVersion,
          facilitatorRequested: false,
        },
      },
    );
    expect(sourceResponse.status()).toBe(200);
    const sourceRoom = (await sourceResponse.json()).data;
    const mentionId = crypto.randomUUID();
    const mentionResponse = await maya.request.post(
      `/api/rooms/${roomId}/messages`,
      {
        headers: {
          "Idempotency-Key": `${identity}_request`,
          "X-Emorapy-Expected-Principal": principalId,
        },
        data: {
          text: "@Emorapy, help us clarify this selected message.",
          clientMessageId: mentionId,
          expectedRoomVersion: sourceRoom.roomVersion,
          facilitatorRequested: true,
          requestKind: "selected_message_clarification",
          replyTo: { messageId: selectedId, messageVersion: 1 },
        },
      },
    );
    expect(mentionResponse.status()).toBe(200);
    const createdRoom = (await mentionResponse.json()).data;
    const mention = createdRoom.messages.find(
      (message: { id: string }) => message.id === mentionId,
    );
    expect(mention).toMatchObject({
      facilitatorRequestKind: "selected_message_clarification",
      exactContextLinks: expect.arrayContaining([
        expect.objectContaining({
          kind: "reply",
          messageId: selectedId,
          messageVersion: 1,
        }),
      ]),
    });
    expect(mention).not.toHaveProperty("facilitatorRequestRecoverable");

    await mayaPage.addInitScript(() => {
      class HeldEventSource extends EventTarget {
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
      Object.defineProperty(window, "EventSource", { value: HeldEventSource });
    });
    let guidePosts = 0;
    let directPosts = 0;
    let guideRequest: unknown;
    await mayaPage.route(
      `**/api/cases/${caseId}/interventions/guide`,
      async (route) => {
        guidePosts += 1;
        guideRequest = route.request().postDataJSON();
        await route.fulfill({ status: 204, body: "" });
      },
    );
    await mayaPage.route(
      `**/api/cases/${caseId}/interventions`,
      async (route) => {
        directPosts += 1;
        await route.abort("failed");
      },
    );
    await mayaPage.goto(`/rooms/${roomId}`);
    await expect(
      mayaPage.getByRole("button", { name: "Resume AI response" }),
    ).toBeVisible();
    await mayaPage
      .getByLabel("Message the room")
      .fill("Fictional draft during Guide recovery.");
    let replyState:
      | "missing"
      | "unavailable"
      | "capability_unavailable"
      | "capability_missing"
      | "target_missing"
      | "available" = "missing";
    await mayaPage.route(
      (url) => url.pathname === `/api/rooms/${roomId}`,
      async (route) => {
        if (route.request().method() !== "GET") return route.continue();
        const response = await route.fetch();
        expect(response.status()).toBe(200);
        const payload = await response.json();
        const target = payload.data.messages.find(
          (message: { id: string }) => message.id === mentionId,
        );
        expect(target).toBeTruthy();
        if (replyState === "missing") target.exactContextLinks = [];
        if (replyState === "unavailable") {
          target.exactContextLinks = target.exactContextLinks.map(
            (link: { kind: string }) =>
              link.kind === "reply"
                ? {
                    ...link,
                    availability: "unavailable",
                    authorDisplayName: null,
                    text: null,
                  }
                : link,
          );
        }
        const selected = payload.data.messages.find(
          (message: { id: string }) => message.id === selectedId,
        );
        expect(selected).toBeTruthy();
        if (replyState === "capability_unavailable") {
          selected.selectedMessageClarification = {
            state: "not_available",
            reason: "execution_path_unavailable",
          };
        }
        if (replyState === "capability_missing") {
          delete selected.selectedMessageClarification;
        }
        if (replyState === "target_missing") {
          payload.data.messages = payload.data.messages.filter(
            (message: { id: string }) => message.id !== selectedId,
          );
        }
        await route.fulfill({ response, json: payload });
      },
    );
    await openDetailsPath(mayaPage, "Room settings");
    await mayaPage.getByRole("button", { name: "Refresh messages" }).click();
    await mayaPage.keyboard.press("Escape");
    await expect(
      mayaPage.getByRole("button", { name: "Resume AI response" }),
    ).toHaveCount(0);
    expect(guidePosts).toBe(0);
    expect(directPosts).toBe(0);
    await expect(mayaPage.getByLabel("Message the room")).toHaveValue(
      "Fictional draft during Guide recovery.",
    );

    replyState = "unavailable";
    await openDetailsPath(mayaPage, "Room settings");
    await mayaPage.getByRole("button", { name: "Refresh messages" }).click();
    await mayaPage.keyboard.press("Escape");
    await expect(
      mayaPage.getByText("Referenced message is no longer available."),
    ).toBeVisible();
    await expect(
      mayaPage.getByRole("button", { name: "Resume AI response" }),
    ).toHaveCount(0);
    expect(guidePosts).toBe(0);
    expect(directPosts).toBe(0);

    const selectedMessage = mayaPage.locator(
      `article[data-message-id="${selectedId}"]`,
    );
    await expect(
      selectedMessage.getByRole("button", { name: "Clarify with Emorapy" }),
    ).toHaveCount(1);
    for (const state of [
      "capability_unavailable",
      "capability_missing",
      "target_missing",
    ] as const) {
      replyState = state;
      await openDetailsPath(mayaPage, "Room settings");
      await mayaPage.getByRole("button", { name: "Refresh messages" }).click();
      await mayaPage.keyboard.press("Escape");
      if (state === "target_missing") {
        await expect(selectedMessage).toHaveCount(0);
        await expect(
          mayaPage.getByText(
            "The selected message is not in this view. Check the conversation history before resuming.",
            { exact: true },
          ),
        ).toBeVisible();
      } else {
        await expect(
          selectedMessage.getByRole("button", { name: "Clarify with Emorapy" }),
        ).toHaveCount(0);
      }
      await expect(
        mayaPage.getByRole("button", { name: "Resume AI response" }),
      ).toHaveCount(0);
      expect(guidePosts).toBe(0);
      expect(directPosts).toBe(0);
      replyState = "available";
      await openDetailsPath(mayaPage, "Room settings");
      await mayaPage.getByRole("button", { name: "Refresh messages" }).click();
      await mayaPage.keyboard.press("Escape");
      await expect(
        selectedMessage.getByRole("button", { name: "Clarify with Emorapy" }),
      ).toHaveCount(1);
      await expect(
        mayaPage.getByRole("button", { name: "Resume AI response" }),
      ).toHaveCount(1);
      if (state === "target_missing") {
        await expect(
          mayaPage.getByText(
            "The selected message is not in this view. Check the conversation history before resuming.",
            { exact: true },
          ),
        ).toHaveCount(0);
      }
    }

    await mayaPage.getByRole("button", { name: "Resume AI response" }).click();
    await expect.poll(() => guidePosts).toBe(1);
    expect(directPosts).toBe(0);
    expect(guideRequest).toMatchObject({
      directMentionMessageId: mentionId,
      selectedMessageId: selectedId,
    });
  } finally {
    await Promise.all([maya.close(), daniel.close()]);
  }
});

test("[EMO-ACTIVE-067] stale older Room page cannot restore Guide capability after a current charter change", async ({
  baseURL,
  browser,
}) => {
  test.setTimeout(120_000);
  if (!baseURL) throw new Error("Playwright base URL is required.");
  const identity = `guide_older_${Date.now()}`;
  const maya = await browser.newContext({
    baseURL,
    viewport: { width: 390, height: 844 },
  });
  const daniel = await browser.newContext({ baseURL });
  const page = await maya.newPage();
  const other = await daniel.newPage();
  let releaseOlder = () => {};
  try {
    await Promise.all([
      startSession(page, "Maya"),
      startSession(other, "Daniel"),
    ]);
    const { roomId, approved } = await createGuideRoom(maya, daniel, identity);
    const meResponse = await maya.request.get("/api/me");
    expect(meResponse.status()).toBe(200);
    const principalId = (await meResponse.json()).data.id as string;
    let roomVersion = approved.roomVersion;
    let olderId = "";
    const olderText = "Fictional older selected source for the Guide boundary.";
    for (let index = 0; index < 52; index += 1) {
      const messageId = crypto.randomUUID();
      if (index === 0) olderId = messageId;
      const response = await maya.request.post(
        `/api/rooms/${roomId}/messages`,
        {
          headers: {
            "Idempotency-Key": `${identity}_message_${index}`,
            "X-Emorapy-Expected-Principal": principalId,
          },
          data: {
            text: index === 0 ? olderText : `Fictional later message ${index}.`,
            clientMessageId: messageId,
            expectedRoomVersion: roomVersion,
            facilitatorRequested: false,
          },
        },
      );
      expect(response.status()).toBe(200);
      roomVersion = ((await response.json()).data as RoomReadModel).roomVersion;
    }
    await page.addInitScript(() => {
      class HeldEventSource extends EventTarget {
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
      Object.defineProperty(window, "EventSource", { value: HeldEventSource });
    });
    await page.goto(`/rooms/${roomId}`);
    await expect(page.getByText(olderText, { exact: true })).toHaveCount(0);
    const draft = page.getByLabel("Message the room");
    const draftText =
      "@Emorapy, fictional unsent draft through the stale page.";
    await draft.fill(draftText);
    await expect(
      page.getByText("To ask Emorapy, choose @ Emorapy.", { exact: false }),
    ).toBeVisible();
    const olderButton = page.getByRole("button", {
      name: "Load older messages",
    });
    await expect(olderButton).toBeVisible();

    let olderFetched = false;
    let holdOlder = true;
    const olderGate = new Promise<void>((resolve) => {
      releaseOlder = resolve;
    });
    await page.route(
      (url) =>
        url.pathname === `/api/rooms/${roomId}` &&
        url.searchParams.has("cursor"),
      async (route) => {
        if (!holdOlder) return route.continue();
        const response = await route.fetch();
        expect(response.status()).toBe(200);
        const payload = await response.json();
        const oldSource = payload.data.messages.find(
          (message: { id: string }) => message.id === olderId,
        );
        expect(oldSource).toMatchObject({
          selectedMessageClarification: { state: "available" },
        });
        olderFetched = true;
        await olderGate;
        await route.fulfill({ response, json: payload });
      },
    );
    await olderButton.click();
    await expect.poll(() => olderFetched).toBe(true);
    await expect(
      page.getByRole("button", { name: "Loading older messages..." }),
    ).toBeDisabled();

    const currentResponse = await maya.request.get(`/api/rooms/${roomId}`);
    expect(currentResponse.status()).toBe(200);
    const current = (await currentResponse.json()).data as RoomReadModel;
    expect(current.charter.mode).toBe("guide");
    const reducedResponse = await maya.request.post(
      `/api/rooms/${roomId}/charters`,
      {
        headers: { "Idempotency-Key": `${identity}_listen` },
        data: {
          mode: "listen",
          triggerIds: [],
          expectedRoomVersion: current.roomVersion,
          expectedEffectiveCharterVersion: current.charter.version,
          expectedPendingCharterVersion: null,
        },
      },
    );
    expect(reducedResponse.status()).toBe(200);
    const reduced = (await reducedResponse.json()).data as RoomReadModel;
    expect(reduced.charter.mode).toBe("listen");

    await openDetailsPath(page, "Room settings");
    const headResponse = page.waitForResponse((response) => {
      const url = new URL(response.url());
      return (
        response.request().method() === "GET" &&
        url.pathname === `/api/rooms/${roomId}` &&
        !url.searchParams.has("cursor")
      );
    });
    await page.getByRole("button", { name: "Refresh messages" }).click();
    const head = await headResponse;
    expect(head.status()).toBe(200);
    expect((await head.json()).data.charter.mode).toBe("listen");
    await page.keyboard.press("Escape");
    await expect(page.getByText("Just the two of you").first()).toBeVisible();
    await expect(
      page.getByText("Emorapy can't be asked in this Room right now.", {
        exact: false,
      }),
    ).toBeVisible();
    const staleResponse = page.waitForResponse((response) => {
      const url = new URL(response.url());
      return (
        response.request().method() === "GET" &&
        url.pathname === `/api/rooms/${roomId}` &&
        url.searchParams.has("cursor")
      );
    });
    holdOlder = false;
    releaseOlder();
    expect((await staleResponse).status()).toBe(200);
    await expect(olderButton).toBeEnabled();
    // loadRoomPage rejects a changed source/connection generation before the
    // pagination merge guard can reject a replaced Room snapshot. Both native
    // paths discard this held response and require a fresh older-page read.
    const stalePageNotice = page.getByText(
      /^(?:Room changed\. Load older messages again\.|The room changed while loading\. Try again\.)$/,
    );
    await expect(stalePageNotice).toBeVisible();
    await expect(stalePageNotice).toBeInViewport({ ratio: 1 });
    await expect(
      page.getByText("Emorapy can't be asked in this Room right now.", {
        exact: false,
      }),
    ).toBeVisible();
    await expect(page.getByText(olderText, { exact: true })).toHaveCount(0);
    await expect(draft).toHaveValue(draftText);

    const retryResponse = page.waitForResponse((response) => {
      const url = new URL(response.url());
      return (
        response.request().method() === "GET" &&
        url.pathname === `/api/rooms/${roomId}` &&
        url.searchParams.has("cursor")
      );
    });
    await olderButton.click();
    const retry = await retryResponse;
    expect(retry.status()).toBe(200);
    const retriedRoom = (await retry.json()).data as RoomReadModel;
    expect(retriedRoom.charter.mode).toBe("listen");
    const retriedSource = retriedRoom.messages.find(
      (message) => message.id === olderId,
    );
    expect(retriedSource).toMatchObject({
      selectedMessageClarification: { state: "not_authorized" },
    });
    const article = page.locator("article").filter({ hasText: olderText });
    await expect(article).toBeVisible();
    await expect(
      article.getByRole("button", { name: "Clarify with Emorapy" }),
    ).toHaveCount(0);
    await expect(
      page.getByText("The beginning of this Room is now visible."),
    ).toBeVisible();
    await expect(stalePageNotice).toHaveCount(0);
    await expect(draft).toHaveValue(draftText);
  } finally {
    releaseOlder();
    await Promise.all([maya.close(), daniel.close()]);
  }
});

test("[EMO-ACTIVE-067] read-only Room older-page failure and completion remain visible", async ({
  baseURL,
  browser,
}) => {
  test.setTimeout(120_000);
  if (!baseURL) throw new Error("Playwright base URL is required.");
  const identity = `readonly_older_${Date.now()}`;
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
    const meResponse = await maya.request.get("/api/me");
    expect(meResponse.status()).toBe(200);
    const principalId = (await meResponse.json()).data.id as string;
    let roomVersion = room.roomVersion;
    const olderText = "Fictional earliest message in a closed Room.";
    for (let index = 0; index < 51; index += 1) {
      const response = await maya.request.post(
        `/api/rooms/${room.roomId}/messages`,
        {
          headers: {
            "Idempotency-Key": `${identity}_message_${index}`,
            "X-Emorapy-Expected-Principal": principalId,
          },
          data: {
            text:
              index === 0 ? olderText : `Fictional closed history ${index}.`,
            clientMessageId: crypto.randomUUID(),
            expectedRoomVersion: roomVersion,
            facilitatorRequested: false,
          },
        },
      );
      expect(response.status()).toBe(200);
      roomVersion = ((await response.json()).data as RoomReadModel).roomVersion;
    }
    await page.goto(`/rooms/${room.roomId}`);
    await openDetailsPath(
      page,
      "Room settings",
      "Pause, close, or unlink",
      "Close this shared case",
    );
    await page.getByRole("button", { name: "Close shared case" }).click();
    await page.getByRole("button", { name: "Close for both of us" }).click();
    const reloadClosed = page.getByRole("link", { name: /^Reload room$/i });
    await expect(
      page.getByText("Read-only history").or(reloadClosed).first(),
    ).toBeVisible();
    // A stream update can show read-only history before its old connection
    // hold clears. Start pagination from a freshly authenticated closed mount.
    await page.reload();
    await expect(page.getByText("Read-only history")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog", { name: "Room tools" })).toHaveCount(
      0,
    );
    const older = page.getByRole("button", { name: "Load older messages" });
    await expect(older).toBeVisible();
    await expect(page.getByText(olderText, { exact: true })).toHaveCount(0);

    let olderReads = 0;
    await page.route(
      (url) =>
        url.pathname === `/api/rooms/${room.roomId}` &&
        url.searchParams.has("cursor"),
      async (route) => {
        olderReads += 1;
        if (olderReads === 1) {
          return route.fulfill({
            status: 500,
            json: { error: { code: "internal_failure" } },
          });
        }
        return route.continue();
      },
    );
    await older.click();
    await expect(page.getByText("The room could not refresh.")).toBeVisible();
    await expect(page.getByText("The room could not refresh.")).toBeInViewport({
      ratio: 1,
    });
    await expect(older).toBeEnabled();
    await expect(older).toBeInViewport({ ratio: 1 });
    expect(olderReads).toBe(1);
    await page.setViewportSize({ width: 320, height: 640 });
    await expect(page.getByText("The room could not refresh.")).toBeInViewport({
      ratio: 1,
    });
    await expect(older).toBeInViewport({ ratio: 1 });

    await openDetailsPath(page, "Room settings");
    const refresh = page.getByRole("button", { name: "Refresh messages" });
    const refreshedHead = page.waitForResponse((response) => {
      const url = new URL(response.url());
      return (
        response.request().method() === "GET" &&
        url.pathname === `/api/rooms/${room.roomId}` &&
        !url.searchParams.has("cursor")
      );
    });
    await refresh.click();
    expect((await refreshedHead).status()).toBe(200);
    await expect(refresh).toBeEnabled();
    await page.keyboard.press("Escape");
    await expect(
      page.getByText("Current saved messages loaded."),
    ).toBeVisible();
    await expect(page.getByText("The room could not refresh.")).toBeVisible();

    const timeline = page.getByLabel("Room messages", { exact: true });
    const anchor = await timeline.evaluate((element) => {
      const bounds = element.getBoundingClientRect();
      const message = [
        ...element.querySelectorAll<HTMLElement>("[data-message-id]"),
      ].find((item) => {
        const rect = item.getBoundingClientRect();
        return rect.bottom > bounds.top && rect.top < bounds.bottom;
      });
      return message
        ? {
            id: message.dataset.messageId,
            offset: message.getBoundingClientRect().top - bounds.top,
          }
        : null;
    });
    expect(anchor?.id).toBeTruthy();
    await older.click();
    await expect(page.getByText(olderText, { exact: true })).toBeVisible();
    await expect(older).toHaveCount(0);
    const completion = page.getByText(
      "The beginning of this Room is now visible.",
      { exact: true },
    );
    await expect(completion).toBeVisible();
    await expect(completion).toBeInViewport({ ratio: 1 });
    const restoredOffset = await timeline.evaluate((element, messageId) => {
      const message = element.querySelector<HTMLElement>(
        `[data-message-id="${messageId}"]`,
      );
      if (!message) throw new Error("Expected the existing message anchor.");
      return (
        message.getBoundingClientRect().top -
        element.getBoundingClientRect().top
      );
    }, anchor!.id);
    expect(Math.abs(restoredOffset - anchor!.offset)).toBeLessThanOrEqual(40);
    expect(olderReads).toBe(2);
    await openDetailsPath(page, "Room settings");
    await page.getByRole("button", { name: "Refresh messages" }).click();
    await page.keyboard.press("Escape");
    await expect(older).toBeVisible();
    await expect(completion).toHaveCount(0);
  } finally {
    await Promise.all([maya.close(), daniel.close()]);
  }
});

for (const speaker of ["Maya", "Daniel"] as const) {
  test(`[CTX-004A] retains a neutral AI failure beside the saved Mention after reload and relogin (${speaker})`, async ({
    baseURL,
    browser,
  }) => {
    test.setTimeout(90_000);
    if (!baseURL) throw new Error("Playwright base URL is required.");
    const identity = `mention_status_${speaker}_${Date.now()}`;
    const maya = await browser.newContext({
      baseURL,
      viewport: { width: 390, height: 844 },
    });
    const daniel = await browser.newContext({ baseURL });
    const mayaPage = await maya.newPage();
    const danielPage = await daniel.newPage();
    let requests = 0;
    let failResponse = true;
    try {
      await Promise.all([
        startSession(mayaPage, "Maya"),
        startSession(danielPage, "Daniel"),
      ]);
      const { caseId } = await createActiveRoom(maya, daniel, identity);
      const roomId = await enableMention(maya, daniel, caseId, identity);
      const path = `/rooms/${roomId}`;
      await Promise.all([mayaPage.goto(path), danielPage.goto(path)]);
      const actorPage = speaker === "Maya" ? mayaPage : danielPage;
      await actorPage.route(
        `**/api/cases/${caseId}/interventions`,
        async (route) => {
          requests += 1;
          await route.continue({
            headers: {
              ...route.request().headers(),
              ...(failResponse
                ? { "X-Emorapy-Fake-Outcome": "invalid_schema" }
                : {}),
            },
          });
        },
      );
      const mention =
        "@Emorapy, help us compare the options without assuming intent.";
      await actorPage.getByLabel("Message the room").fill(mention);
      await actorPage.getByRole("button", { name: "@ Emorapy" }).click();
      await actorPage.getByRole("button", { name: "Send message" }).click();
      const status = actorPage.getByLabel("AI response status");
      await expect(status).toHaveAttribute(
        "data-ai-request-status",
        "withheld",
      );
      await expect(status).toContainText(
        "The AI reply was not added. This message remains saved.",
      );

      await Promise.all([mayaPage.reload(), danielPage.reload()]);
      for (const page of [mayaPage, danielPage]) {
        const timeline = page.getByLabel("Room messages");
        await expect(timeline.getByText(mention, { exact: true })).toHaveCount(
          1,
        );
        await expect(timeline.getByLabel("AI response status")).toHaveAttribute(
          "data-ai-request-status",
          "withheld",
        );
        await expect(
          timeline.locator('[data-author-type="shared-facilitator"]'),
        ).toHaveCount(0);
        await expect(timeline).not.toContainText("invalid_output_schema");
        await expect(timeline).not.toContainText("PRIVATE_V5A_SETUP_CANARY");
      }
      expect(requests).toBe(1);
      const partnerPage = speaker === "Maya" ? danielPage : mayaPage;
      await expect(
        partnerPage.getByRole("button", { name: "Resume AI response" }),
      ).toHaveCount(0);

      // UX-009E and UX-010A: Sign out is in the Menu at phone width and in the
      // account menu on desktop.
      await signOut(actorPage);
      await expect(actorPage).toHaveURL(/\/$/);
      await startSession(actorPage, speaker);
      await actorPage.goto(path);
      await expect(actorPage.getByLabel("AI response status")).toHaveAttribute(
        "data-ai-request-status",
        "withheld",
      );
      await actorPage
        .getByLabel("Message the room")
        .fill("We can continue our conversation together.");
      await actorPage.getByRole("button", { name: "Send message" }).click();
      await expect(
        partnerPage
          .getByLabel("Room messages")
          .getByText("We can continue our conversation together.", {
            exact: true,
          }),
      ).toBeVisible();
      expect(requests).toBe(1);

      // A new explicit Mention is independent of the earlier saved failure.
      failResponse = false;
      const secondMention = "@Emorapy, reflect on our latest shared message.";
      if (speaker === "Daniel") {
        await actorPage.route(
          `**/api/rooms/${roomId}/messages`,
          async (route) => {
            if (route.request().method() !== "POST") return route.continue();
            const response = await route.fetch();
            expect(response.status()).toBe(200);
            // This selector excludes the optimistic copy shown before saving.
            await expect(
              actorPage
                .getByLabel("Room messages")
                .locator("[data-message-id]")
                .getByText(secondMention, { exact: true }),
            ).toBeVisible();
            await route.fulfill({ response });
          },
        );
      }
      await actorPage.getByLabel("Message the room").fill(secondMention);
      await actorPage.getByRole("button", { name: "@ Emorapy" }).click();
      await actorPage.getByRole("button", { name: "Send message" }).click();
      for (const page of [mayaPage, danielPage]) {
        const timeline = page.getByLabel("Room messages");
        await expect(
          timeline.locator('[data-author-type="shared-facilitator"]'),
        ).toHaveCount(1);
        await expect(
          timeline.locator(
            '[data-ai-request-status="not_started"], [data-ai-request-status="pending"]',
          ),
        ).toHaveCount(0);
        await expect(
          timeline.locator('[data-ai-request-status="withheld"]'),
        ).toHaveCount(1);
      }
      expect(requests).toBe(2);
    } finally {
      await Promise.all([maya.close(), daniel.close()]);
    }
  });
}
