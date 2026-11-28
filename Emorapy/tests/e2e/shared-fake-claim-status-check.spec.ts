import { expect, test, type Browser, type Page } from "@playwright/test";
import { Pool } from "pg";

import { attestTestDatabaseTarget } from "../../scripts/database/postgresql-major-attestation";
import { parseTestDatabaseEnvironment } from "../../src/server/config/database-environment";
import { parseDemoSessionEnvironment } from "../../src/server/config/demo-session-environment";
import type { RoomReadModel } from "../../src/shared/contracts/room";
import {
  createActiveRoom,
  enableMention,
  startSession,
} from "./support/active-room";
import { openDetailsPath } from "./support/details-card";

type State = "pending" | "delivery_unknown" | "unavailable";
type Projection =
  "fake_pending" | "legacy_pending" | "not_started" | "terminal";

async function setupRoom(browser: Browser, baseURL: string, label: string) {
  const identity = `fake_check_${label}_${Date.now()}`;
  const maya = await browser.newContext({
    baseURL,
    viewport: { width: 390, height: 844 },
  });
  const daniel = await browser.newContext({ baseURL });
  const page = await maya.newPage();
  const partnerPage = await daniel.newPage();
  await Promise.all([
    startSession(page, "Maya"),
    startSession(partnerPage, "Daniel"),
  ]);
  const { caseId } = await createActiveRoom(maya, daniel, identity);
  const roomId = await enableMention(maya, daniel, caseId, identity);
  const me = await maya.request.get("/api/me");
  expect(me.status()).toBe(200);
  const actorId = (await me.json()).data.id as string;
  const current = await maya.request.get(`/api/rooms/${roomId}`);
  expect(current.status()).toBe(200);
  const room = (await current.json()).data as RoomReadModel;
  const sourceId = crypto.randomUUID();
  const sourceText = "@Emorapy, help us consider this fictional point.";
  const saved = await maya.request.post(`/api/rooms/${roomId}/messages`, {
    headers: {
      "Idempotency-Key": `${identity}_message`,
      "X-Emorapy-Expected-Principal": actorId,
    },
    data: {
      text: sourceText,
      clientMessageId: sourceId,
      expectedRoomVersion: room.roomVersion,
      facilitatorRequested: true,
      requestKind: "direct_conversation",
      replyTo: null,
    },
  });
  expect(saved.status()).toBe(200);
  const savedRoom = (await saved.json()).data as RoomReadModel;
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
  return {
    identity,
    maya,
    daniel,
    page,
    partnerPage,
    caseId,
    roomId,
    actorId,
    sourceId,
    sourceText,
    savedRoom,
  };
}

async function refreshRoom(page: Page, roomId: string) {
  await openDetailsPath(page, "Room settings");
  const response = page.waitForResponse(
    (candidate) =>
      candidate.request().method() === "GET" &&
      new URL(candidate.url()).pathname === `/api/rooms/${roomId}`,
  );
  await page.getByRole("button", { name: "Refresh messages" }).click();
  expect((await response).status()).toBe(200);
  await page.getByRole("button", { name: "Close Room tools" }).click();
}

async function installPendingProjection(
  page: Page,
  roomId: string,
  sourceId: string,
) {
  await page.route(
    (url) =>
      url.pathname === `/api/rooms/${roomId}` &&
      !url.searchParams.has("cursor"),
    async (route) => {
      if (route.request().method() !== "GET") return route.continue();
      const response = await route.fetch();
      expect(response.status()).toBe(200);
      const payload = await response.json();
      const source = payload.data.messages.find(
        (item: { id: string }) => item.id === sourceId,
      );
      expect(source).toBeTruthy();
      source.facilitatorRequestStatus = "pending";
      source.facilitatorRequestRecoverable = true;
      source.facilitatorRequestCheckAvailable = true;
      return route.fulfill({ response, json: payload });
    },
  );
  await refreshRoom(page, roomId);
  await expect(
    page.getByRole("button", { name: "Check AI response" }),
  ).toBeVisible();
}

for (const denial of [
  { status: 401, code: "unauthenticated" },
  { status: 404, code: "not_found" },
  { status: 410, code: "case_closed" },
  { status: 410, code: "relationship_unlinked" },
  { status: 423, code: "safety_hold" },
  { status: 423, code: "relationship_paused" },
] as const) {
  test(`[EMO-ACTIVE-067] fake status check neutralizes Room access on ${denial.code}`, async ({
    browser,
    baseURL,
  }) => {
    test.setTimeout(90_000);
    if (!baseURL) throw new Error("An isolated loopback test URL is required.");
    const room = await setupRoom(browser, baseURL, `denial_${denial.code}`);
    const {
      page,
      maya,
      daniel,
      roomId,
      caseId,
      actorId,
      sourceId,
      sourceText,
    } = room;
    const draft = "Fictional private draft during status denial.";
    const storageKey = `emorapy:room-draft:v1:${actorId}:${roomId}`;
    let generationPosts = 0;
    let checkPosts = 0;
    try {
      await page.goto(`/rooms/${roomId}`);
      await installPendingProjection(page, roomId, sourceId);
      await page.getByLabel("Message the room").fill(draft);
      await expect
        .poll(() =>
          page.evaluate((key) => {
            const value = window.sessionStorage.getItem(key);
            return value ? JSON.parse(value).text : null;
          }, storageKey),
        )
        .toBe(draft);
      await page.route(
        `**/api/cases/${caseId}/interventions`,
        async (route) => {
          if (route.request().method() === "POST") generationPosts += 1;
          return route.continue();
        },
      );
      await page.route(
        `**/api/cases/${caseId}/interventions/reconcile`,
        async (route) => {
          expect(
            route.request().headers()["x-emorapy-expected-principal"],
          ).toBe(actorId);
          expect(route.request().postDataJSON()).toEqual({
            directMentionMessageId: sourceId,
          });
          checkPosts += 1;
          return route.fulfill({
            status: denial.status,
            json: { error: { code: denial.code } },
          });
        },
      );
      await page.getByRole("button", { name: "Check AI response" }).click();
      await expect.poll(() => checkPosts).toBe(1);
      await expect(
        page.getByRole("heading", { name: "Reload this room to continue." }),
      ).toBeVisible();
      await expect(page.getByText(sourceText, { exact: true })).toHaveCount(0);
      await expect(page.getByLabel("Message the room")).toHaveCount(0);
      await expect(page.getByLabel("Preserved unsent draft")).toHaveCount(0);
      await expect(page.getByText(draft, { exact: false })).toHaveCount(0);
      await expect(
        page.getByRole("button", { name: "Resume AI response" }),
      ).toHaveCount(0);
      expect(generationPosts).toBe(0);
      expect(
        await page.evaluate((key) => {
          const value = window.sessionStorage.getItem(key);
          return value ? JSON.parse(value).text : null;
        }, storageKey),
      ).toBe(draft);
    } finally {
      await Promise.all([maya.close(), daniel.close()]);
    }
  });
}

test("[EMO-ACTIVE-067] source-specific 403 on fake status check leaves Room visible", async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(90_000);
  if (!baseURL) throw new Error("An isolated loopback test URL is required.");
  const room = await setupRoom(browser, baseURL, "action_denial");
  const { page, maya, daniel, caseId, roomId, sourceId, sourceText } = room;
  let generationPosts = 0;
  try {
    await page.goto(`/rooms/${roomId}`);
    await installPendingProjection(page, roomId, sourceId);
    await page
      .getByLabel("Message the room")
      .fill("Fictional draft remains visible.");
    await page.route(`**/api/cases/${caseId}/interventions`, async (route) => {
      if (route.request().method() === "POST") generationPosts += 1;
      return route.continue();
    });
    await page.route(
      `**/api/cases/${caseId}/interventions/reconcile`,
      async (route) =>
        route.fulfill({ status: 403, json: { error: { code: "forbidden" } } }),
    );
    const response = page.waitForResponse(
      (candidate) =>
        candidate.request().method() === "POST" &&
        new URL(candidate.url()).pathname ===
          `/api/cases/${caseId}/interventions/reconcile`,
    );
    await page.getByRole("button", { name: "Check AI response" }).click();
    expect((await response).status()).toBe(403);
    await expect(page.getByText(sourceText, { exact: true })).toBeVisible();
    await expect(page.getByLabel("Message the room")).toHaveValue(
      "Fictional draft remains visible.",
    );
    await expect(
      page.getByRole("heading", { name: "Reload this room to continue." }),
    ).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "Resume AI response" }),
    ).toHaveCount(0);
    expect(generationPosts).toBe(0);
  } finally {
    await Promise.all([maya.close(), daniel.close()]);
  }
});

test("[EMO-ACTIVE-067] redirected fake status check neutralizes the unverified Room", async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(90_000);
  if (!baseURL) throw new Error("An isolated loopback test URL is required.");
  const room = await setupRoom(browser, baseURL, "redirect_denial");
  const { page, maya, daniel, caseId, roomId, sourceId, sourceText } = room;
  let generationPosts = 0;
  try {
    await page.goto(`/rooms/${roomId}`);
    await installPendingProjection(page, roomId, sourceId);
    await page
      .getByLabel("Message the room")
      .fill("Fictional draft before redirect.");
    await page.route(`**/api/cases/${caseId}/interventions`, async (route) => {
      if (route.request().method() === "POST") generationPosts += 1;
      return route.continue();
    });
    await page.route(
      `**/api/cases/${caseId}/interventions/reconcile`,
      async (route) =>
        route.fulfill({ status: 302, headers: { location: "/local/session" } }),
    );
    const redirected = page.waitForResponse(
      (candidate) =>
        candidate.request().method() === "POST" &&
        new URL(candidate.url()).pathname ===
          `/api/cases/${caseId}/interventions/reconcile`,
    );
    await page.getByRole("button", { name: "Check AI response" }).click();
    expect((await redirected).status()).toBe(302);
    await expect(
      page.getByRole("heading", { name: "Reload this room to continue." }),
    ).toBeVisible();
    await expect(page.getByText(sourceText, { exact: true })).toHaveCount(0);
    await expect(page.getByLabel("Message the room")).toHaveCount(0);
    await expect(
      page.getByText("Fictional draft before redirect.", { exact: false }),
    ).toHaveCount(0);
    expect(generationPosts).toBe(0);
  } finally {
    await Promise.all([maya.close(), daniel.close()]);
  }
});

test("[EMO-ACTIVE-067] a delayed lifecycle denial requires a fresh authenticated Room", async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(90_000);
  if (!baseURL) throw new Error("An isolated loopback test URL is required.");
  const room = await setupRoom(browser, baseURL, "late_denial");
  const { page, maya, daniel, roomId, caseId, actorId, sourceId, sourceText } =
    room;
  let releaseDenial = () => {};
  const denialRelease = new Promise<void>((resolve) => {
    releaseDenial = resolve;
  });
  let heldDenial = false;
  let deliveredDenial = false;
  let generationPosts = 0;
  try {
    await page.goto(`/rooms/${roomId}`);
    await installPendingProjection(page, roomId, sourceId);
    await page.route(`**/api/cases/${caseId}/interventions`, async (route) => {
      if (route.request().method() === "POST") generationPosts += 1;
      return route.continue();
    });
    await page.route(
      `**/api/cases/${caseId}/interventions/reconcile`,
      async (route) => {
        expect(route.request().headers()["x-emorapy-expected-principal"]).toBe(
          actorId,
        );
        heldDenial = true;
        await denialRelease;
        await route.fulfill({
          status: 410,
          json: { error: { code: "case_closed" } },
        });
        deliveredDenial = true;
      },
    );
    await page.getByRole("button", { name: "Check AI response" }).click();
    await expect.poll(() => heldDenial).toBe(true);
    const continuation =
      "A newer fictional human message after the pending check.";
    await page.getByLabel("Message the room").fill(continuation);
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
        .getByText(continuation, { exact: true }),
    ).toBeVisible();
    await page
      .getByLabel("Message the room")
      .fill("A newer fictional unsent draft.");
    const draftKey = `emorapy:room-draft:v1:${actorId}:${roomId}`;
    await expect
      .poll(async () =>
        page.evaluate((key) => {
          const stored = window.sessionStorage.getItem(key);
          return stored ? JSON.parse(stored).text : null;
        }, draftKey),
      )
      .toBe("A newer fictional unsent draft.");
    releaseDenial();
    await expect.poll(() => deliveredDenial).toBe(true);
    await page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );
    await expect(
      page.getByRole("heading", { name: "Reload this room to continue." }),
    ).toBeVisible();
    await expect(page.getByLabel("Room messages", { exact: true })).toHaveCount(
      0,
    );
    await expect(page.getByLabel("Message the room")).toHaveCount(0);
    await page.getByRole("link", { name: "Reload room" }).click();
    await expect(page.getByText(sourceText, { exact: true })).toBeVisible();
    await expect(page.getByLabel("Message the room")).toHaveValue(
      "A newer fictional unsent draft.",
    );
    await expect(
      page
        .getByLabel("Room messages", { exact: true })
        .getByText(continuation, { exact: true }),
    ).toBeVisible();
    expect(generationPosts).toBe(0);
  } finally {
    releaseDenial();
    await Promise.all([maya.close(), daniel.close()]);
  }
});

test("[EMO-ACTIVE-067] fake pending checks never generate and retain the draft", async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(90_000);
  if (!baseURL) throw new Error("An isolated loopback test URL is required.");
  const room = await setupRoom(browser, baseURL, "controlled");
  const { page, maya, daniel, caseId, roomId, actorId, sourceId } = room;
  const draft = "Fictional unsent draft during the status check.";
  let projection: Projection = "fake_pending";
  let checkResult: State | "failed" | "malformed" = "pending";
  let checkPosts = 0;
  let generationPosts = 0;
  try {
    await page.goto(`/rooms/${roomId}`);
    await page.getByLabel("Message the room").fill(draft);
    await expect(
      page.getByRole("button", { name: "Resume AI response" }),
    ).toBeVisible();
    await page.route(
      (url) =>
        url.pathname === `/api/rooms/${roomId}` &&
        !url.searchParams.has("cursor"),
      async (route) => {
        if (route.request().method() !== "GET") return route.continue();
        const response = await route.fetch();
        expect(response.status()).toBe(200);
        const payload = await response.json();
        const source = payload.data.messages.find(
          (item: { id: string }) => item.id === sourceId,
        );
        expect(source).toBeTruthy();
        source.facilitatorRequestStatus =
          projection === "terminal"
            ? "delivery_unknown"
            : projection === "not_started"
              ? "not_started"
              : "pending";
        source.facilitatorRequestRecoverable = projection !== "terminal";
        if (projection === "fake_pending")
          source.facilitatorRequestCheckAvailable = true;
        else delete source.facilitatorRequestCheckAvailable;
        return route.fulfill({ response, json: payload });
      },
    );
    await page.route(`**/api/cases/${caseId}/interventions`, async (route) => {
      if (route.request().method() === "POST") generationPosts += 1;
      return route.continue();
    });
    await page.route(
      `**/api/cases/${caseId}/interventions/reconcile`,
      async (route) => {
        expect(route.request().method()).toBe("POST");
        expect(route.request().headers()["x-emorapy-expected-principal"]).toBe(
          actorId,
        );
        expect(route.request().postDataJSON()).toEqual({
          directMentionMessageId: sourceId,
        });
        checkPosts += 1;
        if (checkResult === "failed")
          return route.fulfill({
            status: 503,
            json: { error: { code: "retryable_failure" } },
          });
        if (checkResult === "malformed")
          return route.fulfill({
            status: 200,
            json: {
              data: { sourceMessageId: sourceId, state: "delivery_unknown" },
              meta: {
                schemaVersion: "v2",
                generatedAt: new Date().toISOString(),
              },
            },
          });
        if (checkResult === "delivery_unknown") projection = "terminal";
        return route.fulfill({
          status: 200,
          json: {
            data: { sourceMessageId: sourceId, state: checkResult },
            meta: {
              schemaVersion: "v1",
              generatedAt: new Date().toISOString(),
            },
          },
        });
      },
    );

    projection = "legacy_pending";
    await refreshRoom(page, roomId);
    await expect(
      page.getByRole("button", { name: "Resume AI response" }),
    ).toBeVisible();
    projection = "fake_pending";
    await refreshRoom(page, roomId);
    await expect(
      page.getByRole("button", { name: "Resume AI response" }),
    ).toHaveCount(0);
    const check = page.getByRole("button", { name: "Check AI response" });
    await expect(check).toBeVisible();
    await check.click();
    await expect.poll(() => checkPosts).toBe(1);
    await expect(page.getByLabel("AI response status")).toHaveAttribute(
      "data-ai-request-status",
      "pending",
    );
    await expect(check).toBeVisible();
    await expect(page.getByLabel("Message the room")).toHaveValue(draft);

    checkResult = "failed";
    await check.click();
    await expect.poll(() => checkPosts).toBe(2);
    await expect(check).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Resume AI response" }),
    ).toHaveCount(0);
    await expect(page.getByLabel("Message the room")).toHaveValue(draft);

    checkResult = "malformed";
    await check.click();
    await expect.poll(() => checkPosts).toBe(3);
    await expect(page.getByLabel("AI response status")).toHaveAttribute(
      "data-ai-request-status",
      "pending",
    );
    await expect(check).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Resume AI response" }),
    ).toHaveCount(0);
    await expect(page.getByLabel("Message the room")).toHaveValue(draft);

    checkResult = "delivery_unknown";
    await check.click();
    await expect.poll(() => checkPosts).toBe(4);
    await expect(page.getByLabel("AI response status")).toHaveAttribute(
      "data-ai-request-status",
      "delivery_unknown",
    );
    await expect(
      page.getByRole("button", { name: "Resume AI response" }),
    ).toHaveCount(0);
    await expect(page.getByLabel("Message the room")).toHaveValue(draft);
    expect(generationPosts).toBe(0);
  } finally {
    await Promise.all([maya.close(), daniel.close()]);
  }
});

test("[EMO-ACTIVE-067] an older same-version Room read cannot undo a confirmed fake claim check", async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(90_000);
  if (!baseURL) throw new Error("An isolated loopback test URL is required.");
  const room = await setupRoom(browser, baseURL, "same_version");
  const { page, maya, daniel, caseId, roomId, actorId, sourceId } = room;
  let projection: Projection = "fake_pending";
  let holdNextRead = false;
  let readHeld = false;
  let heldReadDelivered = false;
  let releaseRead = () => {};
  const readRelease = new Promise<void>((resolve) => {
    releaseRead = resolve;
  });
  let checkPosts = 0;
  let generationPosts = 0;
  try {
    await page.goto(`/rooms/${roomId}`);
    await page.route(
      (url) =>
        url.pathname === `/api/rooms/${roomId}` &&
        !url.searchParams.has("cursor"),
      async (route) => {
        if (route.request().method() !== "GET") return route.continue();
        const response = await route.fetch();
        expect(response.status()).toBe(200);
        const payload = await response.json();
        const source = payload.data.messages.find(
          (item: { id: string }) => item.id === sourceId,
        );
        expect(source).toBeTruthy();
        const wasPending = projection === "fake_pending";
        source.facilitatorRequestStatus = wasPending
          ? "pending"
          : "delivery_unknown";
        source.facilitatorRequestRecoverable = wasPending;
        source.facilitatorRequestCheckAvailable = wasPending;
        if (holdNextRead) {
          holdNextRead = false;
          expect(wasPending).toBe(true);
          readHeld = true;
          await readRelease;
          await route.fulfill({ response, json: payload });
          heldReadDelivered = true;
          return;
        }
        return route
          .fulfill({ response, json: payload })
          .catch(() => undefined);
      },
    );
    await page.route(`**/api/cases/${caseId}/interventions`, async (route) => {
      if (route.request().method() === "POST") generationPosts += 1;
      return route.continue();
    });
    await page.route(
      `**/api/cases/${caseId}/interventions/reconcile`,
      async (route) => {
        expect(route.request().headers()["x-emorapy-expected-principal"]).toBe(
          actorId,
        );
        expect(route.request().postDataJSON()).toEqual({
          directMentionMessageId: sourceId,
        });
        checkPosts += 1;
        projection = "terminal";
        return route.fulfill({
          status: 200,
          json: {
            data: { sourceMessageId: sourceId, state: "delivery_unknown" },
            meta: {
              schemaVersion: "v1",
              generatedAt: new Date().toISOString(),
            },
          },
        });
      },
    );
    await refreshRoom(page, roomId);
    await page.getByLabel("Message the room").fill("Fictional pending draft.");
    holdNextRead = true;
    await expect
      .poll(
        async () => {
          if (!readHeld)
            await page.evaluate(() => window.dispatchEvent(new Event("focus")));
          return readHeld;
        },
        { timeout: 5_000, intervals: [100] },
      )
      .toBe(true);
    const check = page.getByRole("button", { name: "Check AI response" });
    await expect(check).toBeVisible();
    await check.click();
    await expect.poll(() => checkPosts).toBe(1);
    await expect(page.getByLabel("AI response status")).toHaveAttribute(
      "data-ai-request-status",
      "delivery_unknown",
    );
    releaseRead();
    await expect.poll(() => heldReadDelivered).toBe(true);
    await page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );
    await expect(page.getByLabel("AI response status")).toHaveAttribute(
      "data-ai-request-status",
      "delivery_unknown",
    );
    await expect(
      page.getByRole("button", { name: "Resume AI response" }),
    ).toHaveCount(0);
    await expect(page.getByLabel("Message the room")).toHaveValue(
      "Fictional pending draft.",
    );
    expect(generationPosts).toBe(0);
  } finally {
    releaseRead();
    await Promise.all([maya.close(), daniel.close()]);
  }
});

test("[EMO-ACTIVE-067] a real held fake claim can be checked without another handoff", async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(90_000);
  if (!baseURL) throw new Error("An isolated loopback test URL is required.");
  if (process.env.MODEL_PROVIDER !== "fake")
    throw new Error("The fake runtime is required.");
  const database = parseTestDatabaseEnvironment(process.env);
  await attestTestDatabaseTarget(database.DATABASE_URL);
  const namespace = parseDemoSessionEnvironment(
    process.env,
  ).DEMO_FIXTURE_NAMESPACE;
  const pool = new Pool({ connectionString: database.DATABASE_URL });
  const room = await setupRoom(browser, baseURL, "real_held");
  const { page, maya, daniel, caseId, roomId, actorId, sourceId, savedRoom } =
    room;
  const locker = await pool.connect();
  let worker:
    | Promise<
        | { response: import("@playwright/test").APIResponse }
        | { error: unknown }
      >
    | undefined;
  let transactionHeld = false;
  let pageGenerationPosts = 0;
  try {
    await locker.query("begin");
    transactionHeld = true;
    const blocker = await locker.query<{ pid: number }>(
      "select pg_backend_pid() as pid",
    );
    await locker.query("lock table model_execution_receipts in share mode");
    worker = maya.request
      .post(`/api/cases/${caseId}/interventions`, {
        headers: { "Idempotency-Key": `${room.identity}_operation` },
        data: {
          directMentionMessageId: sourceId,
          expectedRoomVersion: savedRoom.roomVersion,
          expectedCharterVersion: savedRoom.charter.version,
        },
      })
      .then(
        (response) => ({ response }),
        (error: unknown) => ({ error }),
      );

    await expect
      .poll(async () => {
        const result = await pool.query<{
          blocked: boolean;
          status: string | null;
          claim_runtime: string | null;
        }>(
          `select exists (
          select 1 from pg_stat_activity
          where $1 = any(pg_blocking_pids(pid))
            and query ilike '%insert into "model_execution_receipts"%'
        ) as blocked,
        (select status::text from ai_interventions where fixture_namespace = $2 and case_id = $3 and direct_mention_message_id = $4) as status,
        (select direct_mention_claim_runtime from ai_interventions where fixture_namespace = $2 and case_id = $3 and direct_mention_message_id = $4) as claim_runtime`,
          [blocker.rows[0]!.pid, namespace, caseId, sourceId],
        );
        return result.rows[0];
      })
      .toMatchObject({
        blocked: true,
        status: "pending",
        claim_runtime: "local_fake_p1_v1",
      });

    await page.route(`**/api/cases/${caseId}/interventions`, async (route) => {
      if (route.request().method() === "POST") pageGenerationPosts += 1;
      return route.continue();
    });
    await page.goto(`/rooms/${roomId}`);
    await page
      .getByLabel("Message the room")
      .fill("Fictional unsent draft during a held worker.");
    await expect(page.getByLabel("AI response status")).toHaveAttribute(
      "data-ai-request-status",
      "pending",
    );
    await expect(
      page.getByRole("button", { name: "Resume AI response" }),
    ).toHaveCount(0);
    const changed = await pool.query(
      `update ai_interventions set started_at = date_trunc('milliseconds', now() - interval '30 seconds')
       where fixture_namespace = $1 and case_id = $2 and direct_mention_message_id = $3
         and status = 'pending' and direct_mention_claim_runtime = 'local_fake_p1_v1'`,
      [namespace, caseId, sourceId],
    );
    expect(changed.rowCount).toBe(1);
    const checked = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname ===
          `/api/cases/${caseId}/interventions/reconcile`,
    );
    await page.getByRole("button", { name: "Check AI response" }).click();
    const response = await checked;
    expect(response.status()).toBe(200);
    expect(response.request().headers()["x-emorapy-expected-principal"]).toBe(
      actorId,
    );
    expect((await response.json()).data).toMatchObject({
      sourceMessageId: sourceId,
      state: "delivery_unknown",
    });
    await expect(page.getByLabel("AI response status")).toHaveAttribute(
      "data-ai-request-status",
      "delivery_unknown",
    );
    await expect(page.getByLabel("Message the room")).toHaveValue(
      "Fictional unsent draft during a held worker.",
    );
    expect(pageGenerationPosts).toBe(0);

    await locker.query("commit");
    transactionHeld = false;
    const old = await worker;
    if ("error" in old) throw old.error;
    expect(old.response.status()).toBe(503);
    expect((await old.response.json()).error.code).toBe("delivery_unknown");
    const completed = await pool.query<{
      status: string;
      failure_kind: string;
      display_message_id: string | null;
      receipts: string;
    }>(
      `select i.status::text, i.failure_kind, i.display_message_id,
        (select count(*)::text from model_execution_receipts r where r.fixture_namespace = i.fixture_namespace and r.operation_id = i.id) as receipts
       from ai_interventions i where i.fixture_namespace = $1 and i.case_id = $2 and i.direct_mention_message_id = $3`,
      [namespace, caseId, sourceId],
    );
    expect(completed.rows).toEqual([
      expect.objectContaining({
        status: "withheld",
        failure_kind: "delivery_unknown",
        display_message_id: null,
        receipts: "1",
      }),
    ]);
    const latest = await maya.request.get(`/api/rooms/${roomId}`);
    expect(latest.status()).toBe(200);
    const readback = (await latest.json()).data as RoomReadModel;
    expect(
      readback.messages.filter(
        (item) => item.authorType === "shared_facilitator",
      ),
    ).toHaveLength(0);
    expect(pageGenerationPosts).toBe(0);
  } finally {
    if (transactionHeld) await locker.query("rollback");
    locker.release();
    if (worker) await worker;
    await Promise.all([maya.close(), daniel.close(), pool.end()]);
  }
});
