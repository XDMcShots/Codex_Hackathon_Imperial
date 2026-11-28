import { expect, test } from "@playwright/test";
import { Pool } from "pg";

import { attestTestDatabaseTarget } from "../../scripts/database/postgresql-major-attestation";
import { parseTestDatabaseEnvironment } from "../../src/server/config/database-environment";
import type { RoomReadModel } from "@/shared/contracts/room";

import {
  createActiveRoom,
  enableMention,
  startSession,
} from "./support/active-room";
import { openDetailsPath } from "./support/details-card";

for (const switchActor of [true, false]) {
  test(`[ACTIVE-075] Shared Frame ${switchActor ? "rejects a switched principal" : "accepts its mounted principal"}`, async ({
    browser,
    baseURL,
  }) => {
    test.setTimeout(90_000);
    if (!baseURL) throw new Error("An isolated loopback test URL is required.");
    const database = parseTestDatabaseEnvironment(process.env);
    await attestTestDatabaseTarget(database.DATABASE_URL);
    const pool = new Pool({ connectionString: database.DATABASE_URL });
    const maya = await browser.newContext({
      baseURL,
      viewport: { width: 390, height: 844 },
    });
    const daniel = await browser.newContext({ baseURL });
    const observer = await browser.newContext({ baseURL });
    const page = await maya.newPage();
    const partner = await daniel.newPage();
    const observerPage = await observer.newPage();
    try {
      await Promise.all([
        startSession(page, "Maya"),
        startSession(partner, "Daniel"),
        startSession(observerPage, "Maya"),
      ]);
      const identity = `frame_actor_${switchActor}_${Date.now()}`;
      const { caseId } = await createActiveRoom(maya, daniel, identity);
      const roomId = await enableMention(maya, daniel, caseId, identity);
      const mayaId = (await (await observer.request.get("/api/me")).json()).data
        .id as string;
      const danielId = (await (await daniel.request.get("/api/me")).json()).data
        .id as string;
      expect(mayaId).not.toBe(danielId);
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
      const draft = "Fictional unsent draft for the Shared Frame actor check.";
      await page.getByLabel("Message the room").fill(draft);
      await openDetailsPath(
        page,
        "Context & AI settings",
        "Emorapy in this Room",
        "What a shared summary uses",
      );
      const button = page.getByRole("button", {
        name: "Prepare a shared summary",
      });
      await expect(button).toBeEnabled();
      if (switchActor) {
        const switched = await maya.request.post("/api/demo/session", {
          data: { fictionalPrincipalKey: "daniel" },
        });
        expect(switched.status()).toBe(200);
        expect((await (await maya.request.get("/api/me")).json()).data.id).toBe(
          danielId,
        );
        // Keep the old page mounted and prevent a separate head read from
        // observing the changed session before the action being investigated.
        await page.route(
          (url) =>
            url.pathname === `/api/rooms/${roomId}` &&
            !url.searchParams.has("cursor"),
          async (route) => {
            if (route.request().method() !== "GET") return route.continue();
            return route.fulfill({
              status: 503,
              json: { error: { code: "internal_failure" } },
            });
          },
        );
      }
      let framePosts = 0;
      page.on("request", (request) => {
        if (
          request.method() === "POST" &&
          new URL(request.url()).pathname === `/api/cases/${caseId}/frames/runs`
        )
          framePosts += 1;
      });
      const responsePromise = page.waitForResponse(
        (response) =>
          response.request().method() === "POST" &&
          new URL(response.url()).pathname ===
            `/api/cases/${caseId}/frames/runs`,
      );
      await button.click();
      const response = await responsePromise;
      const payload = response.status() === 200 ? await response.json() : null;
      const runs = await pool.query<{
        id: string;
        actor_user_id: string;
        status: string;
        created_by_user_id: string;
      }>(
        `select r.id, r.actor_user_id, r.status, m.created_by_user_id
         from shared_frame_runs r join decision_core_manifests m on m.id = r.manifest_id
         where r.case_id = $1 and r.fixture_namespace = $2`,
        [caseId, database.DEMO_FIXTURE_NAMESPACE],
      );
      const operationId = payload?.receipt?.operationId as string | undefined;
      const receipts = operationId
        ? await pool.query<{
            provider: string;
            attempt_number: number | null;
            result_class: string;
          }>(
            "select provider, attempt_number, result_class from model_execution_receipts where operation_id = $1 and fixture_namespace = $2",
            [operationId, database.DEMO_FIXTURE_NAMESPACE],
          )
        : { rows: [] };
      const readback = await observer.request.get(`/api/rooms/${roomId}`);
      expect(readback.status()).toBe(200);
      const observed = (await readback.json()).data as RoomReadModel;
      console.log(
        JSON.stringify({
          switchActor,
          mountedActor: mayaId,
          currentActor: switchActor ? danielId : mayaId,
          status: response.status(),
          expectedHeader:
            response.request().headers()["x-emorapy-expected-principal"] ??
            null,
          receipt: payload?.receipt ?? null,
          runs: runs.rows,
          receipts: receipts.rows,
          frameId: observed.sharedFrame?.id ?? null,
        }),
      );
      if (switchActor) {
        expect.soft(response.status()).toBe(401);
        expect.soft(runs.rows).toHaveLength(0);
        expect.soft(observed.sharedFrame).toBeNull();
        expect.soft(framePosts).toBe(1);
        await expect(
          page.getByRole("heading", { name: "Reload this room to continue." }),
        ).toBeVisible();
        expect(
          response.request().headers()["x-emorapy-expected-principal"],
        ).toBe(mayaId);
      } else {
        expect(response.status()).toBe(200);
        expect(payload?.receipt).toMatchObject({
          commandType: "shared_frame.generate",
          targetId: caseId,
          idempotencyStatus: "created",
        });
        expect(runs.rows).toHaveLength(1);
        expect(runs.rows[0]).toMatchObject({
          id: operationId,
          actor_user_id: mayaId,
          created_by_user_id: mayaId,
        });
        expect(
          receipts.rows.filter((row) => row.attempt_number !== null),
        ).toEqual([
          { provider: "fake", attempt_number: 1, result_class: "completed" },
        ]);
        expect(observed.sharedFrame?.id).toBe(payload.data.frame.id);
        await expect(page.getByLabel("Message the room")).toHaveValue(draft);
      }
    } finally {
      await Promise.all([
        maya.close(),
        daniel.close(),
        observer.close(),
        pool.end(),
      ]);
    }
  });
}

test("[ACTIVE-075] an observed account denial fences a delayed saved Frame response", async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(90_000);
  if (!baseURL) throw new Error("An isolated loopback test URL is required.");
  const maya = await browser.newContext({
    baseURL,
    viewport: { width: 390, height: 844 },
  });
  const daniel = await browser.newContext({ baseURL });
  const page = await maya.newPage();
  const partner = await daniel.newPage();
  let release = () => {};
  let markSaved = () => {};
  const saved = new Promise<void>((resolve) => {
    markSaved = resolve;
  });
  const responseRelease = new Promise<void>((resolve) => {
    release = resolve;
  });
  try {
    await Promise.all([
      startSession(page, "Maya"),
      startSession(partner, "Daniel"),
    ]);
    const identity = `frame_late_denial_${Date.now()}`;
    const { caseId } = await createActiveRoom(maya, daniel, identity);
    const roomId = await enableMention(maya, daniel, caseId, identity);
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
    await openDetailsPath(
      page,
      "Context & AI settings",
      "Emorapy in this Room",
      "What a shared summary uses",
    );
    const button = page.getByRole("button", {
      name: "Prepare a shared summary",
    });
    await expect(button).toBeEnabled();
    let postCount = 0;
    let headReadsAfterDenial = 0;
    let denied = false;
    page.on("request", (request) => {
      const url = new URL(request.url());
      if (
        request.method() === "POST" &&
        url.pathname === `/api/cases/${caseId}/frames/runs`
      )
        postCount += 1;
      if (
        denied &&
        request.method() === "GET" &&
        url.pathname === `/api/rooms/${roomId}` &&
        !url.searchParams.has("cursor")
      )
        headReadsAfterDenial += 1;
    });
    await page.route(`**/api/cases/${caseId}/frames/runs`, async (route) => {
      if (route.request().method() !== "POST") return route.continue();
      const result = await route.fetch();
      expect(result.status()).toBe(200);
      markSaved();
      await responseRelease;
      await route.fulfill({ response: result }).catch(() => undefined);
    });
    await button.click();
    await saved;
    expect(
      (
        await maya.request.post("/api/demo/session", {
          data: { fictionalPrincipalKey: "daniel" },
        })
      ).status(),
    ).toBe(200);
    await openDetailsPath(page, "Room settings");
    await page.getByRole("button", { name: "Refresh messages" }).click();
    await expect(
      page.getByRole("heading", { name: "Reload this room to continue." }),
    ).toBeVisible();
    denied = true;
    const lateResponse = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname === `/api/cases/${caseId}/frames/runs`,
    );
    release();
    expect((await lateResponse).status()).toBe(200);
    await page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );
    await expect(
      page.getByRole("heading", { name: "Reload this room to continue." }),
    ).toBeVisible();
    expect(postCount).toBe(1);
    expect(headReadsAfterDenial).toBe(0);
  } finally {
    release();
    await Promise.all([maya.close(), daniel.close()]);
  }
});
