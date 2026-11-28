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

async function setup(
  browser: Browser,
  baseURL: string,
  label: string,
  durable = false,
) {
  const maya = await browser.newContext({
    baseURL,
    viewport: { width: 390, height: 844 },
  });
  const daniel = await browser.newContext({ baseURL });
  const page = await maya.newPage();
  const partner = await daniel.newPage();
  await Promise.all([
    startSession(page, "Maya"),
    startSession(partner, "Daniel"),
  ]);
  const identity = `memory_denial_${label}_${Date.now()}`;
  const caseId = await openNoPlanOutcome(maya, daniel, identity);
  await page.goto(`/cases/${caseId}/outcome`);
  await submitEligibleOutcome(page, "FICTIONAL_MEMORY_DENIAL_CANARY");
  await page
    .getByRole("button", { name: "Draft a private memory note" })
    .click();
  if (durable) {
    await page.getByRole("radio", { name: /Relationship perspective/ }).check();
  }
  await page
    .getByRole("button", { name: "Review exact shared effect" })
    .click();
  const wording = "I need a clear update when a shared plan changes.";
  await page.getByLabel("Exact wording under private review").fill(wording);
  await page.getByRole("button", { name: "Save shared wording" }).click();
  await expect(
    page.getByText(
      "The exact wording was saved as a new private, unapproved version.",
      {
        exact: true,
      },
    ),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Approve exact shared effect" })
    .click();
  if (durable) {
    await partner.goto(`/cases/${caseId}/room`);
    await openDetailsPath(partner, "Context & AI settings");
    const partnerPanel = partner.getByTestId("shared-memory-panel");
    const partnerOuter = partnerPanel.locator("xpath=..");
    if ((await partnerOuter.getAttribute("open")) === null)
      await partnerOuter.locator(":scope > summary").click();
    if ((await partnerPanel.getAttribute("open")) === null)
      await partnerPanel.locator(":scope > summary").click();
    const decision = partner.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname.endsWith("/decisions"),
    );
    await partnerPanel
      .locator("article")
      .filter({ hasText: wording })
      .getByRole("button", { name: "Acknowledge perspective" })
      .click();
    expect((await decision).status()).toBe(200);
  } else {
    await expect(
      page.getByText("Current proposal status: active.", { exact: false }),
    ).toBeVisible();
  }
  const memoryResponse = await maya.request.get(
    `/api/cases/${caseId}/shared-memory`,
  );
  expect(memoryResponse.status()).toBe(200);
  const memory = (await memoryResponse.json())
    .data as SharedMemoryActorReadModel;
  const item = memory.shared.items.find(
    (candidate) =>
      candidate.exactText === wording && candidate.status === "active",
  );
  if (!item)
    throw new Error("Expected the fictional active shared-memory item.");
  const roomResponse = await maya.request.get(`/api/cases/${caseId}/room`);
  expect(roomResponse.status()).toBe(200);
  const room = (await roomResponse.json()).data as RoomReadModel;
  const principal = await maya.request.get("/api/me");
  expect(principal.status()).toBe(200);
  const actorId = (await principal.json()).data.id as string;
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
  const initialRead = page.waitForResponse(
    (response) =>
      response.request().method() === "GET" &&
      new URL(response.url()).pathname === `/api/cases/${caseId}/shared-memory`,
  );
  await page.goto(`/rooms/${room.roomId}`);
  expect((await initialRead).status()).toBe(200);
  await page
    .getByLabel("Message the room")
    .fill("A fictional unsent Room draft.");
  await openDetailsPath(page, "Context & AI settings");
  const panel = page.getByTestId("shared-memory-panel");
  const outer = panel.locator("xpath=..");
  if ((await outer.getAttribute("open")) === null)
    await outer.locator(":scope > summary").click();
  if ((await panel.getAttribute("open")) === null)
    await panel.locator(":scope > summary").click();
  const active = panel
    .locator('article[data-status="active"]')
    .filter({ hasText: wording });
  await expect(active).toBeVisible();
  return {
    maya,
    daniel,
    page,
    partner,
    caseId,
    roomId: room.roomId,
    actorId,
    item,
    active,
  };
}

async function expectNeutral(page: Page) {
  await expect(
    page.getByRole("heading", { name: "Reload this room to continue." }),
  ).toBeVisible();
  await expect(page.getByLabel("Room messages", { exact: true })).toHaveCount(
    0,
  );
  await expect(page.getByLabel("Message the room")).toHaveCount(0);
}

for (const scenario of [
  { code: "safety_hold", status: 423, neutral: true },
  { code: "relationship_unlinked", status: 410, neutral: true },
  { code: "not_found", status: 404, neutral: true },
  { code: "forbidden", status: 403, neutral: false },
  { code: "internal_failure", status: 500, neutral: false },
] as const) {
  test(`[EMO-ACTIVE-071] a controlled Shared Memory GET ${scenario.code} preserves the correct Room authority boundary`, async ({
    browser,
    baseURL,
  }) => {
    test.setTimeout(120_000);
    if (!baseURL) throw new Error("An isolated loopback test URL is required.");
    const { maya, daniel, page, caseId, roomId, actorId } = await setup(
      browser,
      baseURL,
      `get_${scenario.code}`,
    );
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let held = false;
    let memoryPosts = 0;
    let aiPosts = 0;
    try {
      page.on("request", (request) => {
        const path = new URL(request.url()).pathname;
        if (request.method() !== "POST") return;
        if (path.startsWith(`/api/cases/${caseId}/shared-memory`))
          memoryPosts += 1;
        if (
          path.startsWith(`/api/cases/${caseId}/interventions`) ||
          path === `/api/cases/${caseId}/frames/runs`
        )
          aiPosts += 1;
      });
      await page.route(
        `**/api/cases/${caseId}/shared-memory`,
        async (route) => {
          if (route.request().method() !== "GET") return route.continue();
          expect(
            route.request().headers()["x-emorapy-expected-principal"],
          ).toBe(actorId);
          held = true;
          await gate;
          await route.fulfill({
            status: scenario.status,
            json: { error: { code: scenario.code } },
          });
        },
      );
      await page.getByRole("button", { name: "Close Room tools" }).click();
      await page
        .getByLabel("Message the room")
        .fill("A fictional saved message before the memory read.");
      const saved = page.waitForResponse(
        (response) =>
          response.request().method() === "POST" &&
          new URL(response.url()).pathname === `/api/rooms/${roomId}/messages`,
      );
      await page.getByRole("button", { name: "Send message" }).click();
      expect((await saved).status()).toBe(200);
      await expect(
        page
          .locator("article[data-message-id]")
          .getByText("A fictional saved message before the memory read.", {
            exact: true,
          }),
      ).toBeVisible();
      await page
        .getByLabel("Message the room")
        .fill("A fictional draft during the memory read.");
      // Ordinary human sends do not invalidate Memory. A fresh same-actor
      // page starts the controlled GET and restores the Room draft separately.
      await page.reload();
      await expect(page.getByLabel("Message the room")).toHaveValue(
        "A fictional draft during the memory read.",
      );
      await expect.poll(() => held).toBe(true);
      const reply = page.waitForResponse(
        (response) =>
          response.request().method() === "GET" &&
          new URL(response.url()).pathname ===
            `/api/cases/${caseId}/shared-memory`,
      );
      release();
      expect((await reply).status()).toBe(scenario.status);
      if (scenario.neutral) await expectNeutral(page);
      else {
        await expect(page.getByLabel("Message the room")).toHaveValue(
          "A fictional draft during the memory read.",
        );
        await expect(
          page.getByRole("heading", { name: "Reload this room to continue." }),
        ).toHaveCount(0);
      }
      expect(memoryPosts).toBe(0);
      expect(aiPosts).toBe(0);
    } finally {
      release();
      await Promise.all([maya.close(), daniel.close()]);
    }
  });
}

for (const scenario of [
  { code: "case_closed", status: 410, neutral: true },
  { code: "relationship_unlinked", status: 410, neutral: true },
  { code: "safety_hold", status: 423, neutral: true },
  { code: "forbidden", status: 403, neutral: false },
  { code: "not_found", status: 404, neutral: false },
  { code: "internal_failure", status: 500, neutral: false },
] as const) {
  test(`[EMO-ACTIVE-071] a controlled Shared Memory command ${scenario.code} preserves the correct Room authority boundary`, async ({
    browser,
    baseURL,
  }) => {
    test.setTimeout(120_000);
    if (!baseURL) throw new Error("An isolated loopback test URL is required.");
    const { maya, daniel, page, caseId, actorId, item, active } = await setup(
      browser,
      baseURL,
      `post_${scenario.code}`,
    );
    let calls = 0;
    let aiPosts = 0;
    try {
      page.on("request", (request) => {
        const path = new URL(request.url()).pathname;
        if (
          request.method() === "POST" &&
          (path.startsWith(`/api/cases/${caseId}/interventions`) ||
            path === `/api/cases/${caseId}/frames/runs`)
        )
          aiPosts += 1;
      });
      await page.route(
        `**/api/cases/${caseId}/shared-memory/items/${item.id}/withdraw`,
        async (route) => {
          expect(
            route.request().headers()["x-emorapy-expected-principal"],
          ).toBe(actorId);
          calls += 1;
          await route.fulfill({
            status: scenario.status,
            json: {
              error: {
                code: scenario.code,
                message: "The fictional command was not accepted.",
              },
            },
          });
        },
      );
      const result = page.waitForResponse(
        (response) =>
          response.request().method() === "POST" &&
          new URL(response.url()).pathname ===
            `/api/cases/${caseId}/shared-memory/items/${item.id}/withdraw`,
      );
      await active.getByRole("button", { name: "Withdraw future use" }).click();
      expect((await result).status()).toBe(scenario.status);
      if (scenario.neutral) await expectNeutral(page);
      else if (scenario.code === "internal_failure") {
        await expect(
          page.getByText(/shared-memory change was not confirmed/i),
        ).toBeVisible();
        await expect(active).toBeHidden();
      } else {
        await expect(
          page.getByText("The fictional command was not accepted."),
        ).toBeVisible();
        await expect(
          page.getByRole("heading", { name: "Reload this room to continue." }),
        ).toHaveCount(0);
      }
      expect(calls).toBe(1);
      expect(aiPosts).toBe(0);
    } finally {
      await Promise.all([maya.close(), daniel.close()]);
    }
  });
}

test("[EMO-ACTIVE-071] a real partner closure preserves withdrawal authority and refreshes the Room read-only", async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(120_000);
  if (!baseURL) throw new Error("An isolated loopback test URL is required.");
  const { maya, daniel, page, partner, caseId, roomId, item, active } =
    await setup(browser, baseURL, "real_close", true);
  let aiPosts = 0;
  try {
    page.on("request", (request) => {
      const path = new URL(request.url()).pathname;
      if (
        request.method() === "POST" &&
        (path.startsWith(`/api/cases/${caseId}/interventions`) ||
          path === `/api/cases/${caseId}/frames/runs`)
      )
        aiPosts += 1;
    });
    await partner.goto(`/rooms/${roomId}`);
    await openDetailsPath(
      partner,
      "Room settings",
      "Pause, close, or unlink",
      "Close this shared case",
    );
    await partner.getByRole("button", { name: "Close shared case" }).click();
    await partner.getByRole("button", { name: "Close for both of us" }).click();
    const readonly = partner.getByText("Read-only history");
    const reloadClosed = partner.getByRole("link", { name: /^Reload room$/i });
    await expect(readonly.or(reloadClosed).first()).toBeVisible();
    if (await reloadClosed.isVisible()) {
      await expect(partner.getByLabel("Message the room")).toBeHidden();
      await partner.reload();
    }
    await expect(partner.getByText("Read-only history")).toBeVisible();
    const result = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname ===
          `/api/cases/${caseId}/shared-memory/items/${item.id}/withdraw`,
    );
    await active.getByRole("button", { name: "Withdraw future use" }).click();
    const response = await result;
    expect(response.status()).toBe(200);
    const resultBody = await response.json();
    expect(resultBody.receipt).toMatchObject({
      commandType: "shared_memory.withdraw_item",
      targetId: item.id,
      resultingVersion: item.version + 1,
    });
    expect(
      (resultBody.data as SharedMemoryActorReadModel).shared.items.find(
        (candidate) => candidate.id === item.id,
      ),
    ).toMatchObject({ status: "withdrawn", version: item.version + 1 });
    const readback = await maya.request.get(
      `/api/cases/${caseId}/shared-memory`,
    );
    expect(readback.status()).toBe(200);
    expect(
      (
        (await readback.json()).data as SharedMemoryActorReadModel
      ).shared.items.find((candidate) => candidate.id === item.id),
    ).toMatchObject({ status: "withdrawn", version: item.version + 1 });
    await expect(
      page.getByRole("heading", { name: "This Room is closed." }),
    ).toBeVisible();
    await expect(page.getByLabel("Preserved unsent draft")).toHaveValue(
      "A fictional unsent Room draft.",
    );
    await expect(page.getByLabel("Message the room")).toHaveCount(0);
    expect(aiPosts).toBe(0);
  } finally {
    await Promise.all([maya.close(), daniel.close()]);
  }
});
