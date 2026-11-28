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

test("[ACTIVE-105] rejecting a partner correction changes the partner projection while the item stays suspended", async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(120_000);
  if (
    !baseURL ||
    process.env.APP_ENV !== "test" ||
    process.env.MODEL_PROVIDER !== "fake"
  )
    throw new Error("isolated fictional fake profile required");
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
    const actor = (await (await maya.request.get("/api/me")).json()).data
      .id as string;
    const partner = (await (await daniel.request.get("/api/me")).json()).data
      .id as string;
    expect(actor).not.toBe(partner);
    const caseId = await openNoPlanOutcome(
      maya,
      daniel,
      `correction_reject_${Date.now()}`,
    );
    await page.goto(`/cases/${caseId}/outcome`);
    await submitEligibleOutcome(
      page,
      "Fictional owner insight to investigate correction rejection.",
    );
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
      headers: { "Idempotency-Key": `correction_create_${Date.now()}` },
      data: {
        target: "durable_shared_fact",
        expectedPrivateProposalVersion: source.privateProposalVersion,
      },
    });
    expect(created.status()).toBe(200);
    const proposal = ((await created.json()).data as SharedMemoryActorReadModel)
      .private.proposal;
    if (!proposal) throw new Error("Missing proposal");
    const decidePath = `${path}/proposals/${proposal.id}/decisions`;
    const approve = await maya.request.post(decidePath, {
      headers: { "Idempotency-Key": `correction_approve_${Date.now()}` },
      data: {
        expectedProposalVersion: proposal.version,
        decision: "source_approve",
      },
    });
    expect(approve.status()).toBe(200);
    const accept = await daniel.request.post(decidePath, {
      headers: { "Idempotency-Key": `correction_accept_${Date.now()}` },
      data: {
        decisionToken: await readPartnerDecisionToken(
          daniel.request,
          path,
          proposal.id,
        ),
        decision: "accept",
      },
    });
    expect(accept.status()).toBe(200);
    const item = (
      (await accept.json()).data as SharedMemoryActorReadModel
    ).shared.items.find(
      (x) => x.status === "active" && x.target === "durable_shared_fact",
    );
    if (!item) throw new Error("Missing accepted fictional item");
    const correctionText = "FICTIONAL_PARTNER_CORRECTION_FOR_REJECTION";
    const correction = await daniel.request.post(
      `${path}/items/${item.id}/corrections`,
      {
        headers: { "Idempotency-Key": `correction_submit_${Date.now()}` },
        data: { expectedItemVersion: item.version, exactText: correctionText },
      },
    );
    expect(correction.status()).toBe(200);
    const ownerBefore = await read(maya);
    const partnerBefore = await read(daniel);
    const sourceReview = ownerBefore.private.proposal;
    if (!sourceReview) throw new Error("Missing pending source review");
    expect(sourceReview).toMatchObject({
      id: proposal.id,
      status: "correction_pending",
      exactText: correctionText,
    });
    expect(
      partnerBefore.shared.proposals.find((x) => x.id === proposal.id),
    ).toMatchObject({
      status: "correction_pending",
      projection: "own_submitted_correction",
      exactText: correctionText,
    });
    expect(
      partnerBefore.shared.items.find((x) => x.id === item.id),
    ).toMatchObject({
      status: "correction_pending",
      version: item.version + 1,
    });
    const beforeEvents = await db.query(
      "select count(*)::int as count from room_domain_events where fixture_namespace=$1 and case_id=$2 and event_type='room_shared_memory.changed'",
      [env.DEMO_FIXTURE_NAMESPACE, caseId],
    );
    const modelBefore = await db.query(
      "select receipt_id from model_execution_receipts where fixture_namespace=$1 order by receipt_id",
      [env.DEMO_FIXTURE_NAMESPACE],
    );
    await page.reload();
    await expect(
      page.getByLabel("Exact wording under private review"),
    ).toHaveValue(correctionText);
    const rejectResponse = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname === decidePath,
    );
    const region = page.getByRole("region", {
      name: "Sharing requires a new exact decision.",
    });
    await region.getByRole("button", { name: "Reject", exact: true }).click();
    const response = await rejectResponse;
    expect(response.status()).toBe(200);
    const ack = await response.json();
    expect(ack.receipt).toMatchObject({
      commandType: "shared_memory.decide_proposal",
      targetId: proposal.id,
      resultingVersion: sourceReview.version,
      idempotencyStatus: "created",
    });
    const ownerAfter = await read(maya);
    const partnerAfter = await read(daniel);
    expect(ownerAfter.private.proposal).toMatchObject({
      id: proposal.id,
      status: "rejected",
      version: sourceReview.version,
    });
    expect(
      partnerAfter.shared.proposals.find((x) => x.id === proposal.id),
    ).toBeUndefined();
    expect(
      partnerAfter.shared.items.find((x) => x.id === item.id),
    ).toMatchObject({
      status: "correction_pending",
      version: item.version + 1,
    });
    const suspendedItem = partnerAfter.shared.items.find(
      (x) => x.id === item.id,
    );
    expect(suspendedItem?.availableActions).toEqual(["withdraw"]);
    expect(ownerAfter.private.availableActions).not.toContain("edit_proposal");
    expect(ownerAfter.private.availableActions).not.toContain(
      "approve_proposal",
    );
    expect(ownerAfter.private.availableActions).not.toContain(
      "create_proposal",
    );
    const recorrect = await daniel.request.post(
      `${path}/items/${item.id}/corrections`,
      {
        headers: { "Idempotency-Key": `correction_retry_${Date.now()}` },
        data: {
          expectedItemVersion: item.version + 1,
          exactText: "Fictional another correction.",
        },
      },
    );
    expect(recorrect.status()).toBe(409);
    expect((await recorrect.json()).error.code).toBe("stale_version");
    const reapprove = await maya.request.post(decidePath, {
      headers: { "Idempotency-Key": `correction_reapprove_${Date.now()}` },
      data: {
        expectedProposalVersion: sourceReview.version,
        decision: "source_approve",
      },
    });
    expect(reapprove.status()).toBe(409);
    expect((await reapprove.json()).error.code).toBe("invalid_transition");
    const recreate = await maya.request.post(path, {
      headers: { "Idempotency-Key": `correction_recreate_${Date.now()}` },
      data: {
        target: "durable_shared_fact",
        expectedPrivateProposalVersion: source.privateProposalVersion,
      },
    });
    expect(recreate.status()).toBe(409);
    expect((await recreate.json()).error.code).toBe("invalid_transition");
    const afterEvents = await db.query(
      "select count(*)::int as count from room_domain_events where fixture_namespace=$1 and case_id=$2 and event_type='room_shared_memory.changed'",
      [env.DEMO_FIXTURE_NAMESPACE, caseId],
    );
    expect(afterEvents.rows[0].count).toBe(beforeEvents.rows[0].count + 1);
    const decisions = await db.query(
      "select actor_user_id, decision, proposal_version from shared_memory_proposal_decisions where fixture_namespace=$1 and operation_id=$2",
      [env.DEMO_FIXTURE_NAMESPACE, ack.receipt.operationId],
    );
    expect(decisions.rows).toEqual([
      {
        actor_user_id: actor,
        decision: "source_reject",
        proposal_version: String(sourceReview.version),
      },
    ]);
    const modelAfter = await db.query(
      "select receipt_id from model_execution_receipts where fixture_namespace=$1 order by receipt_id",
      [env.DEMO_FIXTURE_NAMESPACE],
    );
    expect(modelAfter.rows).toEqual(modelBefore.rows);
    await expect(
      page.getByText(
        "The correction was rejected. This decision does not restore the previous shared item.",
      ),
    ).toBeVisible();
  } finally {
    await Promise.all([maya.close(), daniel.close(), db.end()]);
  }
});
