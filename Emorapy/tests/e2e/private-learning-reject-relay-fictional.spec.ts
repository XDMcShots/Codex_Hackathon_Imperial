import { expect, test } from "@playwright/test";
import { Pool } from "pg";
import { createDatabaseConnection } from "@/server/data/database";
import { compilePrivateMemoryUsing } from "@/server/domain/memory/private-memory-read-model";
import { parseTestDatabaseEnvironment } from "@/server/config/database-environment";
import { attestTestDatabaseTarget } from "../../scripts/database/postgresql-major-attestation";
import { startSession } from "./support/active-room";
import {
  openNoPlanOutcome,
  submitEligibleOutcome,
} from "./support/outcome-path";

test("[ACTIVE-110] fictional rejection receipt and response-loss controls", async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(120_000);
  const mode = process.env.ACTIVE110_REJECT_MODE;
  if (
    (mode !== "confirmed" && mode !== "committed" && mode !== "unforwarded") ||
    !baseURL ||
    process.env.APP_ENV !== "test" ||
    process.env.MODEL_PROVIDER !== "fake"
  )
    throw new Error("isolated fictional profile required");
  const env = parseTestDatabaseEnvironment(process.env);
  await attestTestDatabaseTarget(env.DATABASE_URL);
  const compiler = createDatabaseConnection(env);
  const observer = new Pool({ connectionString: env.DATABASE_URL, max: 1 });
  const verifier = new Pool({ connectionString: env.DATABASE_URL, max: 1 });
  const owner = await browser.newContext({ baseURL });
  const partner = await browser.newContext({ baseURL });
  const page = await owner.newPage();
  try {
    await Promise.all([
      startSession(page, "Maya"),
      startSession(await partner.newPage(), "Daniel"),
    ]);
    const actor = (await (await owner.request.get("/api/me")).json()).data
      .id as string;
    const partnerActor = (await (await partner.request.get("/api/me")).json())
      .data.id as string;
    const caseId = await openNoPlanOutcome(
      owner,
      partner,
      `reject110_${mode}_${Date.now()}`,
    );
    const learningPath = `/api/cases/${caseId}/learning`;
    await page.goto(`/cases/${caseId}/outcome`);
    await submitEligibleOutcome(
      page,
      "Fictional initial insight for rejection",
    );
    await page
      .getByRole("button", { name: "Draft a private memory note" })
      .click();
    const editor = page.getByLabel("Wording to review");
    await expect(editor).toBeVisible();
    await page
      .getByRole("button", { name: "Review exact shared effect" })
      .click();
    const sharedEditor = page.getByLabel("Exact wording under private review");
    await expect(sharedEditor).toBeVisible();
    const initial = (await (await owner.request.get(learningPath)).json()).data;
    const proposal = initial.proposal;
    expect(proposal.status).toBe("draft");
    expect(initial.memory).toBeNull();
    const partnerBefore = (
      await (await partner.request.get(learningPath)).json()
    ).data;
    const partnerOutcomeBefore = (
      await (await partner.request.get(`/api/cases/${caseId}/outcome`)).json()
    ).data;
    const ownerOutcomeBefore = (
      await (await owner.request.get(`/api/cases/${caseId}/outcome`)).json()
    ).data;
    const modelBefore = await observer.query(
      "select receipt_id from model_execution_receipts where fixture_namespace=$1 order by receipt_id",
      [env.DEMO_FIXTURE_NAMESPACE],
    );
    let browserApprovalPosts = 0,
      outcomePosts = 0,
      otherPosts = 0,
      started = false;
    let sentKey = "",
      sentBody = "",
      operationId = "";
    let release = () => {};
    const barrier = new Promise<void>((resolve) => {
      release = resolve;
    });
    page.on("request", (request) => {
      if (request.method() !== "POST") return;
      const p = new URL(request.url()).pathname;
      if (p === `/api/cases/${caseId}/outcomes`) outcomePosts++;
      else if (p === `${learningPath}/runs` || p.includes("/shared-memory/"))
        otherPosts++;
    });
    const decisionPath = `${learningPath}/proposals/${proposal.id}/decisions`;
    await page.route(`**${decisionPath}`, async (route) => {
      if (route.request().method() !== "POST") return route.continue();
      browserApprovalPosts++;
      const request = route.request();
      sentKey = request.headers()["idempotency-key"] ?? "";
      sentBody = request.postData() ?? "";
      expect(request.headers()["x-emorapy-expected-principal"]).toBe(actor);
      expect(sentKey).toMatch(/^outcome_/);
      expect(JSON.parse(sentBody)).toEqual({
        expectedProposalVersion: proposal.version,
        decision: "reject",
      });
      if (mode !== "unforwarded") {
        const response = await route.fetch();
        expect(response.status()).toBe(200);
        const payload = await response.json();
        expect(payload.receipt).toMatchObject({
          commandType: "private_learning.decide",
          targetId: proposal.id,
          resultingVersion: proposal.version + 1,
          idempotencyStatus: "created",
        });
        expect(payload.data.proposal).toMatchObject({
          id: proposal.id,
          status: "rejected",
          exactText: proposal.exactText,
        });
        expect(payload.data.memory).toBeNull();
        operationId = payload.receipt.operationId;
        started = true;
        await barrier;
        if (mode === "confirmed")
          return route.fulfill({ response, json: payload });
      } else {
        started = true;
        await barrier;
      }
      await route.fulfill({
        status: mode === "unforwarded" ? 400 : 500,
        json: {
          error: {
            code: "internal_failure",
            message: "Fictional controlled response loss.",
          },
        },
      });
    });
    const learningSection = page.locator("section").filter({
      has: page.getByRole("heading", {
        name: "Nothing is remembered by default.",
      }),
    });
    await learningSection
      .getByRole("button", { name: "Reject", exact: true })
      .click();
    await expect.poll(() => started).toBe(true);
    await editor.fill("Fictional unsaved Learning B");
    await sharedEditor.fill("Fictional unsaved Shared B");
    release();
    if (mode === "confirmed") {
      await expect(
        page.getByText(
          "The earlier proposal was rejected. Your later wording is unsaved and was not approved.",
        ),
      ).toBeVisible();
      await expect(
        page.getByText(
          "Rejected privately. This proposal has no future-use effect.",
        ),
      ).toBeVisible();
      await expect(page.getByText("Confirmed private memory")).toHaveCount(0);
      await expect(page.getByLabel("Unsaved private wording")).toHaveValue(
        "Fictional unsaved Learning B",
      );
    } else {
      await expect(
        page.getByText(
          "The rejection could not be confirmed. It may already have been recorded or may still finish.",
        ),
      ).toBeVisible();
      await expect(editor).toHaveValue("Fictional unsaved Learning B");
      await expect(
        page.getByRole("button", { name: "Submit corrected private version" }),
      ).toBeDisabled();
      await expect(
        page.getByRole("button", { name: "Approve for private use" }),
      ).toBeDisabled();
    }
    await expect(
      mode === "confirmed"
        ? page.getByLabel("Unsaved shared wording")
        : sharedEditor,
    ).toHaveValue("Fictional unsaved Shared B");
    const beforeRelay = await observer.query<{
      current_status: string;
      current_version: number;
    }>(
      "select current_status,current_version::int from private_learning_proposals where fixture_namespace=$1 and id=$2 and owner_user_id=$3",
      [env.DEMO_FIXTURE_NAMESPACE, proposal.id, actor],
    );
    expect(beforeRelay.rows).toEqual([
      {
        current_status: mode === "unforwarded" ? "draft" : "rejected",
        current_version: proposal.version + (mode === "unforwarded" ? 0 : 1),
      },
    ]);
    const beforeReceipt = await verifier.query(
      "select id from operation_receipts where fixture_namespace=$1 and actor_user_id=$2 and idempotency_key=$3",
      [env.DEMO_FIXTURE_NAMESPACE, actor, sentKey],
    );
    expect(beforeReceipt.rowCount).toBe(mode === "unforwarded" ? 0 : 1);
    const beforeMemory = await observer.query(
      "select current_status from private_memory_items where fixture_namespace=$1 and owner_user_id=$2 and proposal_id=$3",
      [env.DEMO_FIXTURE_NAMESPACE, actor, proposal.id],
    );
    expect(beforeMemory.rows).toEqual([]);
    expect(
      await compilePrivateMemoryUsing(
        compiler.database,
        env.DEMO_FIXTURE_NAMESPACE,
        actor,
        "future_private_support",
      ),
    ).toEqual([]);
    expect(
      await compilePrivateMemoryUsing(
        compiler.database,
        env.DEMO_FIXTURE_NAMESPACE,
        partnerActor,
        "future_private_support",
      ),
    ).toEqual([]);
    expect(
      (await (await owner.request.get(`/api/cases/${caseId}/outcome`)).json())
        .data,
    ).toEqual(ownerOutcomeBefore);
    expect(
      (await (await partner.request.get(learningPath)).json()).data,
    ).toEqual(partnerBefore);
    expect(
      (await (await partner.request.get(`/api/cases/${caseId}/outcome`)).json())
        .data,
    ).toEqual(partnerOutcomeBefore);
    expect(
      (
        await observer.query(
          "select receipt_id from model_execution_receipts where fixture_namespace=$1 order by receipt_id",
          [env.DEMO_FIXTURE_NAMESPACE],
        )
      ).rows,
    ).toEqual(modelBefore.rows);
    expect(browserApprovalPosts).toBe(1);
    expect(outcomePosts).toBe(0);
    expect(otherPosts).toBe(0);
    if (mode === "unforwarded") {
      // Explicit test relay, not a UI retry: deliver exactly the first request once.
      const delayed = await owner.request.post(decisionPath, {
        headers: {
          "Idempotency-Key": sentKey,
          "X-Emorapy-Expected-Principal": actor,
          "Content-Type": "application/json",
        },
        data: JSON.parse(sentBody),
      });
      expect(delayed.status()).toBe(200);
      const payload = await delayed.json();
      expect(payload.receipt).toMatchObject({
        commandType: "private_learning.decide",
        targetId: proposal.id,
        resultingVersion: proposal.version + 1,
        idempotencyStatus: "created",
      });
      expect(payload.data.proposal).toMatchObject({
        id: proposal.id,
        status: "rejected",
        exactText: proposal.exactText,
      });
      expect(payload.data.memory).toBeNull();
      expect(
        await compilePrivateMemoryUsing(
          compiler.database,
          env.DEMO_FIXTURE_NAMESPACE,
          actor,
          "future_private_support",
        ),
      ).toEqual([]);
      await expect(editor).toHaveValue("Fictional unsaved Learning B");
      await expect(sharedEditor).toHaveValue("Fictional unsaved Shared B");
      await expect(
        page.getByText(
          "The rejection could not be confirmed. It may already have been recorded or may still finish.",
        ),
      ).toBeVisible();
      expect(browserApprovalPosts).toBe(1);
      expect(outcomePosts).toBe(0);
      expect(otherPosts).toBe(0);
      expect(
        (
          await observer.query(
            "select receipt_id from model_execution_receipts where fixture_namespace=$1 order by receipt_id",
            [env.DEMO_FIXTURE_NAMESPACE],
          )
        ).rows,
      ).toEqual(modelBefore.rows);
    }
    console.log(
      JSON.stringify({
        mode,
        receiptPresent: beforeReceipt.rowCount,
        proposalStatus: beforeRelay.rows[0]?.current_status,
        memoryStatus: beforeMemory.rows[0]?.current_status ?? null,
        modelReceiptsUnchanged: true,
        partnerUnchanged: true,
        browserApprovalPosts,
        outcomePosts,
        otherPosts,
        explicitDelayedRelay: mode === "unforwarded",
        operationPresent: Boolean(operationId),
      }),
    );
  } finally {
    await Promise.all([
      owner.close(),
      partner.close(),
      observer.end(),
      verifier.end(),
      compiler.close(),
    ]);
  }
});
