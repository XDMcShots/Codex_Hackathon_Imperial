import { expect, test, type BrowserContext } from "@playwright/test";

import { createActiveRoom, startSession } from "./support/active-room";
import { signOut } from "./support/account-menu";

async function unlinkFixtureRelationship(
  context: BrowserContext,
  identity: string,
  relationshipId: string,
) {
  const session = await context.request.post("/api/demo/session", {
    data: { fictionalPrincipalKey: "maya" },
  });
  expect(session.status()).toBe(200);

  const overviewResponse = await context.request.get("/api/relationships");
  expect(overviewResponse.status()).toBe(200);
  const overview = (await overviewResponse.json()) as {
    data: {
      lifecycle: { id: string; status: string; version: number } | null;
    };
  };
  const lifecycle = overview.data.lifecycle;
  if (
    !lifecycle ||
    lifecycle.id !== relationshipId ||
    lifecycle.status !== "linked"
  )
    return;

  const unlinkResponse = await context.request.post(
    `/api/relationships/${lifecycle.id}/unlink`,
    {
      headers: { "Idempotency-Key": `${identity}_cleanup_unlink` },
      data: { expectedVersion: lifecycle.version },
    },
  );
  expect(unlinkResponse.status()).toBe(200);
}

for (const replacement of ["signed_out", "other_participant"] as const) {
  test(`PB-001B discards the retained Room draft after another tab becomes ${replacement}`, async ({
    browser,
    baseURL,
  }) => {
    test.setTimeout(90_000);
    if (!baseURL) throw new Error("Browser base URL is required.");
    const context = await browser.newContext({ baseURL });
    const partner = await browser.newContext({ baseURL });
    let relationshipId: string | null = null;
    try {
      const roomPage = await context.newPage();
      const partnerPage = await partner.newPage();
      await startSession(roomPage, "Maya");
      await startSession(partnerPage, "Daniel");
      const { caseId } = await createActiveRoom(
        context,
        partner,
        `pb001b_${replacement}_${Date.now()}`,
      );
      const relationshipOverview =
        await context.request.get("/api/relationships");
      expect(relationshipOverview.status()).toBe(200);
      relationshipId =
        (
          (await relationshipOverview.json()) as {
            data: { lifecycle: { id: string } | null };
          }
        ).data.lifecycle?.id ?? null;
      expect(relationshipId).toBeTruthy();
      await roomPage.goto(`/cases/${caseId}/room`);
      const canary = `UNSENT_OLD_ACCOUNT_${replacement}`;
      await roomPage.getByLabel("Message the room").fill(canary);
      await expect
        .poll(() =>
          roomPage.evaluate(
            () =>
              Object.keys(sessionStorage).filter((key) =>
                key.startsWith("emorapy:room-draft:v1:"),
              ).length,
          ),
        )
        .toBe(1);

      const accountPage = await context.newPage();
      await accountPage.goto("/home");
      // UX-010A (X1-05): account utilities and Sign out are in the account menu.
      await signOut(accountPage);
      await expect(accountPage).toHaveURL(/\/$/);
      if (replacement === "other_participant")
        await startSession(accountPage, "Daniel");

      await roomPage.bringToFront();
      await roomPage
        .evaluate(() => window.dispatchEvent(new Event("focus")))
        .catch(() => undefined);
      const reloadRequired = roomPage.getByRole("heading", {
        name: "Reload this room to continue.",
      });
      await expect
        .poll(
          async () =>
            (replacement === "signed_out" &&
              new URL(roomPage.url()).pathname === "/start") ||
            (await reloadRequired.isVisible()),
        )
        .toBe(true);
      await expect(roomPage.getByLabel("Message the room")).toHaveCount(0);
      await expect(roomPage.locator("body")).not.toContainText(canary);
      await expect
        .poll(() =>
          roomPage.evaluate(
            () =>
              Object.keys(sessionStorage).filter((key) =>
                key.startsWith("emorapy:room-draft:v1:"),
              ).length,
          ),
        )
        .toBe(0);
      if (replacement === "other_participant") {
        await roomPage.getByRole("link", { name: "Reload room" }).click();
        await expect(roomPage.getByLabel("Message the room")).toHaveValue("");
        await expect(roomPage.locator("body")).not.toContainText(canary);
      } else if (await reloadRequired.isVisible()) {
        await roomPage.getByRole("link", { name: "Reload room" }).click();
        await expect(roomPage).toHaveURL(/\/start$/);
      }
    } finally {
      if (relationshipId) {
        await unlinkFixtureRelationship(
          context,
          `pb001b_${replacement}_${Date.now()}`,
          relationshipId,
        );
      }
      await context.close();
      await partner.close();
    }
  });
}
