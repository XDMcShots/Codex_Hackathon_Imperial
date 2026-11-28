import { test } from "./support/isolated-fictional-app";
import { expect } from "@playwright/test";
import { Pool } from "pg";
import { attestTestDatabaseTarget } from "../../scripts/database/postgresql-major-attestation";
import { parseTestDatabaseEnvironment } from "../../src/server/config/database-environment";
import { ensureLinked, startSession } from "./support/active-room";

const topicA = "A plan that changed";
const topicB = "A communication difficulty";
for (const mode of [
  "pending-200",
  "committed-500",
  "unforwarded-500",
  "controlled-403",
  "malformed-200",
  "synthetic-202",
  "unknown-retry-403",
] as const) {
  test(`[ACTIVE-098] ${mode}`, async ({
    browser,
    baseURL,
    isolatedFixture,
  }) => {
    test.setTimeout(60000);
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
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const requests: Array<{
      key: string;
      topic: string;
      status: number;
      receiptStatus?: string;
    }> = [];
    let firstCaseId = "";
    let forbiddenRequests = 0;
    try {
      await Promise.all([
        startSession(page, "Maya"),
        startSession(await daniel.newPage(), "Daniel"),
      ]);
      await ensureLinked(
        maya,
        daniel,
        `new_room_098_${mode.replaceAll("-", "_")}`,
      );
      const actor = (await (await maya.request.get("/api/me")).json()).data.id;
      await page.goto("/cases/new");
      await page.getByRole("radio", { name: topicA }).check();
      await page.route("**/api/cases/**/invitations", async (route) => {
        forbiddenRequests += 1;
        await route.abort();
      });
      await page.route("**/api/**/runs", async (route) => {
        forbiddenRequests += 1;
        await route.abort();
      });
      await page.route("**/api/cases", async (route) => {
        if (route.request().method() !== "POST") return route.continue();
        const payload = route.request().postDataJSON();
        const request: (typeof requests)[number] = {
          key: route.request().headers()["idempotency-key"] ?? "",
          topic: payload.neutralTopic as string,
          status: 0,
        };
        requests.push(request);
        if (
          requests.length === 1 &&
          (mode === "unforwarded-500" || mode === "controlled-403")
        ) {
          request.status = mode === "controlled-403" ? 403 : 500;
          return route.fulfill({
            status: request.status,
            contentType: "application/json",
            body: JSON.stringify({
              error: {
                code:
                  mode === "controlled-403" ? "forbidden" : "internal_failure",
                message: "Controlled fixture failure",
              },
            }),
          });
        }
        if (requests.length === 2 && mode === "unknown-retry-403") {
          request.status = 403;
          return route.fulfill({
            status: 403,
            contentType: "application/json",
            body: JSON.stringify({
              error: {
                code: "forbidden",
                message: "Controlled fixture failure",
              },
            }),
          });
        }
        const response = await route.fetch();
        request.status = response.status();
        if (response.status() === 200) {
          const body = await response.json();
          request.receiptStatus = body.receipt.idempotencyStatus;
          if (requests.length === 1) firstCaseId = body.data.id;
          if (requests.length === 1 && mode === "synthetic-202")
            return route.fulfill({
              status: 202,
              contentType: "application/json",
              body: JSON.stringify(body),
            });
          if (requests.length === 1 && mode === "malformed-200") {
            return route.fulfill({
              status: 200,
              contentType: "application/json",
              body: JSON.stringify({
                data: body.data,
                receipt: {
                  ...body.receipt,
                  targetId: "00000000-0000-4000-8000-000000000099",
                },
              }),
            });
          }
        }
        if (requests.length === 1 && mode === "pending-200") {
          await gate;
          return route.fulfill({ response });
        }
        if (
          requests.length === 1 &&
          (mode === "committed-500" || mode === "unknown-retry-403")
        )
          return route.fulfill({
            status: 500,
            contentType: "application/json",
            body: JSON.stringify({
              error: {
                code: "internal_failure",
                message: "Controlled fixture failure",
              },
            }),
          });
        return route.fulfill({ response });
      });
      await page.getByRole("button", { name: "Review invitation" }).click();
      if (mode === "pending-200") {
        await expect.poll(() => firstCaseId).not.toBe("");
        await expect(page.getByRole("radio", { name: topicA })).toBeChecked();
        await expect(page.getByRole("radio", { name: topicB })).toBeDisabled();
        expect(requests).toHaveLength(1);
        release();
        await expect(page).toHaveURL(
          new RegExp(`/cases/${firstCaseId}/invite`),
        );
        await expect(
          page.getByText(topicA, { exact: true }).first(),
        ).toBeVisible();
      } else if (mode === "controlled-403") {
        await expect(
          page.getByText("Controlled fixture failure", { exact: false }),
        ).toBeVisible();
        await expect(page.getByRole("radio", { name: topicA })).toBeChecked();
        await expect(page.getByRole("radio", { name: topicB })).toBeEnabled();
        await expect(
          page.getByRole("button", { name: "Review invitation" }),
        ).toBeEnabled();
        await expect(
          page.getByRole("heading", { name: "Sign in to continue" }),
        ).toHaveCount(0);
        expect(requests).toHaveLength(1);
      } else {
        await expect(
          page.getByRole("heading", {
            name: "Room creation could not be confirmed",
          }),
        ).toBeVisible();
        await expect(
          page.getByText(/retrying the same choice may create it/i),
        ).toBeVisible();
        await expect(page.getByText(/unsaved choice/i)).toBeVisible();
        await expect(page.getByText(/may still finish/i)).toBeVisible();
        await expect(page.getByRole("radio", { name: topicA })).toBeChecked();
        await expect(page.getByRole("radio", { name: topicB })).toBeDisabled();
        expect(requests).toHaveLength(1);
        if (mode === "unknown-retry-403") {
          await page.getByRole("button", { name: "Retry same choice" }).click();
          await expect(
            page.getByRole("heading", {
              name: "Room creation could not be confirmed",
            }),
          ).toBeVisible();
          expect(requests).toHaveLength(2);
          const [first, second] = requests;
          if (!first || !second) throw new Error("Missing exact retry");
          expect(second.key).toBe(first.key);
          expect(second.topic).toBe(topicA);
          expect(second.status).toBe(403);
        } else if (mode !== "malformed-200" && mode !== "synthetic-202") {
          await page.getByRole("button", { name: "Retry same choice" }).click();
          await expect(page).toHaveURL(/\/cases\/[0-9a-f-]+\/invite/);
          expect(requests).toHaveLength(2);
          const [first, second] = requests;
          if (!first || !second) throw new Error("Missing exact retry");
          expect(second.key).toBe(first.key);
          expect(second.topic).toBe(topicA);
          expect(second.status).toBe(200);
          expect(second.receiptStatus).toBe(
            mode === "committed-500" ? "replayed" : "created",
          );
        }
      }
      const rows = await pool.query(
        "SELECT c.id,c.created_by_user_id,c.neutral_topic,c.status,r.actor_user_id,r.command_type,r.target_id FROM repair_cases c JOIN operation_receipts r ON r.target_id=c.id AND r.fixture_namespace=c.fixture_namespace WHERE c.fixture_namespace=$1 AND r.command_type='relationship_room.create_draft' ORDER BY c.created_at",
        [db.DEMO_FIXTURE_NAMESPACE],
      );
      if (mode === "controlled-403") expect(rows.rows).toHaveLength(0);
      else {
        expect(rows.rows).toHaveLength(1);
        expect(rows.rows[0]).toMatchObject({
          created_by_user_id: actor,
          actor_user_id: actor,
          status: "private_draft",
          neutral_topic: topicA,
        });
        if (firstCaseId) expect(rows.rows[0].id).toBe(firstCaseId);
      }
      expect(
        (
          await pool.query(
            "SELECT id FROM case_invitations WHERE fixture_namespace=$1",
            [db.DEMO_FIXTURE_NAMESPACE],
          )
        ).rowCount,
      ).toBe(0);
      expect(forbiddenRequests).toBe(0);
    } finally {
      release();
      await maya.close();
      await daniel.close();
      await pool.end();
    }
  });
}
