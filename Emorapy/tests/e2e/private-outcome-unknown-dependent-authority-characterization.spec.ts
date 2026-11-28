import { expect, test } from "@playwright/test";
import { Pool } from "pg";
import { parseTestDatabaseEnvironment } from "@/server/config/database-environment";
import type { SharedMemoryActorReadModel } from "@/shared/contracts/memory";
import { attestTestDatabaseTarget } from "../../scripts/database/postgresql-major-attestation";
import { startSession } from "./support/active-room";
import { readPartnerDecisionToken } from "./support/shared-memory";
import {
  openNoPlanOutcome,
  submitEligibleOutcome,
} from "./support/outcome-path";

test("[ACTIVE-104] unconfirmed submit protects dependent drafts and current authority", async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(120_000);
  if (
    !baseURL ||
    process.env.APP_ENV !== "test" ||
    process.env.MODEL_PROVIDER !== "fake"
  )
    throw new Error("fictional fake profile required");
  const env = parseTestDatabaseEnvironment(process.env);
  await attestTestDatabaseTarget(env.DATABASE_URL);
  const db = new Pool({ connectionString: env.DATABASE_URL });
  const maya = await browser.newContext({ baseURL }),
    daniel = await browser.newContext({ baseURL });
  const page = await maya.newPage();
  try {
    await Promise.all([
      startSession(page, "Maya"),
      startSession(await daniel.newPage(), "Daniel"),
    ]);
    const actor = (await (await maya.request.get("/api/me")).json()).data
      .id as string;
    const partner = (await (await daniel.request.get("/api/me")).json()).data
      .id as string;
    const caseId = await openNoPlanOutcome(
      maya,
      daniel,
      `outcome_dependents_${Date.now()}`,
    );
    await page.goto(`/cases/${caseId}/outcome`);
    await submitEligibleOutcome(page, "FICTIONAL_PRIVATE_INSIGHT_DEPENDENT_A");
    await page
      .getByRole("button", { name: "Draft a private memory note" })
      .click();
    await expect(
      page.getByRole("button", { name: "Review exact shared effect" }),
    ).toBeVisible();
    const path = `/api/cases/${caseId}/shared-memory`;
    const read = async (context: typeof maya) => {
      const response = await context.request.get(path);
      expect(response.status()).toBe(200);
      return (await response.json()).data as SharedMemoryActorReadModel;
    };
    const source = (await read(maya)).private.source;
    if (!source) throw new Error("Missing fictional learning source");
    const created = await maya.request.post(path, {
      headers: { "Idempotency-Key": `dependent_create_${Date.now()}` },
      data: {
        target: "durable_shared_fact",
        expectedPrivateProposalVersion: source.privateProposalVersion,
      },
    });
    expect(created.status()).toBe(200);
    const proposal = ((await created.json()).data as SharedMemoryActorReadModel)
      .private.proposal;
    if (!proposal) throw new Error("Missing fictional draft");
    const decidePath = `${path}/proposals/${proposal.id}/decisions`;
    const approved = await maya.request.post(decidePath, {
      headers: { "Idempotency-Key": `dependent_approve_${Date.now()}` },
      data: {
        expectedProposalVersion: proposal.version,
        decision: "source_approve",
      },
    });
    expect(approved.status()).toBe(200);
    const accepted = await daniel.request.post(decidePath, {
      headers: { "Idempotency-Key": `dependent_accept_${Date.now()}` },
      data: {
        decisionToken: await readPartnerDecisionToken(
          daniel.request,
          path,
          proposal.id,
        ),
        decision: "accept",
      },
    });
    expect(accepted.status()).toBe(200);
    const item = (
      (await accepted.json()).data as SharedMemoryActorReadModel
    ).shared.items.find(
      (x) => x.status === "active" && x.target === "durable_shared_fact",
    );
    if (!item) throw new Error("Missing active fictional item");
    const correctionText = "Fictional partner correction for a shared fact.";
    const correction = await daniel.request.post(
      `${path}/items/${item.id}/corrections`,
      {
        headers: { "Idempotency-Key": `dependent_correct_${Date.now()}` },
        data: { expectedItemVersion: item.version, exactText: correctionText },
      },
    );
    expect(correction.status()).toBe(200);
    const partnerBefore = await read(daniel);
    expect(
      partnerBefore.shared.items.find((x) => x.id === item.id)?.status,
    ).toBe("correction_pending");
    const ownerBefore = await read(maya);
    const current = ownerBefore.private.proposal;
    if (!current) throw new Error("Missing fictional correction proposal");
    expect(current.status).toBe("correction_pending");
    await page.reload();
    const oldShared = page.getByLabel("Exact wording under private review");
    await expect(oldShared).toHaveValue(correctionText);
    await expect(
      page.getByRole("button", { name: "Approve for private use" }),
    ).toBeEnabled();
    const oldApprove = page.getByRole("button", {
      name: "Approve exact shared effect",
    });
    await expect(oldApprove).toBeEnabled();
    const learningDraft = page.getByLabel("Wording to review");
    const localLearning = "FICTIONAL_UNSAVED_PRIVATE_LEARNING_B";
    const localShared = "FICTIONAL_UNSAVED_SHARED_CORRECTION_B";
    await learningDraft.fill(localLearning);
    await oldShared.fill(localShared);
    const oldOutcome = (
      await (await maya.request.get(`/api/cases/${caseId}/outcome`)).json()
    ).data;
    const partnerOutcomeBefore = (
      await (await daniel.request.get(`/api/cases/${caseId}/outcome`)).json()
    ).data;
    const modelBefore = await db.query(
      "select receipt_id from model_execution_receipts where fixture_namespace=$1 order by receipt_id",
      [env.DEMO_FIXTURE_NAMESPACE],
    );
    const textA = "FICTIONAL_CORRECTED_OUTCOME_SUBMIT_A",
      textB = "FICTIONAL_UNSENT_OUTCOME_B";
    await page.getByLabel("Private reflection · optional").fill(textA);
    let operationId = "",
      actualStatus = 0,
      posts = 0;
    const attempts: Array<{ key: string; body: string }> = [];
    await page.route(`**/api/cases/${caseId}/outcomes`, async (route) => {
      if (route.request().method() !== "POST") return route.continue();
      posts++;
      attempts.push({
        key: route.request().headers()["idempotency-key"] ?? "",
        body: route.request().postData() ?? "",
      });
      expect(route.request().headers()["x-emorapy-expected-principal"]).toBe(
        actor,
      );
      expect(route.request().postDataJSON()).toMatchObject({
        action: "submit",
        expectedOutcomeVersion: oldOutcome.version,
        answers: { privateReflection: textA },
      });
      const response = await route.fetch();
      actualStatus = response.status();
      expect(actualStatus).toBe(200);
      const json = await response.json();
      if (posts === 1) operationId = json.receipt.operationId;
      expect(json.receipt).toMatchObject({
        commandType: "outcome.submit",
        targetId: oldOutcome.outcomeId,
        resultingVersion: oldOutcome.version + 1,
        operationId,
        idempotencyStatus: posts === 1 ? "created" : "replayed",
      });
      if (posts > 1) {
        expect(posts).toBe(2);
        expect(attempts[1]).toEqual(attempts[0]);
        await route.fulfill({ response, json });
        return;
      }
      await route.fulfill({
        status: 500,
        json: {
          error: {
            code: "internal_failure",
            message: "Fictional controlled response loss.",
          },
        },
      });
    });
    const firstResponse = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname === `/api/cases/${caseId}/outcomes`,
    );
    await page
      .getByRole("button", { name: "Submit corrected private version" })
      .click();
    await expect.poll(() => actualStatus).toBe(200);
    expect((await firstResponse).status()).toBe(500);
    await page.getByLabel("Private reflection · optional").fill(textB);
    const afterOutcome = (
      await (await maya.request.get(`/api/cases/${caseId}/outcome`)).json()
    ).data;
    expect(afterOutcome).toMatchObject({
      version: oldOutcome.version + 1,
      status: "submitted",
      answers: { privateReflection: textA },
    });
    const rows = await db.query(
      "select p.current_status as proposal_status,p.current_version::int as proposal_version,i.current_status as item_status,i.current_version::int as item_version,l.current_status as learning_status,r.actor_user_id,r.command_type from shared_memory_proposals p join shared_memory_items i on i.proposal_id=p.id and i.fixture_namespace=p.fixture_namespace join private_learning_proposals l on l.id=p.source_private_proposal_id and l.fixture_namespace=p.fixture_namespace join operation_receipts r on r.id=$3 and r.fixture_namespace=p.fixture_namespace where p.fixture_namespace=$1 and p.id=$2",
      [env.DEMO_FIXTURE_NAMESPACE, proposal.id, operationId],
    );
    expect(rows.rows).toEqual([
      {
        proposal_status: "invalidated",
        proposal_version: current.version + 1,
        item_status: "invalidated",
        item_version: item.version + 2,
        learning_status: "invalidated",
        actor_user_id: actor,
        command_type: "outcome.submit",
      },
    ]);
    const partnerAfter = await read(daniel);
    expect(
      partnerAfter.shared.items.find((x) => x.id === item.id)?.status,
    ).toBe("invalidated");
    expect(JSON.stringify(partnerAfter)).not.toContain(textA);
    expect(JSON.stringify(partnerAfter)).not.toContain(textB);
    expect(
      (await (await daniel.request.get(`/api/cases/${caseId}/outcome`)).json())
        .data,
    ).toEqual(partnerOutcomeBefore);
    await expect(oldShared).toHaveValue(localShared);
    await expect(learningDraft).toHaveValue(localLearning);
    await expect(oldShared).toBeHidden();
    await expect(learningDraft).toBeHidden();
    await expect(oldApprove).toBeHidden();
    await expect(
      page.getByRole("button", { name: "Approve for private use" }),
    ).toBeHidden();
    const decisionsBefore = await db.query(
      "select count(*)::int as count from shared_memory_proposal_decisions where fixture_namespace=$1 and proposal_id=$2",
      [env.DEMO_FIXTURE_NAMESPACE, proposal.id],
    );
    await expect(page.getByLabel("Private reflection · optional")).toHaveValue(
      textB,
    );
    const retryResponse = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname === `/api/cases/${caseId}/outcomes`,
    );
    await page
      .getByRole("button", {
        name: /retry.*(same|earlier|original).*?(follow.up|outcome|request)/i,
      })
      .click();
    expect((await retryResponse).status()).toBe(200);
    await expect.poll(() => posts).toBe(2);
    await expect(page.getByLabel("Private reflection · optional")).toHaveValue(
      textB,
    );
    const afterRecovery = await read(maya);
    expect(afterRecovery.private.proposal).toBeNull();
    expect(
      afterRecovery.shared.items.find((x) => x.id === item.id)?.status,
    ).toBe("invalidated");
    const decisionsAfter = await db.query(
      "select count(*)::int as count from shared_memory_proposal_decisions where fixture_namespace=$1 and proposal_id=$2",
      [env.DEMO_FIXTURE_NAMESPACE, proposal.id],
    );
    expect(decisionsAfter.rows).toEqual(decisionsBefore.rows);
    expect(posts).toBe(2);
    expect(await read(daniel)).toEqual(partnerAfter);
    const modelAfter = await db.query(
      "select receipt_id from model_execution_receipts where fixture_namespace=$1 order by receipt_id",
      [env.DEMO_FIXTURE_NAMESPACE],
    );
    expect(modelAfter.rows).toEqual(modelBefore.rows);
    expect(partner).not.toBe(actor);
  } finally {
    await Promise.all([maya.close(), daniel.close(), db.end()]);
  }
});
