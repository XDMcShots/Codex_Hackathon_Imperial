import { expect, test } from "@playwright/test";
import { Pool } from "pg";
import { parseTestDatabaseEnvironment } from "@/server/config/database-environment";
import { attestTestDatabaseTarget } from "../../scripts/database/postgresql-major-attestation";
import { startSession } from "./support/active-room";
import { openNoPlanOutcome } from "./support/outcome-path";

for (const mode of [
  "pending-edit",
  "choice-text",
  "reverted-edit",
  "failed-readback",
  "submit-edit",
  "same-actor-control",
] as const) {
  test(`[ACTIVE-104] private Outcome ${mode}`, async ({ browser, baseURL }) => {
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
        `outcome_pending_${mode.replaceAll("-", "_")}_${Date.now()}`,
      );
      const actor = (await (await maya.request.get("/api/me")).json()).data
        .id as string;
      const beforeResponse = await maya.request.get(
        `/api/cases/${caseId}/outcome`,
      );
      expect(beforeResponse.status()).toBe(200);
      const before = (await beforeResponse.json()).data;
      const partnerBeforeResponse = await daniel.request.get(
        `/api/cases/${caseId}/outcome`,
      );
      expect(partnerBeforeResponse.status()).toBe(200);
      const partnerBefore = (await partnerBeforeResponse.json()).data;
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
      const choice = page.getByLabel("Did you feel heard?");
      const action = mode === "submit-edit" ? "submit" : "save";
      const button = page.getByRole("button", {
        name: action === "save" ? "Save private draft" : "Submit privately",
      });
      const submitted = "Fictional private reflection A already sent.";
      const later =
        "Fictional private reflection B typed while save is pending.";
      await reflection.fill(submitted);
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      let postCount = 0;
      let status = 0;
      let operationId = "";
      let key = "";
      let failedReadbacks = 0;
      await page.route(`**/api/cases/${caseId}/outcome`, async (route) => {
        if (
          mode !== "failed-readback" ||
          status !== 200 ||
          route.request().method() !== "GET"
        )
          return route.continue();
        failedReadbacks++;
        await route.fulfill({
          status: 500,
          json: { error: { code: "internal_failure" } },
        });
      });
      await page.route(`**/api/cases/${caseId}/outcomes`, async (route) => {
        if (route.request().method() !== "POST") return route.continue();
        postCount++;
        expect(route.request().headers()["x-emorapy-expected-principal"]).toBe(
          actor,
        );
        key = route.request().headers()["idempotency-key"] ?? "";
        const body = route.request().postDataJSON();
        expect(body).toMatchObject({
          action,
          expectedOutcomeVersion: before.version,
          answers: { privateReflection: submitted },
        });
        const response = await route.fetch();
        status = response.status();
        const result = await response.json();
        expect(result.receipt).toMatchObject({
          commandType: `outcome.${action}`,
          targetId: before.outcomeId,
          resultingVersion: before.version + 1,
          idempotencyStatus: "created",
        });
        operationId = result.receipt.operationId;
        await gate;
        await route.fulfill({ response, json: result });
      });
      await button.click();
      await expect.poll(() => status).toBe(200);
      expect(operationId).toBeTruthy();
      expect(key).toBeTruthy();
      const rows = await db.query(
        "select o.owner_user_id, v.version, v.status, v.private_reflection, r.id as operation_id, r.command_type, r.idempotency_key from private_outcomes o join private_outcome_versions v on v.outcome_id=o.id and v.fixture_namespace=o.fixture_namespace join operation_receipts r on r.id=v.operation_id and r.fixture_namespace=v.fixture_namespace where o.fixture_namespace=$1 and o.case_id=$2 and r.id=$3",
        [env.DEMO_FIXTURE_NAMESPACE, caseId, operationId],
      );
      expect(rows.rows).toEqual([
        {
          owner_user_id: actor,
          version: String(before.version + 1),
          status: action === "save" ? "draft" : "submitted",
          private_reflection: submitted,
          operation_id: operationId,
          command_type: `outcome.${action}`,
          idempotency_key: key,
        },
      ]);
      if (mode !== "same-actor-control") {
        await expect(reflection).toBeEnabled();
        await reflection.fill(later);
        await expect(reflection).toHaveValue(later);
      }
      if (mode === "choice-text") await choice.selectOption("no");
      if (mode === "reverted-edit") await reflection.fill(submitted);
      release();
      await expect(
        page.getByRole("button", { name: "Save private draft" }),
      ).toBeEnabled();
      if (mode === "failed-readback") expect(failedReadbacks).toBe(1);
      const afterResponse = await maya.request.get(
        `/api/cases/${caseId}/outcome`,
      );
      expect(afterResponse.status()).toBe(200);
      const after = (await afterResponse.json()).data;
      expect(after.version).toBe(before.version + 1);
      expect(after.answers.privateReflection).toBe(submitted);
      expect(after.answers.feltHeard).toBe("yes");
      const partnerAfterResponse = await daniel.request.get(
        `/api/cases/${caseId}/outcome`,
      );
      expect(partnerAfterResponse.status()).toBe(200);
      expect((await partnerAfterResponse.json()).data).toEqual(partnerBefore);
      expect(postCount).toBe(1);
      await expect(reflection).toHaveValue(
        mode === "same-actor-control" || mode === "reverted-edit"
          ? submitted
          : later,
      );
      await expect(choice).toHaveValue(mode === "choice-text" ? "no" : "yes");
      if (mode === "failed-readback") {
        await expect(
          page.getByText(
            "Earlier private changes were saved, but the current view could not refresh. Your later changes are not saved.",
          ),
        ).toBeVisible();
      } else {
        await expect(
          page.getByText(
            mode === "same-actor-control"
              ? "Your private draft was saved. Nothing was added to the shared room."
              : mode === "submit-edit"
                ? "Earlier private outcome was submitted. Your later changes are not submitted."
                : "Earlier private draft was saved. Your later changes are not saved.",
          ),
        ).toBeVisible();
      }
    } finally {
      release();
      await Promise.all([maya.close(), daniel.close(), db.end()]);
    }
  });
}
