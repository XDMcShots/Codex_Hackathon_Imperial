import { expect, test } from "@playwright/test";
import { Pool } from "pg";

import { attestTestDatabaseTarget } from "../../scripts/database/postgresql-major-attestation";
import { parseTestDatabaseEnvironment } from "../../src/server/config/database-environment";
import type { SharedLongHistoryCharterReadModel } from "@/shared/contracts/shared-long-history";
import { createActiveRoom, startSession } from "./support/active-room";
import { openDetailsPath } from "./support/details-card";

test("[ACTIVE-079] a participant can refresh another participant's real proposal without sending a decision", async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(90_000);
  if (
    !baseURL ||
    process.env.APP_ENV !== "test" ||
    process.env.MODEL_PROVIDER !== "fake"
  )
    throw new Error("Isolated fake environment required.");
  const database = parseTestDatabaseEnvironment(process.env);
  await attestTestDatabaseTarget(database.DATABASE_URL);
  const pool = new Pool({ connectionString: database.DATABASE_URL });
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
    const identity = `history_manual_refresh_${Date.now()}`;
    const { caseId } = await createActiveRoom(maya, daniel, identity);
    const room = (
      await (await maya.request.get(`/api/cases/${caseId}/room`)).json()
    ).data;
    const path = `/api/rooms/${room.roomId}/long-history-charters`;
    await page.goto(`/rooms/${room.roomId}`);
    const composer = page.getByLabel("Message the room");
    await composer.fill("FICTIONAL_HUMAN_DRAFT_FOR_HISTORY_REFRESH");
    await openDetailsPath(page, "Context & AI settings", "Shared long history");
    const panel = page.getByLabel("Shared long-history authority");
    await expect(
      panel.getByText("No long-history authority exists.", { exact: false }),
    ).toBeVisible();
    const eventsBefore = await pool.query<{ count: string }>(
      "select count(*)::text as count from room_domain_events where room_id=$1 and fixture_namespace=$2",
      [room.roomId, database.DEMO_FIXTURE_NAMESPACE],
    );
    let pagePosts = 0;
    page.on("request", (request) => {
      if (
        request.method() === "POST" &&
        (new URL(request.url()).pathname.includes("long-history-charters") ||
          new URL(request.url()).pathname.includes("/interventions"))
      )
        pagePosts++;
    });
    const submitted = await daniel.request.post(path, {
      headers: { "Idempotency-Key": `${identity}_other_proposal` },
      data: {
        retrospectiveGrant: null,
        expiresAt: new Date(Date.now() + 30 * 86400_000).toISOString(),
        reviewAt: new Date(Date.now() + 14 * 86400_000).toISOString(),
      },
    });
    expect(submitted.status()).toBe(200);
    const result = (await submitted.json())
      .data as SharedLongHistoryCharterReadModel;
    expect(result.currentCharter?.status).toBe("pending");
    const independent = await maya.request.get(path);
    expect(independent.status()).toBe(200);
    const current = (await independent.json())
      .data as SharedLongHistoryCharterReadModel;
    expect(current.currentCharter?.id).toBe(result.currentCharter?.id);
    expect(current.currentCharter?.status).toBe("pending");
    expect(current.availableActions).toContain("approve");
    const eventsAfter = await pool.query<{ count: string }>(
      "select count(*)::text as count from room_domain_events where room_id=$1 and fixture_namespace=$2",
      [room.roomId, database.DEMO_FIXTURE_NAMESPACE],
    );
    expect(eventsAfter.rows[0]?.count).toBe(eventsBefore.rows[0]?.count);
    await expect(
      panel.getByText("No long-history authority exists.", { exact: false }),
    ).toBeVisible();
    await expect(composer).toHaveValue(
      "FICTIONAL_HUMAN_DRAFT_FOR_HISTORY_REFRESH",
    );
    expect(pagePosts).toBe(0);
    await panel
      .getByRole("button", { name: "Refresh long-history authority" })
      .click({ timeout: 5_000 });
    await expect(
      panel.getByText("Status: pending", { exact: false }),
    ).toBeVisible();
    await expect(
      panel.getByRole("button", { name: "Approve exact proposal" }),
    ).toBeVisible();
    await expect(composer).toHaveValue(
      "FICTIONAL_HUMAN_DRAFT_FOR_HISTORY_REFRESH",
    );
    expect(pagePosts).toBe(0);
  } finally {
    await Promise.all([maya.close(), daniel.close(), pool.end()]);
  }
});
