import { expect } from "@playwright/test";
import { test } from "./support/isolated-fictional-app";
import { Pool } from "pg";

import { ensureLinked, startSession } from "./support/active-room";

for (const mode of ["late-401", "controlled-403"] as const) {
  test(`[ACTIVE-084] linking decision ${mode} remains scoped to the mounted workspace`, async ({
    browser,
    isolatedFixture,
  }) => {
    test.setTimeout(60_000);
    const { origin: baseURL, databaseUrl, namespace } = isolatedFixture;
    const pool = new Pool({ connectionString: databaseUrl });
    const maya = await browser.newContext({ baseURL });
    const daniel = await browser.newContext({ baseURL });
    const page = await maya.newPage();
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let seen = 0;
    let heldStatus = 0;
    try {
      await Promise.all([
        startSession(page, "Maya"),
        startSession(await daniel.newPage(), "Daniel"),
      ]);
      const identity = `linking_denial_${mode.replace("-", "_")}_${Date.now()}`;
      await ensureLinked(maya, daniel, identity);
      const old = (await (await maya.request.get("/api/relationships")).json())
        .data.lifecycle;
      expect(old.status).toBe("linked");
      const unlink = await maya.request.post(
        `/api/relationships/${old.id}/unlink`,
        {
          headers: { "Idempotency-Key": `${identity}_unlink` },
          data: { expectedVersion: old.version },
        },
      );
      expect(unlink.status()).toBe(200);
      const danielId = (await (await daniel.request.get("/api/me")).json()).data
        .id as string;
      const created = await maya.request.post("/api/relationships", {
        headers: { "Idempotency-Key": `${identity}_new` },
        data: {
          inviteeUserId: danielId,
          neutralLabel: "Fictional new linking request",
          expiresAt: "2099-08-01T23:59:59.000Z",
        },
      });
      expect(created.status()).toBe(200);
      const proposal = (await created.json()).data;
      await page.goto("/relationship");
      const heading = page.getByRole("heading", {
        name: "Confirm your request to connect with Daniel.",
      });
      await expect(heading).toBeVisible();
      await page
        .getByText("Connection", { exact: true })
        .locator("xpath=ancestor-or-self::summary[1]")
        .click();
      await expect(
        page.getByRole("button", { name: "Refresh status" }),
      ).toBeVisible();
      await page.route(
        `**/api/relationships/${proposal.id}/decisions`,
        async (route) => {
          seen++;
          if (mode === "controlled-403") {
            await route.fulfill({
              status: 403,
              json: {
                error: {
                  code: "forbidden",
                  message: "Fictional action-specific denial.",
                },
              },
            });
            return;
          }
          const response = await route.fetch();
          heldStatus = response.status();
          await gate;
          await route.fulfill({ response });
        },
        { times: 1 },
      );
      if (mode === "late-401") await maya.clearCookies();
      await page.getByRole("button", { name: "Confirm request" }).click();
      if (mode === "late-401") {
        await expect.poll(() => heldStatus).toBe(401);
        expect(
          (
            await maya.request.post("/api/demo/session", {
              data: { fictionalPrincipalKey: "maya" },
            })
          ).status(),
        ).toBe(200);
        const refresh = page.waitForResponse(
          (response) =>
            response.request().method() === "GET" &&
            response.url().endsWith(`/api/relationships/${old.id}/lifecycle`),
        );
        await page.getByRole("button", { name: "Refresh status" }).click();
        expect((await refresh).status()).toBe(200);
        await expect(heading).toBeVisible();
        release();
        await expect(
          page.getByRole("heading", { name: "Sign in to continue" }),
        ).toBeVisible();
        await expect(heading).toBeHidden();
      } else {
        await expect(
          page.getByText("Fictional action-specific denial."),
        ).toBeVisible();
        await expect(heading).toBeVisible();
        await expect(
          page.getByRole("heading", { name: "Sign in to continue" }),
        ).toHaveCount(0);
      }
      expect(seen).toBe(1);
      const decisions = await pool.query(
        `select d.id from relationship_proposal_decisions d join relationship_proposals p on p.id=d.proposal_id where d.proposal_id=$1 and p.fixture_namespace=$2`,
        [proposal.id, namespace],
      );
      expect(decisions.rows).toHaveLength(0);
    } finally {
      release();
      await Promise.all([maya.close(), daniel.close(), pool.end()]);
    }
  });
}
