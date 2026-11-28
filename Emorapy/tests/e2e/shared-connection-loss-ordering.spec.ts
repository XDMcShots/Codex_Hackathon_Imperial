import { expect, test, type Browser } from "@playwright/test";

import { parseDemoSessionEnvironment } from "@/server/config/demo-session-environment";
import { createDatabaseConnection } from "@/server/data/database";
import { createRoomEventService } from "@/server/domain/room/room-event-service";
import type { RoomReadModel } from "@/shared/contracts/room";
import {
  createActiveRoom,
  enableMention,
  startSession,
} from "./support/active-room";
import { openDetailsPath } from "./support/details-card";

async function setup(browser: Browser, baseURL: string, label: string) {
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
  const identity = `connection_order_${label}_${Date.now()}`;
  const { caseId } = await createActiveRoom(maya, daniel, identity);
  const roomId = await enableMention(maya, daniel, caseId, identity);
  const initial = (
    await (await maya.request.get(`/api/rooms/${roomId}`)).json()
  ).data as RoomReadModel;
  const frame = await maya.request.post(`/api/cases/${caseId}/frames/runs`, {
    headers: { "Idempotency-Key": `${identity}_frame` },
    data: {
      expectedRoomVersion: initial.roomVersion,
      expectedCharterVersion: initial.charter.version,
    },
  });
  expect(frame.status()).toBe(200);
  const framed = (await (await maya.request.get(`/api/rooms/${roomId}`)).json())
    .data as RoomReadModel;
  expect(framed.sharedFrame).not.toBeNull();
  await page.addInitScript(() => {
    class ControlledEventSource extends EventTarget {
      static OPEN = 1;
      readyState = 0;
      onopen: ((event: Event) => void) | null = null;
      onerror: ((event: Event) => void) | null = null;
      closed = false;
      constructor() {
        super();
        (
          window as unknown as { testRoomSource: ControlledEventSource }
        ).testRoomSource = this;
        queueMicrotask(() => {
          if (
            !(window as unknown as { holdNextStreamOpen?: boolean })
              .holdNextStreamOpen
          )
            this.open();
        });
      }
      open() {
        if (this.closed) return;
        this.readyState = 1;
        this.onopen?.(new Event("open"));
      }
      close() {
        this.closed = true;
        this.readyState = 2;
      }
    }
    Object.defineProperty(window, "EventSource", {
      value: ControlledEventSource,
    });
  });
  await page.goto(`/rooms/${roomId}`);
  await expect
    .poll(() =>
      page.evaluate(() =>
        Boolean(
          (window as unknown as { testRoomSource?: unknown }).testRoomSource,
        ),
      ),
    )
    .toBe(true);
  const draft = `Fictional human draft for ${label}.`;
  await page.getByLabel("Message the room").fill(draft);
  return { maya, daniel, page, roomId, caseId, draft };
}

async function triggerStreamError(page: import("@playwright/test").Page) {
  await page.evaluate(() => {
    const source = (
      window as unknown as {
        testRoomSource: { onerror: ((event: Event) => void) | null };
      }
    ).testRoomSource;
    if (!source.onerror)
      throw new Error("Expected current stream error handler.");
    source.onerror(new Event("error"));
  });
}

test("[EMO-ACTIVE-070] ordinary focus keeps same-actor tool editing available", async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(90_000);
  if (!baseURL) throw new Error("A local test URL is required.");
  const { maya, daniel, page, roomId, draft } = await setup(
    browser,
    baseURL,
    "focus",
  );
  try {
    const frame = await openDetailsPath(page, "Shared summary");
    await frame
      .getByText("See where each point came from", { exact: true })
      .click();
    const article = frame
      .locator("article")
      .filter({ has: page.getByRole("button", { name: "Correct my source" }) })
      .first();
    await article.getByRole("button", { name: "Correct my source" }).click();
    const input = article.getByLabel("Exact corrected wording");
    await input.fill("Fictional same-actor source edit on ordinary focus.");
    const read = page.waitForResponse(
      (response) =>
        response.request().method() === "GET" &&
        new URL(response.url()).pathname === `/api/rooms/${roomId}`,
    );
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    expect((await read).status()).toBe(200);
    await expect(input).toHaveValue(
      "Fictional same-actor source edit on ordinary focus.",
    );
    await expect(
      page.getByRole("link", { name: "Reload Room tools" }),
    ).toHaveCount(0);
    await page.getByRole("button", { name: "Close Room tools" }).click();
    await expect(page.getByLabel("Message the room")).toHaveValue(draft);
  } finally {
    await Promise.all([maya.close(), daniel.close()]);
  }
});

test("[EMO-ACTIVE-070] a newer offline signal supersedes an in-flight authorized read", async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(90_000);
  if (!baseURL) throw new Error("A local test URL is required.");
  const { maya, daniel, page, roomId, draft } = await setup(
    browser,
    baseURL,
    "newer",
  );
  let releaseFirst = () => {};
  let releaseSecond = () => {};
  try {
    let started = 0;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const secondGate = new Promise<void>((resolve) => {
      releaseSecond = resolve;
    });
    await page.route(
      (url) =>
        url.pathname === `/api/rooms/${roomId}` &&
        !url.searchParams.has("cursor"),
      async (route) => {
        if (route.request().method() !== "GET") return route.continue();
        const number = ++started;
        const response = await route.fetch();
        expect(response.status()).toBe(200);
        if (number === 1) await firstGate;
        if (number === 2) await secondGate;
        await route.fulfill({ response });
      },
    );
    await triggerStreamError(page);
    await expect.poll(() => started).toBe(1);
    await page.evaluate(() => {
      window.dispatchEvent(new Event("offline"));
      window.dispatchEvent(new Event("online"));
    });
    releaseFirst();
    await expect.poll(() => started).toBeGreaterThanOrEqual(2);
    await expect(
      page.locator("[data-connection-reconciliation]"),
    ).toBeVisible();
    await expect(
      page
        .getByLabel("Room messages", { exact: true })
        .getByText("A shared summary is ready.", { exact: true }),
    ).toHaveCount(0);
    await expect(page.getByLabel("Message the room")).toHaveValue(draft);
    releaseSecond();
    await expect(page.locator("[data-connection-reconciliation]")).toHaveCount(
      0,
    );
    await expect(
      page.getByRole("link", { name: "Reload Room tools" }),
    ).toBeVisible();
  } finally {
    releaseFirst();
    releaseSecond();
    await Promise.all([maya.close(), daniel.close()]);
  }
});

test("[EMO-ACTIVE-070] connection read cannot resolve an unknown source command", async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(90_000);
  if (!baseURL) throw new Error("A local test URL is required.");
  const { maya, daniel, page, roomId, caseId, draft } = await setup(
    browser,
    baseURL,
    "unconfirmed",
  );
  try {
    let sourcePosts = 0;
    await page.route(
      (url) =>
        url.pathname.startsWith(`/api/cases/${caseId}/shared-claims/`) &&
        url.pathname.endsWith("/corrections"),
      async (route) => {
        if (route.request().method() !== "POST") return route.continue();
        sourcePosts += 1;
        return route.fulfill({
          status: 503,
          json: { error: { code: "internal_failure" } },
        });
      },
    );
    const frame = await openDetailsPath(page, "Shared summary");
    await frame
      .getByText("See where each point came from", { exact: true })
      .click();
    const article = frame
      .locator("article")
      .filter({ has: page.getByRole("button", { name: "Correct my source" }) })
      .first();
    await article.getByRole("button", { name: "Correct my source" }).click();
    await article
      .getByLabel("Exact corrected wording")
      .fill("Fictional uncertain source correction.");
    const post = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname.endsWith("/corrections"),
    );
    await article
      .getByRole("button", { name: "Save exact correction" })
      .click();
    expect((await post).status()).toBe(503);
    if (await page.getByRole("dialog", { name: "Room tools" }).isVisible())
      await page.getByRole("button", { name: "Close Room tools" }).click();
    await expect(
      page.locator('[data-source-reconciliation="unconfirmed"]'),
    ).toBeVisible();
    const read = page.waitForResponse(
      (response) =>
        response.request().method() === "GET" &&
        new URL(response.url()).pathname === `/api/rooms/${roomId}`,
    );
    await triggerStreamError(page);
    expect((await read).status()).toBe(200);
    await expect(
      page.locator('[data-source-reconciliation="unconfirmed"]'),
    ).toBeVisible();
    await expect(page.getByLabel("Message the room")).toHaveValue(draft);
    expect(sourcePosts).toBe(1);
  } finally {
    await Promise.all([maya.close(), daniel.close()]);
  }
});

test("[EMO-ACTIVE-070] connection loss keeps an unsent tool edit hidden and inert until explicit reload", async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(90_000);
  if (!baseURL) throw new Error("A local test URL is required.");
  const { maya, daniel, page, roomId, caseId, draft } = await setup(
    browser,
    baseURL,
    "tool-draft",
  );
  let release = () => {};
  try {
    const frame = await openDetailsPath(page, "Shared summary");
    await frame
      .getByText("See where each point came from", { exact: true })
      .click();
    const article = frame
      .locator("article")
      .filter({ has: page.getByRole("button", { name: "Correct my source" }) })
      .first();
    await article.getByRole("button", { name: "Correct my source" }).click();
    const editor = frame.locator("textarea").first();
    const text = "Fictional unsaved tool edit retained until explicit reload.";
    await editor.fill(text);
    let sourcePosts = 0;
    let aiPosts = 0;
    page.on("request", (request) => {
      if (request.method() !== "POST") return;
      const path = new URL(request.url()).pathname;
      if (
        path.startsWith(`/api/cases/${caseId}/shared-claims/`) &&
        path.endsWith("/corrections")
      )
        sourcePosts += 1;
      if (
        path.startsWith(`/api/cases/${caseId}/interventions`) ||
        path === `/api/cases/${caseId}/frames/runs`
      )
        aiPosts += 1;
    });
    let held = false;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route(
      (url) =>
        url.pathname === `/api/rooms/${roomId}` &&
        !url.searchParams.has("cursor"),
      async (route) => {
        if (route.request().method() !== "GET") return route.continue();
        const response = await route.fetch();
        expect(response.status()).toBe(200);
        held = true;
        await gate;
        await route.fulfill({ response });
      },
    );
    await triggerStreamError(page);
    await expect.poll(() => held).toBe(true);
    await expect(editor).toHaveCount(1);
    await expect(editor).toHaveValue(text);
    await expect(editor).toBeHidden();
    expect(
      await editor.evaluate((element) => Boolean(element.closest("[inert]"))),
    ).toBe(true);
    release();
    await expect(page.locator("[data-connection-reconciliation]")).toHaveCount(
      0,
    );
    await expect(editor).toHaveCount(1);
    await expect(editor).toHaveValue(text);
    await expect(editor).toBeHidden();
    expect(
      await editor.evaluate((element) => Boolean(element.closest("[inert]"))),
    ).toBe(true);
    await expect(
      page.getByRole("link", { name: "Reload Room tools" }),
    ).toBeVisible();
    if (await page.getByRole("dialog", { name: "Room tools" }).isVisible())
      await page.getByRole("button", { name: "Close Room tools" }).click();
    await expect(page.getByLabel("Message the room")).toHaveValue(draft);
    expect(sourcePosts).toBe(0);
    expect(aiPosts).toBe(0);
  } finally {
    release();
    await Promise.all([maya.close(), daniel.close()]);
  }
});

test("[EMO-ACTIVE-070] a support-incomplete Room read cannot release the connection hold", async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(90_000);
  if (!baseURL) throw new Error("A local test URL is required.");
  const { maya, daniel, page, roomId, draft } = await setup(
    browser,
    baseURL,
    "support-unavailable",
  );
  try {
    let injected = 0;
    await page.route(
      (url) =>
        url.pathname === `/api/rooms/${roomId}` &&
        !url.searchParams.has("cursor"),
      async (route) => {
        if (route.request().method() !== "GET") return route.continue();
        const response = await route.fetch();
        expect(response.status()).toBe(200);
        const result = await response.json();
        result.data.unavailableSupport = [
          ...result.data.unavailableSupport,
          "shared_frame",
        ];
        injected += 1;
        await route.fulfill({ response, json: result });
      },
    );
    const read = page.waitForResponse(
      (response) =>
        response.request().method() === "GET" &&
        new URL(response.url()).pathname === `/api/rooms/${roomId}`,
    );
    await triggerStreamError(page);
    expect((await read).status()).toBe(200);
    expect(injected).toBeGreaterThan(0);
    await expect(
      page.locator("[data-connection-reconciliation]"),
    ).toBeVisible();
    await expect(
      page
        .getByLabel("Room messages", { exact: true })
        .getByText("A shared summary is ready.", { exact: true }),
    ).toHaveCount(0);
    await expect(page.getByLabel("Message the room")).toHaveValue(draft);
    await expect(
      page.getByRole("button", { name: "Safety & leave" }),
    ).toBeVisible();
  } finally {
    await Promise.all([maya.close(), daniel.close()]);
  }
});

test("[EMO-ACTIVE-070] a prior committed source command cannot reopen tools after connection loss", async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(90_000);
  if (!baseURL) throw new Error("A local test URL is required.");
  const { maya, daniel, page, roomId, caseId, draft } = await setup(
    browser,
    baseURL,
    "inflight-source",
  );
  let release = () => {};
  try {
    let sourcePosts = 0;
    let aiPosts = 0;
    let sourceCommitted = false;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    page.on("request", (request) => {
      if (request.method() !== "POST") return;
      const path = new URL(request.url()).pathname;
      if (
        path.startsWith(`/api/cases/${caseId}/shared-claims/`) &&
        path.endsWith("/corrections")
      )
        sourcePosts += 1;
      if (
        path.startsWith(`/api/cases/${caseId}/interventions`) ||
        path === `/api/cases/${caseId}/frames/runs`
      )
        aiPosts += 1;
    });
    await page.route(
      (url) =>
        url.pathname.startsWith(`/api/cases/${caseId}/shared-claims/`) &&
        url.pathname.endsWith("/corrections"),
      async (route) => {
        if (route.request().method() !== "POST") return route.continue();
        const response = await route.fetch();
        expect(response.status()).toBe(200);
        expect((await response.json()).data.action).toBe("corrected");
        sourceCommitted = true;
        await gate;
        await route.fulfill({ response });
      },
    );
    const frame = await openDetailsPath(page, "Shared summary");
    await frame
      .getByText("See where each point came from", { exact: true })
      .click();
    const article = frame
      .locator("article")
      .filter({ has: page.getByRole("button", { name: "Correct my source" }) })
      .first();
    await article.getByRole("button", { name: "Correct my source" }).click();
    await article
      .getByLabel("Exact corrected wording")
      .fill(
        "A fictional prior source command that commits before connection loss.",
      );
    const sourceResponse = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname.endsWith("/corrections"),
    );
    await article
      .getByRole("button", { name: "Save exact correction" })
      .click();
    await expect.poll(() => sourceCommitted).toBe(true);
    expect(sourcePosts).toBe(1);
    const read = page.waitForResponse(
      (response) =>
        response.request().method() === "GET" &&
        new URL(response.url()).pathname === `/api/rooms/${roomId}`,
    );
    await triggerStreamError(page);
    expect((await read).status()).toBe(200);
    release();
    expect((await sourceResponse).status()).toBe(200);
    await expect(
      page.getByRole("link", { name: "Reload Room tools" }),
    ).toBeVisible();
    if (await page.getByRole("dialog", { name: "Room tools" }).isVisible())
      await page.getByRole("button", { name: "Close Room tools" }).click();
    await page.getByRole("button", { name: "Open Room tools" }).click();
    await expect(
      page.getByRole("tab", { name: "Work together" }),
    ).toBeDisabled();
    await expect(page.getByRole("tab", { name: "Context" })).toBeDisabled();
    await expect(
      page.getByRole("button", { name: "Correct my source" }),
    ).toHaveCount(0);
    await page.getByRole("button", { name: "Close Room tools" }).click();
    await expect(page.getByLabel("Message the room")).toHaveValue(draft);
    expect(sourcePosts).toBe(1);
    expect(aiPosts).toBe(0);
  } finally {
    release();
    await Promise.all([maya.close(), daniel.close()]);
  }
});

async function partnerCorrection(
  daniel: import("@playwright/test").BrowserContext,
  roomId: string,
  caseId: string,
  identity: string,
) {
  const actor = (await (await daniel.request.get("/api/me")).json()).data
    .id as string;
  const room = (await (await daniel.request.get(`/api/rooms/${roomId}`)).json())
    .data as RoomReadModel;
  const source = room.sharedFrame?.sources.find(
    (candidate) => candidate.sourceUserId === actor,
  );
  if (!source)
    throw new Error("Expected the fictional partner's shared source.");
  const response = await daniel.request.post(
    `/api/cases/${caseId}/shared-claims/${source.claimId}/corrections`,
    {
      headers: {
        "Idempotency-Key": `${identity}_correction`,
        "X-Emorapy-Expected-Principal": actor,
      },
      data: {
        action: "correct",
        exactText: "Fictional partner correction during focus recovery.",
        claimType: "perspective",
        expectedClaimVersion: source.sourceVersion,
        expectedSourceCapsuleVersion: source.sourceCapsuleVersion,
        expectedRoomVersion: room.roomVersion,
      },
    },
  );
  expect(response.status()).toBe(200);
  const changed = (await response.json()).data as {
    roomVersion: number;
    invalidatedFrame: boolean;
  };
  expect(changed.invalidatedFrame).toBe(true);
  return { before: room, changed };
}

async function markStreamOpen(page: import("@playwright/test").Page) {
  await page.evaluate(() => {
    const state = window as unknown as {
      testRoomSource: {
        onopen: ((event: Event) => void) | null;
        closed: boolean;
        readyState: number;
        open(): void;
      };
      focusTestSource?: unknown;
    };
    if (!state.testRoomSource.onopen)
      throw new Error("Expected stream open handler.");
    if (state.testRoomSource.readyState !== 1) state.testRoomSource.open();
    state.focusTestSource = state.testRoomSource;
  });
}

test("[EMO-ACTIVE-070] a focus head read keeps live source invalidations observable", async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(90_000);
  if (!baseURL) throw new Error("A local test URL is required.");
  const { maya, daniel, page, roomId, caseId, draft } = await setup(
    browser,
    baseURL,
    "focus-live-event",
  );
  const environment = parseDemoSessionEnvironment(process.env);
  const connection = createDatabaseConnection(environment);
  let release = () => {};
  try {
    await markStreamOpen(page);
    let held = false;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route(
      (url) =>
        url.pathname === `/api/rooms/${roomId}` &&
        !url.searchParams.has("cursor"),
      async (route) => {
        if (route.request().method() !== "GET") return route.continue();
        if (held) return route.continue();
        const response = await route.fetch();
        expect(response.status()).toBe(200);
        held = true;
        await gate;
        await route.fulfill({ response });
      },
    );
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await expect.poll(() => held).toBe(true);
    const before = (
      await (await maya.request.get(`/api/rooms/${roomId}`)).json()
    ).data as RoomReadModel;
    const { changed } = await partnerCorrection(
      daniel,
      roomId,
      caseId,
      `focus-live-${Date.now()}`,
    );
    const actor = (await (await maya.request.get("/api/me")).json()).data
      .id as string;
    const events = createRoomEventService({
      database: connection.database,
      fixtureNamespace: environment.DEMO_FIXTURE_NAMESPACE,
      cursorSecret: environment.SESSION_SIGNING_SECRET,
    });
    const batch = await events.readEventsByRoomId(
      actor,
      roomId,
      before.eventCursor,
    );
    if (batch.kind !== "events")
      throw new Error("Expected fictional Room events.");
    const invalidation = batch.events.find(
      (event) =>
        event.eventType === "room.snapshot_changed" &&
        event.payload.reason === "shared_source_invalidated",
    );
    expect(invalidation?.caseVersion).toBe(changed.roomVersion);
    const closed = await page.evaluate(
      () =>
        (window as unknown as { focusTestSource: { closed: boolean } })
          .focusTestSource.closed,
    );
    expect(closed).toBe(false);
    await page.evaluate((event) => {
      const source = (window as unknown as { focusTestSource: EventTarget })
        .focusTestSource;
      source.dispatchEvent(
        new MessageEvent("room.snapshot_changed", {
          data: JSON.stringify(event),
        }),
      );
    }, invalidation);
    await expect(
      page.locator('[data-source-reconciliation="confirmed"]'),
    ).toBeVisible();
    await expect(
      page
        .getByLabel("Room messages", { exact: true })
        .getByText("A shared summary is ready.", { exact: true }),
    ).toHaveCount(0);
    await expect(page.getByLabel("Message the room")).toHaveValue(draft);
    release();
  } finally {
    release();
    await connection.close();
    await Promise.all([maya.close(), daniel.close()]);
  }
});

test("[EMO-ACTIVE-070] a failed focus head read enters a connection hold", async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(90_000);
  if (!baseURL) throw new Error("A local test URL is required.");
  const { maya, daniel, page, roomId, caseId, draft } = await setup(
    browser,
    baseURL,
    "focus-failure",
  );
  let release = () => {};
  try {
    await markStreamOpen(page);
    let held = false;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route(
      (url) =>
        url.pathname === `/api/rooms/${roomId}` &&
        !url.searchParams.has("cursor"),
      async (route) => {
        if (route.request().method() !== "GET") return route.continue();
        held = true;
        await gate;
        await route.fulfill({
          status: 500,
          json: { error: { code: "internal_failure" } },
        });
      },
    );
    const read = page.waitForResponse(
      (response) =>
        response.request().method() === "GET" &&
        new URL(response.url()).pathname === `/api/rooms/${roomId}`,
    );
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await expect.poll(() => held).toBe(true);
    await partnerCorrection(
      daniel,
      roomId,
      caseId,
      `focus-failure-${Date.now()}`,
    );
    release();
    expect((await read).status()).toBe(500);
    await expect(
      page.locator("[data-connection-reconciliation]"),
    ).toBeVisible();
    await expect(
      page
        .getByLabel("Room messages", { exact: true })
        .getByText("A shared summary is ready.", { exact: true }),
    ).toHaveCount(0);
    await expect(page.getByLabel("Message the room")).toHaveValue(draft);
    await expect(
      page.getByRole("button", { name: "Safety & leave" }),
    ).toBeVisible();
  } finally {
    release();
    await Promise.all([maya.close(), daniel.close()]);
  }
});

test("[EMO-ACTIVE-070] reconnect stays held while connecting and until a post-open current read succeeds", async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(90_000);
  if (!baseURL) throw new Error("A local test URL is required.");
  const { maya, daniel, page, roomId, draft } = await setup(
    browser,
    baseURL,
    "connecting",
  );
  let releasePostOpen = () => {};
  try {
    let reads = 0;
    let openIssued = false;
    let postOpenReadStarted = false;
    const gate = new Promise<void>((resolve) => {
      releasePostOpen = resolve;
    });
    await page.route(
      (url) =>
        url.pathname === `/api/rooms/${roomId}` &&
        !url.searchParams.has("cursor"),
      async (route) => {
        if (route.request().method() !== "GET") return route.continue();
        reads += 1;
        const response = await route.fetch();
        expect(response.status()).toBe(200);
        if (reads > 1) {
          if (openIssued) postOpenReadStarted = true;
          await gate;
        }
        await route.fulfill({ response });
      },
    );
    await page.evaluate(() => {
      (
        window as unknown as { holdNextStreamOpen: boolean }
      ).holdNextStreamOpen = true;
    });
    await triggerStreamError(page);
    await expect.poll(() => reads).toBeGreaterThanOrEqual(1);
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            (window as unknown as { testRoomSource: { readyState: number } })
              .testRoomSource.readyState,
        ),
      )
      .toBe(0);
    await expect(
      page.locator("[data-connection-reconciliation]"),
    ).toBeVisible();
    await expect(
      page
        .getByLabel("Room messages", { exact: true })
        .getByText("A shared summary is ready.", { exact: true }),
    ).toHaveCount(0);
    await expect(page.getByLabel("Message the room")).toHaveValue(draft);
    openIssued = true;
    await page.evaluate(() => {
      (
        window as unknown as { testRoomSource: { open(): void } }
      ).testRoomSource.open();
    });
    await expect.poll(() => postOpenReadStarted).toBe(true);
    await expect(
      page.locator("[data-connection-reconciliation]"),
    ).toBeVisible();
    releasePostOpen();
    await expect(page.locator("[data-connection-reconciliation]")).toHaveCount(
      0,
    );
    await expect(
      page.getByRole("link", { name: "Reload Room tools" }),
    ).toBeVisible();
    await expect(page.getByLabel("Message the room")).toHaveValue(draft);
  } finally {
    releasePostOpen();
    await Promise.all([maya.close(), daniel.close()]);
  }
});

async function closeAsPartner(
  daniel: import("@playwright/test").BrowserContext,
  roomId: string,
  caseId: string,
  identity: string,
) {
  const roomResponse = await daniel.request.get(`/api/rooms/${roomId}`);
  expect(roomResponse.status()).toBe(200);
  const current = (await roomResponse.json()).data as RoomReadModel;
  const response = await daniel.request.post(`/api/cases/${caseId}/closure`, {
    headers: { "Idempotency-Key": `${identity}_close` },
    data: { expectedCaseVersion: current.roomVersion },
  });
  expect(response.status()).toBe(200);
}

test("[EMO-ACTIVE-070] a real closed Room uses neutral reload without reopening SSE", async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(90_000);
  if (!baseURL) throw new Error("A local test URL is required.");
  const { maya, daniel, page, roomId, caseId, draft } = await setup(
    browser,
    baseURL,
    "closed",
  );
  let release = () => {};
  try {
    let held = false;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route(
      (url) =>
        url.pathname === `/api/rooms/${roomId}` &&
        !url.searchParams.has("cursor"),
      async (route) => {
        if (route.request().method() !== "GET") return route.continue();
        held = true;
        await gate;
        await route.continue();
      },
    );
    await page.evaluate(() => {
      (
        window as unknown as { holdNextStreamOpen: boolean }
      ).holdNextStreamOpen = true;
    });
    await triggerStreamError(page);
    await expect.poll(() => held).toBe(true);
    await closeAsPartner(
      daniel,
      roomId,
      caseId,
      `connection-closed-${Date.now()}`,
    );
    release();
    await expect(
      page.getByRole("heading", { name: "Reload this room to continue." }),
    ).toBeVisible();
    await expect(page.getByLabel("Message the room")).toHaveCount(0);
    const navigation = page.waitForResponse(
      (response) =>
        response.request().isNavigationRequest() &&
        new URL(response.url()).pathname === `/rooms/${roomId}`,
    );
    await page.getByRole("link", { name: "Reload room" }).click();
    expect((await navigation).status()).toBe(200);
    await expect(
      page.getByText("Read-only history", { exact: true }),
    ).toBeVisible();
    await expect(
      page.getByText("This Room is closed.", { exact: true }),
    ).toBeVisible();
    await expect(page.getByLabel("Preserved unsent draft")).toHaveValue(draft);
  } finally {
    release();
    await Promise.all([maya.close(), daniel.close()]);
  }
});

test("[EMO-ACTIVE-070] a closed Room read does not resolve an unknown source command", async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(90_000);
  if (!baseURL) throw new Error("A local test URL is required.");
  const { maya, daniel, page, roomId, caseId, draft } = await setup(
    browser,
    baseURL,
    "closed-unconfirmed",
  );
  let release = () => {};
  try {
    let sourcePosts = 0;
    await page.route(
      (url) =>
        url.pathname.startsWith(`/api/cases/${caseId}/shared-claims/`) &&
        url.pathname.endsWith("/corrections"),
      async (route) => {
        if (route.request().method() !== "POST") return route.continue();
        sourcePosts += 1;
        const committed = await route.fetch();
        expect(committed.status()).toBe(200);
        expect((await committed.json()).data.action).toBe("corrected");
        await route.fulfill({
          status: 503,
          json: { error: { code: "internal_failure" } },
        });
      },
    );
    const frame = await openDetailsPath(page, "Shared summary");
    await frame
      .getByText("See where each point came from", { exact: true })
      .click();
    const article = frame
      .locator("article")
      .filter({ has: page.getByRole("button", { name: "Correct my source" }) })
      .first();
    await article.getByRole("button", { name: "Correct my source" }).click();
    await article
      .getByLabel("Exact corrected wording")
      .fill("Fictional unconfirmed source change before closure.");
    const source = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname.endsWith("/corrections"),
    );
    await article
      .getByRole("button", { name: "Save exact correction" })
      .click();
    expect((await source).status()).toBe(503);
    await expect(
      page.locator('[data-source-reconciliation="unconfirmed"]'),
    ).toBeVisible();
    let held = false;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route(
      (url) =>
        url.pathname === `/api/rooms/${roomId}` &&
        !url.searchParams.has("cursor"),
      async (route) => {
        if (route.request().method() !== "GET") return route.continue();
        held = true;
        await gate;
        await route.continue();
      },
    );
    const read = page.waitForResponse(
      (response) =>
        response.request().method() === "GET" &&
        new URL(response.url()).pathname === `/api/rooms/${roomId}`,
    );
    await triggerStreamError(page);
    await expect.poll(() => held).toBe(true);
    await closeAsPartner(
      daniel,
      roomId,
      caseId,
      `connection-closed-unconfirmed-${Date.now()}`,
    );
    release();
    const response = await read;
    expect(response.status()).toBe(200);
    expect(((await response.json()).data as RoomReadModel).interaction).toBe(
      "read_only",
    );
    await expect(
      page.locator('[data-source-reconciliation="unconfirmed"]'),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Check source change status" }),
    ).toBeVisible();
    expect(sourcePosts).toBe(1);
    await expect(page.getByLabel("Preserved unsent draft")).toHaveValue(draft);
    const receipt = page.waitForResponse(
      (candidate) =>
        candidate.request().method() === "POST" &&
        new URL(candidate.url()).pathname.endsWith(
          "/corrections/receipt-query",
        ),
    );
    await page
      .getByRole("button", { name: "Check source change status" })
      .click();
    const denied = await receipt;
    expect(denied.status()).toBe(410);
    expect((await denied.json()).error.code).toBe("case_closed");
    await expect(
      page.getByRole("heading", { name: "Reload this room to continue." }),
    ).toBeVisible();
    await expect(
      page.getByText("The source correction was saved.", { exact: true }),
    ).toHaveCount(0);
    expect(sourcePosts).toBe(1);
  } finally {
    release();
    await Promise.all([maya.close(), daniel.close()]);
  }
});

test("[EMO-ACTIVE-070] initial active Room hides stale SSR support until stream open and current read", async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(90_000);
  if (!baseURL) throw new Error("A local test URL is required.");
  const { maya, daniel, page, roomId, caseId, draft } = await setup(
    browser,
    baseURL,
    "bootstrap",
  );
  let release = () => {};
  try {
    const mayaId = (await (await maya.request.get("/api/me")).json()).data
      .id as string;
    const draftKey = `emorapy:room-draft:v1:${mayaId}:${roomId}`;
    await expect
      .poll(() =>
        page.evaluate((key) => {
          const raw = sessionStorage.getItem(key);
          return raw ? JSON.parse(raw).text : null;
        }, draftKey),
      )
      .toBe(draft);
    let held = false;
    const navigations: string[] = [];
    const documentRequests: string[] = [];
    const toolRequests: string[] = [];
    page.on("request", (request) => {
      if (request.isNavigationRequest() && request.frame() === page.mainFrame())
        documentRequests.push(request.url());
      const path = new URL(request.url()).pathname;
      if (
        path === `/api/rooms/${roomId}/long-history-charters` ||
        path.startsWith(`/api/cases/${caseId}/shared-memory`) ||
        path.startsWith(`/api/cases/${caseId}/repair-plan`)
      ) {
        toolRequests.push(`${request.method()} ${path}`);
      }
    });
    page.on("framenavigated", (frame) => {
      if (frame === page.mainFrame()) navigations.push(frame.url());
    });
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.addInitScript(() => {
      (
        window as unknown as { holdNextStreamOpen: boolean }
      ).holdNextStreamOpen = true;
    });
    await page.route(
      (url) =>
        url.pathname === `/api/rooms/${roomId}` &&
        !url.searchParams.has("cursor"),
      async (route) => {
        if (route.request().method() !== "GET") return route.continue();
        if (held) return route.continue();
        const response = await route.fetch();
        expect(response.status()).toBe(200);
        held = true;
        await gate;
        await route.fulfill({ response });
      },
    );
    await page.goto(`/rooms/${roomId}`, { waitUntil: "domcontentloaded" });
    await expect.poll(() => held).toBe(true);
    await partnerCorrection(daniel, roomId, caseId, `bootstrap-${Date.now()}`);
    await expect(
      page.locator("[data-connection-reconciliation]"),
    ).toBeVisible();
    await expect(
      page
        .getByLabel("Room messages", { exact: true })
        .getByText("A shared summary is ready.", { exact: true }),
    ).toHaveCount(0);
    await expect(page.getByLabel("Message the room")).toHaveValue(draft);
    await expect(
      page.getByRole("button", { name: "Safety & leave" }),
    ).toBeVisible();
    expect(toolRequests).toEqual([]);
    release();
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            (window as unknown as { testRoomSource?: { readyState: number } })
              .testRoomSource?.readyState,
        ),
      )
      .toBe(0);
    await expect(
      page.locator("[data-connection-reconciliation]"),
    ).toBeVisible();
    await page.evaluate(() =>
      (
        window as unknown as { testRoomSource: { open(): void } }
      ).testRoomSource.open(),
    );
    await expect(page.locator("[data-connection-reconciliation]")).toHaveCount(
      0,
    );
    await expect(
      page.getByRole("link", { name: "Reload Room tools" }),
    ).toHaveCount(0);
    await expect(page.getByLabel("Message the room")).toHaveValue(draft);
    await expect
      .poll(() => toolRequests)
      .toContain(`GET /api/rooms/${roomId}/long-history-charters`);
    expect(documentRequests).toEqual([
      new URL(`/rooms/${roomId}`, baseURL).href,
    ]);
    expect(
      navigations.every((url) => new URL(url).pathname === `/rooms/${roomId}`),
    ).toBe(true);
  } finally {
    release();
    await Promise.all([maya.close(), daniel.close()]);
  }
});

test("[EMO-ACTIVE-070] a second failed focus read re-enters hold after sticky recovery", async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(90_000);
  if (!baseURL) throw new Error("A local test URL is required.");
  const { maya, daniel, page, roomId, caseId, draft } = await setup(
    browser,
    baseURL,
    "second-focus-failure",
  );
  let releaseFailure = () => {};
  let releaseFresh = () => {};
  try {
    await markStreamOpen(page);
    await expect(page.locator("[data-connection-reconciliation]")).toHaveCount(
      0,
    );
    await triggerStreamError(page);
    await expect(
      page.getByRole("link", { name: "Reload Room tools" }),
    ).toBeVisible();
    await expect(page.locator("[data-connection-reconciliation]")).toHaveCount(
      0,
    );
    await expect(
      page
        .getByLabel("Room messages", { exact: true })
        .getByText("A shared summary is ready.", { exact: true }),
    ).toBeVisible();
    let reads = 0;
    const failureGate = new Promise<void>((resolve) => {
      releaseFailure = resolve;
    });
    const freshGate = new Promise<void>((resolve) => {
      releaseFresh = resolve;
    });
    await page.route(
      (url) =>
        url.pathname === `/api/rooms/${roomId}` &&
        !url.searchParams.has("cursor"),
      async (route) => {
        if (route.request().method() !== "GET") return route.continue();
        const n = ++reads;
        if (n === 1) {
          await failureGate;
          return route.fulfill({
            status: 500,
            json: { error: { code: "internal_failure" } },
          });
        }
        const response = await route.fetch();
        await freshGate;
        await route.fulfill({ response });
      },
    );
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await expect.poll(() => reads).toBe(1);
    await partnerCorrection(
      daniel,
      roomId,
      caseId,
      `second-focus-${Date.now()}`,
    );
    releaseFailure();
    await expect(
      page.locator("[data-connection-reconciliation]"),
    ).toBeVisible();
    await expect(
      page
        .getByLabel("Room messages", { exact: true })
        .getByText("A shared summary is ready.", { exact: true }),
    ).toHaveCount(0);
    await expect(page.getByLabel("Message the room")).toHaveValue(draft);
    await expect(
      page.getByRole("button", { name: "Safety & leave" }),
    ).toBeVisible();
    await expect.poll(() => reads).toBeGreaterThanOrEqual(2);
    releaseFresh();
    await expect(page.locator("[data-connection-reconciliation]")).toHaveCount(
      0,
    );
    await expect(
      page
        .getByLabel("Room messages", { exact: true })
        .getByText("A shared summary is ready.", { exact: true }),
    ).toHaveCount(0);
    await expect(
      page.getByRole("link", { name: "Reload Room tools" }),
    ).toBeVisible();
  } finally {
    releaseFailure();
    releaseFresh();
    await Promise.all([maya.close(), daniel.close()]);
  }
});

test("[EMO-ACTIVE-070] navigator offline during focus re-enters hold without an offline event", async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(90_000);
  if (!baseURL) throw new Error("A local test URL is required.");
  const { maya, daniel, page, roomId, caseId, draft } = await setup(
    browser,
    baseURL,
    "second-offline",
  );
  try {
    await markStreamOpen(page);
    await expect(page.locator("[data-connection-reconciliation]")).toHaveCount(
      0,
    );
    await triggerStreamError(page);
    await expect(
      page.getByRole("link", { name: "Reload Room tools" }),
    ).toBeVisible();
    await expect(page.locator("[data-connection-reconciliation]")).toHaveCount(
      0,
    );
    await expect(
      page
        .getByLabel("Room messages", { exact: true })
        .getByText("A shared summary is ready.", { exact: true }),
    ).toBeVisible();
    await partnerCorrection(
      daniel,
      roomId,
      caseId,
      `second-offline-${Date.now()}`,
    );
    await page.evaluate(() => {
      Object.defineProperty(navigator, "onLine", {
        configurable: true,
        value: false,
      });
      window.dispatchEvent(new Event("focus"));
    });
    await expect(
      page.locator("[data-connection-reconciliation]"),
    ).toBeVisible();
    await expect(
      page
        .getByLabel("Room messages", { exact: true })
        .getByText("A shared summary is ready.", { exact: true }),
    ).toHaveCount(0);
    await expect(page.getByLabel("Message the room")).toHaveValue(draft);
    await expect(
      page.getByRole("button", { name: "Safety & leave" }),
    ).toBeVisible();
    await page.evaluate(() => {
      Object.defineProperty(navigator, "onLine", {
        configurable: true,
        value: true,
      });
      window.dispatchEvent(new Event("online"));
    });
    await expect(page.locator("[data-connection-reconciliation]")).toHaveCount(
      0,
    );
    await expect(
      page
        .getByLabel("Room messages", { exact: true })
        .getByText("A shared summary is ready.", { exact: true }),
    ).toHaveCount(0);
    await expect(
      page.getByRole("link", { name: "Reload Room tools" }),
    ).toBeVisible();
  } finally {
    await Promise.all([maya.close(), daniel.close()]);
  }
});

test("[EMO-ACTIVE-070] a closed Room cannot retry a source change after real not-observed receipt", async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(90_000);
  if (!baseURL) throw new Error("A local test URL is required.");
  const { maya, daniel, page, roomId, caseId, draft } = await setup(
    browser,
    baseURL,
    "closed-not-observed",
  );
  try {
    let sourcePosts = 0;
    await page.route(
      (url) =>
        url.pathname.startsWith(`/api/cases/${caseId}/shared-claims/`) &&
        url.pathname.endsWith("/corrections"),
      async (route) => {
        if (route.request().method() !== "POST") return route.continue();
        sourcePosts += 1;
        await route.fulfill({
          status: 503,
          json: { error: { code: "internal_failure" } },
        });
      },
    );
    const frame = await openDetailsPath(page, "Shared summary");
    await frame
      .getByText("See where each point came from", { exact: true })
      .click();
    const article = frame
      .locator("article")
      .filter({ has: page.getByRole("button", { name: "Correct my source" }) })
      .first();
    await article.getByRole("button", { name: "Correct my source" }).click();
    await article
      .getByLabel("Exact corrected wording")
      .fill("Fictional source correction unavailable before close.");
    await article
      .getByRole("button", { name: "Save exact correction" })
      .click();
    await expect(
      page.locator('[data-source-reconciliation="unconfirmed"]'),
    ).toBeVisible();
    await page.getByRole("button", { name: "Close Room tools" }).click();
    const receipt = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname.endsWith("/corrections/receipt-query"),
    );
    await page
      .getByRole("button", { name: "Check source change status" })
      .click();
    const checked = await receipt;
    expect(checked.status()).toBe(200);
    expect((await checked.json()).data.state).toBe("not_observed");
    await expect(
      page.getByRole("button", { name: "Retry original source change" }),
    ).toBeVisible();
    await closeAsPartner(
      daniel,
      roomId,
      caseId,
      `closed-not-observed-${Date.now()}`,
    );
    const read = page.waitForResponse(
      (response) =>
        response.request().method() === "GET" &&
        new URL(response.url()).pathname === `/api/rooms/${roomId}`,
    );
    await triggerStreamError(page);
    const current = await read;
    expect(current.status()).toBe(200);
    expect(((await current.json()).data as RoomReadModel).interaction).toBe(
      "read_only",
    );
    await expect(page.getByLabel("Preserved unsent draft")).toHaveValue(draft);
    await expect(
      page.getByRole("button", { name: "Retry original source change" }),
    ).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "Check source change status" }),
    ).toBeVisible();
    await expect(
      page.locator('[data-source-reconciliation="unconfirmed"]'),
    ).toBeVisible();
    expect(sourcePosts).toBe(1);
  } finally {
    await Promise.all([maya.close(), daniel.close()]);
  }
});
