import { expect, test } from "@playwright/test";
import { Pool } from "pg";

import { parseTestDatabaseEnvironment } from "@/server/config/database-environment";
import { attestTestDatabaseTarget } from "../../scripts/database/postgresql-major-attestation";
import { createActiveRoom, startSession } from "./support/active-room";

for (const mode of ["committed", "not-forwarded"] as const) {
  test(`[ACTIVE-088] fictional ${mode} dismissal response loss before explicit Stop`, async ({
    browser,
    baseURL,
  }) => {
    test.setTimeout(90_000);
    if (
      !baseURL ||
      process.env.APP_ENV !== "test" ||
      process.env.MODEL_PROVIDER !== "fake"
    )
      throw new Error("Isolated fictional fake profile required.");
    const environment = parseTestDatabaseEnvironment(process.env);
    await attestTestDatabaseTarget(environment.DATABASE_URL);
    const pool = new Pool({ connectionString: environment.DATABASE_URL });
    const owner = await browser.newContext({ baseURL });
    const partner = await browser.newContext({ baseURL });
    const page = await owner.newPage();
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    try {
      await Promise.all([
        startSession(page, "Maya"),
        startSession(await partner.newPage(), "Daniel"),
      ]);
      const actor = (await (await owner.request.get("/api/me")).json()).data
        .id as string;
      const partnerId = (await (await partner.request.get("/api/me")).json())
        .data.id as string;
      expect(actor).not.toBe(partnerId);
      const { caseId } = await createActiveRoom(
        owner,
        partner,
        `safety_unknown_${mode.replaceAll("-", "_")}_${Date.now()}`,
      );
      const room = (
        await (await owner.request.get(`/api/cases/${caseId}/room`)).json()
      ).data;
      const opened = await owner.request.post(
        `/api/cases/${caseId}/safety/checks`,
        {
          headers: {
            "Idempotency-Key": `safety_open_${crypto.randomUUID()}`,
            "X-Emorapy-Expected-Principal": actor,
          },
          data: { expectedCaseVersion: room.roomVersion },
        },
      );
      expect(opened.status()).toBe(200);
      const check = (await opened.json()).data.check;
      const draftKey = `emorapy:room-draft:v1:${actor}:${room.roomId}`;
      await page.goto(`/cases/${caseId}/safety`);
      await page.evaluate(
        (key) =>
          sessionStorage.setItem(
            key,
            JSON.stringify({ text: "FICTIONAL_UNSENT_SAFETY_DRAFT" }),
          ),
        draftKey,
      );
      await page
        .getByText("Private support and shared safety", { exact: true })
        .click();
      const dismiss = page.getByRole("button", {
        name: "Dismiss private check",
      });
      const stop = page.getByRole("button", { name: "Stop shared activity" });
      await expect(dismiss).toBeEnabled();
      await expect(stop).toBeEnabled();
      const path = `/api/cases/${caseId}/safety/checks/${check.id}/actions`;
      const attempts: Array<{ action: string; key: string; body: string }> = [];
      let firstStarted = false;
      let firstRealStatus = 0;
      let safetyReads = 0;
      await page.route(`**/api/cases/${caseId}/safety`, async (route) => {
        if (route.request().method() === "GET") safetyReads += 1;
        await route.continue();
      });
      await page.route(`**${path}`, async (route) => {
        if (route.request().method() !== "POST") return route.continue();
        const request = route.request();
        const body = request.postDataJSON();
        expect(request.headers()["x-emorapy-expected-principal"]).toBe(actor);
        attempts.push({
          action: body.action,
          key: request.headers()["idempotency-key"] ?? "",
          body: request.postData() ?? "",
        });
        if (body.action !== "dismiss") return route.continue();
        if (mode === "committed") {
          const response = await route.fetch();
          firstRealStatus = response.status();
          expect(firstRealStatus).toBe(200);
          const data = await response.json();
          expect(data.receipt).toMatchObject({
            commandType: "safety_check.dismiss",
            targetId: check.id,
            resultingVersion: check.version + 1,
            idempotencyStatus: "created",
          });
        }
        firstStarted = true;
        await gate;
        await route.fulfill({
          status: 500,
          json: {
            error: {
              code: "internal_failure",
              message: "Fictional response loss.",
            },
          },
        });
      });
      await page.clock.install();
      await dismiss.click();
      await expect.poll(() => firstStarted).toBe(true);
      await expect(
        page.getByRole("button", { name: "Dismissing..." }),
      ).toBeDisabled();
      await expect(stop).toBeEnabled();
      await page.clock.fastForward(60_000);
      await expect(page.getByText(/Dismissal is unconfirmed/)).toBeVisible();
      expect(attempts).toHaveLength(1);
      release();
      await expect(stop).toBeEnabled();
      const beforeStop = await owner.request.get(`/api/cases/${caseId}/safety`);
      expect(beforeStop.status()).toBe(200);
      expect((await beforeStop.json()).data.state).toBe(
        mode === "committed" ? "ordinary_flow" : "private_check",
      );
      const responsePromise = page.waitForResponse(
        (response) =>
          response.request().method() === "POST" &&
          new URL(response.url()).pathname === path &&
          response.request().postDataJSON().action === "activate_hold",
      );
      await stop.click();
      const response = await responsePromise;
      expect(response.status()).toBe(mode === "committed" ? 409 : 200);
      if (mode === "committed") {
        expect((await response.json()).error.code).toBe("stale_version");
        await expect(
          page.getByText(/The stop request could not be confirmed/),
        ).toBeVisible();
        expect(safetyReads).toBe(0);
        await page
          .getByRole("button", { name: "Check current safety status" })
          .click();
        await expect.poll(() => safetyReads).toBe(1);
        await expect(
          page.getByRole("button", { name: "Open private check" }),
        ).toBeVisible();
      } else {
        expect((await response.json()).data.state).toBe("safety_hold");
        await expect(
          page.getByRole("heading", {
            name: "This shared space is unavailable.",
          }),
        ).toBeVisible();
      }
      expect(attempts).toHaveLength(2);
      expect(attempts.map((attempt) => attempt.action)).toEqual([
        "dismiss",
        "activate_hold",
      ]);
      expect(attempts[1]!.key).not.toBe(attempts[0]!.key);
      const rows = await pool.query(
        "select h.owner_user_id,h.current_status,h.current_version,c.status as case_status from safety_holds h join repair_cases c on c.id=h.case_id and c.fixture_namespace=h.fixture_namespace where h.fixture_namespace=$1 and h.id=$2",
        [environment.DEMO_FIXTURE_NAMESPACE, check.id],
      );
      expect(rows.rows).toMatchObject([
        {
          owner_user_id: actor,
          current_status: mode === "committed" ? "dismissed" : "active_hold",
          case_status: mode === "committed" ? "room_active" : "safety_hold",
        },
      ]);
      const receipts = await pool.query(
        "select actor_user_id,command_type,idempotency_key from operation_receipts where fixture_namespace=$1 and target_id=$2 and command_type in ('safety_check.dismiss','safety_hold.activate') order by command_type",
        [environment.DEMO_FIXTURE_NAMESPACE, check.id],
      );
      expect(receipts.rows).toEqual([
        {
          actor_user_id: actor,
          command_type:
            mode === "committed"
              ? "safety_check.dismiss"
              : "safety_hold.activate",
          idempotency_key:
            mode === "committed" ? attempts[0]!.key : attempts[1]!.key,
        },
      ]);
      const partnerRead = await partner.request.get(
        `/api/cases/${caseId}/safety`,
      );
      expect(partnerRead.status()).toBe(200);
      expect((await partnerRead.json()).data.state).toBe(
        mode === "committed" ? "ordinary_flow" : "safety_hold",
      );
      expect(
        await page.evaluate(
          (key) => JSON.parse(sessionStorage.getItem(key) ?? "null")?.text,
          draftKey,
        ),
      ).toBe("FICTIONAL_UNSENT_SAFETY_DRAFT");
      if (mode === "committed") {
        const reopenedResponse = page.waitForResponse(
          (reply) =>
            reply.request().method() === "POST" &&
            new URL(reply.url()).pathname ===
              `/api/cases/${caseId}/safety/checks`,
        );
        await page.getByRole("button", { name: "Open private check" }).click();
        const reopened = await reopenedResponse;
        expect(reopened.status()).toBe(200);
        const reopenedCheck = (await reopened.json()).data.check;
        expect(reopenedCheck.id).not.toBe(check.id);
        const secondStop = page.waitForResponse(
          (reply) =>
            reply.request().method() === "POST" &&
            new URL(reply.url()).pathname ===
              `/api/cases/${caseId}/safety/checks/${reopenedCheck.id}/actions`,
        );
        await page
          .getByRole("button", { name: "Stop shared activity" })
          .click();
        const completed = await secondStop;
        expect(completed.status()).toBe(200);
        const completedData = await completed.json();
        expect(completedData.data.state).toBe("safety_hold");
        expect(completedData.receipt).toMatchObject({
          commandType: "safety_hold.activate",
          targetId: reopenedCheck.id,
          idempotencyStatus: "created",
        });
        await expect(
          page.getByRole("heading", {
            name: "This shared space is unavailable.",
          }),
        ).toBeVisible();
        const partnerAfter = await partner.request.get(
          `/api/cases/${caseId}/safety`,
        );
        expect((await partnerAfter.json()).data.state).toBe("safety_hold");
        expect(
          await page.evaluate(
            (key) => JSON.parse(sessionStorage.getItem(key) ?? "null")?.text,
            draftKey,
          ),
        ).toBe("FICTIONAL_UNSENT_SAFETY_DRAFT");
      }
    } finally {
      release();
      await Promise.all([owner.close(), partner.close(), pool.end()]);
    }
  });
}

test("[ACTIVE-088] fictional private check opening remains pending when its request never returns", async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(90_000);
  if (
    !baseURL ||
    process.env.APP_ENV !== "test" ||
    process.env.MODEL_PROVIDER !== "fake"
  )
    throw new Error("Isolated fictional fake profile required.");
  const environment = parseTestDatabaseEnvironment(process.env);
  await attestTestDatabaseTarget(environment.DATABASE_URL);
  const pool = new Pool({ connectionString: environment.DATABASE_URL });
  const owner = await browser.newContext({ baseURL });
  const partner = await browser.newContext({ baseURL });
  const page = await owner.newPage();
  let release = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  try {
    await Promise.all([
      startSession(page, "Maya"),
      startSession(await partner.newPage(), "Daniel"),
    ]);
    const actor = (await (await owner.request.get("/api/me")).json()).data
      .id as string;
    const { caseId } = await createActiveRoom(
      owner,
      partner,
      `safety_open_stalled_${Date.now()}`,
    );
    const room = (
      await (await owner.request.get(`/api/cases/${caseId}/room`)).json()
    ).data;
    const draftKey = `emorapy:room-draft:v1:${actor}:${room.roomId}`;
    await page.goto(`/cases/${caseId}/safety`);
    await page.evaluate(
      (key) =>
        sessionStorage.setItem(
          key,
          JSON.stringify({ text: "FICTIONAL_OPEN_STALLED_DRAFT" }),
        ),
      draftKey,
    );
    await page
      .getByText("Private support and shared safety", { exact: true })
      .click();
    let posts = 0;
    await page.route(`**/api/cases/${caseId}/safety/checks`, async (route) => {
      if (route.request().method() !== "POST") return route.continue();
      posts++;
      expect(route.request().headers()["x-emorapy-expected-principal"]).toBe(
        actor,
      );
      await gate;
      await route.abort();
    });
    await page.clock.install();
    await page.getByRole("button", { name: "Open private check" }).click();
    await expect.poll(() => posts).toBe(1);
    await page.clock.fastForward(60_000);
    await expect(
      page.getByRole("button", { name: "Opening..." }),
    ).toBeDisabled();
    await expect(
      page.getByRole("button", { name: "Stop shared activity" }),
    ).toHaveCount(0);
    await expect(
      page.getByRole("link", { name: "Contact and privacy information" }),
    ).toBeVisible();
    expect(posts).toBe(1);
    const rows = await pool.query(
      "select id from safety_holds where fixture_namespace=$1 and case_id=$2",
      [environment.DEMO_FIXTURE_NAMESPACE, caseId],
    );
    expect(rows.rowCount).toBe(0);
    expect(
      await page.evaluate(
        (key) => JSON.parse(sessionStorage.getItem(key) ?? "null")?.text,
        draftKey,
      ),
    ).toBe("FICTIONAL_OPEN_STALLED_DRAFT");
  } finally {
    release();
    await Promise.all([owner.close(), partner.close(), pool.end()]);
  }
});
