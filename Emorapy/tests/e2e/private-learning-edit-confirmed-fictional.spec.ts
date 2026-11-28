import { expect, test } from "@playwright/test";
import { Pool } from "pg";
import { parseTestDatabaseEnvironment } from "@/server/config/database-environment";
import { attestTestDatabaseTarget } from "../../scripts/database/postgresql-major-attestation";
import { startSession } from "./support/active-room";
import {
  openNoPlanOutcome,
  submitEligibleOutcome,
} from "./support/outcome-path";

test("[ACTIVE-110] true fictional Learning edit receipt and current readback confirm normally", async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(120_000);
  if (
    !baseURL ||
    process.env.APP_ENV !== "test" ||
    process.env.MODEL_PROVIDER !== "fake"
  )
    throw new Error("fictional fake required");
  const env = parseTestDatabaseEnvironment(process.env);
  await attestTestDatabaseTarget(env.DATABASE_URL);
  const db = new Pool({ connectionString: env.DATABASE_URL });
  const maya = await browser.newContext({ baseURL });
  const daniel = await browser.newContext({ baseURL });
  const page = await maya.newPage();
  try {
    await Promise.all([
      startSession(page, "Maya"),
      startSession(await daniel.newPage(), "Daniel"),
    ]);
    const caseId = await openNoPlanOutcome(
      maya,
      daniel,
      `learning_edit_confirm_${Date.now()}`,
    );
    await page.goto(`/cases/${caseId}/outcome`);
    await submitEligibleOutcome(page, "Fictional Learning authority insight");
    await page
      .getByRole("button", { name: "Draft a private memory note" })
      .click();
    const editor = page.getByLabel("Wording to review");
    await expect(editor).toBeVisible();
    const path = `/api/cases/${caseId}/learning`;
    const before = (await (await maya.request.get(path)).json()).data;
    const partnerBefore = (
      await (await daniel.request.get(`/api/cases/${caseId}/outcome`)).json()
    ).data;
    const modelBefore = await db.query(
      "select receipt_id from model_execution_receipts where fixture_namespace=$1 order by receipt_id",
      [env.DEMO_FIXTURE_NAMESPACE],
    );
    await editor.fill("Fictional exact Learning edit A");
    const responsePromise = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname.endsWith(
          `/learning/proposals/${before.proposal.id}/edits`,
        ),
    );
    await page
      .getByRole("button", { name: "Save wording", exact: true })
      .click();
    const response = await responsePromise;
    expect(response.status()).toBe(200);
    const payload = await response.json();
    expect(payload.receipt).toMatchObject({
      commandType: "private_learning.edit",
      targetId: before.proposal.id,
      resultingVersion: before.proposal.version + 1,
      idempotencyStatus: "created",
    });
    await expect(
      page.getByText(
        "Your private proposal wording was saved as a new unapproved version.",
      ),
    ).toBeVisible();
    await expect(editor).toHaveValue("Fictional exact Learning edit A");
    await expect(
      page.getByRole("button", { name: "Approve for private use" }),
    ).toBeEnabled();
    await expect(
      page.getByRole("button", { name: "Submit corrected private version" }),
    ).toBeEnabled();
    const after = (await (await maya.request.get(path)).json()).data;
    expect(after.proposal).toMatchObject({
      id: before.proposal.id,
      version: before.proposal.version + 1,
      status: "draft",
      exactText: "Fictional exact Learning edit A",
    });
    expect(
      (await (await daniel.request.get(`/api/cases/${caseId}/outcome`)).json())
        .data,
    ).toEqual(partnerBefore);
    expect(
      (
        await db.query(
          "select receipt_id from model_execution_receipts where fixture_namespace=$1 order by receipt_id",
          [env.DEMO_FIXTURE_NAMESPACE],
        )
      ).rows,
    ).toEqual(modelBefore.rows);
  } finally {
    await Promise.all([maya.close(), daniel.close(), db.end()]);
  }
});
