import { Pool } from "pg";
import { expect, test } from "@playwright/test";

import { createActiveRoom, startSession } from "./support/active-room";

test.skip(
  process.env.REPAIR_PLAN_CO_DESIGN_V1 !== "contextual",
  "RP-001D loading proof uses the explicit contextual profile.",
);

test("[RP-001D][NFR-A11Y-001] exposes a safe loading state while the initial plan read is delayed", async ({
  baseURL,
  browser,
}) => {
  test.setTimeout(120_000);
  if (!baseURL) throw new Error("Playwright base URL is required.");
  if (!process.env.DATABASE_URL) throw new Error("Database URL is required.");

  const identity = `rp001d_loading_state_${Date.now()}`;
  const mayaContext = await browser.newContext({ baseURL });
  const danielContext = await browser.newContext({ baseURL });
  const mayaPage = await mayaContext.newPage();
  const danielPage = await danielContext.newPage();
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  const lockClient = await pool.connect();
  let navigation: Promise<unknown> | null = null;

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

    await lockClient.query("BEGIN");
    await lockClient.query("LOCK TABLE repair_cases IN ACCESS EXCLUSIVE MODE");

    navigation = mayaPage.goto(`/cases/${caseId}/repair-plan`, {
      waitUntil: "commit",
    });
    await expect(
      mayaPage.getByRole("heading", { name: "Preparing your Repair Plan…" }),
    ).toBeVisible({ timeout: 10_000 });

    await lockClient.query("ROLLBACK");
    await navigation;
    await expect(
      mayaPage.getByRole("heading", { name: "Repair Plan" }),
    ).toBeVisible();
  } finally {
    try {
      await lockClient.query("ROLLBACK");
    } catch {
      // The transaction may already have been released after the assertion.
    }
    if (navigation) {
      await navigation.catch(() => undefined);
    }
    lockClient.release();
    await pool.end();
    await mayaContext.close();
    await danielContext.close();
  }
});

test("[RP-001D][NFR-A11Y-001] exposes a safe Room loading state while support reads are delayed", async ({
  baseURL,
  browser,
}) => {
  test.setTimeout(120_000);
  if (!baseURL) throw new Error("Playwright base URL is required.");
  if (!process.env.DATABASE_URL) throw new Error("Database URL is required.");

  const identity = `rp001d_room_loading_state_${Date.now()}`;
  const mayaContext = await browser.newContext({ baseURL });
  const danielContext = await browser.newContext({ baseURL });
  const mayaPage = await mayaContext.newPage();
  const danielPage = await danielContext.newPage();
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  const lockClient = await pool.connect();
  let navigation: Promise<unknown> | null = null;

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
    const room = (await roomResponse.json()) as Readonly<{
      data: Readonly<{ roomId: string }>;
    }>;

    await lockClient.query("BEGIN");
    await lockClient.query("LOCK TABLE repair_cases IN ACCESS EXCLUSIVE MODE");

    navigation = mayaPage.goto(`/rooms/${room.data.roomId}`, {
      waitUntil: "commit",
    });
    // UX-009H renamed the Room loading heading; this contextual-only spec
    // was not run then (EMO-ACTIVE-059).
    await expect(
      mayaPage.getByRole("heading", { name: "Opening your Room…" }),
    ).toBeVisible({ timeout: 10_000 });

    await lockClient.query("ROLLBACK");
    await navigation;
    await expect(mayaPage.locator("#room-title")).toHaveText(
      "A communication difficulty",
    );
  } finally {
    try {
      await lockClient.query("ROLLBACK");
    } catch {
      // The transaction may already have been released after the assertion.
    }
    if (navigation) {
      await navigation.catch(() => undefined);
    }
    lockClient.release();
    await pool.end();
    await mayaContext.close();
    await danielContext.close();
  }
});
