import { test } from "./support/isolated-fictional-app";
import { expect } from "@playwright/test";
import { Pool } from "pg";
import { attestTestDatabaseTarget } from "../../scripts/database/postgresql-major-attestation";
import { parseTestDatabaseEnvironment } from "../../src/server/config/database-environment";
import { ensureLinked, startSession } from "./support/active-room";

test("[ACTIVE-098] replay after another page advances preparation remains unconfirmed", async ({
  browser,
  baseURL,
  isolatedFixture,
}) => {
  test.setTimeout(60_000);
  if (
    !baseURL ||
    process.env.APP_ENV !== "test" ||
    process.env.MODEL_PROVIDER !== "fake"
  )
    throw new Error("Isolated fake required");
  const db = parseTestDatabaseEnvironment({
    ...process.env,
    DEMO_FIXTURE_NAMESPACE: isolatedFixture.namespace,
  });
  await attestTestDatabaseTarget(db.DATABASE_URL);
  const pool = new Pool({ connectionString: db.DATABASE_URL });
  const maya = await browser.newContext({ baseURL });
  const daniel = await browser.newContext({ baseURL });
  const page = await maya.newPage();
  const topic = "A plan that changed";
  const attempts: Array<{
    key: string;
    topic: string;
    status: number;
    body: {
      data: {
        id: string;
        version: number;
        neutralTopic: string;
        caseRole: string;
      };
      receipt: {
        operationId: string;
        committedAt: string;
        idempotencyStatus: string;
      };
    };
  }> = [];
  try {
    await Promise.all([
      startSession(page, "Maya"),
      startSession(await daniel.newPage(), "Daniel"),
    ]);
    await ensureLinked(maya, daniel, `advanced_replay_${Date.now()}`);
    const actor = (await (await maya.request.get("/api/me")).json()).data.id;
    await page.goto("/cases/new");
    await page.getByRole("radio", { name: topic }).check();
    await page.route("**/api/cases", async (route) => {
      if (route.request().method() !== "POST") return route.continue();
      const response = await route.fetch();
      const body = await response.json();
      attempts.push({
        key: route.request().headers()["idempotency-key"] ?? "",
        topic: route.request().postDataJSON().neutralTopic,
        status: response.status(),
        body,
      });
      if (attempts.length === 1)
        return route.fulfill({
          status: 500,
          json: {
            error: {
              code: "internal_failure",
              message: "Controlled response loss.",
            },
          },
        });
      return route.fulfill({ response });
    });
    await page.getByRole("button", { name: "Review invitation" }).click();
    await expect(
      page.getByRole("heading", {
        name: "Room creation could not be confirmed",
      }),
    ).toBeVisible();
    expect(attempts).toHaveLength(1);
    const first = attempts[0]!;
    expect(first.status).toBe(200);
    expect(first.body.receipt.idempotencyStatus).toBe("created");
    expect(first.body.data).toMatchObject({
      caseRole: "creator",
      version: 1,
      neutralTopic: topic,
    });

    const otherPage = await maya.newPage();
    await otherPage.goto("/home");
    const updated = await otherPage.evaluate(async (caseId) => {
      const response = await fetch(`/api/cases/${caseId}/preparation`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          expectedVersion: 1,
          privateTitle: "Fictional private preparation",
          incidentPrompt: "Fictional context",
          desiredOutcome: "Fictional aim",
          readiness: "drafting",
        }),
      });
      return { status: response.status, body: await response.json() };
    }, first.body.data.id as string);
    expect(updated.status).toBe(200);
    expect(updated.body.data).toMatchObject({
      id: first.body.data.id,
      version: 2,
      neutralTopic: topic,
    });

    await page.getByRole("button", { name: "Retry same choice" }).click();
    await expect.poll(() => attempts.length).toBe(2);
    const replay = attempts[1]!;
    expect(replay.status).toBe(200);
    expect(replay.key).toBe(first.key);
    expect(replay.topic).toBe(topic);
    expect(replay.body.receipt).toMatchObject({
      operationId: first.body.receipt.operationId,
      commandType: "relationship_room.create_draft",
      targetId: first.body.data.id,
      resultingVersion: 1,
      idempotencyStatus: "replayed",
      committedAt: first.body.receipt.committedAt,
    });
    expect(replay.body.data).toMatchObject({
      id: first.body.data.id,
      version: 2,
      neutralTopic: topic,
      caseRole: "creator",
    });
    await expect(
      page.getByRole("heading", {
        name: "Room creation could not be confirmed",
      }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Retry same choice" }),
    ).toHaveCount(0);
    await expect(page.getByRole("radio", { name: topic })).toBeChecked();
    await expect(page.getByRole("radio", { name: topic })).toBeDisabled();
    await expect(page).toHaveURL(/\/cases\/new$/);
    const cases = await pool.query(
      "SELECT id,created_by_user_id,neutral_topic FROM repair_cases WHERE fixture_namespace=$1",
      [db.DEMO_FIXTURE_NAMESPACE],
    );
    const receipts = await pool.query(
      "SELECT actor_user_id,target_id FROM operation_receipts WHERE fixture_namespace=$1 AND command_type='relationship_room.create_draft'",
      [db.DEMO_FIXTURE_NAMESPACE],
    );
    expect(cases.rows).toEqual([
      expect.objectContaining({
        id: first.body.data.id,
        created_by_user_id: actor,
        neutral_topic: topic,
      }),
    ]);
    expect(receipts.rows).toEqual([
      expect.objectContaining({
        actor_user_id: actor,
        target_id: first.body.data.id,
      }),
    ]);
    expect(
      (
        await pool.query(
          "SELECT id FROM case_invitations WHERE fixture_namespace=$1",
          [db.DEMO_FIXTURE_NAMESPACE],
        )
      ).rowCount,
    ).toBe(0);
  } finally {
    await Promise.all([maya.close(), daniel.close(), pool.end()]);
  }
});
