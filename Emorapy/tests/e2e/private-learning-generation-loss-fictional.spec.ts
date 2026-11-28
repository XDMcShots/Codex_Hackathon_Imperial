import { expect, test } from "@playwright/test";
import { Pool } from "pg";

import { attestTestDatabaseTarget } from "../../scripts/database/postgresql-major-attestation";
import { parseTestDatabaseEnvironment } from "@/server/config/database-environment";
import { startSession } from "./support/active-room";
import {
  openNoPlanOutcome,
  submitEligibleOutcome,
} from "./support/outcome-path";

test("[ACTIVE-110] fictional generation loss retains drafts and does not redispatch", async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(120_000);
  const mode = process.env.ACTIVE110_GENERATE_MODE;
  if (
    (mode !== "committed" && mode !== "unforwarded") ||
    !baseURL ||
    process.env.APP_ENV !== "test" ||
    process.env.MODEL_PROVIDER !== "fake"
  ) {
    throw new Error("isolated fictional test profile required");
  }
  const env = parseTestDatabaseEnvironment(process.env);
  await attestTestDatabaseTarget(env.DATABASE_URL);
  const observer = new Pool({ connectionString: env.DATABASE_URL, max: 1 });
  const owner = await browser.newContext({ baseURL });
  const partner = await browser.newContext({ baseURL });
  const page = await owner.newPage();
  let release = () => {};
  const barrier = new Promise<void>((resolve) => {
    release = resolve;
  });
  try {
    await Promise.all([
      startSession(page, "Maya"),
      startSession(await partner.newPage(), "Daniel"),
    ]);
    const actor = (await (await owner.request.get("/api/me")).json()).data
      .id as string;
    const partnerActor = (await (await partner.request.get("/api/me")).json())
      .data.id as string;
    expect(actor).not.toBe(partnerActor);
    const caseId = await openNoPlanOutcome(
      owner,
      partner,
      `generation_loss_${mode}_${Date.now()}`,
    );
    const learningPath = `/api/cases/${caseId}/learning`;
    const generationPath = `${learningPath}/runs`;
    await page.goto(`/cases/${caseId}/outcome`);
    await submitEligibleOutcome(page, "Fictional original owner insight");
    await expect(
      page.getByText(
        "No current owner-selected learning note is eligible. Nothing can be proposed or shown to your partner.",
      ),
    ).toBeVisible();
    const initialLearning = (
      await (await owner.request.get(learningPath)).json()
    ).data;
    expect(initialLearning.proposal).toBeNull();
    const partnerLearning = (
      await (await partner.request.get(learningPath)).json()
    ).data;
    const partnerOutcome = (
      await (await partner.request.get(`/api/cases/${caseId}/outcome`)).json()
    ).data;
    const partnerSafety = (
      await (await partner.request.get(`/api/cases/${caseId}/safety`)).json()
    ).data;
    const outcomeBefore = (
      await (await owner.request.get(`/api/cases/${caseId}/outcome`)).json()
    ).data;
    let browserPosts = 0;
    let otherPosts = 0;
    let reachedBarrier = false;
    let key = "";
    let body = "";
    let committedOperation = "";
    page.on("request", (request) => {
      if (
        request.method() === "POST" &&
        new URL(request.url()).pathname !== generationPath
      )
        otherPosts++;
    });
    await page.route(`**${generationPath}`, async (route) => {
      if (route.request().method() !== "POST") return route.continue();
      browserPosts++;
      const request = route.request();
      key = request.headers()["idempotency-key"] ?? "";
      body = request.postData() ?? "";
      expect(request.headers()["x-emorapy-expected-principal"]).toBe(actor);
      expect(key).toMatch(/^outcome_/);
      expect(JSON.parse(body)).toEqual({
        expectedOutcomeId: initialLearning.sourceOutcomeId,
        expectedOutcomeVersion: initialLearning.sourceOutcomeVersion,
      });
      if (mode === "committed") {
        const response = await route.fetch({
          headers: {
            ...request.headers(),
            "X-Emorapy-Fake-Outcome": "success",
          },
        });
        expect(response.status()).toBe(200);
        const payload = await response.json();
        expect(payload.receipt).toMatchObject({
          commandType: "private_learning.generate",
          idempotencyStatus: "created",
        });
        expect(payload.data.proposal).toMatchObject({
          id: payload.receipt.targetId,
          version: payload.receipt.resultingVersion,
          status: "draft",
        });
        committedOperation = payload.receipt.operationId;
      }
      reachedBarrier = true;
      await barrier;
      return route.fulfill({
        status: 500,
        json: {
          error: {
            code: "internal_failure",
            message: "Fictional controlled response loss.",
          },
        },
      });
    });
    await page
      .getByRole("button", { name: "Draft a private memory note" })
      .click();
    await expect.poll(() => reachedBarrier, { timeout: 15_000 }).toBe(true);
    const reflection = page.getByLabel("Private reflection · optional");
    await reflection.fill("Fictional unsaved private B");
    release();
    await expect(
      page.getByText(
        "The private drafting request could not be confirmed. It may already have run or may still finish.",
      ),
    ).toBeVisible();
    await expect(
      page.getByRole("link", { name: "Reload private follow-up" }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Draft a private memory note" }),
    ).toBeDisabled();
    await expect(
      page.getByRole("button", { name: "Submit corrected private version" }),
    ).toBeDisabled();
    await expect(reflection).toHaveValue("Fictional unsaved private B");
    await expect(
      page.getByText(
        "No current owner-selected learning note is eligible. Nothing can be proposed or shown to your partner.",
      ),
    ).toBeVisible();
    const runs = await observer.query<{
      id: string;
      status: string;
      source_outcome_id: string;
      source_outcome_version: string;
    }>(
      "select id,status,source_outcome_id,source_outcome_version from private_learning_runs where fixture_namespace=$1 and owner_user_id=$2 and idempotency_key=$3",
      [env.DEMO_FIXTURE_NAMESPACE, actor, key],
    );
    const receipts = await observer.query<{ id: string; target_id: string }>(
      "select id,target_id from operation_receipts where fixture_namespace=$1 and actor_user_id=$2 and idempotency_key=$3",
      [env.DEMO_FIXTURE_NAMESPACE, actor, key],
    );
    const proposals = await observer.query<{
      id: string;
      current_status: string;
    }>(
      "select id,current_status from private_learning_proposals where fixture_namespace=$1 and case_id=$2 and owner_user_id=$3",
      [env.DEMO_FIXTURE_NAMESPACE, caseId, actor],
    );
    const model = await observer.query<{
      operation_id: string;
      provider: string;
    }>(
      "select operation_id,provider from model_execution_receipts where fixture_namespace=$1 and task_id='AI-PRI-LEARNING-001'",
      [env.DEMO_FIXTURE_NAMESPACE],
    );
    const count = mode === "committed" ? 1 : 0;
    expect(runs.rowCount).toBe(count);
    expect(receipts.rowCount).toBe(count);
    expect(proposals.rowCount).toBe(count);
    expect(model.rowCount).toBe(count);
    if (mode === "committed") {
      expect(runs.rows[0]).toMatchObject({
        id: committedOperation,
        status: "validated",
        source_outcome_id: initialLearning.sourceOutcomeId,
        source_outcome_version: String(initialLearning.sourceOutcomeVersion),
      });
      expect(receipts.rows[0]).toMatchObject({
        id: committedOperation,
        target_id: proposals.rows[0]!.id,
      });
      expect(proposals.rows[0]!.current_status).toBe("draft");
      expect(model.rows).toEqual([
        { operation_id: committedOperation, provider: "fake" },
      ]);
    }
    const ownerAfter = (await (await owner.request.get(learningPath)).json())
      .data;
    expect(ownerAfter.proposal?.status ?? null).toBe(
      mode === "committed" ? "draft" : null,
    );
    expect(
      (await (await owner.request.get(`/api/cases/${caseId}/outcome`)).json())
        .data,
    ).toEqual(outcomeBefore);
    expect(
      (await (await partner.request.get(learningPath)).json()).data,
    ).toEqual(partnerLearning);
    expect(
      (await (await partner.request.get(`/api/cases/${caseId}/outcome`)).json())
        .data,
    ).toEqual(partnerOutcome);
    expect(
      (await (await partner.request.get(`/api/cases/${caseId}/safety`)).json())
        .data,
    ).toEqual(partnerSafety);
    await expect(reflection).toHaveValue("Fictional unsaved private B");
    expect(browserPosts).toBe(1);
    expect(otherPosts).toBe(0);
    console.log(
      JSON.stringify({
        mode,
        browserPosts,
        otherPosts,
        runs: runs.rowCount,
        operationReceipts: receipts.rowCount,
        proposals: proposals.rowCount,
        fakeModelReceipts: model.rowCount,
        partnerUnchanged: true,
      }),
    );
  } finally {
    release();
    await owner.close();
    await partner.close();
    await observer.end();
  }
});
