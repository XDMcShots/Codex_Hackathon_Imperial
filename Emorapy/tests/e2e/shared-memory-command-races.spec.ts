import { expect, test, type Browser, type Page } from "@playwright/test";
import { Pool } from "pg";

import { parseTestDatabaseEnvironment } from "@/server/config/database-environment";
import type { SharedMemoryActorReadModel } from "@/shared/contracts/memory";
import type { RoomReadModel } from "@/shared/contracts/room";
import { attestTestDatabaseTarget } from "../../scripts/database/postgresql-major-attestation";
import { startSession } from "./support/active-room";
import { openDetailsPath } from "./support/details-card";
import {
  openNoPlanOutcome,
  submitEligibleOutcome,
} from "./support/outcome-path";

async function setup(
  browser: Browser,
  baseURL: string,
  label: string,
  malformed = false,
) {
  const maya = await browser.newContext({
    baseURL,
    viewport: { width: 390, height: 844 },
  });
  const daniel = await browser.newContext({ baseURL });
  const observer = await browser.newContext({ baseURL });
  const page = await maya.newPage();
  await Promise.all([
    startSession(page, "Maya"),
    startSession(await daniel.newPage(), "Daniel"),
    startSession(await observer.newPage(), "Maya"),
  ]);
  const caseId = await openNoPlanOutcome(
    maya,
    daniel,
    `memory_command_race_${label}_${Date.now()}`,
  );
  await page.goto(`/cases/${caseId}/outcome`);
  await submitEligibleOutcome(page, "FICTIONAL_MEMORY_COMMAND_PRIVATE_CANARY");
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
  const memoryResponse = await observer.request.get(
    `/api/cases/${caseId}/shared-memory`,
  );
  expect(memoryResponse.status()).toBe(200);
  const memory = (await memoryResponse.json())
    .data as SharedMemoryActorReadModel;
  const item = memory.shared.items.find(
    (entry) => entry.exactText === wording && entry.status === "active",
  );
  if (!item) throw new Error("Expected active fictional Memory item.");
  const roomResponse = await observer.request.get(`/api/cases/${caseId}/room`);
  expect(roomResponse.status()).toBe(200);
  const room = (await roomResponse.json()).data as RoomReadModel;
  await page.addInitScript(() => {
    class ControlledEventSource extends EventTarget {
      readyState = 0;
      onopen: ((event: Event) => void) | null = null;
      onerror: ((event: Event) => void) | null = null;
      constructor() {
        super();
        (
          window as unknown as { memoryTestStream: ControlledEventSource }
        ).memoryTestStream = this;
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
      value: ControlledEventSource,
    });
  });
  if (malformed) {
    await page.route(`**/api/cases/${caseId}/shared-memory`, async (route) => {
      if (route.request().method() !== "GET") return route.continue();
      const response = await route.fetch();
      expect(response.status()).toBe(200);
      const payload = await response.json();
      delete payload.data.shared.items;
      delete payload.data.shared.proposals;
      await route.fulfill({ response, json: payload });
    });
  }
  await page.goto(`/rooms/${room.roomId}`);
  const panel = page.getByTestId("shared-memory-panel");
  const active = panel
    .locator('article[data-status="active"]')
    .filter({ hasText: wording });
  const editor = page.getByLabel("Corrected exact wording");
  if (!malformed) {
    await openDetailsPath(page, "Context & AI settings");
    const outer = panel.locator("xpath=..");
    if ((await outer.getAttribute("open")) === null)
      await outer.locator(":scope > summary").click();
    if ((await panel.getAttribute("open")) === null)
      await panel.locator(":scope > summary").click();
    await expect(active).toBeVisible();
    await active.getByRole("button", { name: "Propose correction" }).click();
    await expect(editor).toBeVisible();
  }
  return {
    maya,
    daniel,
    observer,
    page,
    caseId,
    roomId: room.roomId,
    item,
    active,
    editor,
  };
}

test("[ACTIVE-071] malformed Memory read is held without interrupting human chat", async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(120_000);
  if (!baseURL) throw new Error("An isolated local base URL is required.");
  const state = await setup(browser, baseURL, "malformed", true);
  try {
    await expect(
      state.page
        .getByText(/shared memory.*unavailable|shared memory.*reload/i)
        .first(),
    ).toBeVisible();
    const draft = "FICTIONAL_HUMAN_MESSAGE_AFTER_MALFORMED_MEMORY";
    await state.page.getByLabel("Message the room").fill(draft);
    await state.page.getByRole("button", { name: "Send message" }).click();
    await expect(
      state.page.getByLabel("Room messages").getByText(draft, { exact: true }),
    ).toBeVisible();
  } finally {
    await Promise.all([
      state.maya.close(),
      state.daniel.close(),
      state.observer.close(),
    ]);
  }
});

async function expectMemoryHold(page: Page, wording: string) {
  await expect(
    page.getByText(/shared memory.*unavailable|shared memory.*reload/i).first(),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Start correction" }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Withdraw future use" }),
  ).toHaveCount(0);
  await expect(
    page.locator('article[data-status="active"]').filter({ hasText: wording }),
  ).toHaveCount(0);
}

for (const transport of ["500", "abort"] as const) {
  test(`[ACTIVE-071] committed correction with ${transport} response is unconfirmed and held`, async ({
    browser,
    baseURL,
  }) => {
    test.setTimeout(120_000);
    if (!baseURL) throw new Error("An isolated local base URL is required.");
    const database = parseTestDatabaseEnvironment(process.env);
    await attestTestDatabaseTarget(database.DATABASE_URL);
    const pool = new Pool({ connectionString: database.DATABASE_URL });
    const state = await setup(browser, baseURL, `unknown_${transport}`);
    let posts = 0;
    let committed = false;
    try {
      const correction = "FICTIONAL_COMMITTED_UNKNOWN_CORRECTION";
      await state.editor.fill(correction);
      await state.page.route(
        `**/api/cases/${state.caseId}/shared-memory/items/${state.item.id}/corrections`,
        async (route) => {
          posts += 1;
          const response = await route.fetch();
          expect(response.status()).toBe(200);
          committed = true;
          if (transport === "abort") return route.abort("failed");
          return route.fulfill({
            status: 500,
            json: { error: { code: "internal_failure" } },
          });
        },
      );
      await state.page
        .getByRole("button", { name: "Start correction" })
        .click();
      await expect.poll(() => committed).toBe(true);
      expect(posts).toBe(1);
      const persisted = await pool.query<{
        current_status: string;
        current_version: number;
      }>(
        `select current_status, current_version::int from shared_memory_items where id = $1 and fixture_namespace = $2`,
        [state.item.id, process.env.DEMO_FIXTURE_NAMESPACE],
      );
      expect(persisted.rows).toEqual([
        {
          current_status: "correction_pending",
          current_version: state.item.version + 1,
        },
      ]);
      await expectMemoryHold(state.page, state.item.exactText);
      await expect(
        state.page.getByText(
          /may (?:already )?have been saved|may already be saved|might have been saved|could have been saved/i,
        ),
      ).toBeVisible();
      expect(posts).toBe(1);
    } finally {
      await Promise.all([
        state.maya.close(),
        state.daniel.close(),
        state.observer.close(),
        pool.end(),
      ]);
    }
  });
}

for (const holdMode of ["connection", "source"] as const) {
  test(`[ACTIVE-071] ${holdMode} hold fences a committed late Memory response and later draft`, async ({
    browser,
    baseURL,
  }) => {
    test.setTimeout(120_000);
    if (!baseURL) throw new Error("An isolated local base URL is required.");
    const state = await setup(browser, baseURL, `late_${holdMode}`);
    let releaseCommand = () => {};
    let releaseRoom = () => {};
    let posts = 0;
    let committed = false;
    let memoryReadsAfterHold = 0;
    let held = false;
    const commandGate = new Promise<void>((resolve) => {
      releaseCommand = resolve;
    });
    const roomGate = new Promise<void>((resolve) => {
      releaseRoom = resolve;
    });
    try {
      await state.editor.fill("FICTIONAL_FIRST_SUBMITTED_CORRECTION");
      await state.page.route(
        `**/api/cases/${state.caseId}/shared-memory/items/${state.item.id}/corrections`,
        async (route) => {
          posts += 1;
          const response = await route.fetch();
          expect(response.status()).toBe(200);
          committed = true;
          await commandGate;
          await route.fulfill({ response });
        },
      );
      state.page.on("request", (request) => {
        if (
          held &&
          request.method() === "GET" &&
          new URL(request.url()).pathname ===
            `/api/cases/${state.caseId}/shared-memory`
        )
          memoryReadsAfterHold += 1;
      });
      await state.page.route(`**/api/rooms/${state.roomId}`, async (route) => {
        if (route.request().method() !== "GET") return route.continue();
        await roomGate;
        await route.continue();
      });
      await state.page
        .getByRole("button", { name: "Start correction" })
        .click();
      await expect.poll(() => committed).toBe(true);
      await state.editor.fill("FICTIONAL_UNSENT_LATER_CORRECTION");
      await expect(state.editor).toHaveValue(
        "FICTIONAL_UNSENT_LATER_CORRECTION",
      );
      const current = await state.observer.request.get(
        `/api/rooms/${state.roomId}`,
      );
      expect(current.status()).toBe(200);
      const currentRoom = (await current.json()).data as RoomReadModel;
      held = true;
      await state.page.evaluate(
        ({ holdMode, caseId, roomVersion }) => {
          const stream = (
            window as unknown as {
              memoryTestStream: EventTarget & {
                onerror: ((event: Event) => void) | null;
              };
            }
          ).memoryTestStream;
          if (holdMode === "connection") {
            if (!stream.onerror)
              throw new Error("Expected stream error handler.");
            stream.onerror(new Event("error"));
          } else {
            stream.dispatchEvent(
              new MessageEvent("room.snapshot_changed", {
                data: JSON.stringify({
                  eventType: "room.snapshot_changed",
                  caseId,
                  caseVersion: roomVersion,
                  payload: { reason: "shared_source_invalidated" },
                }),
              }),
            );
          }
        },
        {
          holdMode,
          caseId: state.caseId,
          roomVersion: currentRoom.roomVersion,
        },
      );
      await expect(
        state.page.getByText("Checking shared authority"),
      ).toBeVisible();
      const response = state.page.waitForResponse(
        (value) =>
          value.request().method() === "POST" &&
          new URL(value.url()).pathname.endsWith(
            `/items/${state.item.id}/corrections`,
          ),
      );
      releaseCommand();
      expect((await response).status()).toBe(200);
      if (holdMode === "connection")
        await expect(
          state.page.getByRole("link", { name: "Reload Room tools" }),
        ).toBeVisible();
      await expect(
        state.page.getByLabel("Corrected exact wording"),
      ).toHaveCount(0);
      await expect(
        state.page.getByRole("button", { name: "Withdraw future use" }),
      ).toHaveCount(0);
      await state.page.waitForTimeout(300);
      expect(posts).toBe(1);
      expect(memoryReadsAfterHold).toBe(0);
    } finally {
      releaseCommand();
      releaseRoom();
      await Promise.all([
        state.maya.close(),
        state.daniel.close(),
        state.observer.close(),
      ]);
    }
  });
}

test("[ACTIVE-071] an observed 401 fences a committed late Memory response", async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(120_000);
  if (!baseURL) throw new Error("An isolated local base URL is required.");
  const state = await setup(browser, baseURL, "late_401");
  let releaseCommand = () => {};
  let committed = false;
  let posts = 0;
  let neutralized = false;
  let memoryReadsAfterDenial = 0;
  const commandGate = new Promise<void>((resolve) => {
    releaseCommand = resolve;
  });
  try {
    await state.editor.fill("FICTIONAL_COMMITTED_BEFORE_DENIAL");
    await state.page.route(
      `**/api/cases/${state.caseId}/shared-memory/items/${state.item.id}/corrections`,
      async (route) => {
        posts += 1;
        const response = await route.fetch();
        expect(response.status()).toBe(200);
        committed = true;
        await commandGate;
        await route.fulfill({ response });
      },
    );
    state.page.on("request", (request) => {
      if (
        neutralized &&
        request.method() === "GET" &&
        new URL(request.url()).pathname ===
          `/api/cases/${state.caseId}/shared-memory`
      )
        memoryReadsAfterDenial += 1;
    });
    await state.page.getByRole("button", { name: "Start correction" }).click();
    await expect.poll(() => committed).toBe(true);
    await state.page.route(`**/api/rooms/${state.roomId}`, async (route) => {
      if (route.request().method() !== "GET") return route.continue();
      await route.fulfill({
        status: 401,
        json: { error: { code: "unauthenticated" } },
      });
    });
    await state.page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await expect(
      state.page.getByRole("heading", {
        name: "Reload this room to continue.",
      }),
    ).toBeVisible();
    neutralized = true;
    const response = state.page.waitForResponse(
      (value) =>
        value.request().method() === "POST" &&
        new URL(value.url()).pathname.endsWith(
          `/items/${state.item.id}/corrections`,
        ),
    );
    releaseCommand();
    expect((await response).status()).toBe(200);
    await expect(
      state.page.getByLabel("Room messages", { exact: true }),
    ).toHaveCount(0);
    await expect(state.page.getByLabel("Corrected exact wording")).toHaveCount(
      0,
    );
    expect(posts).toBe(1);
    expect(memoryReadsAfterDenial).toBe(0);
  } finally {
    releaseCommand();
    await Promise.all([
      state.maya.close(),
      state.daniel.close(),
      state.observer.close(),
    ]);
  }
});
