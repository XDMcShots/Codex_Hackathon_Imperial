import { expect } from "@playwright/test";
import { Pool } from "pg";

import { test } from "./support/isolated-fictional-app";
import type { RoomReadModel } from "@/shared/contracts/room";
import { createActiveRoom, startSession } from "./support/active-room";
import { openDetailsPath } from "./support/details-card";

for (const scenario of ["switch", "same-actor"] as const) {
  test(`[closure] mounted principal ${scenario}`, async ({
    browser,
    isolatedFixture,
  }) => {
    test.setTimeout(120_000);
    const { origin: baseURL, databaseUrl, namespace } = isolatedFixture;
    if (
      !baseURL ||
      process.env.APP_ENV !== "test" ||
      process.env.MODEL_PROVIDER !== "fake"
    )
      throw new Error("Isolated fictional test profile required.");
    const pool = new Pool({ connectionString: databaseUrl });
    const maya = await browser.newContext({ baseURL });
    const independentMaya = await browser.newContext({ baseURL });
    const daniel = await browser.newContext({ baseURL });
    const page = await maya.newPage();
    let holdAuthorityReads = false;
    let releaseAuthorityReads = () => {};
    const authorityGate = new Promise<void>((resolve) => {
      releaseAuthorityReads = resolve;
    });
    try {
      await Promise.all([
        startSession(page, "Maya"),
        startSession(await independentMaya.newPage(), "Maya"),
        startSession(await daniel.newPage(), "Daniel"),
      ]);
      const mayaId = (
        await (await independentMaya.request.get("/api/me")).json()
      ).data.id;
      const danielId = (await (await daniel.request.get("/api/me")).json()).data
        .id;
      expect(mayaId).not.toBe(danielId);
      const identity = `closure_switch_${scenario}_${Date.now()}`;
      const { caseId } = await createActiveRoom(maya, daniel, identity);
      const initial = (
        await (await maya.request.get(`/api/cases/${caseId}/room`)).json()
      ).data as RoomReadModel;
      await page.route(
        (url) =>
          url.pathname === `/api/rooms/${initial.roomId}` ||
          url.pathname ===
            `/api/relationships/${initial.relationshipId}/lifecycle`,
        async (route) => {
          if (route.request().method() !== "GET") return route.continue();
          const response = await route.fetch();
          if (holdAuthorityReads) await authorityGate;
          await route.fulfill({ response });
        },
      );
      const message = await maya.request.post(
        `/api/rooms/${initial.roomId}/messages`,
        {
          headers: {
            "Idempotency-Key": `${identity}_message`,
            "X-Emorapy-Expected-Principal": mayaId,
          },
          data: {
            text: "Fictional shared closure history.",
            clientMessageId: crypto.randomUUID(),
            expectedRoomVersion: initial.roomVersion,
            facilitatorRequested: false,
          },
        },
      );
      expect(message.status()).toBe(200);
      await page.addInitScript(() => {
        // Isolate the command's principal fence. A real stream can detect the
        // switched cookie first and disable the button before its POST exists.
        class OpenEventSource extends EventTarget {
          readyState = 0;
          onmessage: ((event: MessageEvent) => void) | null = null;
          onopen: ((event: Event) => void) | null = null;
          onerror: ((event: Event) => void) | null = null;
          constructor() {
            super();
            queueMicrotask(() => {
              if (this.readyState === 2) return;
              this.readyState = 1;
              this.onopen?.(new Event("open"));
              this.dispatchEvent(new Event("open"));
            });
          }
          close() {
            this.readyState = 2;
          }
        }
        Object.defineProperty(window, "EventSource", {
          value: OpenEventSource,
        });
        const counts = {
          focus: 0,
          visibilitychange: 0,
          pageshow: 0,
          popstate: 0,
        };
        Object.assign(window, { closureGuardEvents: counts });
        for (const name of ["focus", "pageshow", "popstate"] as const)
          window.addEventListener(name, () => counts[name]++);
        document.addEventListener(
          "visibilitychange",
          () => counts.visibilitychange++,
        );
      });
      await page.bringToFront();
      await page.goto(`/rooms/${initial.roomId}`);
      await expect(page.locator("html")).toHaveAttribute(
        "data-authenticated-page-freshness-ready",
        "true",
      );
      await expect(
        page.locator('[role="status"][data-state="live"]'),
      ).toHaveCount(1);
      const draft = "Fictional unsent closure draft.";
      const draftKey = `emorapy:room-draft:v1:${mayaId}:${initial.roomId}`;
      await page.getByLabel("Message the room").fill(draft);
      const storedDraft = () =>
        page.evaluate(
          (key) => JSON.parse(sessionStorage.getItem(key) ?? "null")?.text,
          draftKey,
        );
      await expect.poll(storedDraft).toBe(draft);
      await openDetailsPath(
        page,
        "Room settings",
        "Pause, close, or unlink",
        "Close this shared case",
      );
      await page.getByRole("button", { name: "Close shared case" }).click();
      const confirm = page.getByRole("button", {
        name: "Close for both of us",
      });
      await expect(confirm).toBeVisible();
      const guard = () =>
        page.evaluate(() => ({
          ...(
            window as unknown as { closureGuardEvents: Record<string, number> }
          ).closureGuardEvents,
        }));
      const beforeGuard = await guard();
      let guardRequests = 0;
      page.on("request", (request) => {
        if (new URL(request.url()).pathname === "/api/me") guardRequests++;
      });
      if (scenario === "switch") {
        // Exercise the closure command's principal fence before independent
        // Room/lifecycle reads can revoke this mounted view. Keep real responses.
        holdAuthorityReads = true;
        const switched = await maya.request.post("/api/demo/session", {
          data: { fictionalPrincipalKey: "daniel" },
        });
        expect(switched.status()).toBe(200);
      }
      const currentId = (await (await maya.request.get("/api/me")).json()).data
        .id;
      expect(currentId).toBe(scenario === "switch" ? danielId : mayaId);
      expect(await guard()).toEqual(beforeGuard);
      expect(guardRequests).toBe(0);
      await expect(confirm).toBeEnabled();
      await expect(page.getByLabel("Message the room")).toBeVisible();
      const path = `/api/cases/${caseId}/closure`;
      const responsePromise = page.waitForResponse(
        (response) =>
          response.request().method() === "POST" &&
          new URL(response.url()).pathname === path,
      );
      await confirm.click();
      const response = await responsePromise;
      holdAuthorityReads = false;
      releaseAuthorityReads();
      const key = response.request().headers()["idempotency-key"];
      expect(key).toBeTruthy();
      expect(response.request().headers()["x-emorapy-expected-principal"]).toBe(
        mayaId,
      );
      await expect.poll(storedDraft).toBe(draft);
      const receipts = await pool.query(
        "select id, actor_user_id from operation_receipts where fixture_namespace = $1 and command_type = 'case.close' and idempotency_key = $2",
        [namespace, key],
      );
      const db = await pool.query(
        `SELECT c.status, c.version, cc.id AS closure_id, r.actor_user_id, r.id AS operation_id, r.command_type, r.idempotency_key
        FROM repair_cases c LEFT JOIN case_closures cc ON cc.case_id = c.id AND cc.fixture_namespace = c.fixture_namespace
        LEFT JOIN operation_receipts r ON r.id = cc.operation_id AND r.fixture_namespace = c.fixture_namespace
        WHERE c.fixture_namespace = $1 AND c.id = $2`,
        [namespace, caseId],
      );
      expect(db.rowCount).toBe(1);
      const mayaRoom = await independentMaya.request.get(
        `/api/rooms/${initial.roomId}`,
      );
      const danielRoom = await daniel.request.get(
        `/api/rooms/${initial.roomId}`,
      );
      expect(mayaRoom.status()).toBe(200);
      expect(danielRoom.status()).toBe(200);
      const mayaAfter = (await mayaRoom.json()).data as RoomReadModel;
      const danielAfter = (await danielRoom.json()).data as RoomReadModel;
      const mayaClosure = await independentMaya.request.get(
        `/api/cases/${caseId}/closure`,
      );
      const danielClosure = await daniel.request.get(
        `/api/cases/${caseId}/closure`,
      );
      if (response.status() === 200) {
        const receipt = (await response.json()).receipt;
        expect(db.rows[0]).toMatchObject({
          status: "closed",
          actor_user_id: currentId,
          command_type: "case.close",
          operation_id: receipt.operationId,
          closure_id: receipt.targetId,
          idempotency_key: key,
        });
        expect(mayaAfter.interaction).toBe("read_only");
        expect(danielAfter.interaction).toBe("read_only");
        expect(mayaAfter.readOnlyReason).toBe("case_closed");
        expect(danielAfter.readOnlyReason).toBe("case_closed");
        expect(mayaClosure.status()).toBe(200);
        expect(danielClosure.status()).toBe(200);
        expect(receipts.rows).toMatchObject([
          { id: receipt.operationId, actor_user_id: mayaId },
        ]);
      }
      console.log(
        JSON.stringify({
          scenario,
          mountedActor: mayaId,
          sessionActor: currentId,
          status: response.status(),
          expectedPrincipalHeader:
            response.request().headers()["x-emorapy-expected-principal"] ??
            null,
          caseStatus: db.rows[0].status,
          receiptActor: db.rows[0].actor_user_id,
          closureId: db.rows[0].closure_id,
          mayaInteraction: mayaAfter.interaction,
          danielInteraction: danielAfter.interaction,
          guardRequests,
        }),
      );
      if (scenario === "switch") {
        expect(response.status()).toBe(401);
        expect(db.rows[0].status).not.toBe("closed");
        expect(db.rows[0].closure_id).toBeNull();
        expect(receipts.rowCount).toBe(0);
        expect(mayaAfter.interaction).toBe("active");
        expect(danielAfter.interaction).toBe("active");
        expect(mayaClosure.status()).toBe(404);
        expect(danielClosure.status()).toBe(404);
        await expect(
          page.getByRole("heading", {
            name: /reload this room to continue|sign in to continue/i,
          }),
        ).toBeVisible();
      } else {
        expect(response.status()).toBe(200);
        expect(db.rows[0].actor_user_id).toBe(mayaId);
      }
    } finally {
      releaseAuthorityReads();
      await Promise.all([
        maya.close(),
        independentMaya.close(),
        daniel.close(),
        pool.end(),
      ]);
    }
  });
}
