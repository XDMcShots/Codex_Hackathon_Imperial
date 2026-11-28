import { expect, test } from "@playwright/test";
import { Pool } from "pg";
import { attestTestDatabaseTarget } from "../../scripts/database/postgresql-major-attestation";
import { parseTestDatabaseEnvironment } from "@/server/config/database-environment";
import type { RoomReadModel } from "@/shared/contracts/room";
import { createActiveRoom, startSession } from "./support/active-room";

const cases = [
  ...(["room", "chats", "private"] as const).flatMap((host) =>
    (["switch", "same-actor"] as const).map((scenario) => ({
      host,
      scenario,
      action: "archive" as const,
    })),
  ),
  ...(["switch", "same-actor"] as const).map((scenario) => ({
    host: "room" as const,
    scenario,
    action: "unarchive" as const,
  })),
];
for (const { host, scenario, action } of cases) {
  test(`[ACTIVE-090] ${host} ${action} mounted ${scenario}`, async ({
    browser,
    baseURL,
  }) => {
    test.setTimeout(60_000);
    if (
      !baseURL ||
      process.env.APP_ENV !== "test" ||
      process.env.MODEL_PROVIDER !== "fake"
    )
      throw new Error("Isolated fake profile required.");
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
      const identity = `archive_090_${host}_${action}_${scenario}_${Date.now()}`;
      const { caseId } = await createActiveRoom(maya, daniel, identity);
      const room = (
        await (await observer.request.get(`/api/cases/${caseId}/room`)).json()
      ).data as RoomReadModel;
      const mayaId = (await (await observer.request.get("/api/me")).json()).data
        .id as string;
      const danielId = (await (await daniel.request.get("/api/me")).json()).data
        .id as string;
      expect(mayaId).not.toBe(danielId);
      const threadResponse = await maya.request.post("/api/private/threads", {
        headers: { "Idempotency-Key": `${identity}_thread` },
      });
      expect(threadResponse.status()).toBe(200);
      const threadId = (await threadResponse.json()).data.id as string;
      const path = `/api/rooms/${room.roomId}/preferences`;
      if (action === "unarchive") {
        for (const context of [observer, daniel]) {
          const response = await context.request.patch(path, {
            data: { archived: true, expectedVersion: 0 },
          });
          expect(response.status()).toBe(200);
        }
      }
      const before = await pool.query(
        "select user_id, version, archived_at from relationship_room_preferences where fixture_namespace = $1 and room_id = $2 order by user_id",
        [db.DEMO_FIXTURE_NAMESPACE, room.roomId],
      );
      expect(before.rowCount).toBe(action === "unarchive" ? 2 : 0);
      await page.addInitScript(() => {
        class OpenEventSource extends EventTarget {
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
        Object.defineProperty(window, "EventSource", {
          value: OpenEventSource,
        });
      });
      await page.goto(
        host === "room"
          ? `/rooms/${room.roomId}`
          : host === "chats"
            ? "/chats"
            : `/private?thread=${threadId}`,
      );
      await expect(page.locator("html")).toHaveAttribute(
        "data-authenticated-page-freshness-ready",
        "true",
      );
      const draft = `Fictional ${host} archive draft.`;
      if (host === "room")
        await page.getByLabel("Message the room").fill(draft);
      if (host === "private")
        await page.getByLabel("Message your companion").fill(draft);
      const sidebar = page.locator('nav[aria-label="Conversation history"]');
      if (action === "unarchive")
        await sidebar
          .getByRole("combobox", { name: "Filter conversations" })
          .selectOption("archived");
      const row = sidebar
        .locator("li")
        .filter({ has: page.locator(`a[href="/rooms/${room.roomId}"]`) });
      await row.getByText("More", { exact: true }).click();
      const button = row.getByRole("button", {
        name: action === "archive" ? "Archive for me" : "Unarchive",
      });
      await expect(button).toBeVisible();
      let meChecks = 0;
      page.on("request", (request) => {
        if (new URL(request.url()).pathname === "/api/me") meChecks++;
      });
      await page.evaluate(() => {
        const state = window as unknown as { archiveGuardSignals: string[] };
        state.archiveGuardSignals = [];
        for (const name of ["focus", "pageshow", "popstate"])
          window.addEventListener(name, () =>
            state.archiveGuardSignals.push(name),
          );
        document.addEventListener("visibilitychange", () =>
          state.archiveGuardSignals.push("visibilitychange"),
        );
      });
      if (scenario === "switch")
        expect(
          (
            await maya.request.post("/api/demo/session", {
              data: { fictionalPrincipalKey: "daniel" },
            })
          ).status(),
        ).toBe(200);
      expect((await (await maya.request.get("/api/me")).json()).data.id).toBe(
        scenario === "switch" ? danielId : mayaId,
      );
      expect(meChecks).toBe(0);
      expect(
        await page.evaluate(
          () =>
            (window as unknown as { archiveGuardSignals: string[] })
              .archiveGuardSignals,
        ),
      ).toEqual([]);
      const responsePromise = page.waitForResponse(
        (response) =>
          response.request().method() === "PATCH" &&
          new URL(response.url()).pathname === path,
      );
      await button.click();
      const response = await responsePromise;
      expect(response.request().postDataJSON()).toEqual({
        archived: action === "archive",
        expectedVersion: action === "archive" ? 0 : 1,
      });
      expect(response.status()).toBe(scenario === "switch" ? 401 : 200);
      expect(response.request().headers()["x-emorapy-expected-principal"]).toBe(
        mayaId,
      );
      const after = await pool.query(
        "select user_id, version, archived_at from relationship_room_preferences where fixture_namespace = $1 and room_id = $2 order by user_id",
        [db.DEMO_FIXTURE_NAMESPACE, room.roomId],
      );
      if (scenario === "switch") {
        expect(after.rows).toEqual(before.rows);
        await expect(
          page.getByRole("heading", {
            name:
              host === "room"
                ? "Reload this room to continue."
                : "Sign in to continue",
          }),
        ).toBeVisible();
        if (host === "private") {
          await expect(page.getByLabel("Message your companion")).toBeHidden();
          await expect(page.getByLabel("Message your companion")).toHaveValue(
            draft,
          );
        }
        if (host === "room")
          await expect
            .poll(() =>
              page.evaluate(
                (key) =>
                  JSON.parse(sessionStorage.getItem(key) ?? "null")?.text,
                `emorapy:room-draft:v1:${mayaId}:${room.roomId}`,
              ),
            )
            .toBe(draft);
      } else if (action === "archive") {
        expect(after.rowCount).toBe(1);
        expect(after.rows[0].user_id).toBe(mayaId);
        expect(Number(after.rows[0].version)).toBe(1);
        expect(after.rows[0].archived_at).toBeTruthy();
      } else {
        expect(after.rowCount).toBe(2);
        expect(after.rows.find((row) => row.user_id === mayaId)).toMatchObject({
          version: "2",
          archived_at: null,
        });
        expect(
          after.rows.find((row) => row.user_id === danielId)?.archived_at,
        ).toBeTruthy();
      }
      const [mayaRead, danielRead] = await Promise.all([
        observer.request.get(`/api/rooms/${room.roomId}`),
        daniel.request.get(`/api/rooms/${room.roomId}`),
      ]);
      expect(mayaRead.status()).toBe(200);
      expect(danielRead.status()).toBe(200);
      expect((await mayaRead.json()).data.interaction).toBe("active");
      expect((await danielRead.json()).data.interaction).toBe("active");
      const shared = await pool.query(
        "select status, version from repair_cases where fixture_namespace = $1 and id = $2",
        [db.DEMO_FIXTURE_NAMESPACE, caseId],
      );
      expect(shared.rows[0]).toMatchObject({
        status: "room_active",
        version: String(room.roomVersion),
      });
    } finally {
      await pool.end();
      await Promise.all([maya.close(), daniel.close(), observer.close()]);
    }
  });
}
