import { expect, test, type Page } from "@playwright/test";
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

async function installQuietEventSource(page: Page) {
  await page.addInitScript(() => {
    class HeldEventSource extends EventTarget {
      static readonly OPEN = 1;
      readyState = 0;
      onopen: ((event: Event) => void) | null = null;
      onerror = null;
      constructor() {
        super();
        window.setTimeout(() => {
          if (this.readyState !== 0) return;
          this.readyState = HeldEventSource.OPEN;
          this.onopen?.(new Event("open"));
        }, 0);
      }
      close() {
        this.readyState = 2;
      }
    }
    Object.defineProperty(window, "EventSource", {
      value: HeldEventSource,
    });
  });
}

for (const switched of [true, false]) {
  test(`[ACTIVE-074] a ${switched ? "switched" : "same"} principal requests a Room charter reduction`, async ({
    browser,
    baseURL,
  }) => {
    test.setTimeout(120_000);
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
    try {
      await Promise.all([
        startSession(page, "Maya"),
        startSession(await daniel.newPage(), "Daniel"),
        startSession(await observer.newPage(), "Maya"),
      ]);
      const identity = `charter_switch_${switched}_${Date.now()}`;
      const { caseId } = await createActiveRoom(maya, daniel, identity);
      const roomId = await enableMention(maya, daniel, caseId, identity);
      const mayaId = (await (await observer.request.get("/api/me")).json()).data
        .id as string;
      const danielId = (await (await daniel.request.get("/api/me")).json()).data
        .id as string;
      expect(mayaId).not.toBe(danielId);
      const before = (
        await (await observer.request.get(`/api/rooms/${roomId}`)).json()
      ).data as RoomReadModel;
      expect(before.charter.mode).toBe("mention");
      await installQuietEventSource(page);
      await page.goto(`/rooms/${roomId}`);
      await page
        .getByLabel("Message the room")
        .fill("FICTIONAL_UNSENT_CHARTER_DRAFT");
      const storageKey = `emorapy:room-draft:v1:${mayaId}:${roomId}`;
      await expect
        .poll(() =>
          page.evaluate(
            (key) => JSON.parse(sessionStorage.getItem(key) ?? "null")?.text,
            storageKey,
          ),
        )
        .toBe("FICTIONAL_UNSENT_CHARTER_DRAFT");
      await openDetailsPath(
        page,
        "Context & AI settings",
        "Emorapy in this Room",
      );
      const ledger = page.getByRole("region", {
        name: "What Emorapy can do here",
      });
      await ledger.getByLabel("Setting").selectOption("listen");
      const submit = ledger.getByRole("button", {
        name: "Propose this change",
      });
      await expect(submit).toBeEnabled();
      if (switched) {
        expect(
          (
            await maya.request.post("/api/demo/session", {
              data: { fictionalPrincipalKey: "daniel" },
            })
          ).status(),
        ).toBe(200);
        expect((await (await maya.request.get("/api/me")).json()).data.id).toBe(
          danielId,
        );
      }
      const received = page.waitForResponse(
        (response) =>
          response.request().method() === "POST" &&
          new URL(response.url()).pathname === `/api/rooms/${roomId}/charters`,
      );
      await submit.click();
      const response = await received;
      const payload = response.status() === 200 ? await response.json() : null;
      const after = (
        await (await observer.request.get(`/api/rooms/${roomId}`)).json()
      ).data as RoomReadModel;
      let receiptActor: string | null = null;
      if (payload?.receipt?.operationId) {
        const receipt = await pool.query<{ actor_user_id: string }>(
          "select actor_user_id from operation_receipts where id = $1",
          [payload.receipt.operationId],
        );
        receiptActor = receipt.rows[0]?.actor_user_id ?? null;
      }
      console.log(
        JSON.stringify({
          switched,
          expectedActor: mayaId,
          currentActor: switched ? danielId : mayaId,
          requestExpectedActor:
            response.request().headers()["x-emorapy-expected-principal"] ??
            null,
          status: response.status(),
          receiptActor,
          beforeMode: before.charter.mode,
          afterMode: after.charter.mode,
          afterProposer: after.charter.proposerUserId,
        }),
      );
      if (switched) {
        expect.soft(response.status()).toBe(401);
        expect.soft(receiptActor).not.toBe(danielId);
        expect.soft(after.charter.mode).toBe("mention");
        expect.soft(after.roomVersion).toBe(before.roomVersion);
        await expect(
          page.getByRole("heading", { name: "Reload this room to continue." }),
        ).toBeVisible();
        expect(
          await page.evaluate(
            (key) => JSON.parse(sessionStorage.getItem(key) ?? "null")?.text,
            storageKey,
          ),
        ).toBe("FICTIONAL_UNSENT_CHARTER_DRAFT");
      } else {
        expect(response.status()).toBe(200);
        expect(after.charter.mode).toBe("listen");
        expect(after.charter.proposerUserId).toBe(mayaId);
        expect(receiptActor).toBe(mayaId);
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

test("[ACTIVE-074] the other participant can approve an exact pending increase", async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(120_000);
  if (!baseURL) throw new Error("An isolated loopback test URL is required.");
  const maya = await browser.newContext({ baseURL });
  const daniel = await browser.newContext({
    baseURL,
    viewport: { width: 390, height: 844 },
  });
  const observer = await browser.newContext({ baseURL });
  const page = await daniel.newPage();
  try {
    await Promise.all([
      startSession(await maya.newPage(), "Maya"),
      startSession(page, "Daniel"),
      startSession(await observer.newPage(), "Maya"),
    ]);
    const identity = `charter_decision_${Date.now()}`;
    const { caseId } = await createActiveRoom(maya, daniel, identity);
    const initial = (
      await (await maya.request.get(`/api/cases/${caseId}/room`)).json()
    ).data as RoomReadModel;
    const proposed = await maya.request.post(
      `/api/rooms/${initial.roomId}/charters`,
      {
        headers: { "Idempotency-Key": `${identity}_proposal` },
        data: {
          mode: "mention",
          triggerIds: [],
          expectedRoomVersion: initial.roomVersion,
          expectedEffectiveCharterVersion: initial.charter.version,
          expectedPendingCharterVersion: null,
        },
      },
    );
    expect(proposed.status()).toBe(200);
    const pending = (await proposed.json()).data as RoomReadModel;
    if (!pending.pendingCharter) throw new Error("Expected a pending charter.");
    const danielId = (await (await daniel.request.get("/api/me")).json()).data
      .id as string;
    await installQuietEventSource(page);
    await page.goto(`/rooms/${initial.roomId}`);
    await page.getByLabel("Message the room").fill("FICTIONAL_DECISION_DRAFT");
    await openDetailsPath(
      page,
      "Context & AI settings",
      "Emorapy in this Room",
    );
    const ledger = page.getByRole("region", {
      name: "What Emorapy can do here",
    });
    const received = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname ===
          `/api/rooms/${initial.roomId}/charters/${pending.pendingCharter!.version}/decisions`,
    );
    await ledger.getByRole("button", { name: "Approve this change" }).click();
    const response = await received;
    expect(response.status()).toBe(200);
    expect(response.request().headers()["x-emorapy-expected-principal"]).toBe(
      danielId,
    );
    const after = (
      await (await observer.request.get(`/api/rooms/${initial.roomId}`)).json()
    ).data as RoomReadModel;
    expect(after.charter.mode).toBe("mention");
    expect(after.pendingCharter).toBeNull();
    await expect(page.getByLabel("Message the room")).toHaveValue(
      "FICTIONAL_DECISION_DRAFT",
    );
  } finally {
    await Promise.all([maya.close(), daniel.close(), observer.close()]);
  }
});

test("[ACTIVE-074] an action-specific charter 403 does not deny the Room", async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(120_000);
  if (!baseURL) throw new Error("An isolated loopback test URL is required.");
  const maya = await browser.newContext({
    baseURL,
    viewport: { width: 390, height: 844 },
  });
  const daniel = await browser.newContext({ baseURL });
  const page = await maya.newPage();
  try {
    await Promise.all([
      startSession(page, "Maya"),
      startSession(await daniel.newPage(), "Daniel"),
    ]);
    const identity = `charter_403_${Date.now()}`;
    const { caseId } = await createActiveRoom(maya, daniel, identity);
    const roomId = await enableMention(maya, daniel, caseId, identity);
    await installQuietEventSource(page);
    await page.goto(`/rooms/${roomId}`);
    await page.getByLabel("Message the room").fill("FICTIONAL_403_DRAFT");
    await openDetailsPath(
      page,
      "Context & AI settings",
      "Emorapy in this Room",
    );
    const ledger = page.getByRole("region", {
      name: "What Emorapy can do here",
    });
    await ledger.getByLabel("Setting").selectOption("listen");
    await page.route(`**/api/rooms/${roomId}/charters`, async (route) => {
      if (route.request().method() !== "POST") return route.continue();
      await route.fulfill({
        status: 403,
        contentType: "application/json",
        body: JSON.stringify({
          error: {
            code: "forbidden",
            message: "This setting change is unavailable.",
          },
        }),
      });
    });
    await ledger.getByRole("button", { name: "Propose this change" }).click();
    await expect(
      ledger.getByText("This setting change is unavailable."),
    ).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "Reload this room to continue." }),
    ).toHaveCount(0);
    await expect(page.getByLabel("Message the room")).toHaveValue(
      "FICTIONAL_403_DRAFT",
    );
  } finally {
    await Promise.all([maya.close(), daniel.close()]);
  }
});

test("[ACTIVE-074] a late successful charter response cannot undo an observed principal denial", async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(120_000);
  if (!baseURL) throw new Error("An isolated loopback test URL is required.");
  const maya = await browser.newContext({
    baseURL,
    viewport: { width: 390, height: 844 },
  });
  const daniel = await browser.newContext({ baseURL });
  const observer = await browser.newContext({ baseURL });
  const page = await maya.newPage();
  let release = () => {};
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  let markCommitted = () => {};
  const committed = new Promise<void>((resolve) => {
    markCommitted = resolve;
  });
  try {
    await Promise.all([
      startSession(page, "Maya"),
      startSession(await daniel.newPage(), "Daniel"),
      startSession(await observer.newPage(), "Maya"),
    ]);
    const identity = `charter_late_${Date.now()}`;
    const { caseId } = await createActiveRoom(maya, daniel, identity);
    const roomId = await enableMention(maya, daniel, caseId, identity);
    const mayaId = (await (await observer.request.get("/api/me")).json()).data
      .id as string;
    const danielId = (await (await daniel.request.get("/api/me")).json()).data
      .id as string;
    await installQuietEventSource(page);
    await page.goto(`/rooms/${roomId}`);
    await page
      .getByLabel("Message the room")
      .fill("FICTIONAL_LATE_CHARTER_DRAFT");
    const storageKey = `emorapy:room-draft:v1:${mayaId}:${roomId}`;
    await expect
      .poll(() =>
        page.evaluate(
          (key) => JSON.parse(sessionStorage.getItem(key) ?? "null")?.text,
          storageKey,
        ),
      )
      .toBe("FICTIONAL_LATE_CHARTER_DRAFT");
    await openDetailsPath(
      page,
      "Context & AI settings",
      "Emorapy in this Room",
    );
    const ledger = page.getByRole("region", {
      name: "What Emorapy can do here",
    });
    await ledger.getByLabel("Setting").selectOption("listen");
    let posts = 0;
    await page.route(`**/api/rooms/${roomId}/charters`, async (route) => {
      if (route.request().method() !== "POST") return route.continue();
      posts += 1;
      const actual = await route.fetch();
      expect(actual.status()).toBe(200);
      markCommitted();
      await released;
      await route.fulfill({ response: actual });
    });
    const responsePromise = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname === `/api/rooms/${roomId}/charters`,
    );
    await ledger.getByRole("button", { name: "Propose this change" }).click();
    await committed;
    expect(
      (
        await maya.request.post("/api/demo/session", {
          data: { fictionalPrincipalKey: "daniel" },
        })
      ).status(),
    ).toBe(200);
    expect((await (await maya.request.get("/api/me")).json()).data.id).toBe(
      danielId,
    );
    await openDetailsPath(page, "Room settings");
    await page.getByRole("button", { name: "Refresh messages" }).click();
    await expect(
      page.getByRole("heading", { name: "Reload this room to continue." }),
    ).toBeVisible();
    release();
    expect((await responsePromise).status()).toBe(200);
    await page.evaluate(
      () =>
        new Promise<void>((resolve) => requestAnimationFrame(() => resolve())),
    );
    await expect(
      page.getByRole("heading", { name: "Reload this room to continue." }),
    ).toBeVisible();
    await expect(page.getByLabel("Message the room")).toHaveCount(0);
    expect(
      await page.evaluate(
        (key) => JSON.parse(sessionStorage.getItem(key) ?? "null")?.text,
        storageKey,
      ),
    ).toBe("FICTIONAL_LATE_CHARTER_DRAFT");
    const after = (
      await (await observer.request.get(`/api/rooms/${roomId}`)).json()
    ).data as RoomReadModel;
    expect(after.charter.mode).toBe("listen");
    expect(after.charter.proposerUserId).toBe(mayaId);
    expect(posts).toBe(1);
  } finally {
    release();
    await Promise.all([maya.close(), daniel.close(), observer.close()]);
  }
});
