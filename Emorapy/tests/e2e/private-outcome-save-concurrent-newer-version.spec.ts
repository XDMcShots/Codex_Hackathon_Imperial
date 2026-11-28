import { expect, test } from "@playwright/test";
import { Pool } from "pg";
import { parseTestDatabaseEnvironment } from "@/server/config/database-environment";
import { attestTestDatabaseTarget } from "../../scripts/database/postgresql-major-attestation";
import { startSession } from "./support/active-room";
import { openNoPlanOutcome } from "./support/outcome-path";

test("[ACTIVE-104] later local edits do not silently replace a newer same-owner Outcome", async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(90_000);
  if (
    !baseURL ||
    process.env.APP_ENV !== "test" ||
    process.env.MODEL_PROVIDER !== "fake"
  )
    throw new Error("isolated fictional fake required");
  const env = parseTestDatabaseEnvironment(process.env);
  await attestTestDatabaseTarget(env.DATABASE_URL);
  const db = new Pool({ connectionString: env.DATABASE_URL });
  const maya = await browser.newContext({ baseURL });
  const daniel = await browser.newContext({ baseURL });
  const page = await maya.newPage();
  let release = () => {};
  try {
    await Promise.all([
      startSession(page, "Maya"),
      startSession(await daniel.newPage(), "Daniel"),
    ]);
    const identity = `outcome_concurrent_${Date.now()}`;
    const caseId = await openNoPlanOutcome(maya, daniel, identity);
    const actor = (await (await maya.request.get("/api/me")).json()).data
      .id as string;
    const before = (
      await (await maya.request.get(`/api/cases/${caseId}/outcome`)).json()
    ).data;
    const partnerBefore = (
      await (await daniel.request.get(`/api/cases/${caseId}/outcome`)).json()
    ).data;
    await page.goto(`/cases/${caseId}/outcome`);
    await page.getByLabel("Did you feel heard?").selectOption("yes");
    await page
      .getByLabel("Was your experience represented accurately enough?")
      .selectOption("yes");
    await page
      .getByLabel("Did the agreement feel realistic?")
      .selectOption("yes");
    await page
      .getByLabel("What effect did the activity or no-plan path have?")
      .selectOption("helped");
    await page
      .getByLabel("Did the agreed communication behavior occur?")
      .selectOption("yes");
    const reflection = page.getByLabel("Private reflection · optional");
    const first = "Fictional outcome A committed from the first view.";
    const pending = "Fictional outcome B still being edited in the first view.";
    const newer = "Fictional outcome C explicitly saved from another view.";
    await reflection.fill(first);
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let posts = 0;
    let firstStatus = 0;
    let firstId = "";
    let firstKey = "";
    let initialBody:
      | {
          action: string;
          expectedOutcomeVersion: number;
          expectedPromptSchemaVersion: string;
          answers: Record<string, unknown>;
        }
      | undefined;
    await page.route(`**/api/cases/${caseId}/outcomes`, async (route) => {
      if (route.request().method() !== "POST") return route.continue();
      posts++;
      expect(route.request().headers()["x-emorapy-expected-principal"]).toBe(
        actor,
      );
      firstKey = route.request().headers()["idempotency-key"] ?? "";
      initialBody = route.request().postDataJSON();
      const response = await route.fetch();
      const result = await response.json();
      firstStatus = response.status();
      expect(result.receipt).toMatchObject({
        commandType: "outcome.save",
        targetId: before.outcomeId,
        resultingVersion: before.version + 1,
        idempotencyStatus: "created",
      });
      firstId = result.receipt.operationId;
      await gate;
      await route.fulfill({ response, json: result });
    });
    await page.getByRole("button", { name: "Save private draft" }).click();
    await expect.poll(() => firstStatus).toBe(200);
    expect(initialBody).toBeTruthy();
    expect(initialBody!.answers.privateReflection).toBe(first);
    await reflection.fill(pending);
    const otherKey = `${identity}_second_save`;
    const otherResponse = await maya.request.post(
      `/api/cases/${caseId}/outcomes`,
      {
        headers: {
          "Idempotency-Key": otherKey,
          "X-Emorapy-Expected-Principal": actor,
        },
        data: {
          ...initialBody!,
          expectedOutcomeVersion: before.version + 1,
          answers: { ...initialBody!.answers, privateReflection: newer },
        },
      },
    );
    expect(otherResponse.status()).toBe(200);
    const other = await otherResponse.json();
    expect(other.receipt).toMatchObject({
      commandType: "outcome.save",
      targetId: before.outcomeId,
      resultingVersion: before.version + 2,
      idempotencyStatus: "created",
    });
    expect(other.receipt.operationId).not.toBe(firstId);
    expect(firstKey).not.toBe(otherKey);
    const rows = await db.query(
      "select v.version, v.private_reflection, r.id as operation_id, r.actor_user_id, r.idempotency_key from private_outcome_versions v join operation_receipts r on r.id=v.operation_id and r.fixture_namespace=v.fixture_namespace where v.fixture_namespace=$1 and v.outcome_id=$2 and r.id in ($3,$4) order by v.version",
      [
        env.DEMO_FIXTURE_NAMESPACE,
        before.outcomeId,
        firstId,
        other.receipt.operationId,
      ],
    );
    expect(rows.rows).toEqual([
      {
        version: String(before.version + 1),
        private_reflection: first,
        operation_id: firstId,
        actor_user_id: actor,
        idempotency_key: firstKey,
      },
      {
        version: String(before.version + 2),
        private_reflection: newer,
        operation_id: other.receipt.operationId,
        actor_user_id: actor,
        idempotency_key: otherKey,
      },
    ]);
    const latest = (
      await (await maya.request.get(`/api/cases/${caseId}/outcome`)).json()
    ).data;
    expect(latest.version).toBe(before.version + 2);
    expect(latest.answers.privateReflection).toBe(newer);
    release();
    await expect(page.getByRole("button", { name: "Saving..." })).toHaveCount(
      0,
    );
    expect(posts).toBe(1);
    expect(
      (await (await daniel.request.get(`/api/cases/${caseId}/outcome`)).json())
        .data,
    ).toEqual(partnerBefore);
    await expect(reflection).toHaveValue(pending);
    await expect(
      page.getByText(/newer.*version|changed.*elsewhere|review.*current/i),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Save private draft" }),
    ).toBeDisabled();
    expect(posts).toBe(1);
  } finally {
    release();
    await Promise.all([maya.close(), daniel.close(), db.end()]);
  }
});
