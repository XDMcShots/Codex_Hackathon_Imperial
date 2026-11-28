import { expect, test } from "@playwright/test";
import { Pool } from "pg";
import { parseTestDatabaseEnvironment } from "@/server/config/database-environment";
import { attestTestDatabaseTarget } from "../../scripts/database/postgresql-major-attestation";
import { startSession } from "./support/active-room";
import {
  openNoPlanOutcome,
  submitEligibleOutcome,
} from "./support/outcome-path";

for (const ordering of ["stale", "newer"] as const) {
  for (const edits of ["later", "unchanged"] as const) {
    test(`[ACTIVE-105] private proposal ${ordering} ${edits}`, async ({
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
        const identity = `memory_concurrent_${ordering}_${edits}_${Date.now()}`;
        const caseId = await openNoPlanOutcome(maya, daniel, identity);
        const actor = (await (await maya.request.get("/api/me")).json()).data
          .id as string;
        await page.goto(`/cases/${caseId}/outcome`);
        await submitEligibleOutcome(
          page,
          "Fictional owner insight for exact proposal review.",
        );
        await page
          .getByRole("button", { name: "Draft a private memory note" })
          .click();
        await page
          .getByRole("button", { name: "Review exact shared effect" })
          .click();
        const editor = page.getByLabel("Exact wording under private review");
        await expect(editor).toBeVisible();
        const memory = async (context: typeof maya) => {
          const response = await context.request.get(
            `/api/cases/${caseId}/shared-memory`,
          );
          expect(response.status()).toBe(200);
          return (await response.json()).data;
        };
        const before = await memory(maya);
        const proposal = before.private.proposal;
        expect(proposal.status).toBe("draft");
        const partnerBefore = await memory(daniel);
        const first = "Fictional A sent from the first private view.";
        const later = "Fictional B typed while the first edit is pending.";
        const newer = "Fictional C saved from another same-owner request.";
        await editor.fill(first);
        const gate = new Promise<void>((resolve) => {
          release = resolve;
        });
        let count = 0;
        let decisionPosts = 0;
        let status = 0;
        let firstId = "";
        let firstKey = "";
        let captured = false;
        page.on("request", (request) => {
          if (
            request.method() === "POST" &&
            new URL(request.url()).pathname ===
              `/api/cases/${caseId}/shared-memory/proposals/${proposal.id}/decisions`
          )
            decisionPosts++;
        });
        const path = `/api/cases/${caseId}/shared-memory/proposals/${proposal.id}/edits`;
        await page.route(`**${path}`, async (route) => {
          count++;
          firstKey = route.request().headers()["idempotency-key"] ?? "";
          expect(
            route.request().headers()["x-emorapy-expected-principal"],
          ).toBe(actor);
          expect(route.request().postDataJSON()).toEqual({
            expectedProposalVersion: proposal.version,
            exactText: first,
          });
          captured = true;
          if (ordering === "stale") await gate;
          const response = await route.fetch();
          status = response.status();
          const body = await response.json();
          if (ordering === "stale")
            expect(body.error.code).toBe("stale_version");
          else {
            expect(body.receipt).toMatchObject({
              commandType: "shared_memory.edit_proposal",
              targetId: proposal.id,
              resultingVersion: proposal.version + 1,
              idempotencyStatus: "created",
            });
            firstId = body.receipt.operationId;
            await gate;
          }
          await route.fulfill({ response, json: body });
        });
        await page.getByRole("button", { name: "Save shared wording" }).click();
        await expect.poll(() => captured).toBe(true);
        if (ordering === "newer") await expect.poll(() => status).toBe(200);
        if (edits === "later") {
          await editor.fill(later);
          await expect(editor).toHaveValue(later);
        }
        const cKey = `${identity}_other_edit`;
        const cVersion = proposal.version + (ordering === "newer" ? 1 : 0);
        const cResponse = await maya.request.post(path, {
          headers: {
            "Idempotency-Key": cKey,
            "X-Emorapy-Expected-Principal": actor,
          },
          data: { expectedProposalVersion: cVersion, exactText: newer },
        });
        expect(cResponse.status()).toBe(200);
        const cResult = await cResponse.json();
        expect(cResult.receipt).toMatchObject({
          commandType: "shared_memory.edit_proposal",
          targetId: proposal.id,
          resultingVersion: cVersion + 1,
          idempotencyStatus: "created",
        });
        const rows = await db.query(
          "select v.version, v.exact_text, r.actor_user_id, r.idempotency_key from shared_memory_proposal_versions v join operation_receipts r on r.id=v.operation_id and r.fixture_namespace=v.fixture_namespace where v.fixture_namespace=$1 and v.proposal_id=$2 and r.id=$3",
          [
            env.DEMO_FIXTURE_NAMESPACE,
            proposal.id,
            cResult.receipt.operationId,
          ],
        );
        expect(rows.rows).toEqual([
          {
            version: String(cVersion + 1),
            exact_text: newer,
            actor_user_id: actor,
            idempotency_key: cKey,
          },
        ]);
        if (ordering === "newer") {
          const aRows = await db.query(
            "select v.exact_text, r.actor_user_id, r.idempotency_key from shared_memory_proposal_versions v join operation_receipts r on r.id=v.operation_id and r.fixture_namespace=v.fixture_namespace where v.fixture_namespace=$1 and r.id=$2",
            [env.DEMO_FIXTURE_NAMESPACE, firstId],
          );
          expect(aRows.rows).toEqual([
            {
              exact_text: first,
              actor_user_id: actor,
              idempotency_key: firstKey,
            },
          ]);
        }
        release();
        await expect.poll(() => status).toBe(ordering === "stale" ? 409 : 200);
        await expect(
          page.getByRole("button", { name: "Saving..." }),
        ).toHaveCount(0);
        const latest = await memory(maya);
        expect(latest.private.proposal).toMatchObject({
          id: proposal.id,
          version: cVersion + 1,
          status: "draft",
          exactText: newer,
        });
        expect(await memory(daniel)).toEqual(partnerBefore);
        expect(count).toBe(1);
        expect(decisionPosts).toBe(0);
        if (ordering === "stale") {
          const noA = await db.query(
            "select id from operation_receipts where fixture_namespace=$1 and actor_user_id=$2 and command_type='shared_memory.edit_proposal' and idempotency_key=$3",
            [env.DEMO_FIXTURE_NAMESPACE, actor, firstKey],
          );
          expect(noA.rows).toHaveLength(0);
        }
        await expect
          .soft(editor)
          .toHaveValue(
            edits === "later" ? later : ordering === "stale" ? first : newer,
          );
        if (ordering === "stale" || edits === "later")
          await expect
            .soft(
              page.getByRole("button", { name: "Approve exact shared effect" }),
            )
            .toBeDisabled();
        await expect
          .soft(
            page.getByRole("status").filter({
              hasText: /newer.*version|proposal.*changed|review.*current/i,
            }),
          )
          .toBeVisible();
        expect(decisionPosts).toBe(0);
      } finally {
        release();
        await Promise.all([maya.close(), daniel.close(), db.end()]);
      }
    });
  }
}
