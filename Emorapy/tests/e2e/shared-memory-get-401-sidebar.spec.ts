import { randomBytes } from "node:crypto";
import { appendFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";

import {
  expect,
  test,
  type Browser,
  type BrowserContext,
  type Page,
  type Request,
} from "@playwright/test";
import type { SharedMemoryActorReadModel } from "@/shared/contracts/memory";
import type { RoomReadModel } from "@/shared/contracts/room";

import { startSession } from "./support/active-room";
import { openDetailsPath } from "./support/details-card";
import {
  openNoPlanOutcome,
  submitEligibleOutcome,
} from "./support/outcome-path";

const diagnosticHeader = "x-ecr-ci-correlation-id";

type HttpDiagnosticEvent = Readonly<{
  correlationId: string;
  stage: string;
  atMs: number;
  source: "browser" | "server";
  status?: number;
  responseFinished?: boolean;
}>;

function isCorrelatedSharedMemoryRequest(
  request: Request,
  caseId: string,
  correlationId: string,
) {
  return (
    request.method() === "GET" &&
    new URL(request.url()).pathname === `/api/cases/${caseId}/shared-memory` &&
    request.headers()[diagnosticHeader] === correlationId
  );
}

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
  test(`[ACTIVE-082] Shared Memory post-commit GET ${mode} sibling sidebar`, async ({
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
      humanDraft,
      storageKey,
      metadata,
    } = state;
    const diagnosticId =
      mode === "session-401" ? randomBytes(12).toString("hex") : null;
    const recordBrowserDiagnostic = (stage: string, status?: number) => {
      if (!diagnosticId) return;
      const event: HttpDiagnosticEvent = {
        correlationId: diagnosticId,
        stage,
        atMs: Date.now(),
        source: "browser",
        ...(status === undefined ? {} : { status }),
      };
      const diagnosticFile = process.env.ECR_SHARED_MEMORY_HTTP_DIAGNOSTIC_FILE;
      if (!diagnosticFile) return;
      try {
        mkdirSync(dirname(diagnosticFile), { recursive: true });
        appendFileSync(diagnosticFile, `${JSON.stringify(event)}\n`, {
          mode: 0o600,
        });
      } catch {
        // Diagnostics must not affect the existing browser assertion path.
      }
    };
    const storedDraft = () =>
      page.evaluate(
        (key) => JSON.parse(sessionStorage.getItem(key) ?? "null")?.text,
        storageKey,
      );
    let releasePost = () => {};
    let committedStatus = 0;
    let postCount = 0;
    const gate = new Promise<void>((resolve) => {
      releasePost = resolve;
    });
    try {
      await page.route(
        `**/api/cases/${caseId}/shared-memory/items/${item.id}/withdraw`,
        async (route) => {
          postCount++;
          const response = await route.fetch();
          committedStatus = response.status();
          await gate;
          await route.fulfill({ response });
        },
        { times: 1 },
      );
      if (mode === "lifecycle-423")
        await page.route(
          `**/api/cases/${caseId}/shared-memory`,
          (route) =>
            route.fulfill({
              status: 423,
              json: { error: { code: "relationship_paused" } },
            }),
          { times: 1 },
        );
      if (diagnosticId) {
        page.on("request", (request) => {
          if (isCorrelatedSharedMemoryRequest(request, caseId, diagnosticId))
            recordBrowserDiagnostic("browser_request_sent");
        });
        page.on("response", (response) => {
          if (
            isCorrelatedSharedMemoryRequest(
              response.request(),
              caseId,
              diagnosticId,
            )
          )
            recordBrowserDiagnostic(
              "browser_response_received",
              response.status(),
            );
        });
        page.on("requestfailed", (request) => {
          if (isCorrelatedSharedMemoryRequest(request, caseId, diagnosticId))
            recordBrowserDiagnostic("browser_request_failed");
        });
      }
      await withdraw.click();
      await expect.poll(() => committedStatus).toBe(200);
      const after = await readItem(observer, caseId, item.id);
      expect(after).toMatchObject({
        status: "withdrawn",
        version: item.version + 1,
      });
      if (mode === "session-401") {
        await maya.clearCookies();
        recordBrowserDiagnostic("browser_session_cleared");
      }
      const getResponse = page.waitForResponse(
        (r) =>
          r.request().method() === "GET" &&
          new URL(r.url()).pathname === `/api/cases/${caseId}/shared-memory`,
      );
      if (diagnosticId) {
        await page.setExtraHTTPHeaders({ [diagnosticHeader]: diagnosticId });
        recordBrowserDiagnostic("withdraw_post_released", committedStatus);
      }
      releasePost();
      const status = (await getResponse).status();
      expect(status).toBe(mode === "session-401" ? 401 : 423);
      await expect(
        page.getByRole("heading", {
          name: /reload this room to continue|sign in to continue/i,
        }),
      ).toBeVisible();
      await expect.poll(storedDraft).toBe(humanDraft);
      const showChats = page.getByRole("button", { name: "Show chats" });
      if (await showChats.count()) await showChats.click();
      const visible = await metadata.isVisible();
      console.log(
        JSON.stringify({
          mode,
          committedStatus,
          postCount,
          status,
          sidebarMetadataVisible: visible,
          humanDraftPreserved: (await storedDraft()) === humanDraft,
          itemStatus: after?.status,
        }),
      );
      expect(postCount).toBe(1);
      if (mode === "session-401")
        await expect(metadata).toBeHidden({ timeout: 2000 });
      else {
        await expect(metadata).toBeVisible();
        await expect(
          page.getByRole("heading", { name: "Sign in to continue" }),
        ).toHaveCount(0);
      }
    } finally {
      releasePost();
      await Promise.all([maya.close(), daniel.close(), observer.close()]);
    }
  });
}
