import { expect, test } from "@playwright/test";
import { Pool } from "pg";
import { parseTestDatabaseEnvironment } from "@/server/config/database-environment";
import type { SharedMemoryActorReadModel } from "@/shared/contracts/memory";
import { attestTestDatabaseTarget } from "../../scripts/database/postgresql-major-attestation";
import { startSession } from "./support/active-room";
import {
  openNoPlanOutcome,
  submitEligibleOutcome,
} from "./support/outcome-path";

for (const mode of ["older-response", "equal-dirty"] as const) {
  test(`[ACTIVE-105] background memory read ${mode} characterization`, async ({
    browser,
    baseURL,
  }) => {
    test.setTimeout(120_000);
    if (
      !baseURL ||
      process.env.APP_ENV !== "test" ||
      process.env.MODEL_PROVIDER !== "fake"
    )
      throw new Error("fictional fake test required");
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
      const actor = (await (await maya.request.get("/api/me")).json()).data
        .id as string;
      const caseId = await openNoPlanOutcome(
        maya,
        daniel,
        `memory_background_${mode.replaceAll("-", "_")}_${Date.now()}`,
      );
      await page.goto(`/cases/${caseId}/outcome`);
      await submitEligibleOutcome(
        page,
        "FICTIONAL_PRIVATE_SOURCE_NOT_FOR_PARTNER",
      );
      await page
        .getByRole("button", { name: "Draft a private memory note" })
        .click();
      await page
        .getByRole("button", { name: "Review exact shared effect" })
        .click();
      await expect(
        page.getByLabel("Exact wording under private review"),
      ).toBeVisible();
      await expect(
        page.getByRole("button", { name: "Creating private draft..." }),
      ).toHaveCount(0);
      const path = `/api/cases/${caseId}/shared-memory`;
      const read = async (context: typeof maya) => {
        const r = await context.request.get(path);
        expect(r.status()).toBe(200);
        return (await r.json()).data as SharedMemoryActorReadModel;
      };
      const initial = await read(maya);
      const proposal = initial.private.proposal;
      if (!proposal) throw new Error("Expected fictional private proposal");
      const partnerBefore = await read(daniel);
      const savedA = "Fictional A after old memory read started.";
      const equalB = "Fictional B typed locally and saved elsewhere.";
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      let captured = false;
      let heldVersion = 0;
      let getCount = 0;
      await page.route(`**${path}`, async (route) => {
        if (route.request().method() !== "GET") return route.continue();
        getCount++;
        if (getCount !== 1) return route.continue();
        expect(route.request().headers()["x-emorapy-expected-principal"]).toBe(
          actor,
        );
        if (mode === "older-response") {
          const response = await route.fetch();
          expect(response.status()).toBe(200);
          const payload = await response.json();
          heldVersion = payload.data.private.proposal.version;
          captured = true;
          await gate;
          await route.fulfill({ response, json: payload });
        } else {
          captured = true;
          await gate;
          await route.continue();
        }
      });
      await page.addInitScript((target) => {
        const w = window as unknown as { firstMemoryReadDelivered?: boolean };
        const original = window.fetch.bind(window);
        let reads = 0;
        window.fetch = async (...args) => {
          const url =
            typeof args[0] === "string"
              ? args[0]
              : args[0] instanceof Request
                ? args[0].url
                : args[0].href;
          const isMemoryRead =
            new URL(url, location.href).pathname === target &&
            (args[1]?.method ?? "GET") === "GET";
          const order = isMemoryRead ? ++reads : 0;
          const response = await original(...args);
          if (order === 1) w.firstMemoryReadDelivered = true;
          return response;
        };
      }, path);
      await page.goto(`/cases/${caseId}/outcome`);
      const editor = page.getByLabel("Exact wording under private review");
      await expect(editor).toBeVisible();
      await expect.poll(() => captured).toBe(true);
      let decisions = 0;
      page.on("request", (req) => {
        if (
          req.method() === "POST" &&
          new URL(req.url()).pathname ===
            `${path}/proposals/${proposal.id}/decisions`
        )
          decisions++;
      });
      const editPath = `${path}/proposals/${proposal.id}/edits`;
      let receiptId: string;
      if (mode === "older-response") {
        expect(heldVersion).toBe(proposal.version);
        await editor.fill(savedA);
        const responsePromise = page.waitForResponse(
          (r) =>
            r.request().method() === "POST" &&
            new URL(r.url()).pathname === editPath,
        );
        await page.getByRole("button", { name: "Save shared wording" }).click();
        const response = await responsePromise;
        expect(response.status()).toBe(200);
        const payload = await response.json();
        receiptId = payload.receipt.operationId;
        expect(payload.receipt).toMatchObject({
          commandType: "shared_memory.edit_proposal",
          targetId: proposal.id,
          resultingVersion: proposal.version + 1,
        });
        await expect(
          page.getByText(
            "The exact wording was saved as a new private, unapproved version.",
          ),
        ).toBeVisible();
        await expect(editor).toHaveValue(savedA);
      } else {
        await editor.fill(equalB);
        await expect(editor).toHaveValue(equalB);
        const response = await maya.request.post(editPath, {
          headers: {
            "Idempotency-Key": `fictional_equal_${Date.now()}`,
            "X-Emorapy-Expected-Principal": actor,
          },
          data: {
            expectedProposalVersion: proposal.version,
            exactText: equalB,
          },
        });
        expect(response.status()).toBe(200);
        const payload = await response.json();
        receiptId = payload.receipt.operationId;
        expect(payload.receipt).toMatchObject({
          commandType: "shared_memory.edit_proposal",
          targetId: proposal.id,
          resultingVersion: proposal.version + 1,
        });
      }
      const rows = await db.query(
        "select v.version,v.exact_text,r.actor_user_id,r.command_type from shared_memory_proposal_versions v join operation_receipts r on r.id=v.operation_id and r.fixture_namespace=v.fixture_namespace where v.fixture_namespace=$1 and v.proposal_id=$2 and r.id=$3",
        [env.DEMO_FIXTURE_NAMESPACE, proposal.id, receiptId],
      );
      expect(rows.rows).toEqual([
        {
          version: String(proposal.version + 1),
          exact_text: mode === "older-response" ? savedA : equalB,
          actor_user_id: actor,
          command_type: "shared_memory.edit_proposal",
        },
      ]);
      expect(await read(daniel)).toEqual(partnerBefore);
      release();
      await expect
        .poll(() =>
          page.evaluate(
            () =>
              (window as unknown as { firstMemoryReadDelivered?: boolean })
                .firstMemoryReadDelivered,
          ),
        )
        .toBe(true);
      await page.evaluate(
        () =>
          new Promise<void>((resolve) =>
            requestAnimationFrame(() => resolve()),
          ),
      );
      const sharedSection = page.getByRole("region", {
        name: "Sharing requires a new exact decision.",
      });
      if (mode === "older-response") {
        await expect(editor).toHaveValue(savedA);
        await expect(
          sharedSection.getByText(`Proposal v${proposal.version + 1}`, {
            exact: true,
          }),
        ).toBeVisible();
        expect((await read(maya)).private.proposal).toMatchObject({
          version: proposal.version + 1,
          exactText: savedA,
        });
      } else {
        await expect(
          sharedSection.getByText(`Proposal v${proposal.version + 1}`, {
            exact: true,
          }),
        ).toBeVisible();
        await expect(editor).toHaveValue(equalB);
        const approve = page.getByRole("button", {
          name: "Approve exact shared effect",
        });
        await expect(approve).toBeEnabled();
        expect(decisions).toBe(0);
        const decisionResponse = page.waitForResponse(
          (response) =>
            response.request().method() === "POST" &&
            new URL(response.url()).pathname ===
              `${path}/proposals/${proposal.id}/decisions`,
        );
        await approve.click();
        const response = await decisionResponse;
        expect(response.status()).toBe(200);
        expect(
          response.request().headers()["x-emorapy-expected-principal"],
        ).toBe(actor);
        expect(response.request().postDataJSON()).toMatchObject({
          decision: "source_approve",
          expectedProposalVersion: proposal.version + 1,
        });
        const payload = await response.json();
        expect(payload.receipt).toMatchObject({
          commandType: "shared_memory.decide_proposal",
          targetId: proposal.id,
          resultingVersion: proposal.version + 1,
        });
        expect(decisions).toBe(1);
      }
      const decisionRows = await db.query(
        "select count(*)::int as count from shared_memory_proposal_decisions where fixture_namespace=$1 and proposal_id=$2",
        [env.DEMO_FIXTURE_NAMESPACE, proposal.id],
      );
      expect(decisionRows.rows[0].count).toBe(
        mode === "older-response" ? 0 : 1,
      );
      const partnerAfter = await read(daniel);
      if (mode === "older-response")
        expect(partnerAfter).toEqual(partnerBefore);
      else {
        expect(
          partnerAfter.shared.items.some(
            (item) => item.status === "active" && item.exactText === equalB,
          ),
        ).toBe(true);
        expect(JSON.stringify(partnerAfter)).not.toContain(
          "FICTIONAL_PRIVATE_SOURCE_NOT_FOR_PARTNER",
        );
      }
    } finally {
      release();
      await Promise.all([maya.close(), daniel.close(), db.end()]);
    }
  });
}
