import { expect } from "@playwright/test";
import { test } from "./support/isolated-fictional-app";
import { Pool } from "pg";

import { startSession } from "./support/active-room";

for (const action of ["create", "edit"] as const)
  for (const scenario of ["committed", "unforwarded", "normal"] as const) {
    test(`[ACTIVE-085] fictional proposal ${action} ${scenario} deadline`, async ({
      browser,
      isolatedFixture,
    }) => {
      test.setTimeout(90_000);
      const { origin: baseURL, databaseUrl, namespace } = isolatedFixture;
      const db = new Pool({ connectionString: databaseUrl });
      const maya = await browser.newContext({ baseURL });
      const daniel = await browser.newContext({ baseURL });
      const page = await maya.newPage();
      let release = () => {};
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      try {
        await Promise.all([
          startSession(page, "Maya"),
          startSession(await daniel.newPage(), "Daniel"),
        ]);
        const actor = (await (await maya.request.get("/api/me")).json()).data
          .id as string;
        const partner = (await (await daniel.request.get("/api/me")).json())
          .data.id as string;
        expect(actor).not.toBe(partner);
        const initialLabel = "Fictional original saved terms";
        const changedLabel = "Fictional owner changed terms";
        const initialExpiry = "2099-08-01T12:34:56.789Z";
        let proposalId = "",
          initialVersion = 0;
        if (action === "edit") {
          const create = await maya.request.post("/api/relationships", {
            headers: {
              "Idempotency-Key": `save_deadline_setup_${scenario}_${Date.now()}`,
            },
            data: {
              inviteeUserId: partner,
              neutralLabel: initialLabel,
              expiresAt: initialExpiry,
            },
          });
          expect(create.status()).toBe(200);
          const initial = (await create.json()).data;
          proposalId = initial.id;
          initialVersion = initial.version;
          const accepted = await maya.request.post(
            `/api/relationships/${proposalId}/decisions`,
            {
              data: {
                proposalVersion: initialVersion,
                expectedVersion: initialVersion,
                decision: "accept",
              },
            },
          );
          expect(accepted.status()).toBe(200);
        }
        await page.goto("/relationship");
        const label = page.getByLabel("Neutral relationship label");
        await label.fill(changedLabel);
        const expires =
          action === "edit"
            ? initialExpiry
            : `${await page.getByLabel("Proposal expires on").inputValue()}T23:59:59.000Z`;
        await page.clock.install();
        const method = action === "create" ? "POST" : "PATCH";
        const path =
          action === "create"
            ? "/api/relationships"
            : `/api/relationships/${proposalId}`;
        let requests = 0,
          actualStatus = 0,
          actorHeader = "",
          key = "",
          body: unknown = null;
        const result: {
          receipt: {
            operationId: string;
            commandType: string;
            targetId: string;
            resultingVersion: number;
            idempotencyStatus: string;
          } | null;
        } = { receipt: null };
        await page.route(`**${path}`, async (route) => {
          if (route.request().method() !== method) return route.continue();
          requests++;
          actorHeader =
            route.request().headers()["x-emorapy-expected-principal"] ?? "";
          key = route.request().headers()["idempotency-key"] ?? "";
          body = route.request().postDataJSON();
          if (scenario === "unforwarded") {
            await held;
            await route.abort();
            return;
          }
          const response = await route.fetch();
          const payload = await response.json();
          actualStatus = response.status();
          expect(actualStatus).toBe(200);
          expect(payload.receipt).toMatchObject({
            commandType: `relationship.proposal.${action}`,
            targetId: payload.data.id,
            resultingVersion: initialVersion + 1,
            idempotencyStatus: "created",
          });
          expect(payload.data).toMatchObject({
            version: initialVersion + 1,
            neutralLabel: changedLabel,
            expiresAt: expires,
            status: "proposed",
            currentActorDecision: null,
            acceptanceCount: 0,
            relationshipId: null,
            initiator: { id: actor },
            invitee: { id: partner },
          });
          if (action === "edit") expect(payload.data.id).toBe(proposalId);
          proposalId = payload.data.id;
          result.receipt = payload.receipt;
          if (scenario === "committed") await held;
          await route.fulfill({ response, json: payload });
        });
        await page
          .getByRole("button", {
            name: action === "create" ? "Create proposal" : "Save changes",
          })
          .click();
        await expect.poll(() => requests).toBe(1);
        if (scenario !== "unforwarded")
          await expect.poll(() => actualStatus).toBe(200);
        expect(actorHeader).toBe(actor);
        expect(key).toBeTruthy();
        expect(body).toEqual(
          action === "create"
            ? {
                inviteeUserId: partner,
                neutralLabel: changedLabel,
                expiresAt: expires,
              }
            : {
                expectedVersion: initialVersion,
                neutralLabel: changedLabel,
                expiresAt: expires,
              },
        );
        const rows = await db.query<{
          id: string;
          current_version: string;
          status: string;
          neutral_label: string;
          expires_at: Date;
          decisions: string;
          first_version_accepts: string;
          actor_user_id: string | null;
        }>(
          `select p.id,p.current_version,p.status,v.neutral_label,v.expires_at,
           (select count(*)::text from relationship_proposal_decisions d where d.proposal_id=p.id and d.proposal_version=p.current_version) as decisions,
           (select count(*)::text from relationship_proposal_decisions d where d.proposal_id=p.id and d.proposal_version=1 and d.decision='accept') as first_version_accepts,
           (select r.actor_user_id from operation_receipts r where r.id=$4 and r.fixture_namespace=p.fixture_namespace) as actor_user_id
           from relationship_proposals p join relationship_proposal_versions v on v.proposal_id=p.id and v.version=p.current_version
           where p.fixture_namespace=$1 and p.initiator_user_id=$2 and p.invitee_user_id=$3`,
          [namespace, actor, partner, result.receipt?.operationId ?? null],
        );
        if (action === "create" && scenario === "unforwarded") {
          expect(rows.rows).toHaveLength(0);
          expect(result.receipt).toBeNull();
        } else {
          expect(rows.rows).toHaveLength(1);
          const row = rows.rows[0]!;
          expect(row.id).toBe(proposalId);
          if (scenario === "unforwarded") {
            expect(row).toMatchObject({
              current_version: "1",
              status: "accepted_by_one",
              neutral_label: initialLabel,
              decisions: "1",
              first_version_accepts: "1",
              actor_user_id: null,
            });
            expect(row.expires_at.toISOString()).toBe(initialExpiry);
          } else {
            expect(row).toMatchObject({
              current_version: String(initialVersion + 1),
              status: "proposed",
              neutral_label: changedLabel,
              decisions: "0",
              first_version_accepts: action === "edit" ? "1" : "0",
              actor_user_id: actor,
            });
            expect(row.expires_at.toISOString()).toBe(expires);
            expect(result.receipt).not.toBeNull();
          }
        }
        if (scenario === "normal") {
          await expect(
            page
              .getByRole("region", { name: "Saved proposal" })
              .getByText(changedLabel),
          ).toBeVisible();
          await expect(
            page.getByRole("button", { name: "Confirm request" }),
          ).toBeEnabled();
        } else {
          await page.clock.fastForward(10_001);
          await expect(
            page.getByText(
              "Your changes may already have been saved. The save is unconfirmed.",
              { exact: false },
            ),
          ).toBeVisible();
          await expect(
            page.getByRole("link", { name: "Reload relationship" }),
          ).toBeVisible();
          await expect(label).toHaveValue(changedLabel);
          await expect(label).toBeDisabled();
          await expect(
            page.getByRole("button", {
              name: action === "create" ? "Create proposal" : "Save changes",
            }),
          ).toBeDisabled();
          if (action === "edit")
            await expect(
              page.getByRole("button", { name: "Confirm request" }),
            ).toHaveCount(0);
          await page.clock.fastForward(60_000);
          expect(requests).toBe(1);
          if (scenario === "committed") {
            release();
            await page.clock.runFor(100);
            await expect(
              page.getByRole("link", { name: "Reload relationship" }),
            ).toBeVisible();
            await expect(label).toHaveValue(changedLabel);
            expect(requests).toBe(1);
          }
        }
      } finally {
        release();
        await Promise.all([maya.close(), daniel.close(), db.end()]);
      }
    });
  }
