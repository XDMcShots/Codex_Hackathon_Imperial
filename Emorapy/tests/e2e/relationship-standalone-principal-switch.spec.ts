import { expect } from "@playwright/test";
import { test } from "./support/isolated-fictional-app";
import { Pool } from "pg";

import { createActiveRoom, startSession } from "./support/active-room";

for (const mode of ["switched", "same"] as const) {
  test(`[ACTIVE-083] standalone pause ${mode} principal`, async ({
    browser,
    isolatedFixture,
  }) => {
    test.setTimeout(60_000);
    const { origin: baseURL, databaseUrl, namespace } = isolatedFixture;
    const pool = new Pool({ connectionString: databaseUrl });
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
      const identity = `relationship_standalone_pause_${mode}_${Date.now()}`;
      await createActiveRoom(maya, daniel, identity);
      const mayaId = (await (await maya.request.get("/api/me")).json()).data.id;
      const danielId = (await (await daniel.request.get("/api/me")).json()).data
        .id;
      expect(mayaId).not.toBe(danielId);
      const relationship = (
        await (await maya.request.get("/api/relationships")).json()
      ).data.lifecycle;
      expect(relationship.status).toBe("linked");
      await page.goto("/relationship");
      await page.getByText("Connection", { exact: true }).click();
      const button = page.getByRole("button", {
        name: "Pause shared activity",
      });
      await expect(button).toBeEnabled();
      if (mode === "switched") {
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
      let payload: { data?: { status: string } } | undefined;
      let status = 0;
      let headers: Record<string, string> = {};
      let body: { expectedVersion?: number } | undefined;
      await page.route(
        `**/api/relationships/${relationship.id}/pause`,
        async (route) => {
          headers = route.request().headers();
          body = route.request().postDataJSON();
          const response = await route.fetch();
          status = response.status();
          payload = await response.json();
          await route.fulfill({ response });
        },
        { times: 1 },
      );
      await button.click();
      await expect.poll(() => status).not.toBe(0);
      const receipts = await pool.query(
        `select actor_user_id from operation_receipts where target_id=$1 and command_type='relationship.pause' and fixture_namespace=$2`,
        [relationship.id, namespace],
      );
      const transitions = await pool.query(
        `select actor_user_id, to_status from relationship_lifecycle_transitions where relationship_id=$1 and action='pause' and fixture_namespace=$2`,
        [relationship.id, namespace],
      );
      expect(status).toBe(mode === "switched" ? 401 : 200);
      expect(headers["x-emorapy-expected-principal"]).toBe(mayaId);
      expect(body?.expectedVersion).toBe(relationship.version);
      const read = (
        await (
          await daniel.request.get(
            `/api/relationships/${relationship.id}/lifecycle`,
          )
        ).json()
      ).data;
      if (mode === "switched") {
        await expect(
          page.getByRole("heading", { name: "Sign in to continue" }),
        ).toBeVisible();
        await expect(
          page.getByRole("button", { name: "Reload and sign in" }),
        ).toBeVisible();
        await expect(
          page.getByRole("button", { name: "Pause shared activity" }),
        ).toHaveCount(0);
        await expect(
          page.getByRole("heading", { name: "You and Daniel are linked." }),
        ).toHaveCount(0);
        expect(receipts.rows).toHaveLength(0);
        expect(transitions.rows).toHaveLength(0);
        expect(read.status).toBe("linked");
        expect(read.version).toBe(relationship.version);
      } else {
        expect(payload?.data?.status).toBe("paused");
        expect(receipts.rows).toHaveLength(1);
        expect(transitions.rows).toHaveLength(1);
        expect(receipts.rows[0].actor_user_id).toBe(mayaId);
        expect(transitions.rows[0].actor_user_id).toBe(mayaId);
        expect(transitions.rows[0].to_status).toBe("paused");
        expect(read.status).toBe("paused");
        expect(read.version).toBe(relationship.version + 1);
      }
    } finally {
      await Promise.all([maya.close(), daniel.close(), pool.end()]);
    }
  });
}
