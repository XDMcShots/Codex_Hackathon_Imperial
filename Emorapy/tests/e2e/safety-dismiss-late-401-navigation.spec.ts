import { expect, test } from "@playwright/test";
import { Pool } from "pg";

import { parseTestDatabaseEnvironment } from "@/server/config/database-environment";
import { attestTestDatabaseTarget } from "../../scripts/database/postgresql-major-attestation";
import { createActiveRoom, startSession } from "./support/active-room";

for (const mode of ["same-mount", "same-document-unmount"] as const) {
  test(`[ACTIVE-088] true late Safety action 401 after ${mode}`, async ({
    browser,
    baseURL,
  }) => {
    test.setTimeout(90_000);
    if (
      !baseURL ||
      process.env.APP_ENV !== "test" ||
      process.env.MODEL_PROVIDER !== "fake"
    )
      throw new Error("Isolated fictional fake profile required.");
    const env = parseTestDatabaseEnvironment(process.env);
    await attestTestDatabaseTarget(env.DATABASE_URL);
    const db = new Pool({ connectionString: env.DATABASE_URL });
    const owner = await browser.newContext({ baseURL });
    const partner = await browser.newContext({ baseURL });
    const page = await owner.newPage();
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    try {
      await Promise.all([
        startSession(page, "Maya"),
        startSession(await partner.newPage(), "Daniel"),
      ]);
      const actor = (await (await owner.request.get("/api/me")).json()).data
        .id as string;
      const { caseId } = await createActiveRoom(
        owner,
        partner,
        `safety_late_navigation_${mode.replaceAll("-", "_")}_${Date.now()}`,
      );
      const room = (
        await (await owner.request.get(`/api/cases/${caseId}/room`)).json()
      ).data;
      const open = await owner.request.post(
        `/api/cases/${caseId}/safety/checks`,
        {
          headers: {
            "Idempotency-Key": `safety_open_${crypto.randomUUID()}`,
            "X-Emorapy-Expected-Principal": actor,
          },
          data: { expectedCaseVersion: room.roomVersion },
        },
      );
      expect(open.status()).toBe(200);
      const check = (await open.json()).data.check;
      await page.goto(`/rooms/${room.roomId}`);
      const roomDraft = "FICTIONAL_ROOM_DRAFT_BEFORE_SAFETY_401";
      await page.getByLabel("Message the room").fill(roomDraft);
      const roomKey = `emorapy:room-draft:v1:${actor}:${room.roomId}`;
      const storedDraft = () =>
        page.evaluate(
          (key) =>
            JSON.parse(sessionStorage.getItem(key) ?? "null")?.text ?? null,
          roomKey,
        );
      await expect.poll(storedDraft).toBe(roomDraft);
      await page.goto(`/cases/${caseId}/safety`);
      await page
        .getByText("Private support and shared safety", { exact: true })
        .click();
      const button = page.getByRole("button", {
        name: "Dismiss private check",
      });
      await expect(button).toBeVisible();
      const path = `/api/cases/${caseId}/safety/checks/${check.id}/actions`;
      await button.evaluate((node, target) => {
        const w = window as unknown as {
          oldButton: Element;
          documentToken: string;
        };
        w.oldButton = node;
        w.documentToken = "same-document";
        const originalFetch = window.fetch.bind(window);
        window.fetch = async (...args) => {
          const response = await originalFetch(...args);
          const url =
            typeof args[0] === "string"
              ? args[0]
              : args[0] instanceof Request
                ? args[0].url
                : args[0].href;
          if (new URL(url, location.href).pathname === target)
            sessionStorage.setItem(
              "fictional-safety-response-observed",
              "true",
            );
          return response;
        };
      }, path);
      let posts = 0,
        actualStatus = 0,
        operationKey = "";
      await page.route(`**${path}`, async (route) => {
        if (route.request().method() !== "POST") return route.continue();
        posts++;
        expect(route.request().headers()["x-emorapy-expected-principal"]).toBe(
          actor,
        );
        operationKey = route.request().headers()["idempotency-key"] ?? "";
        expect(route.request().postDataJSON().action).toBe("dismiss");
        const response = await route.fetch({
          headers: { ...route.request().headers(), cookie: "" },
        });
        actualStatus = response.status();
        await gate;
        await route.fulfill({ response });
      });
      await button.click();
      await expect.poll(() => actualStatus).toBe(401);
      if (mode === "same-document-unmount") {
        await page.getByRole("link", { name: "EMORAPY", exact: true }).click();
        await expect(page).toHaveURL(/\/home$/);
        expect(
          await page.evaluate(
            () =>
              (window as unknown as { documentToken: string }).documentToken,
          ),
        ).toBe("same-document");
        expect(
          await page.evaluate(
            () =>
              !(window as unknown as { oldButton: Element }).oldButton
                .isConnected,
          ),
        ).toBe(true);
        await page
          .getByRole("textbox", { name: "Start a private chat" })
          .fill("FICTIONAL_NEW_HOME_DRAFT");
      }
      let reloads = 0;
      page.on("request", (request) => {
        if (
          request.isNavigationRequest() &&
          request.frame() === page.mainFrame()
        )
          reloads++;
      });
      const delivered = page.waitForResponse(
        (response) =>
          response.request().method() === "POST" &&
          new URL(response.url()).pathname === path,
      );
      release();
      expect((await delivered).status()).toBe(401);
      await expect
        .poll(() =>
          page
            .evaluate(() =>
              sessionStorage.getItem("fictional-safety-response-observed"),
            )
            .catch(() => null),
        )
        .toBe("true");
      if (mode === "same-mount") {
        await expect(
          page.getByRole("heading", { name: "Sign in to continue" }),
        ).toBeVisible();
        await expect(button).toHaveCount(0);
      } else {
        await expect(
          page.getByRole("textbox", { name: "Start a private chat" }),
        ).toHaveValue("FICTIONAL_NEW_HOME_DRAFT");
        expect(
          await page
            .getByRole("heading", { name: "Sign in to continue" })
            .count(),
        ).toBe(0);
        expect(
          await page.evaluate(
            () =>
              (window as unknown as { documentToken: string }).documentToken,
          ),
        ).toBe("same-document");
        expect(
          await page.evaluate(() =>
            document.documentElement.hasAttribute(
              "data-authenticated-principal-invalid",
            ),
          ),
        ).toBe(false);
      }
      expect(reloads).toBe(0);
      await expect.poll(storedDraft).toBe(roomDraft);
      expect(posts).toBe(1);
      const rows = await db.query(
        "select current_status,current_version from safety_holds where fixture_namespace=$1 and id=$2",
        [env.DEMO_FIXTURE_NAMESPACE, check.id],
      );
      expect(rows.rows).toMatchObject([{ current_status: "private_check" }]);
      expect(Number(rows.rows[0].current_version)).toBe(check.version);
      const receipts = await db.query(
        "select id from operation_receipts where fixture_namespace=$1 and idempotency_key=$2",
        [env.DEMO_FIXTURE_NAMESPACE, operationKey],
      );
      expect(receipts.rowCount).toBe(0);
      const partnerSafety = await partner.request.get(
        `/api/cases/${caseId}/safety`,
      );
      expect((await partnerSafety.json()).data.state).toBe("ordinary_flow");
    } finally {
      release();
      await Promise.all([owner.close(), partner.close(), db.end()]);
    }
  });
}
