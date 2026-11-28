import { expect, test } from "@playwright/test";
import { Pool } from "pg";
import { parseTestDatabaseEnvironment } from "@/server/config/database-environment";
import { attestTestDatabaseTarget } from "../../scripts/database/postgresql-major-attestation";
import { startSession } from "./support/active-room";
import { openNoPlanOutcome } from "./support/outcome-path";

test("[ACTIVE-104] fictional skip loss preserves the later draft and retries one frozen request", async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(90_000);
  const mode = process.env.SKIP_TEST_MODE;
  if (
    !baseURL ||
    process.env.APP_ENV !== "test" ||
    process.env.MODEL_PROVIDER !== "fake" ||
    (mode !== "committed" && mode !== "unforwarded")
  )
    throw new Error("isolated fictional fake profile required");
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
    const caseId = await openNoPlanOutcome(
      maya,
      daniel,
      `outcome_skip_${mode}_${Date.now()}`,
    );
    const actor = (await (await maya.request.get("/api/me")).json()).data
      .id as string;
    const outcomePath = `/api/cases/${caseId}/outcome`;
    const before = (await (await maya.request.get(outcomePath)).json()).data;
    const partnerBefore = (await (await daniel.request.get(outcomePath)).json())
      .data;
    expect(before.outcomeId).toBeTruthy();
    await page.goto(`/cases/${caseId}/outcome`);
    const reflection = page.getByLabel("Private reflection · optional");
    await reflection.fill("Fictional unsaved A");
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let posts = 0;
    let started = false;
    let firstKey = "";
    let firstBody = "";
    let originalOperation = "";
    let retriedOperation = "";
    await page.route(
      `**/api/cases/${caseId}/outcomes/${before.outcomeId}/skip`,
      async (route) => {
        if (route.request().method() !== "POST") return route.continue();
        const request = route.request();
        posts++;
        expect(request.headers()["x-emorapy-expected-principal"]).toBe(actor);
        const key = request.headers()["idempotency-key"] ?? "";
        expect(request.postDataJSON()).toEqual({
          expectedOutcomeVersion: before.version,
        });
        if (posts === 1) {
          firstKey = key;
          firstBody = request.postData() ?? "";
          if (mode === "committed") {
            const response = await route.fetch();
            expect(response.status()).toBe(200);
            const result = await response.json();
            expect(result.receipt).toMatchObject({
              commandType: "outcome.skip",
              targetId: before.outcomeId,
              resultingVersion: before.version + 1,
              idempotencyStatus: "created",
            });
            originalOperation = result.receipt.operationId;
          }
          started = true;
          await gate;
          await route.fulfill({
            status: 500,
            json: {
              error: {
                code: "internal_failure",
                message: "Fictional controlled response loss.",
              },
            },
          });
          return;
        }
        expect(posts).toBe(2);
        expect(key).toBe(firstKey);
        expect(request.postData()).toBe(firstBody);
        const response = await route.fetch();
        expect(response.status()).toBe(200);
        const result = await response.json();
        expect(result.receipt).toMatchObject({
          commandType: "outcome.skip",
          targetId: before.outcomeId,
          resultingVersion: before.version + 1,
          idempotencyStatus: mode === "committed" ? "replayed" : "created",
        });
        retriedOperation = result.receipt.operationId;
        if (mode === "committed")
          expect(retriedOperation).toBe(originalOperation);
        await route.fulfill({ response, json: result });
      },
    );
    await page.getByRole("button", { name: "Skip this follow-up" }).click();
    await expect.poll(() => started).toBe(true);
    await reflection.fill("Fictional unsaved B");
    release();
    await expect(
      page.getByText(
        "The skip could not be confirmed. It may already have happened or may still finish.",
      ),
    ).toBeVisible();
    await expect(reflection).toHaveValue("Fictional unsaved B");
    expect(posts).toBe(1);
    const beforeRetry = (await (await maya.request.get(outcomePath)).json())
      .data;
    expect(beforeRetry.version).toBe(
      before.version + (mode === "committed" ? 1 : 0),
    );
    expect((await (await daniel.request.get(outcomePath)).json()).data).toEqual(
      partnerBefore,
    );
    await page.getByRole("button", { name: "Retry same skip" }).click();
    await expect(
      page.getByText(
        "Skipped privately. No reason, timing, or partner progress was shared.",
      ),
    ).toBeVisible();
    await expect(reflection).toHaveValue("Fictional unsaved B");
    await expect(reflection).toHaveAttribute("readonly", "");
    expect(posts).toBe(2);
    const current = (await (await maya.request.get(outcomePath)).json()).data;
    expect(current).toMatchObject({
      outcomeId: before.outcomeId,
      version: before.version + 1,
      status: "skipped",
      answers: null,
    });
    expect((await (await daniel.request.get(outcomePath)).json()).data).toEqual(
      partnerBefore,
    );
    const rows = await db.query(
      "select v.version, v.status, v.private_reflection, r.id as operation_id, r.command_type, r.idempotency_key from private_outcomes o join private_outcome_versions v on v.outcome_id=o.id and v.fixture_namespace=o.fixture_namespace join operation_receipts r on r.id=v.operation_id and r.fixture_namespace=v.fixture_namespace where o.fixture_namespace=$1 and o.id=$2 and o.owner_user_id=$3 and v.version=$4",
      [env.DEMO_FIXTURE_NAMESPACE, before.outcomeId, actor, before.version + 1],
    );
    expect(rows.rows).toEqual([
      {
        version: String(before.version + 1),
        status: "skipped",
        private_reflection: null,
        operation_id: retriedOperation,
        command_type: "outcome.skip",
        idempotency_key: firstKey,
      },
    ]);
  } finally {
    release();
    await maya.close();
    await daniel.close();
    await db.end();
  }
});
