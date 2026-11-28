import { expect, test } from "@playwright/test";
import { Pool } from "pg";

import { attestTestDatabaseTarget } from "../../scripts/database/postgresql-major-attestation";
import { parseTestDatabaseEnvironment } from "@/server/config/database-environment";
import { startSession } from "./support/active-room";
import {
  openNoPlanOutcome,
  submitEligibleOutcome,
} from "./support/outcome-path";

test("[ACTIVE-110] fictional natural generation alias reflects existing Learning", async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(120_000);
  const mode = process.env.ACTIVE110_GENERATE_MODE;
  if (
    (mode !== "aliasedit" && mode !== "aliasapprove") ||
    !baseURL ||
    process.env.APP_ENV !== "test" ||
    process.env.MODEL_PROVIDER !== "fake"
  )
    throw new Error("isolated fictional test profile required");
  const env = parseTestDatabaseEnvironment(process.env);
  await attestTestDatabaseTarget(env.DATABASE_URL);
  const observer = new Pool({ connectionString: env.DATABASE_URL, max: 1 });
  const owner = await browser.newContext({ baseURL });
  const partner = await browser.newContext({ baseURL });
  const first = await owner.newPage();
  let release = () => {};
  const barrier = new Promise<void>((resolve) => {
    release = resolve;
  });
  try {
    await Promise.all([
      startSession(first, "Maya"),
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
      `generation_alias_${mode}_${Date.now()}`,
    );
    const learningPath = `/api/cases/${caseId}/learning`;
    const generatePath = `${learningPath}/runs`;
    await first.goto(`/cases/${caseId}/outcome`);
    await submitEligibleOutcome(first, "Fictional original owner insight");
    const initial = (await (await owner.request.get(learningPath)).json()).data;
    expect(initial.proposal).toBeNull();
    await expect(
      first.getByRole("button", { name: "Draft a private memory note" }),
    ).toBeEnabled();
    await expect(
      first.getByText(
        "No current owner-selected learning note is eligible. Nothing can be proposed or shown to your partner.",
      ),
    ).toBeVisible();
    const partnerLearning = (
      await (await partner.request.get(learningPath)).json()
    ).data;
    const partnerOutcome = (
      await (await partner.request.get(`/api/cases/${caseId}/outcome`)).json()
    ).data;
    const partnerSafety = (
      await (await partner.request.get(`/api/cases/${caseId}/safety`)).json()
    ).data;
    const second = await owner.newPage();
    await second.goto(`/cases/${caseId}/outcome`);
    await second
      .getByRole("button", { name: "Draft a private memory note" })
      .click();
    const editor = second.getByLabel("Wording to review");
    await expect(editor).toBeVisible();
    await editor.fill("Fictional edited private learning");
    const editResponse = second.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname.endsWith("/edits"),
    );
    await second
      .getByRole("button", { name: "Save wording", exact: true })
      .click();
    const edited = await editResponse;
    expect(edited.status()).toBe(200);
    const editPayload = await edited.json();
    expect(editPayload.receipt.commandType).toBe("private_learning.edit");
    let originalReceipt = editPayload.receipt;
    if (mode === "aliasapprove") {
      const decisionResponse = second.waitForResponse(
        (response) =>
          response.request().method() === "POST" &&
          new URL(response.url()).pathname.endsWith("/decisions"),
      );
      await second
        .getByRole("button", { name: "Approve for private use" })
        .click();
      const approved = await decisionResponse;
      expect(approved.status()).toBe(200);
      const approvalPayload = await approved.json();
      expect(approvalPayload.receipt.commandType).toBe(
        "private_learning.decide",
      );
      originalReceipt = approvalPayload.receipt;
      await expect(second.getByText("Confirmed private memory")).toBeVisible();
    } else {
      await expect(editor).toHaveValue("Fictional edited private learning");
    }
    const current = (await (await owner.request.get(learningPath)).json()).data;
    expect(current.sourceOutcomeId).toBe(initial.sourceOutcomeId);
    expect(current.sourceOutcomeVersion).toBe(initial.sourceOutcomeVersion);
    expect(current.proposal).toMatchObject({
      id: originalReceipt.targetId,
      version: originalReceipt.resultingVersion,
      status: mode === "aliasedit" ? "draft" : "approved",
      exactText: "Fictional edited private learning",
    });
    if (mode === "aliasapprove")
      expect(current.memory).toMatchObject({
        status: "active",
        exactText: "Fictional edited private learning",
      });
    const modelBefore = await observer.query(
      "select receipt_id from model_execution_receipts where fixture_namespace=$1 and task_id='AI-PRI-LEARNING-001' order by receipt_id",
      [env.DEMO_FIXTURE_NAMESPACE],
    );
    expect(modelBefore.rowCount).toBe(1);
    const baselineRuns = await observer.query(
      "select id from private_learning_runs where fixture_namespace=$1 and owner_user_id=$2 and case_id=$3 order by id",
      [env.DEMO_FIXTURE_NAMESPACE, actor, caseId],
    );
    const baselineProposal = await observer.query(
      "select id,current_status,current_version from private_learning_proposals where fixture_namespace=$1 and owner_user_id=$2 and case_id=$3 order by id",
      [env.DEMO_FIXTURE_NAMESPACE, actor, caseId],
    );
    let posts = 0,
      otherPosts = 0,
      intercepted = false,
      aliasKey = "";
    first.on("request", (request) => {
      if (
        request.method() === "POST" &&
        new URL(request.url()).pathname !== generatePath
      )
        otherPosts++;
    });
    await first.route(`**${generatePath}`, async (route) => {
      if (route.request().method() !== "POST") return route.continue();
      posts++;
      const request = route.request();
      aliasKey = request.headers()["idempotency-key"] ?? "";
      expect(request.headers()["x-emorapy-expected-principal"]).toBe(actor);
      expect(aliasKey).toMatch(/^outcome_/);
      expect(JSON.parse(request.postData() ?? "")).toEqual({
        expectedOutcomeId: initial.sourceOutcomeId,
        expectedOutcomeVersion: initial.sourceOutcomeVersion,
      });
      const response = await route.fetch();
      expect(response.status()).toBe(200);
      const payload = await response.json();
      expect(payload.receipt).toMatchObject({
        commandType: originalReceipt.commandType,
        operationId: originalReceipt.operationId,
        targetId: originalReceipt.targetId,
        resultingVersion: originalReceipt.resultingVersion,
        idempotencyStatus: "replayed",
      });
      expect(payload.data.sourceOutcomeId).toBe(initial.sourceOutcomeId);
      expect(payload.data.sourceOutcomeVersion).toBe(
        initial.sourceOutcomeVersion,
      );
      expect(payload.data.proposal).toMatchObject({
        id: current.proposal.id,
        version: current.proposal.version,
        status: current.proposal.status,
        exactText: current.proposal.exactText,
      });
      intercepted = true;
      await barrier;
      return route.fulfill({ response, json: payload });
    });
    await expect(
      first.getByRole("button", { name: "Draft a private memory note" }),
    ).toBeEnabled();
    await first
      .getByRole("button", { name: "Draft a private memory note" })
      .click();
    await expect.poll(() => intercepted, { timeout: 15_000 }).toBe(true);
    const reflection = first.getByLabel("Private reflection · optional");
    await reflection.fill("Fictional unsaved private B");
    release();
    if (mode === "aliasedit") {
      await expect(
        first.getByText(
          "An existing private proposal is available for review.",
        ),
      ).toBeVisible();
      await expect(first.getByLabel("Wording to review")).toHaveValue(
        "Fictional edited private learning",
      );
    } else {
      await expect(
        first.getByText("An existing approved private memory is shown below."),
      ).toBeVisible();
      await expect(first.getByText("Confirmed private memory")).toBeVisible();
    }
    await expect(
      first.getByText(
        "A private proposal was drafted for your review. It has no future effect yet.",
      ),
    ).toHaveCount(0);
    await expect(reflection).toHaveValue("Fictional unsaved private B");
    const aliasRun = await observer.query(
      "select id from private_learning_runs where fixture_namespace=$1 and owner_user_id=$2 and idempotency_key=$3",
      [env.DEMO_FIXTURE_NAMESPACE, actor, aliasKey],
    );
    const aliasReceipt = await observer.query(
      "select id from operation_receipts where fixture_namespace=$1 and actor_user_id=$2 and idempotency_key=$3",
      [env.DEMO_FIXTURE_NAMESPACE, actor, aliasKey],
    );
    expect(aliasRun.rowCount).toBe(0);
    expect(aliasReceipt.rowCount).toBe(0);
    expect(
      (
        await observer.query(
          "select receipt_id from model_execution_receipts where fixture_namespace=$1 and task_id='AI-PRI-LEARNING-001' order by receipt_id",
          [env.DEMO_FIXTURE_NAMESPACE],
        )
      ).rows,
    ).toEqual(modelBefore.rows);
    expect(
      (
        await observer.query(
          "select id from private_learning_runs where fixture_namespace=$1 and owner_user_id=$2 and case_id=$3 order by id",
          [env.DEMO_FIXTURE_NAMESPACE, actor, caseId],
        )
      ).rows,
    ).toEqual(baselineRuns.rows);
    expect(
      (
        await observer.query(
          "select id,current_status,current_version from private_learning_proposals where fixture_namespace=$1 and owner_user_id=$2 and case_id=$3 order by id",
          [env.DEMO_FIXTURE_NAMESPACE, actor, caseId],
        )
      ).rows,
    ).toEqual(baselineProposal.rows);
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
    expect(posts).toBe(1);
    expect(otherPosts).toBe(0);
    console.log(
      JSON.stringify({
        mode,
        aliasPosts: posts,
        otherPosts,
        receiptCommand: originalReceipt.commandType,
        aliasRunCount: aliasRun.rowCount,
        aliasReceiptCount: aliasReceipt.rowCount,
        fakeModelReceiptsUnchanged: true,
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
