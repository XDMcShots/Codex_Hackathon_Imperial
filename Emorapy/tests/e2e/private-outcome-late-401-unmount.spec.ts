import { expect, test } from "@playwright/test";
import { Pool } from "pg";
import { parseTestDatabaseEnvironment } from "@/server/config/database-environment";
import { attestTestDatabaseTarget } from "../../scripts/database/postgresql-major-attestation";
import { startSession } from "./support/active-room";
import { openNoPlanOutcome } from "./support/outcome-path";

for (const mode of ["late-unmount", "same-mount", "controlled-403"] as const) {
  test(`[ACTIVE-072] Outcome denial ${mode}`, async ({ browser, baseURL }) => {
    test.setTimeout(90_000);
    if (
      !baseURL ||
      process.env.APP_ENV !== "test" ||
      process.env.MODEL_PROVIDER !== "fake"
    )
      throw new Error("isolated fictional fake required");
    const env = parseTestDatabaseEnvironment(process.env);
    await attestTestDatabaseTarget(env.DATABASE_URL);
    const db = new Pool({ connectionString: env.DATABASE_URL });
    const maya = await browser.newContext({ baseURL });
    const daniel = await browser.newContext({ baseURL });
    const page = await maya.newPage();
    let release = () => {};
    try {
      await Promise.all([
        startSession(page, "Maya"),
        startSession(await daniel.newPage(), "Daniel"),
      ]);
      const caseId = await openNoPlanOutcome(
        maya,
        daniel,
        `outcome_late_${mode.replaceAll("-", "_")}_${Date.now()}`,
      );
      const actor = (await (await maya.request.get("/api/me")).json()).data
        .id as string;
      const roomResponse = await maya.request.get(`/api/cases/${caseId}/room`);
      expect(roomResponse.status()).toBe(200);
      const roomId = (await roomResponse.json()).data.roomId as string;
      const outcomeBefore = (
        await (await maya.request.get(`/api/cases/${caseId}/outcome`)).json()
      ).data;
      const partnerBefore = (
        await (await daniel.request.get(`/api/cases/${caseId}/outcome`)).json()
      ).data;
      await page.goto(`/rooms/${roomId}`);
      const roomDraft = "Fictional Room draft belonging to Maya.";
      await page.getByLabel("Message the room").fill(roomDraft);
      const roomKey = `emorapy:room-draft:v1:${actor}:${roomId}`;
      const storedDraft = () =>
        page
          .evaluate(
            (key) =>
              JSON.parse(sessionStorage.getItem(key) ?? "null")?.text ?? null,
            roomKey,
          )
          .catch(() => undefined);
      await expect.poll(storedDraft).toBe(roomDraft);
      await page.goto(`/cases/${caseId}/outcome`);
      await page.getByLabel("Did you feel heard?").selectOption("yes");
      await page
        .getByLabel("Was your experience represented accurately enough?")
        .selectOption("yes");
      await page
        .getByLabel("Did the agreement feel realistic?")
        .selectOption("yes");
      await page
        .getByLabel("What effect did the activity or no-plan path have?")
        .selectOption("helped");
      await page
        .getByLabel("Did the agreed communication behavior occur?")
        .selectOption("yes");
      const oldInput = page.getByLabel("Private reflection · optional");
      await oldInput.fill("Fictional old Outcome text.");
      const path = `/api/cases/${caseId}/outcomes`;
      await oldInput.evaluate((node, target) => {
        const w = window as unknown as {
          oldInput: Element;
          documentToken: string;
          responseObserved?: boolean;
        };
        w.oldInput = node;
        w.documentToken = "same-document";
        const originalFetch = window.fetch.bind(window);
        window.fetch = async (...args) => {
          const response = await originalFetch(...args);
          const requestUrl =
            typeof args[0] === "string"
              ? args[0]
              : args[0] instanceof Request
                ? args[0].url
                : args[0].href;
          if (new URL(requestUrl, location.href).pathname === target) {
            w.responseObserved = true;
            sessionStorage.setItem(
              "fictional-outcome-response-observed",
              "true",
            );
          }
          return response;
        };
      }, path);
      let posts = 0;
      let received = 0;
      let key = "";
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      await page.route(`**${path}`, async (route) => {
        if (route.request().method() !== "POST") return route.continue();
        posts++;
        expect(route.request().headers()["x-emorapy-expected-principal"]).toBe(
          actor,
        );
        key = route.request().headers()["idempotency-key"] ?? "";
        if (mode === "controlled-403") {
          received = 403;
          await gate;
          await route.fulfill({
            status: 403,
            json: {
              error: {
                code: "forbidden",
                message: "Fictional action is unavailable.",
              },
            },
          });
          return;
        }
        const result = await route.fetch({
          headers: { ...route.request().headers(), cookie: "" },
        });
        received = result.status();
        expect(received).toBe(401);
        await gate;
        await route.fulfill({ response: result });
      });
      await page.getByRole("button", { name: "Save private draft" }).click();
      await expect
        .poll(() => received)
        .toBe(mode === "controlled-403" ? 403 : 401);
      if (mode === "late-unmount") {
        await page.getByRole("link", { name: "EMORAPY", exact: true }).click();
        await expect(page).toHaveURL(/\/home$/);
        expect(
          await page.evaluate(
            () =>
              (window as unknown as { documentToken?: string }).documentToken,
          ),
        ).toBe("same-document");
        expect(
          await page.evaluate(
            () =>
              !(window as unknown as { oldInput: Element }).oldInput
                .isConnected,
          ),
        ).toBe(true);
        await expect.poll(storedDraft).toBe(roomDraft);
        await page
          .getByRole("textbox", { name: "Start a private chat" })
          .fill("Fictional new Home draft.");
      }
      let reloads = 0;
      page.on("request", (request) => {
        if (
          request.isNavigationRequest() &&
          request.frame() === page.mainFrame()
        )
          reloads++;
      });
      const late = page.waitForResponse(
        (r) =>
          r.request().method() === "POST" && new URL(r.url()).pathname === path,
      );
      release();
      expect((await late).status()).toBe(mode === "controlled-403" ? 403 : 401);
      await expect
        .poll(() =>
          page
            .evaluate(
              () =>
                sessionStorage.getItem(
                  "fictional-outcome-response-observed",
                ) === "true",
            )
            .catch(() => false),
        )
        .toBe(true);
      const count = await db.query(
        "select id from operation_receipts where fixture_namespace=$1 and actor_user_id=$2 and command_type='outcome.save' and idempotency_key=$3",
        [env.DEMO_FIXTURE_NAMESPACE, actor, key],
      );
      expect(count.rows).toHaveLength(0);
      expect(
        (await (await maya.request.get(`/api/cases/${caseId}/outcome`)).json())
          .data,
      ).toEqual(outcomeBefore);
      expect(
        (
          await (
            await daniel.request.get(`/api/cases/${caseId}/outcome`)
          ).json()
        ).data,
      ).toEqual(partnerBefore);
      expect(posts).toBe(1);
      if (mode === "same-mount") {
        await expect.poll(storedDraft).toBeNull();
        await expect.poll(() => reloads).toBe(1);
      } else if (mode === "controlled-403") {
        await expect.poll(storedDraft).toBe(roomDraft);
        expect(reloads).toBe(0);
        expect(
          await page.evaluate(() =>
            document.documentElement.hasAttribute(
              "data-authenticated-principal-invalid",
            ),
          ),
        ).toBe(false);
        await expect(oldInput).toHaveValue("Fictional old Outcome text.");
        await expect(
          page.getByText("The private follow-up could not be confirmed.", {
            exact: false,
          }),
        ).toBeVisible();
      } else {
        const newInput = page.getByRole("textbox", {
          name: "Start a private chat",
        });
        await expect(newInput).toBeVisible();
        const observed = {
          roomDraft: await storedDraft(),
          homeDraft: await newInput.inputValue(),
          documentToken: await page.evaluate(
            () =>
              (window as unknown as { documentToken?: string }).documentToken ??
              null,
          ),
          reloads,
          invalid: await page.evaluate(() =>
            document.documentElement.hasAttribute(
              "data-authenticated-principal-invalid",
            ),
          ),
        };
        console.log(JSON.stringify(observed));
        expect.soft(observed.roomDraft).toBe(roomDraft);
        expect.soft(observed.homeDraft).toBe("Fictional new Home draft.");
        expect.soft(observed.documentToken).toBe("same-document");
        expect.soft(observed.reloads).toBe(0);
        expect.soft(observed.invalid).toBe(false);
        await expect(newInput).toBeVisible();
      }
    } finally {
      release();
      await Promise.all([maya.close(), daniel.close(), db.end()]);
    }
  });
}
