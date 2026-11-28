import { expect, test } from "@playwright/test";
import { Pool } from "pg";
import { attestTestDatabaseTarget } from "../../scripts/database/postgresql-major-attestation";
import { parseTestDatabaseEnvironment } from "@/server/config/database-environment";
import type { RoomReadModel } from "@/shared/contracts/room";
import { createActiveRoom, startSession } from "./support/active-room";
import { openDetailsPath } from "./support/details-card";

test("[ACTIVE-088] switched principal cannot receive partner safety check after conflict", async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(90_000);
  if (
    !baseURL ||
    process.env.APP_ENV !== "test" ||
    process.env.MODEL_PROVIDER !== "fake"
  )
    throw new Error("isolated fake required");
  const db = parseTestDatabaseEnvironment(process.env);
  await attestTestDatabaseTarget(db.DATABASE_URL);
  const pool = new Pool({ connectionString: db.DATABASE_URL });
  const maya = await browser.newContext({ baseURL });
  const daniel = await browser.newContext({ baseURL });
  const observer = await browser.newContext({ baseURL });
  const page = await maya.newPage();
  try {
    await Promise.all([
      startSession(page, "Maya"),
      startSession(await daniel.newPage(), "Daniel"),
      startSession(await observer.newPage(), "Maya"),
    ]);
    const identity = `safety_private_read_${Date.now()}`;
    const { caseId } = await createActiveRoom(maya, daniel, identity);
    const room = (
      await (await observer.request.get(`/api/cases/${caseId}/room`)).json()
    ).data as RoomReadModel;
    const mayaId = (await (await observer.request.get("/api/me")).json()).data
      .id as string;
    const danielId = (await (await daniel.request.get("/api/me")).json()).data
      .id as string;
    const initial = await daniel.request.get(`/api/cases/${caseId}/safety`);
    expect(initial.status()).toBe(200);
    const open = await daniel.request.post(
      `/api/cases/${caseId}/safety/checks`,
      {
        headers: { "Idempotency-Key": `${identity}_daniel_check` },
        data: { expectedCaseVersion: (await initial.json()).data.caseVersion },
      },
    );
    expect(open.status()).toBe(200);
    const created = (await open.json()).data;
    expect(created.state).toBe("private_check");
    expect(created.check.id).toBeTruthy();
    const mayaInitial = await observer.request.get(
      `/api/cases/${caseId}/safety`,
    );
    expect(mayaInitial.status()).toBe(200);
    expect((await mayaInitial.json()).data).toMatchObject({
      state: "ordinary_flow",
      check: null,
    });
    const before = await pool.query(
      "select id, owner_user_id, current_status from safety_holds where fixture_namespace = $1 and case_id = $2",
      [db.DEMO_FIXTURE_NAMESPACE, caseId],
    );
    expect(before.rows).toMatchObject([
      {
        id: created.check.id,
        owner_user_id: danielId,
        current_status: "private_check",
      },
    ]);
    await page.addInitScript(() => {
      class OpenEventSource extends EventTarget {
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
      Object.defineProperty(window, "EventSource", { value: OpenEventSource });
    });
    await page.goto(`/rooms/${room.roomId}`);
    await openDetailsPath(
      page,
      "Room settings",
      "Safety & private exit",
      "Private support and shared safety",
    );
    const button = page.getByRole("button", { name: "Open private check" });
    await expect(button).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "Before you decide" }),
    ).toHaveCount(0);
    let meChecks = 0;
    page.on("request", (request) => {
      if (new URL(request.url()).pathname === "/api/me") meChecks++;
    });
    await page.evaluate(() => {
      const state = window as unknown as { safetySignals: string[] };
      state.safetySignals = [];
      for (const name of ["focus", "pageshow", "popstate"])
        window.addEventListener(name, () => state.safetySignals.push(name));
      document.addEventListener("visibilitychange", () =>
        state.safetySignals.push("visibilitychange"),
      );
    });
    const changed = await maya.request.post("/api/demo/session", {
      data: { fictionalPrincipalKey: "daniel" },
    });
    expect(changed.status()).toBe(200);
    expect((await (await maya.request.get("/api/me")).json()).data.id).toBe(
      danielId,
    );
    let safetyReads = 0;
    page.on("request", (request) => {
      if (
        request.method() === "GET" &&
        new URL(request.url()).pathname === `/api/cases/${caseId}/safety`
      ) {
        safetyReads++;
      }
    });
    const postResponse = page.waitForResponse(
      (r) =>
        r.request().method() === "POST" &&
        new URL(r.url()).pathname === `/api/cases/${caseId}/safety/checks`,
    );
    await button.click();
    const post = await postResponse;
    expect(post.status()).toBe(401);
    expect(post.request().headers()["x-emorapy-expected-principal"]).toBe(
      mayaId,
    );
    await expect(
      page.getByRole("heading", {
        name: /reload this room to continue|sign in to continue/i,
      }),
    ).toBeVisible();
    expect(safetyReads).toBe(0);
    await expect(
      page.getByRole("heading", { name: "Before you decide" }),
    ).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "Dismiss private check" }),
    ).toHaveCount(0);
    const after = await pool.query(
      "select id, owner_user_id, current_status from safety_holds where fixture_namespace = $1 and case_id = $2",
      [db.DEMO_FIXTURE_NAMESPACE, caseId],
    );
    expect(after.rows).toEqual(before.rows);
    const mayaAfter = await observer.request.get(`/api/cases/${caseId}/safety`);
    const danielAfter = await daniel.request.get(`/api/cases/${caseId}/safety`);
    expect(mayaAfter.status()).toBe(200);
    expect((await mayaAfter.json()).data).toMatchObject({
      state: "ordinary_flow",
      check: null,
    });
    expect(danielAfter.status()).toBe(200);
    expect((await danielAfter.json()).data).toMatchObject({
      state: "private_check",
      check: { id: created.check.id, version: created.check.version },
    });
    expect(meChecks).toBe(0);
    expect(
      await page.evaluate(
        () => (window as unknown as { safetySignals: string[] }).safetySignals,
      ),
    ).toEqual([]);
  } finally {
    await pool.end();
    await Promise.all([maya.close(), daniel.close(), observer.close()]);
  }
});
