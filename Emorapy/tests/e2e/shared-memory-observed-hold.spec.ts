import { expect, type Browser, type Page } from "@playwright/test";
import { test } from "./support/isolated-fictional-app";

import type { SharedMemoryActorReadModel } from "@/shared/contracts/memory";
import type { RoomReadModel } from "@/shared/contracts/room";

import { startSession } from "./support/active-room";
import { openDetailsPath } from "./support/details-card";
import {
  openNoPlanOutcome,
  submitEligibleOutcome,
} from "./support/outcome-path";

async function openMemory(page: Page) {
  await openDetailsPath(page, "Context & AI settings");
  const panel = page.getByTestId("shared-memory-panel");
  const outer = panel.locator("xpath=..");
  if ((await outer.getAttribute("open")) === null)
    await outer.locator(":scope > summary").click();
  if ((await panel.getAttribute("open")) === null)
    await panel.locator(":scope > summary").click();
  return panel;
}

async function setup(
  browser: Browser,
  baseURL: string,
  label: string,
  live: boolean,
  initialMode: "normal" | "held" | "failure",
) {
  const maya = await browser.newContext({
    baseURL,
    viewport: { width: 390, height: 844 },
  });
  const daniel = await browser.newContext({ baseURL });
  const page = await maya.newPage();
  const other = await daniel.newPage();
  await Promise.all([
    startSession(page, "Maya"),
    startSession(other, "Daniel"),
  ]);
  const identity = `memory_hold_${label}_${Date.now()}`;
  const caseId = await openNoPlanOutcome(maya, daniel, identity);
  await page.goto(`/cases/${caseId}/outcome`);
  await submitEligibleOutcome(page, "FICTIONAL_HOLD_OUTCOME");
  await page
    .getByRole("button", { name: "Draft a private memory note" })
    .click();
  await page
    .getByRole("button", { name: "Review exact shared effect" })
    .click();
  const wording = "I need a clear update when a shared plan changes.";
  await page.getByLabel("Exact wording under private review").fill(wording);
  await page.getByRole("button", { name: "Save shared wording" }).click();
  await page
    .getByRole("button", { name: "Approve exact shared effect" })
    .click();
  await expect(
    page.getByText("Current proposal status: active.", { exact: false }),
  ).toBeVisible();
  const memoryResponse = await maya.request.get(
    `/api/cases/${caseId}/shared-memory`,
  );
  expect(memoryResponse.status()).toBe(200);
  const memory = (await memoryResponse.json())
    .data as SharedMemoryActorReadModel;
  const item = memory.shared.items.find(
    (entry) => entry.exactText === wording && entry.status === "active",
  );
  if (!item) throw new Error("Expected fictional active Shared Memory.");
  const roomResponse = await maya.request.get(`/api/cases/${caseId}/room`);
  expect(roomResponse.status()).toBe(200);
  const room = (await roomResponse.json()).data as RoomReadModel;
  await page.addInitScript((useLive) => {
    const state = window as unknown as { memoryTestEvents: string[] };
    state.memoryTestEvents = [];
    if (useLive) {
      const NativeEventSource = window.EventSource;
      class TrackedEventSource extends NativeEventSource {
        constructor(url: string | URL, options?: EventSourceInit) {
          super(url, options);
          this.addEventListener("room.snapshot_changed", (event) => {
            state.memoryTestEvents.push((event as MessageEvent<string>).data);
          });
        }
      }
      Object.defineProperty(window, "EventSource", {
        value: TrackedEventSource,
      });
    } else {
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
    }
  }, live);
  let releaseInitial = () => {};
  let finishInitial = () => {};
  let initialSnapshot: SharedMemoryActorReadModel | null = null;
  let initialReads = 0;
  const initialGate = new Promise<void>((resolve) => {
    releaseInitial = resolve;
  });
  const initialFinished = new Promise<void>((resolve) => {
    finishInitial = resolve;
  });
  const memoryRoute = (url: URL) =>
    url.pathname === `/api/cases/${caseId}/shared-memory`;
  await page.route(memoryRoute, async (route) => {
    if (route.request().method() !== "GET") return route.continue();
    initialReads++;
    if (initialReads !== 1 || initialMode === "normal") return route.continue();
    const response = await route.fetch();
    expect(response.status()).toBe(200);
    initialSnapshot = (await response.json())
      .data as SharedMemoryActorReadModel;
    await initialGate;
    if (initialMode === "failure") {
      await route
        .fulfill({ status: 503, json: { error: { code: "internal_failure" } } })
        .catch(() => undefined);
    } else {
      await route.fulfill({ response }).catch(() => undefined);
    }
    finishInitial();
  });
  const loaded =
    initialMode === "normal"
      ? page.waitForResponse(
          (response) =>
            response.request().method() === "GET" &&
            new URL(response.url()).pathname ===
              `/api/cases/${caseId}/shared-memory`,
        )
      : null;
  await page.goto(`/rooms/${room.roomId}`);
  if (loaded) expect((await loaded).status()).toBe(200);
  else await expect.poll(() => initialSnapshot).not.toBeNull();
  await expect(page.locator('[role="status"][data-state="live"]')).toHaveCount(
    1,
  );
  const panel = page.getByTestId("shared-memory-panel");
  const active = panel
    .locator('article[data-status="active"]')
    .filter({ hasText: wording });
  if (initialMode === "normal") {
    await openMemory(page);
    await expect(active).toBeVisible();
  }
  const writes = { memory: 0, ai: 0 };
  page.on("request", (request) => {
    if (request.method() !== "POST") return;
    const path = new URL(request.url()).pathname;
    if (path.startsWith(`/api/cases/${caseId}/shared-memory`)) writes.memory++;
    if (
      path.startsWith(`/api/cases/${caseId}/interventions`) ||
      path === `/api/cases/${caseId}/frames/runs`
    )
      writes.ai++;
  });
  return {
    maya,
    daniel,
    page,
    caseId,
    room,
    item,
    wording,
    active,
    panel,
    writes,
    identity,
    releaseInitial,
    initialFinished,
    readInitialSnapshot: () => initialSnapshot,
    memoryRoute,
    getInitialReads: () => initialReads,
  };
}

for (const scenario of [
  "failed-read",
  "held-event",
  "editor-event",
  "manual-head",
  "human-control",
] as const) {
  test(`[EMO-ACTIVE-071] observed Memory hold: ${scenario}`, async ({
    browser,
    baseURL,
  }) => {
    test.setTimeout(120_000);
    if (!baseURL) throw new Error("An isolated loopback test URL is required.");
    const context = await setup(
      browser,
      baseURL,
      scenario,
      scenario === "held-event" ||
        scenario === "editor-event" ||
        scenario === "human-control",
      scenario === "held-event"
        ? "held"
        : scenario === "failed-read"
          ? "failure"
          : "normal",
    );
    const { maya, daniel, page, caseId, room, item, active, writes, identity } =
      context;
    try {
      const initialSnapshot = context.readInitialSnapshot();
      if (scenario === "held-event" || scenario === "failed-read") {
        expect(
          initialSnapshot?.shared.items.find((entry) => entry.id === item.id),
        ).toMatchObject({ status: "active", version: item.version });
      }

      const humanDraft = "Fictional human draft survives the memory hold.";
      const correctionDraft = "Fictional unsent correction for review.";
      if (scenario === "editor-event" || scenario === "manual-head") {
        await active
          .getByRole("button", { name: "Propose correction" })
          .click();
        await page.getByLabel("Corrected exact wording").fill(correctionDraft);
        await page.getByRole("button", { name: "Close Room tools" }).click();
        await page.getByLabel("Message the room").fill(humanDraft);
        await openMemory(page);
        await expect(active).toBeVisible();
      } else {
        if (scenario === "human-control") {
          await page.getByRole("button", { name: "Close Room tools" }).click();
        }
        await page.getByLabel("Message the room").fill(humanDraft);
      }

      async function sendHuman(text: string) {
        const principalResponse = await daniel.request.get("/api/me");
        expect(principalResponse.status()).toBe(200);
        const principalId = (await principalResponse.json()).data.id as string;
        const before = await daniel.request.get(`/api/rooms/${room.roomId}`);
        expect(before.status()).toBe(200);
        const current = (await before.json()).data as RoomReadModel;
        const sent = await daniel.request.post(
          `/api/rooms/${room.roomId}/messages`,
          {
            headers: {
              "Idempotency-Key": `${identity}_human`,
              "X-Emorapy-Expected-Principal": principalId,
            },
            data: {
              text,
              clientMessageId: crypto.randomUUID(),
              expectedRoomVersion: current.roomVersion,
              facilitatorRequested: false,
              replyTo: null,
            },
          },
        );
        expect(sent.status()).toBe(200);
        await expect(page.getByText(text)).toBeVisible();
      }

      if (scenario === "human-control") {
        const beforeReads = context.getInitialReads();
        await sendHuman("A fictional ordinary human message.");
        await openMemory(page);
        await expect(active).toBeVisible();
        await expect(
          active.getByRole("button", { name: "Withdraw future use" }),
        ).toBeEnabled();
        await expect(
          page.getByText(/unsaved.*(?:reload|lost)|(?:reload|lost).*unsaved/i),
        ).toHaveCount(0);
        expect(context.getInitialReads()).toBe(beforeReads);
        expect(writes).toEqual({ memory: 0, ai: 0 });
        return;
      }

      const beforeReads = context.getInitialReads();
      if (scenario === "failed-read") {
        context.releaseInitial();
        await context.initialFinished;
      } else {
        const withdrawal = await daniel.request.post(
          `/api/cases/${caseId}/shared-memory/items/${item.id}/withdraw`,
          {
            headers: { "Idempotency-Key": `${identity}_withdraw` },
            data: { expectedItemVersion: item.version },
          },
        );
        expect(withdrawal.status()).toBe(200);
        const readback = await maya.request.get(
          `/api/cases/${caseId}/shared-memory`,
        );
        expect(readback.status()).toBe(200);
        expect(
          (
            (await readback.json()).data as SharedMemoryActorReadModel
          ).shared.items.find((entry) => entry.id === item.id),
        ).toMatchObject({ status: "withdrawn", version: item.version + 1 });
        const newHead = await maya.request.get(`/api/rooms/${room.roomId}`);
        expect(newHead.status()).toBe(200);
        expect(
          ((await newHead.json()).data as RoomReadModel).roomVersion,
        ).toBeGreaterThan(room.roomVersion);

        if (scenario === "manual-head") {
          await openDetailsPath(page, "Room settings");
          const head = page.waitForResponse(
            (response) =>
              response.request().method() === "GET" &&
              new URL(response.url()).pathname ===
                `/api/rooms/${room.roomId}` &&
              !new URL(response.url()).searchParams.has("cursor"),
          );
          await page.getByRole("button", { name: "Refresh messages" }).click();
          expect((await head).status()).toBe(200);
        } else {
          await expect
            .poll(() =>
              page.evaluate(() =>
                (
                  window as unknown as { memoryTestEvents: string[] }
                ).memoryTestEvents.some((raw) => {
                  try {
                    return (
                      JSON.parse(raw).payload?.reason ===
                      "shared_memory_changed"
                    );
                  } catch {
                    return false;
                  }
                }),
              ),
            )
            .toBe(true);
        }
      }

      const warning = page.getByRole("status").filter({
        hasText: /Shared memory is unavailable.*unsaved/i,
      });
      await expect.soft(warning).toBeVisible();
      if (
        (scenario === "held-event" || scenario === "failed-read") &&
        !(await warning.isVisible())
      ) {
        await openMemory(page);
      }
      await expect.soft(active).not.toBeVisible();
      if (scenario === "editor-event" || scenario === "manual-head") {
        const correction = page.getByLabel("Corrected exact wording");
        if (await correction.count()) {
          await expect.soft(correction).not.toBeVisible();
          await expect(correction).toHaveValue(correctionDraft);
        }
      }
      if (scenario === "held-event") {
        context.releaseInitial();
        await context.initialFinished;
        await expect.soft(warning).toBeVisible();
        await expect.soft(active).not.toBeVisible();
      }
      // One current, read-only verifier may refresh publication authority.
      // It must not restore command UI or issue any Memory/AI POST.
      await expect.poll(context.getInitialReads).toBe(beforeReads + 1);
      const closeTools = page.getByRole("button", { name: "Close Room tools" });
      if (await closeTools.isVisible()) await closeTools.click();
      await expect(page.getByLabel("Message the room")).toHaveValue(humanDraft);
      await expect(
        page.getByRole("button", { name: "Safety & leave" }),
      ).toBeVisible();
      expect(writes).toEqual({ memory: 0, ai: 0 });

      if (await warning.isVisible()) {
        await page.unroute(context.memoryRoute);
        const load = page.waitForEvent("load");
        await page.getByRole("link", { name: "Reload Room tools" }).click();
        await load;
        const refreshed = await openMemory(page);
        const expectedStatus =
          scenario === "failed-read" ? "active" : "withdrawn";
        await expect(
          refreshed
            .locator(`article[data-status="${expectedStatus}"]`)
            .filter({ hasText: context.wording }),
        ).toBeVisible();
        if (expectedStatus === "withdrawn") {
          await expect(
            refreshed
              .locator('article[data-status="active"]')
              .filter({ hasText: context.wording }),
          ).toHaveCount(0);
        }
        expect(writes).toEqual({ memory: 0, ai: 0 });
      }
    } finally {
      context.releaseInitial();
      await Promise.all([maya.close(), daniel.close()]);
    }
  });
}
