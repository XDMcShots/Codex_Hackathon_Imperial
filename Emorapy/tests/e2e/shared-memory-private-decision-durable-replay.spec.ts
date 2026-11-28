import { expect } from "@playwright/test";
import { Pool } from "pg";
import type { SharedMemoryActorReadModel } from "@/shared/contracts/memory";
import { startSession } from "./support/active-room";
import { test } from "./support/isolated-fictional-app";
import {
  openNoPlanOutcome,
  submitEligibleOutcome,
} from "./support/outcome-path";

for (const mode of ["awaiting-partner", "partner-accepted"] as const) {
  test(`[ACTIVE-105] durable approval replay ${mode} keeps receipt historical and projection current`, async ({
    browser,
    isolatedFixture,
  }) => {
    test.setTimeout(120_000);
    const { origin: baseURL, databaseUrl, namespace } = isolatedFixture;
    const db = new Pool({ connectionString: databaseUrl });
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
      const partnerActor = (await (await daniel.request.get("/api/me")).json())
        .data.id as string;
      const caseId = await openNoPlanOutcome(
        maya,
        daniel,
        `durable_replay_${mode.replaceAll("-", "_")}_${Date.now()}`,
      );
      await page.goto(`/cases/${caseId}/outcome`);
      await submitEligibleOutcome(
        page,
        "FICTIONAL_PRIVATE_OUTCOME_DURABLE_REPLAY",
      );
      await page
        .getByRole("button", { name: "Draft a private memory note" })
        .click();
      await page.getByRole("radio", { name: /Shared fact/ }).check();
      await page
        .getByRole("button", { name: "Review exact shared effect" })
        .click();
      const field = page.getByLabel("Exact wording under private review");
      await expect(field).toBeVisible();
      const text = "Fictional exact durable wording for recovery.";
      await field.fill(text);
      await page.getByRole("button", { name: "Save shared wording" }).click();
      await expect(
        page.getByText(
          "The exact wording was saved as a new private, unapproved version.",
        ),
      ).toBeVisible();
      const path = `/api/cases/${caseId}/shared-memory`;
      const read = async (context: typeof maya) => {
        const r = await context.request.get(path);
        expect(r.status()).toBe(200);
        return (await r.json()).data as SharedMemoryActorReadModel;
      };
      const initial = await read(maya);
      const proposal = initial.private.proposal;
      if (!proposal) throw new Error("Missing fictional proposal");
      expect(proposal).toMatchObject({
        target: "durable_shared_fact",
        status: "draft",
        exactText: text,
      });
      const beforePartner = await read(daniel);
      expect(JSON.stringify(beforePartner)).not.toContain(text);
      const modelBefore = await db.query(
        "select receipt_id from model_execution_receipts where fixture_namespace=$1 order by receipt_id",
        [namespace],
      );
      const decisionPath = `${path}/proposals/${proposal.id}/decisions`;
      const attempts: Array<{ key: string; body: string }> = [];
      let originalId = "",
        replaySeen = false;
      await page.route(`**${decisionPath}`, async (route) => {
        const req = route.request();
        if (req.method() !== "POST") return route.continue();
        expect(req.headers()["x-emorapy-expected-principal"]).toBe(actor);
        attempts.push({
          key: req.headers()["idempotency-key"] ?? "",
          body: req.postData() ?? "",
        });
        expect(req.postDataJSON()).toEqual({
          expectedProposalVersion: proposal.version,
          decision: "source_approve",
        });
        const response = await route.fetch();
        expect(response.status()).toBe(200);
        const json = await response.json();
        expect(json.receipt).toMatchObject({
          commandType: "shared_memory.decide_proposal",
          targetId: proposal.id,
          resultingVersion: proposal.version,
          idempotencyStatus: attempts.length === 1 ? "created" : "replayed",
        });
        if (attempts.length === 1) {
          originalId = json.receipt.operationId;
          expect(json.data.private.proposal.status).toBe("awaiting_partner");
          await route.fulfill({
            status: 500,
            json: {
              error: {
                code: "internal_failure",
                message: "Fictional controlled loss",
              },
            },
          });
          return;
        }
        expect(attempts).toHaveLength(2);
        expect(attempts[1]).toEqual(attempts[0]);
        expect(json.receipt.operationId).toBe(originalId);
        expect(json.data.private.proposal).toMatchObject({
          id: proposal.id,
          version: proposal.version,
          target: "durable_shared_fact",
          exactText: text,
          status: mode === "partner-accepted" ? "active" : "awaiting_partner",
        });
        replaySeen = true;
        await route.fulfill({ response, json });
      });
      await page
        .getByRole("button", { name: "Approve exact shared effect" })
        .click();
      await expect(
        page.getByText("Your decision could not be confirmed"),
      ).toBeVisible();
      const currentOwner = await read(maya);
      expect(currentOwner.private.proposal?.status).toBe("awaiting_partner");
      const currentPartner = await read(daniel);
      const visible = currentPartner.shared.proposals.find(
        (p) => p.id === proposal.id,
      );
      expect(visible).toMatchObject({
        target: "durable_shared_fact",
        exactText: text,
        status: "awaiting_partner",
        decisionToken: expect.stringMatching(/^sm1\.[A-Za-z0-9_-]{43}$/),
      });
      expect(visible).not.toHaveProperty("version");
      expect(
        currentPartner.shared.items.filter((item) => item.exactText === text),
      ).toHaveLength(0);
      if (mode === "partner-accepted") {
        const decisionToken = visible!.decisionToken!;
        const partnerResponse = await daniel.request.post(decisionPath, {
          headers: {
            "Idempotency-Key": `durable_partner_accept_${Date.now()}`,
            "X-Emorapy-Expected-Principal": partnerActor,
          },
          data: {
            decisionToken,
            decision: "accept",
          },
        });
        expect(partnerResponse.status()).toBe(200);
        const payload = await partnerResponse.json();
        expect(payload.receipt).toMatchObject({
          commandType: "shared_memory.decide_proposal",
          targetId: proposal.id,
          decisionToken,
          decision: "accept",
          idempotencyStatus: "created",
        });
        expect(payload.receipt).not.toHaveProperty("resultingVersion");
        const latest = await read(daniel);
        expect(
          latest.shared.items.some(
            (item) => item.exactText === text && item.status === "active",
          ),
        ).toBe(true);
      }
      await page.getByRole("button", { name: "Retry same decision" }).click();
      await expect.poll(() => replaySeen).toBe(true);
      await expect
        .poll(async () => {
          const retry = page.getByRole("button", {
            name: "Retry same decision",
          });
          return (await retry.count()) > 0 && (await retry.isEnabled());
        })
        .toBe(false);
      const ownerAfter = await read(maya);
      expect(ownerAfter.private.proposal?.status).toBe(
        mode === "partner-accepted" ? "active" : "awaiting_partner",
      );
      const rows = await db.query(
        "select d.actor_user_id,d.decision,d.proposal_version,v.exact_text,r.id as operation_id,r.idempotency_key from shared_memory_proposal_decisions d join shared_memory_proposal_versions v on v.proposal_id=d.proposal_id and v.version=d.proposal_version and v.fixture_namespace=d.fixture_namespace join operation_receipts r on r.id=d.operation_id and r.fixture_namespace=d.fixture_namespace where d.fixture_namespace=$1 and d.proposal_id=$2 order by d.created_at",
        [namespace, proposal.id],
      );
      expect(rows.rows).toHaveLength(mode === "partner-accepted" ? 2 : 1);
      expect(rows.rows[0]).toMatchObject({
        actor_user_id: actor,
        decision: "source_approve",
        proposal_version: String(proposal.version),
        exact_text: text,
        operation_id: originalId,
        idempotency_key: attempts[0]?.key,
      });
      if (mode === "partner-accepted")
        expect(rows.rows[1]).toMatchObject({
          actor_user_id: partnerActor,
          decision: "accept",
          proposal_version: String(proposal.version),
          exact_text: text,
        });
      if (mode === "partner-accepted") {
        await expect(
          page.getByText(
            "This exact proposal is now visible for your partner's explicit decision; it is not active yet.",
          ),
        ).toHaveCount(0);
        await expect
          .poll(
            async () =>
              await page
                .getByText(
                  /Current proposal status: active|private proposal changed|current.*could not be verified/i,
                )
                .count(),
          )
          .toBeGreaterThan(0);
      } else
        await expect(
          page.getByText("Current proposal status: awaiting partner.", {
            exact: false,
          }),
        ).toBeVisible();
      const modelAfter = await db.query(
        "select receipt_id from model_execution_receipts where fixture_namespace=$1 order by receipt_id",
        [namespace],
      );
      expect(modelAfter.rows).toEqual(modelBefore.rows);
    } finally {
      await Promise.all([maya.close(), daniel.close(), db.end()]);
    }
  });
}
