import { expect } from "@playwright/test";

import { test } from "./support/isolated-fictional-app";
import { Pool } from "pg";
import { startSession } from "./support/active-room";

for (const scenario of [
  "edit-committed-500",
  "confirmed-overview-500",
] as const) {
  test(`[ACTIVE-085 diagnostic] ${scenario}`, async ({
    browser,
    isolatedFixture,
  }) => {
    test.setTimeout(60_000);
    const { origin: baseURL, databaseUrl, namespace } = isolatedFixture;
    const pool = new Pool({ connectionString: databaseUrl });
    const maya = await browser.newContext({ baseURL });
    const daniel = await browser.newContext({ baseURL });
    const mayaPage = await maya.newPage();
    const danielPage = await daniel.newPage();
    try {
      await Promise.all([
        startSession(mayaPage, "Maya"),
        startSession(danielPage, "Daniel"),
      ]);
      const danielId = (await (await daniel.request.get("/api/me")).json()).data
        .id as string;
      const key = `active085_${scenario.replaceAll("-", "_")}_${Date.now()}`;
      const created = await maya.request.post("/api/relationships", {
        headers: { "Idempotency-Key": key },
        data: {
          inviteeUserId: danielId,
          neutralLabel: "Fictional saved original",
          expiresAt: new Date(Date.now() + 8 * 86400000).toISOString(),
        },
      });
      expect(created.status()).toBe(200);
      const proposal = (await created.json()).data;
      if (scenario === "edit-committed-500") {
        await mayaPage.goto("/relationship");
        await mayaPage
          .getByLabel("Neutral relationship label")
          .fill("Fictional changed terms");
        let actualStatus = 0;
        let requests = 0;
        await mayaPage.route(
          `**/api/relationships/${proposal.id}`,
          async (route) => {
            if (route.request().method() !== "PATCH") return route.continue();
            requests++;
            const actual = await route.fetch();
            actualStatus = actual.status();
            await route.fulfill({
              status: 500,
              json: {
                error: {
                  code: "internal_failure",
                  message: "The request could not be completed.",
                },
              },
            });
          },
        );
        await mayaPage.getByRole("button", { name: "Save changes" }).click();
        await expect.poll(() => actualStatus).toBe(200);
        const updated = await maya.request.get(
          `/api/relationships/${proposal.id}`,
        );
        expect(updated.status()).toBe(200);
        const stored = (await updated.json()).data;
        expect(stored.version).toBe(proposal.version + 1);
        expect(stored.neutralLabel).toBe("Fictional changed terms");
        await expect
          .poll(async () =>
            /request could not be completed|may (?:already )?have been saved|could have been saved|unconfirmed/i.test(
              await mayaPage.locator("main").innerText(),
            ),
          )
          .toBe(true);
        const text = await mayaPage.locator("main").innerText();
        const save = mayaPage.getByRole("button", { name: "Save changes" });
        const confirm = mayaPage.getByRole("button", {
          name: "Confirm request",
        });
        const saveEnabled =
          (await save.count()) > 0 && (await save.isEnabled());
        const confirmEnabled =
          (await confirm.count()) > 0 && (await confirm.isEnabled());
        console.log(
          JSON.stringify({
            scenario,
            actualStatus,
            controlledStatus: 500,
            storedVersion: stored.version,
            patchCount: requests,
            saveEnabled,
            confirmEnabled,
            text,
          }),
        );
        expect
          .soft(text)
          .toMatch(
            /may (?:already )?have been saved|could have been saved|save.*unconfirmed/i,
          );
        expect
          .soft(text)
          .toMatch(/unsaved.*(?:lost|lose)|(?:lost|lose).*unsaved/i);
        expect.soft(saveEnabled).toBe(false);
        expect.soft(confirmEnabled).toBe(false);
        expect(requests).toBe(1);
      } else {
        const first = await maya.request.post(
          `/api/relationships/${proposal.id}/decisions`,
          {
            data: {
              proposalVersion: proposal.version,
              expectedVersion: proposal.version,
              decision: "accept",
            },
          },
        );
        expect(first.status()).toBe(200);
        await danielPage.goto("/relationship");
        let overviewFailures = 0;
        let decisionStatus = 0;
        await danielPage.route("**/api/relationships", (route) => {
          if (route.request().method() !== "GET") return route.continue();
          overviewFailures++;
          return route.fulfill({
            status: 500,
            json: {
              error: {
                code: "internal_failure",
                message: "The request could not be completed.",
              },
            },
          });
        });
        await danielPage.route(
          `**/api/relationships/${proposal.id}/decisions`,
          async (route) => {
            const response = await route.fetch();
            decisionStatus = response.status();
            await route.fulfill({ response });
          },
        );
        await danielPage
          .getByRole("button", { name: "Confirm request" })
          .click();
        await expect.poll(() => decisionStatus).toBe(200);
        await expect.poll(() => overviewFailures).toBe(1);
        const linked = await pool.query<{ count: string }>(
          "select count(*)::text as count from relationships where established_by_proposal_id=$1 and fixture_namespace=$2",
          [proposal.id, namespace],
        );
        expect(linked.rows[0]?.count).toBe("1");
        await expect
          .poll(async () =>
            /connection was interrupted|you are linked|now linked|both confirmed/i.test(
              await danielPage.locator("main").innerText(),
            ),
          )
          .toBe(true);
        const text = await danielPage.locator("main").innerText();
        console.log(
          JSON.stringify({
            scenario,
            decisionStatus,
            overviewStatus: 500,
            relationships: linked.rows[0]?.count,
            text,
          }),
        );
        expect.soft(text).not.toMatch(/retry the same action/i);
        expect(text).toMatch(/you are linked|now linked|both confirmed/i);
      }
    } finally {
      await Promise.all([maya.close(), daniel.close(), pool.end()]);
    }
  });
}
