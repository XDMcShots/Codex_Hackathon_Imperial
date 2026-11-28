import { expect, test, type Page } from "@playwright/test";
import { Pool } from "pg";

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
  if ((await panel.count()) === 0) return panel;
  const outer = panel.locator("xpath=..");
  if ((await outer.getAttribute("open")) === null) {
    await outer.locator(":scope > summary").click();
  }
  if ((await panel.getAttribute("open")) === null) {
    await panel.locator(":scope > summary").click();
  }
  return panel;
}

test("[ACTIVE-071] elapsed item expiry does not leave the mounted Shared Memory active", async ({
  baseURL,
  browser,
}) => {
  test.setTimeout(120_000);
  if (
    !baseURL ||
    !process.env.DATABASE_URL ||
    !process.env.DEMO_FIXTURE_NAMESPACE
  )
    throw new Error("Isolated local configuration required.");
  const identity = `memory_expiry_${Date.now()}`;
  const maya = await browser.newContext({
    baseURL,
    viewport: { width: 390, height: 844 },
  });
  const daniel = await browser.newContext({ baseURL });
  const viewer = await maya.newPage();
  const other = await daniel.newPage();
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  try {
    await Promise.all([
      startSession(viewer, "Maya"),
      startSession(other, "Daniel"),
    ]);
    const caseId = await openNoPlanOutcome(maya, daniel, identity);
    await viewer.goto(`/cases/${caseId}/outcome`);
    await submitEligibleOutcome(viewer, "FICTIONAL_MEMORY_PRIVATE_CANARY");
    await viewer
      .getByRole("button", { name: "Draft a private memory note" })
      .click();
    await viewer
      .getByRole("button", { name: "Review exact shared effect" })
      .click();
    const wording = "I need a clear update when a shared plan changes.";
    await viewer.getByLabel("Exact wording under private review").fill(wording);
    await viewer.getByRole("button", { name: "Save shared wording" }).click();
    await expect(
      viewer.getByText(
        "The exact wording was saved as a new private, unapproved version.",
        { exact: true },
      ),
    ).toBeVisible();
    await viewer
      .getByRole("button", { name: "Approve exact shared effect" })
      .click();
    await expect(
      viewer.getByText("Current proposal status: active.", { exact: false }),
    ).toBeVisible();

    const initialMemory = await maya.request.get(
      `/api/cases/${caseId}/shared-memory`,
    );
    expect(initialMemory.status()).toBe(200);
    const firstMemory = (await initialMemory.json())
      .data as SharedMemoryActorReadModel;
    const item = firstMemory.shared.items.find(
      (candidate) =>
        candidate.exactText === wording && candidate.status === "active",
    );
    if (!item) throw new Error("Expected Maya's active shared-memory item.");
    expect(item.availableActions).toContain("withdraw");
    const expiry = await pool.query<{ expires_at: Date }>(
      `update shared_memory_item_versions
         set expires_at = now() + interval '8 seconds'
         where item_id = $1 and version = $2 and fixture_namespace = $3
         returning expires_at`,
      [item.id, item.version, process.env.DEMO_FIXTURE_NAMESPACE],
    );
    expect(expiry.rowCount).toBe(1);
    const expiresAt = expiry.rows[0]!.expires_at;
    const roomRead = await maya.request.get(`/api/cases/${caseId}/room`);
    expect(roomRead.status()).toBe(200);
    const baseline = (await roomRead.json()).data as RoomReadModel;
    await viewer.addInitScript(() => {
      class HeldEventSource extends EventTarget {
        static OPEN = 1;
        readyState = 0;
        onopen: ((event: Event) => void) | null = null;
        onerror = null;
        constructor() {
          super();
          queueMicrotask(() => {
            if (this.readyState !== 2) {
              this.readyState = 1;
              this.onopen?.(new Event("open"));
            }
          });
        }
        close() {
          this.readyState = 2;
        }
      }
      Object.defineProperty(window, "EventSource", { value: HeldEventSource });
    });
    const initialRead = viewer.waitForResponse(
      (response) =>
        response.request().method() === "GET" &&
        new URL(response.url()).pathname ===
          `/api/cases/${caseId}/shared-memory`,
    );
    await viewer.goto(`/rooms/${baseline.roomId}`);
    expect((await initialRead).status()).toBe(200);
    const panel = await showMemory(viewer);
    const active = panel
      .locator('article[data-status="active"]')
      .filter({ hasText: wording });
    await expect(active).toBeVisible();
    await expect(
      active.getByRole("button", { name: "Withdraw future use" }),
    ).toBeEnabled();
    await expect
      .poll(
        async () =>
          (
            await pool.query<{ elapsed: boolean }>(
              "select now() >= $1::timestamptz as elapsed",
              [expiresAt],
            )
          ).rows[0]!.elapsed,
        { timeout: 15_000 },
      )
      .toBe(true);
    const authoritative = await daniel.request.get(
      `/api/cases/${caseId}/shared-memory`,
    );
    expect(authoritative.status()).toBe(200);
    const current = (await authoritative.json())
      .data as SharedMemoryActorReadModel;
    expect(
      current.shared.items.find((candidate) => candidate.id === item.id),
    ).toMatchObject({
      version: item.version,
      status: "expired",
      availableActions: [],
    });
    const currentRoom = await maya.request.get(`/api/rooms/${baseline.roomId}`);
    expect(currentRoom.status()).toBe(200);
    expect(((await currentRoom.json()).data as RoomReadModel).roomVersion).toBe(
      baseline.roomVersion,
    );
    await viewer.waitForTimeout(1_500);
    await expect(active).not.toBeVisible({ timeout: 3_000 });
  } finally {
    await pool.end();
    await Promise.all([maya.close(), daniel.close()]);
  }
});
