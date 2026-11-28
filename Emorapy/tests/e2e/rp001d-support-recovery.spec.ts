import { expect, test } from "@playwright/test";

import { openDetailsPath } from "./support/details-card";
import { createActiveRoom, startSession } from "./support/active-room";

type Envelope<T> = Readonly<{ data: T }>;

test.skip(
  process.env.REPAIR_PLAN_CO_DESIGN_V1 !== "contextual",
  "RP-001D support recovery requires the contextual profile; default-off compatibility is covered by the legacy browser suite.",
);

// Regression: RP001D-SUPPORT-RECOVERY — recovered planning reads must clear transient errors.
// Found by /qa on 2026-09-15
// Report: .gstack/qa-reports/qa-report-rp001d-2026-09-15.md
test("[RP-001D][NFR-PRIV-001] keeps ordinary Room access through planning support failure and recovery", async ({
  baseURL,
  browser,
}) => {
  test.setTimeout(120_000);
  if (!baseURL) throw new Error("Playwright base URL is required.");

  const identity = `rp001d_support_recovery_${Date.now()}`;
  const mayaContext = await browser.newContext({ baseURL });
  const danielContext = await browser.newContext({ baseURL });
  const mayaPage = await mayaContext.newPage();
  const danielPage = await danielContext.newPage();

  try {
    await Promise.all([
      startSession(mayaPage, "Maya"),
      startSession(danielPage, "Daniel"),
    ]);
    const { caseId } = await createActiveRoom(
      mayaContext,
      danielContext,
      identity,
      { neutralTopic: "A communication difficulty" },
    );
    const roomResponse = await mayaContext.request.get(
      `/api/cases/${caseId}/room`,
    );
    expect(roomResponse.status()).toBe(200);
    const room = (await roomResponse.json()) as Envelope<{ roomId: string }>;

    let designReads = 0;
    let supportAvailable = false;
    await mayaPage.route(
      `**/api/cases/${caseId}/repair-plan-design`,
      async (route) => {
        if (route.request().method() !== "GET") {
          await route.continue();
          return;
        }
        designReads += 1;
        if (supportAvailable) {
          await route.continue();
          return;
        }
        await route.fulfill({
          status: 503,
          contentType: "application/json",
          body: JSON.stringify({
            error: { code: "internal_failure" },
          }),
        });
      },
    );

    await mayaPage.goto(`/rooms/${room.data.roomId}`);
    await openDetailsPath(mayaPage, "Repair Plan");
    const design = mayaPage.getByTestId("repair-plan-design");
    await expect(design).toBeVisible();
    await mayaPage.evaluate(() => {
      window.dispatchEvent(new Event("focus"));
    });
    await expect
      .poll(() => designReads, {
        message: "Expected a client-side planning-state read.",
      })
      .toBeGreaterThan(0);
    const planningError = design.getByRole("alert");
    await expect(planningError).toContainText(
      "The planning action was not confirmed. Ordinary conversation remains available.",
    );
    const composer = mayaPage.locator("#room-composer");
    await expect(composer).toBeVisible();
    await expect(mayaPage.getByLabel("Message the room")).toBeEnabled();

    supportAvailable = true;
    await mayaPage.evaluate(() => {
      window.dispatchEvent(new Event("focus"));
    });
    await expect
      .poll(() => designReads, {
        message: "Expected planning-state recovery after focus.",
      })
      .toBeGreaterThan(1);
    await expect(planningError).toBeHidden();
    await expect(mayaPage.getByLabel("Message the room")).toBeEnabled();
  } finally {
    await mayaContext.close();
    await danielContext.close();
  }
});
