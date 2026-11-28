import { expect, test } from "@playwright/test";
import { createActiveRoom, startSession } from "./support/active-room";
import { openDetailsPath } from "./support/details-card";

for (const mode of ["real-401", "controlled-403"] as const) {
  test(`initial GET ${mode}`, async ({ browser, baseURL }) => {
    test.setTimeout(60_000);
    if (
      !baseURL ||
      process.env.APP_ENV !== "test" ||
      process.env.MODEL_PROVIDER !== "fake"
    )
      throw new Error("Isolated fake required");
    const maya = await browser.newContext({
      baseURL,
      viewport: { width: 390, height: 844 },
    });
    const daniel = await browser.newContext({ baseURL });
    const page = await maya.newPage();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let observedStatus = 0;
    let expectedPrincipal: string | undefined;
    try {
      await Promise.all([
        startSession(page, "Maya"),
        startSession(await daniel.newPage(), "Daniel"),
      ]);
      const identity = `history_initial_${mode.replace("-", "_")}_${Date.now()}`;
      const { caseId } = await createActiveRoom(maya, daniel, identity);
      const room = (
        await (await maya.request.get(`/api/cases/${caseId}/room`)).json()
      ).data;
      const actor = (await (await maya.request.get("/api/me")).json()).data
        .id as string;
      const key = `emorapy:room-draft:v1:${actor}:${room.roomId}`;
      expect(
        (
          await maya.request.post("/api/private/threads", {
            headers: { "Idempotency-Key": `${identity}_thread` },
          })
        ).status(),
      ).toBe(200);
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
        Object.defineProperty(window, "EventSource", {
          value: OpenEventSource,
        });
      });
      await page.route(
        `**/api/rooms/${room.roomId}/long-history-charters`,
        async (route) => {
          if (route.request().method() !== "GET") return route.continue();
          expectedPrincipal = route.request().headers()[
            "x-emorapy-expected-principal"
          ];
          await gate;
          if (mode === "real-401") {
            const response = await route.fetch({
              headers: { ...route.request().headers(), cookie: "" },
            });
            observedStatus = response.status();
            await route.fulfill({ response });
          } else {
            observedStatus = 403;
            await route.fulfill({
              status: 403,
              json: { error: { code: "forbidden" } },
            });
          }
        },
        { times: 1 },
      );
      await page.goto(`/rooms/${room.roomId}`);
      await expect.poll(() => expectedPrincipal).toBe(actor);
      const draft = "FICTIONAL_HISTORY_INITIAL_HUMAN_DRAFT";
      await page.getByLabel("Message the room").fill(draft);
      const stored = () =>
        page.evaluate(
          (key) => JSON.parse(sessionStorage.getItem(key) ?? "null")?.text,
          key,
        );
      await expect.poll(stored).toBe(draft);
      await page.getByRole("button", { name: "Show chats" }).click();
      const metadata = page
        .getByRole("navigation", { name: "Conversation history" })
        .locator("[data-thread-id]")
        .first();
      await expect(metadata).toBeVisible();
      await page.getByRole("button", { name: "Hide chats" }).click();
      if (mode === "real-401") await maya.clearCookies();
      release();
      await expect
        .poll(() => observedStatus)
        .toBe(mode === "real-401" ? 401 : 403);
      if (mode === "real-401") {
        await expect(
          page.getByRole("heading", { name: "Reload this room to continue." }),
        ).toBeVisible();
        await expect(metadata).toBeHidden();
      } else {
        await openDetailsPath(
          page,
          "Context & AI settings",
          "Shared long history",
        );
        await expect(
          page.getByText(
            "Reload this Room to check the current long-history authority.",
            { exact: false },
          ),
        ).toBeVisible();
        await expect(page.getByLabel("Message the room")).toBeVisible();
        await page.getByRole("button", { name: "Close Room tools" }).click();
        await page.getByRole("button", { name: "Show chats" }).click();
        await expect(metadata).toBeVisible();
        await expect(
          page.getByRole("heading", { name: "Reload this room to continue." }),
        ).toHaveCount(0);
      }
      await expect.poll(stored).toBe(draft);
      console.log(
        JSON.stringify({
          mode,
          status: observedStatus,
          expectedPrincipalMatches: true,
          draftPreserved: true,
        }),
      );
    } finally {
      release();
      await Promise.all([maya.close(), daniel.close()]);
    }
  });
}
