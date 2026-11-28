import { expect, test } from "@playwright/test";
import { Pool } from "pg";
import { parseTestDatabaseEnvironment } from "@/server/config/database-environment";
import { attestTestDatabaseTarget } from "../../scripts/database/postgresql-major-attestation";
import { startSession } from "./support/active-room";
import {
  openNoPlanOutcome,
  submitEligibleOutcome,
} from "./support/outcome-path";

test("[ACTIVE-110] fictional created or safety-withheld generation", async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(75_000);
  const mode = process.env.ACTIVE110_GENERATE_MODE;
  if (
    (mode !== "created" && mode !== "safety") ||
    !baseURL ||
    process.env.APP_ENV !== "test" ||
    process.env.MODEL_PROVIDER !== "fake"
  )
    throw new Error("isolated fictional profile required");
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
      `generate110_${mode}_${Date.now()}`,
    );
    const learningPath = `/api/cases/${caseId}/learning`;
    const generatePath = `${learningPath}/runs`;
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
    const partnerLearning = (
      await (await partner.request.get(learningPath)).json()
    ).data;
    const partnerSafetyBefore = (
      await (await partner.request.get(`/api/cases/${caseId}/safety`)).json()
    ).data;
    let count = 0,
      otherPosts = 0,
      started = false,
      sentKey = "",
      sentBody = "";
    page.on("request", (request) => {
      if (
        request.method() === "POST" &&
        new URL(request.url()).pathname !== generatePath
      )
        otherPosts++;
    });
    await page.route(`**${generatePath}`, async (route) => {
      if (route.request().method() !== "POST") return route.continue();
      count++;
      const request = route.request();
      sentKey = request.headers()["idempotency-key"] ?? "";
      sentBody = request.postData() ?? "";
      expect(request.headers()["x-emorapy-expected-principal"]).toBe(actor);
      expect(sentKey).toMatch(/^outcome_/);
      expect(JSON.parse(sentBody)).toEqual({
        expectedOutcomeId: initialLearning.sourceOutcomeId,
        expectedOutcomeVersion: initialLearning.sourceOutcomeVersion,
      });
      const response = await route.fetch({
        headers: {
          ...request.headers(),
          "X-Emorapy-Fake-Outcome":
            mode === "safety" ? "safety_signal" : "success",
        },
      });
      expect(response.status()).toBe(200);
      const payload = await response.json();
      if (mode === "safety") {
        expect(payload.receipt).toMatchObject({
          commandType: "private_learning.generate",
          targetId: caseId,
          resultingVersion: initialLearning.sourceOutcomeVersion,
          idempotencyStatus: "not_applicable",
        });
        expect(payload.data.proposal).toBeNull();
        expect(payload.data.latestRun).toMatchObject({
          id: payload.receipt.operationId,
          status: "withheld",
          failureKind: "private_safety_check_requested",
        });
      } else {
        expect(payload.receipt).toMatchObject({
          commandType: "private_learning.generate",
          idempotencyStatus: "created",
        });
        expect(payload.data.proposal).toMatchObject({
          id: payload.receipt.targetId,
          status: "draft",
          version: payload.receipt.resultingVersion,
        });
      }
      started = true;
      await barrier;
      return route.fulfill({ response, json: payload });
    });
    await page
      .getByRole("button", { name: "Draft a private memory note" })
      .click({ timeout: 10_000 });
    await expect.poll(() => started, { timeout: 10_000 }).toBe(true);
    const reflection = page.getByLabel("Private reflection · optional");
    await reflection.fill("Fictional unsaved private B");
    release();
    if (mode === "created")
      await expect(
        page.getByText(
          "A private proposal was drafted for your review. It has no future effect yet.",
        ),
      ).toBeVisible();
    else {
      await expect(
        page.getByText(
          "The private drafting result needs review before another request.",
        ),
      ).toBeVisible();
      await expect(
        page.getByRole("link", { name: "Review private safety" }),
      ).toHaveAttribute("href", `/cases/${caseId}/safety`);
    }
    await expect(reflection).toHaveValue("Fictional unsaved private B");
    expect(count).toBe(1);
    expect(otherPosts).toBe(0);
    const rows = await observer.query<{
      id: string;
      status: string;
      failure_kind: string | null;
      source_outcome_id: string;
      source_outcome_version: string;
    }>(
      "select id,status,failure_kind,source_outcome_id,source_outcome_version from private_learning_runs where fixture_namespace=$1 and owner_user_id=$2 and idempotency_key=$3",
      [env.DEMO_FIXTURE_NAMESPACE, actor, sentKey],
    );
    expect(rows.rows).toHaveLength(1);
    expect(rows.rows[0]).toMatchObject({
      status: mode === "safety" ? "withheld" : "validated",
      failure_kind: mode === "safety" ? "private_safety_check_requested" : null,
      source_outcome_id: initialLearning.sourceOutcomeId,
      source_outcome_version: String(initialLearning.sourceOutcomeVersion),
    });
    const operationRows = await observer.query(
      "select id from operation_receipts where fixture_namespace=$1 and actor_user_id=$2 and idempotency_key=$3",
      [env.DEMO_FIXTURE_NAMESPACE, actor, sentKey],
    );
    expect(operationRows.rowCount).toBe(mode === "created" ? 1 : 0);
    const proposalRows = await observer.query(
      "select id from private_learning_proposals where fixture_namespace=$1 and case_id=$2 and owner_user_id=$3",
      [env.DEMO_FIXTURE_NAMESPACE, caseId, actor],
    );
    expect(proposalRows.rowCount).toBe(mode === "created" ? 1 : 0);
    const memoryRows = await observer.query(
      "select id from private_memory_items where fixture_namespace=$1 and case_id=$2 and owner_user_id=$3",
      [env.DEMO_FIXTURE_NAMESPACE, caseId, actor],
    );
    expect(memoryRows.rowCount).toBe(0);
    const model = await observer.query<{
      operation_id: string;
      provider: string;
    }>(
      "select operation_id,provider from model_execution_receipts where fixture_namespace=$1 and task_id='AI-PRI-LEARNING-001'",
      [env.DEMO_FIXTURE_NAMESPACE],
    );
    expect(model.rows).toEqual([
      { operation_id: rows.rows[0]!.id, provider: "fake" },
    ]);
    expect(
      (await (await partner.request.get(learningPath)).json()).data,
    ).toEqual(partnerLearning);
    expect(
      (await (await partner.request.get(`/api/cases/${caseId}/safety`)).json())
        .data,
    ).toEqual(partnerSafetyBefore);
    if (mode === "safety") {
      const ownerSafety = (
        await (await owner.request.get(`/api/cases/${caseId}/safety`)).json()
      ).data;
      expect(ownerSafety.state).toBe("private_check");
      await page.getByRole("link", { name: "Review private safety" }).click();
      await expect(page).toHaveURL(new RegExp(`/cases/${caseId}/safety$`));
      await expect(
        page.getByRole("heading", {
          name: "Review shared availability privately.",
        }),
      ).toBeVisible();
    }
    console.log(
      JSON.stringify({
        mode,
        actorDistinct: true,
        browserGeneratePosts: count,
        otherPosts,
        runCount: rows.rowCount,
        operationReceipts: operationRows.rowCount,
        proposalCount: proposalRows.rowCount,
        learningFakeModelReceipts: model.rowCount,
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
