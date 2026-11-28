import {
  expect,
  test,
  type Browser,
  type BrowserContext,
  type Page,
} from "@playwright/test";
import { Pool } from "pg";

import { attestTestDatabaseTarget } from "../../scripts/database/postgresql-major-attestation";
import { parseTestDatabaseEnvironment } from "../../src/server/config/database-environment";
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
  await page.goto(`/rooms/${roomId}`);
  const humanDraft = "Fictional unsent human draft for the actor-bound check.";
  await page.getByLabel("Message the room").fill(humanDraft);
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

test("[EMO-ACTIVE-071] a switched principal cannot withdraw using the prior actor's mounted Shared Memory", async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(120_000);
  if (!baseURL) throw new Error("An isolated loopback test URL is required.");
  const database = parseTestDatabaseEnvironment(process.env);
  await attestTestDatabaseTarget(database.DATABASE_URL);
  const pool = new Pool({ connectionString: database.DATABASE_URL });
  const context = await setup(browser, baseURL, "mismatch");
  const {
    maya,
    daniel,
    observer,
    page,
    caseId,
    mayaId,
    danielId,
    item,
    withdraw,
  } = context;
  let aiPosts = 0;
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname;
    if (
      request.method() === "POST" &&
      (path.startsWith(`/api/cases/${caseId}/interventions`) ||
        path === `/api/cases/${caseId}/frames/runs`)
    )
      aiPosts += 1;
  });
  try {
    const switched = await maya.request.post("/api/demo/session", {
      data: { fictionalPrincipalKey: "daniel" },
    });
    expect(switched.status()).toBe(200);
    const current = await maya.request.get("/api/me");
    expect(current.status()).toBe(200);
    expect((await current.json()).data.id).toBe(danielId);
    expect(danielId).not.toBe(mayaId);
    const responsePromise = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname ===
          `/api/cases/${caseId}/shared-memory/items/${item.id}/withdraw`,
    );
    await withdraw.click();
    const response = await responsePromise;
    const payload = response.status() === 200 ? await response.json() : null;
    const after = await readItem(observer, caseId, item.id);
    let committedAsDaniel = false;
    if (payload?.receipt?.operationId) {
      const receipt = await pool.query<{ actor_user_id: string }>(
        "select actor_user_id from operation_receipts where id = $1",
        [payload.receipt.operationId],
      );
      expect(receipt.rows).toHaveLength(1);
      committedAsDaniel = receipt.rows[0]!.actor_user_id === danielId;
    }
    expect
      .soft(response.request().headers()["x-emorapy-expected-principal"])
      .toBe(mayaId);
    expect.soft(response.status()).toBe(401);
    expect.soft(committedAsDaniel).toBe(false);
    expect.soft(after?.status).toBe("active");
    expect.soft(after?.version).toBe(item.version);
    expect(aiPosts).toBe(0);
    await expect(
      page.getByRole("heading", { name: "Reload this room to continue." }),
    ).toBeVisible();
    await expect(page.getByLabel("Message the room")).toHaveCount(0);
  } finally {
    await Promise.all([
      maya.close(),
      daniel.close(),
      observer.close(),
      pool.end(),
    ]);
  }
});

test("[EMO-ACTIVE-071] the same principal can withdraw and retain the human composer draft", async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(120_000);
  if (!baseURL) throw new Error("An isolated loopback test URL is required.");
  const context = await setup(browser, baseURL, "same_actor");
  const {
    maya,
    daniel,
    observer,
    page,
    caseId,
    mayaId,
    item,
    withdraw,
    humanDraft,
  } = context;
  try {
    const responsePromise = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname ===
          `/api/cases/${caseId}/shared-memory/items/${item.id}/withdraw`,
    );
    await withdraw.click();
    const response = await responsePromise;
    expect
      .soft(response.request().headers()["x-emorapy-expected-principal"])
      .toBe(mayaId);
    expect(response.status()).toBe(200);
    await expect
      .poll(async () => (await readItem(observer, caseId, item.id))?.status)
      .toBe("withdrawn");
    expect((await readItem(observer, caseId, item.id))?.version).toBe(
      item.version + 1,
    );
    await expect(page.getByLabel("Message the room")).toHaveValue(humanDraft);
  } finally {
    await Promise.all([maya.close(), daniel.close(), observer.close()]);
  }
});
