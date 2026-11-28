import { expect, test } from "@playwright/test";
import { Pool } from "pg";
import { parseTestDatabaseEnvironment } from "@/server/config/database-environment";
import { attestTestDatabaseTarget } from "../../scripts/database/postgresql-major-attestation";
import { startSession } from "./support/active-room";
import { openNoPlanOutcome } from "./support/outcome-path";

test("[ACTIVE-104] a non-forwarded fabricated 200 without a receipt is not reported as saved", async ({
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
    const caseId = await openNoPlanOutcome(
      maya,
      daniel,
      `outcome_bad_ack_${Date.now()}`,
    );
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
    await reflection.fill(
      "Fictional private response A sent to the controlled interceptor.",
    );
    const later =
      "Fictional private response B typed while awaiting acknowledgment.";
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let intercepted = 0;
    let key = "";
    await page.route(`**/api/cases/${caseId}/outcomes`, async (route) => {
      if (route.request().method() !== "POST") return route.continue();
      intercepted++;
      expect(route.request().headers()["x-emorapy-expected-principal"]).toBe(
        actor,
      );
      key = route.request().headers()["idempotency-key"] ?? "";
      const body = route.request().postDataJSON();
      expect(body.action).toBe("save");
      await gate;
      // This deliberately never forwards the command; it is a transport anomaly,
      // not a claim about a naturally occurring server response.
      await route.fulfill({
        status: 200,
        json: {
          data: {
            ...before,
            status: "draft",
            version: before.version + 1,
            answers: body.answers,
          },
        },
      });
    });
    await page.getByRole("button", { name: "Save private draft" }).click();
    await expect.poll(() => intercepted).toBe(1);
    await reflection.fill(later);
    await expect(reflection).toHaveValue(later);
    release();
    await expect(page.getByRole("button", { name: "Saving..." })).toHaveCount(
      0,
    );
    expect(key).toBeTruthy();
    const rows = await db.query(
      "select id from operation_receipts where fixture_namespace=$1 and actor_user_id=$2 and command_type='outcome.save' and idempotency_key=$3",
      [env.DEMO_FIXTURE_NAMESPACE, actor, key],
    );
    expect(rows.rows).toHaveLength(0);
    const after = (
      await (await maya.request.get(`/api/cases/${caseId}/outcome`)).json()
    ).data;
    expect(after.version).toBe(before.version);
    expect(after.answers).toEqual(before.answers);
    expect(
      (await (await daniel.request.get(`/api/cases/${caseId}/outcome`)).json())
        .data,
    ).toEqual(partnerBefore);
    expect(intercepted).toBe(1);
    await expect(reflection).toHaveValue(later);
    await expect(
      page.getByText(
        "Your private draft was saved. Nothing was added to the shared room.",
      ),
    ).toHaveCount(0);
    await expect(
      page.getByText(/not confirmed|could not be confirmed/i),
    ).toBeVisible();
    expect(intercepted).toBe(1);
  } finally {
    release();
    await Promise.all([maya.close(), daniel.close(), db.end()]);
  }
});
