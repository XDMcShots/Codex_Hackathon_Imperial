import { expect, test } from "@playwright/test";
import { attestTestDatabaseTarget } from "../../scripts/database/postgresql-major-attestation";
import { parseTestDatabaseEnvironment } from "@/server/config/database-environment";
import type { RoomReadModel } from "@/shared/contracts/room";
import {
  createActiveRoom,
  enableMention,
  startSession,
} from "./support/active-room";
import { openDetailsPath } from "./support/details-card";

for (const mode of ["current-actor", "real-401"] as const) {
  test(`[ACTIVE-070][ACTIVE-089] closed Room resync ${mode} preserves drafts and privacy`, async ({
    browser,
    baseURL,
  }) => {
    test.setTimeout(90000);
    if (
      !baseURL ||
      process.env.APP_ENV !== "test" ||
      process.env.MODEL_PROVIDER !== "fake"
    )
      throw new Error("isolated fictional fake profile required");
    const env = parseTestDatabaseEnvironment(process.env);
    await attestTestDatabaseTarget(env.DATABASE_URL);
    const maya = await browser.newContext({
      baseURL,
      viewport: { width: 1280, height: 900 },
    });
    const daniel = await browser.newContext({ baseURL });
    const page = await maya.newPage();
    try {
      await Promise.all([
        startSession(page, "Maya"),
        startSession(await daniel.newPage(), "Daniel"),
      ]);
      const identity = `closed_resync_${mode}_${Date.now()}`;
      const { caseId } = await createActiveRoom(maya, daniel, identity);
      const roomId = await enableMention(maya, daniel, caseId, identity);
      const actor = (await (await maya.request.get("/api/me")).json()).data
        .id as string;
      const initialResponse = await maya.request.get(`/api/rooms/${roomId}`);
      expect(initialResponse.status()).toBe(200);
      const initial = (await initialResponse.json()).data as RoomReadModel;
      const frame = await maya.request.post(
        `/api/cases/${caseId}/frames/runs`,
        {
          headers: { "Idempotency-Key": `${identity}_frame` },
          data: {
            expectedRoomVersion: initial.roomVersion,
            expectedCharterVersion: initial.charter.version,
          },
        },
      );
      expect(frame.status()).toBe(200);
      await page.addInitScript(() => {
        class ControlledEventSource extends EventTarget {
          static OPEN = 1;
          readyState = 0;
          onopen: ((event: Event) => void) | null = null;
          onerror: ((event: Event) => void) | null = null;
          constructor() {
            super();
            (
              window as unknown as { testSource: ControlledEventSource }
            ).testSource = this;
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
          value: ControlledEventSource,
        });
      });
      await page.goto(`/rooms/${roomId}`);
      await expect
        .poll(() =>
          page.evaluate(
            () =>
              (window as unknown as { testSource?: { readyState: number } })
                .testSource?.readyState,
          ),
        )
        .toBe(1);
      const draft = "Fictional unsent human message retained for this actor.";
      await page.getByLabel("Message the room").fill(draft);
      const storageKey = `emorapy:room-draft:v1:${actor}:${roomId}`;
      const savedDraft = () =>
        page.evaluate(
          (key) => JSON.parse(sessionStorage.getItem(key) ?? "null")?.text,
          storageKey,
        );
      await expect.poll(savedDraft).toBe(draft);
      const details = await openDetailsPath(page, "Shared summary");
      await details
        .getByText("See where each point came from", { exact: true })
        .click();
      const source = details
        .locator("article")
        .filter({
          has: page.getByRole("button", { name: "Correct my source" }),
        })
        .first();
      await source.getByRole("button", { name: "Correct my source" }).click();
      const edit = "Fictional unsubmitted owner source correction.";
      await source.getByLabel("Exact corrected wording").fill(edit);
      await expect(source.getByLabel("Exact corrected wording")).toHaveValue(
        edit,
      );
      const navigation = page.getByRole("navigation", {
        name: "Conversation history",
      });
      await expect(navigation).toBeVisible();
      const partnerRoom = (
        await (await daniel.request.get(`/api/rooms/${roomId}`)).json()
      ).data as RoomReadModel;
      const closed = await daniel.request.post(`/api/cases/${caseId}/closure`, {
        headers: { "Idempotency-Key": `${identity}_close` },
        data: { expectedCaseVersion: partnerRoom.roomVersion },
      });
      expect(closed.status()).toBe(200);
      expect((await closed.json()).data.publicCaseStatus).toBe("closed");
      const actual = await maya.request.get(`/api/rooms/${roomId}`);
      expect(actual.status()).toBe(200);
      expect((await actual.json()).data).toMatchObject({
        interaction: "read_only",
        readOnlyReason: "case_closed",
      });
      let observedStatus = 0;
      let header = "";
      let posts = 0;
      page.on("request", (request) => {
        if (
          request.method() === "POST" &&
          new URL(request.url()).pathname.includes("/shared-claims/")
        )
          posts++;
      });
      await page.route(`**/api/rooms/${roomId}`, async (route) => {
        if (route.request().method() !== "GET") return route.continue();
        header =
          route.request().headers()["x-emorapy-expected-principal"] ?? "";
        const response =
          mode === "real-401"
            ? await route.fetch({
                headers: { ...route.request().headers(), cookie: "" },
              })
            : await route.fetch();
        observedStatus = response.status();
        return route.fulfill({ response });
      });
      await page.evaluate(() => {
        const source = (window as unknown as { testSource: EventTarget })
          .testSource;
        source.dispatchEvent(
          new MessageEvent("stream.resync_required", {
            data: JSON.stringify({
              eventType: "stream.resync_required",
              payload: { reason: "authority_changed" },
            }),
          }),
        );
      });
      await expect
        .poll(() => observedStatus)
        .toBe(mode === "real-401" ? 401 : 200);
      expect(header).toBe(actor);
      await expect.poll(savedDraft).toBe(draft);
      expect(posts).toBe(0);
      if (mode === "real-401") {
        await expect(
          page.getByRole("heading", {
            name: /sign in to continue|reload this room to continue/i,
          }),
        ).toBeVisible();
        await expect(navigation).toBeHidden();
        await expect(page.getByLabel("Message the room")).toBeHidden();
        await expect(page.getByLabel("Exact corrected wording")).toBeHidden();
      } else {
        await expect(
          page.getByRole("heading", { name: "Reload this room to continue." }),
        ).toBeVisible();
        await expect(page.getByLabel("Exact corrected wording")).toHaveCount(0);
        await expect(
          page.getByRole("link", { name: "Reload room" }),
        ).toBeVisible();
        await expect(
          page.getByText(/unsaved.*(tool|changes).*(lost|unavailable)/i),
        ).toBeVisible();
      }
    } finally {
      await Promise.all([maya.close(), daniel.close()]);
    }
  });
}
