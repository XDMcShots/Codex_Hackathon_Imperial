import { expect } from "@playwright/test";
import { test } from "./support/isolated-fictional-app";

import type { RelationshipLifecycleReadModel } from "@/shared/contracts/relationship";
import { createActiveRoom, startSession } from "./support/active-room";

test("[ACTIVE-083] ended Room authority refresh binds its mounted actor", async ({
  browser,
  isolatedFixture,
}) => {
  test.setTimeout(60_000);
  const { origin: baseURL } = isolatedFixture;
  const maya = await browser.newContext({ baseURL });
  const daniel = await browser.newContext({ baseURL });
  const page = await maya.newPage();
  try {
    await Promise.all([
      startSession(page, "Maya"),
      startSession(await daniel.newPage(), "Daniel"),
    ]);
    const identity = `room_authority_lifecycle_${Date.now()}`;
    const { caseId } = await createActiveRoom(maya, daniel, identity);
    const room = (
      await (await maya.request.get(`/api/cases/${caseId}/room`)).json()
    ).data;
    const mayaId = (await (await maya.request.get("/api/me")).json()).data
      .id as string;
    const danielId = (await (await daniel.request.get("/api/me")).json()).data
      .id as string;
    expect(mayaId).not.toBe(danielId);
    const initial = await maya.request.get(
      `/api/relationships/${room.relationshipId}/lifecycle`,
    );
    expect(initial.status()).toBe(200);
    const lifecycle = (await initial.json())
      .data as RelationshipLifecycleReadModel;
    const unlink = await maya.request.post(
      `/api/relationships/${lifecycle.id}/unlink`,
      {
        headers: { "Idempotency-Key": `${identity}_unlink` },
        data: { expectedVersion: lifecycle.version },
      },
    );
    expect(unlink.status()).toBe(200);
    expect((await unlink.json()).data.status).toBe("unlinked");

    await page.goto(`/cases/${caseId}/room`);
    await expect(
      page.getByRole("heading", { name: "Shared activity is ended." }),
    ).toBeVisible();
    await page.getByText("Connection", { exact: true }).click();
    const refresh = page.getByRole("button", { name: "Refresh status" });
    await expect(refresh).toBeEnabled();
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
    const responses: Array<{
      status: number;
      expectedHeader: string | undefined;
    }> = [];
    await page.route(
      `**/api/relationships/${lifecycle.id}/lifecycle`,
      async (route) => {
        const expectedHeader = route.request().headers()[
          "x-emorapy-expected-principal"
        ];
        const response = await route.fetch();
        responses.push({ status: response.status(), expectedHeader });
        await route.fulfill({ response });
      },
      { times: 1 },
    );
    await refresh.click();
    await expect.poll(() => responses.length).toBe(1);
    const response = responses[0];
    if (!response) throw new Error("Expected lifecycle response");
    expect(response.expectedHeader).toBe(mayaId);
    expect(response.status).toBe(401);
    await expect(
      page.getByRole("heading", { name: "Sign in to continue" }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Reload and sign in" }),
    ).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "Shared activity is ended." }),
    ).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "Refresh status" }),
    ).toHaveCount(0);
    await expect(page.getByRole("link", { name: "Return home" })).toHaveCount(
      0,
    );
  } finally {
    await Promise.all([maya.close(), daniel.close()]);
  }
});
