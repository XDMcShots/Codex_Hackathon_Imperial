import {
  expect,
  test,
  type Browser,
  type BrowserContext,
  type Page,
} from "@playwright/test";
import type { SharedMemoryActorReadModel } from "@/shared/contracts/memory";
import type { RoomReadModel } from "@/shared/contracts/room";

import { startSession } from "./support/active-room";
import { openDetailsPath } from "./support/details-card";
import {
  openNoPlanOutcome,
  submitEligibleOutcome,
} from "./support/outcome-path";

async function showMemory(page: Page) {
  await openDetailsPath(page, "Context & AI settings");
  const panel = page.getByTestId("shared-memory-panel");
  const outer = panel.locator("xpath=..");
  if ((await outer.getAttribute("open")) === null)
    await outer.locator(":scope > summary").click();
  if ((await panel.getAttribute("open")) === null)
    await panel.locator(":scope > summary").click();
  return panel;
}

async function setup(browser: Browser, baseURL: string, label: string) {
  const maya = await browser.newContext({
    baseURL,
    viewport: { width: 390, height: 844 },
  });
  const daniel = await browser.newContext({ baseURL });
  const observer = await browser.newContext({ baseURL });
  const page = await maya.newPage();
  const partner = await daniel.newPage();
  const observerPage = await observer.newPage();
  await Promise.all([
    startSession(page, "Maya"),
    startSession(partner, "Daniel"),
    startSession(observerPage, "Maya"),
  ]);
  const identity = `memory_actor_${label}_${Date.now()}`;
  const caseId = await openNoPlanOutcome(maya, daniel, identity);
  await page.goto(`/cases/${caseId}/outcome`);
  await submitEligibleOutcome(page, "FICTIONAL_MEMORY_PRINCIPAL_CANARY");
  await page
    .getByRole("button", { name: "Draft a private memory note" })
    .click();
  await page
    .getByRole("button", { name: "Review exact shared effect" })
    .click();
  const wording = "I need a clear update when a shared plan changes.";
  await page.getByLabel("Exact wording under private review").fill(wording);
  await page.getByRole("button", { name: "Save shared wording" }).click();
  await expect(
    page.getByText(
      "The exact wording was saved as a new private, unapproved version.",
      { exact: true },
    ),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Approve exact shared effect" })
    .click();
  await expect(
    page.getByText("Current proposal status: active.", { exact: false }),
  ).toBeVisible();
  const me = await maya.request.get("/api/me");
  const other = await daniel.request.get("/api/me");
  expect(me.status()).toBe(200);
  expect(other.status()).toBe(200);
  const mayaId = (await me.json()).data.id as string;
  const danielId = (await other.json()).data.id as string;
  const memory = await observer.request.get(
    `/api/cases/${caseId}/shared-memory`,
  );
  expect(memory.status()).toBe(200);
  const item = (
    (await memory.json()).data as SharedMemoryActorReadModel
  ).shared.items.find(
    (candidate) =>
      candidate.exactText === wording && candidate.status === "active",
  );
  if (!item)
    throw new Error("Expected the fictional active shared-memory item.");
  expect(item.availableActions).toContain("withdraw");
  const room = await observer.request.get(`/api/cases/${caseId}/room`);
  expect(room.status()).toBe(200);
  const roomId = ((await room.json()).data as RoomReadModel).roomId;
  await page.addInitScript(() => {
    class HeldEventSource extends EventTarget {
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
  expect(
    (
      await maya.request.post("/api/private/threads", {
        headers: { "Idempotency-Key": `${identity}_thread` },
      })
    ).status(),
  ).toBe(200);
  await page.goto(`/rooms/${roomId}`);
  const humanDraft = "Fictional unsent human draft for the actor-bound check.";
  await page.getByLabel("Message the room").fill(humanDraft);
  const storageKey = `emorapy:room-draft:v1:${mayaId}:${roomId}`;
  await expect
    .poll(() =>
      page.evaluate(
        (key) => JSON.parse(sessionStorage.getItem(key) ?? "null")?.text,
        storageKey,
      ),
    )
    .toBe(humanDraft);
  await page.getByRole("button", { name: "Show chats" }).click();
  const metadata = page
    .getByRole("navigation", { name: "Conversation history" })
    .locator("[data-thread-id]")
    .first();
  await expect(metadata).toBeVisible();
  await page.getByRole("button", { name: "Hide chats" }).click();
  const panel = await showMemory(page);
  const active = panel
    .locator('article[data-status="active"]')
    .filter({ hasText: wording });
  await expect(active).toBeVisible();
  const withdraw = active.getByRole("button", { name: "Withdraw future use" });
  await expect(withdraw).toBeEnabled();
  return {
    maya,
    daniel,
    observer,
    page,
    caseId,
    roomId,
    mayaId,
    danielId,
    item,
    withdraw,
    humanDraft,
    storageKey,
    metadata,
  };
}

async function readItem(
  observer: BrowserContext,
  caseId: string,
  itemId: string,
) {
  const response = await observer.request.get(
    `/api/cases/${caseId}/shared-memory`,
  );
  expect(response.status()).toBe(200);
  return (
    (await response.json()).data as SharedMemoryActorReadModel
  ).shared.items.find((item) => item.id === itemId);
}

for (const mode of ["session-401", "lifecycle-423"] as const) {
  test(`[ACTIVE-082] Shared Memory withdraw ${mode} sibling sidebar`, async ({
    browser,
    baseURL,
  }) => {
    test.setTimeout(120_000);
    if (
      !baseURL ||
      process.env.APP_ENV !== "test" ||
      process.env.MODEL_PROVIDER !== "fake"
    )
      throw new Error("isolated fake required");
    const state = await setup(browser, baseURL, mode);
    const {
      maya,
      daniel,
      observer,
      page,
      caseId,
      item,
      withdraw,
      roomId,
      humanDraft,
      storageKey,
      metadata,
    } = state;
    const storedDraft = () =>
      page.evaluate(
        (key) => JSON.parse(sessionStorage.getItem(key) ?? "null")?.text,
        storageKey,
      );
    try {
      if (mode === "session-401") await maya.clearCookies();
      else
        await page.route(
          `**/api/cases/${caseId}/shared-memory/items/${item.id}/withdraw`,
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
          new URL(r.url()).pathname ===
            `/api/cases/${caseId}/shared-memory/items/${item.id}/withdraw`,
      );
      await withdraw.click();
      const status = (await response).status();
      expect(status).toBe(mode === "session-401" ? 401 : 423);
      await expect(
        page.getByRole("heading", {
          name: /reload this room to continue|sign in to continue/i,
        }),
      ).toBeVisible();
      const after = await readItem(observer, caseId, item.id);
      expect(after).toMatchObject({ status: "active", version: item.version });
      await expect.poll(storedDraft).toBe(humanDraft);
      const showChats = page.getByRole("button", { name: "Show chats" });
      if (await showChats.count()) await showChats.click();
      const visible = await metadata.isVisible();
      console.log(
        JSON.stringify({
          mode,
          status,
          sidebarMetadataVisible: visible,
          humanDraftPreserved: (await storedDraft()) === humanDraft,
          itemStatus: after?.status,
          roomId,
        }),
      );
      if (mode === "session-401")
        await expect(metadata).toBeHidden({ timeout: 2000 });
      else {
        await expect(metadata).toBeVisible();
        await expect(
          page.getByRole("heading", { name: "Sign in to continue" }),
        ).toHaveCount(0);
      }
    } finally {
      await Promise.all([maya.close(), daniel.close(), observer.close()]);
    }
  });
}
