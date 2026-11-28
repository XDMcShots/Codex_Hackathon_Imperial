import { expect, test } from "@playwright/test";
import { Pool } from "pg";
import { attestTestDatabaseTarget } from "../../scripts/database/postgresql-major-attestation";
import { parseTestDatabaseEnvironment } from "@/server/config/database-environment";
import { privateCurrentSegmentOnlyEffectPreviewVersion } from "@/shared/contracts/private-conversation";
import { startSession } from "./support/active-room";

for (const scenario of ["competing-active", "advanced-replay"] as const) {
  test(`[ACTIVE-101] reopen ${scenario} remains unconfirmed`, async ({
    browser,
    baseURL,
  }) => {
    test.setTimeout(60_000);
    if (
      !baseURL ||
      process.env.APP_ENV !== "test" ||
      process.env.MODEL_PROVIDER !== "fake"
    )
      throw new Error("Isolated fake required.");
    const db = parseTestDatabaseEnvironment(process.env);
    await attestTestDatabaseTarget(db.DATABASE_URL);
    const pool = new Pool({ connectionString: db.DATABASE_URL }),
      context = await browser.newContext({ baseURL });
    const page = await context.newPage(),
      other = await context.newPage();
    try {
      await startSession(page, "Maya");
      const actor = (await (await context.request.get("/api/me")).json()).data
        .id as string;
      const created = await context.request.post("/api/private/threads", {
        headers: {
          "Idempotency-Key": `reopen-extra-${scenario}-${Date.now()}`,
        },
      });
      expect(created.status()).toBe(200);
      const initial = (await created.json()).data;
      const archive = await context.request.post(
        `/api/private/threads/${initial.id}/archive`,
        {
          headers: {
            "Idempotency-Key": `reopen-extra-archive-${scenario}-${Date.now()}`,
            "X-Emorapy-Expected-Principal": actor,
          },
          data: {
            expectedThreadVersion: initial.version,
            expectedEligibilityEpoch: initial.eligibilityEpoch,
          },
        },
      );
      expect(archive.status()).toBe(200);
      const archived = (await archive.json()).data;
      expect(archived.status).toBe("archived");
      await page.goto(`/private?thread=${archived.id}`);
      await expect(page.locator("#private-message")).toHaveCount(0);
      await other.goto("/home");
      const snapshot = async () => {
        const r = await pool.query(
          "SELECT t.status,t.version,a.context_mode,a.context_mode_version,a.continuity_epoch,a.eligibility_epoch,a.current_context_segment_id,(SELECT count(*) FROM private_context_segments s WHERE s.fixture_namespace=t.fixture_namespace AND s.thread_id=t.id) AS segments FROM private_threads t JOIN private_thread_context_authorities a ON a.thread_id=t.id AND a.fixture_namespace=t.fixture_namespace WHERE t.fixture_namespace=$1 AND t.id=$2 AND t.owner_user_id=$3",
          [db.DEMO_FIXTURE_NAMESPACE, archived.id, actor],
        );
        expect(r.rowCount).toBe(1);
        return r.rows[0];
      };
      const before = await snapshot();
      let competingId = "";
      if (scenario === "competing-active") {
        const result = await other.evaluate(
          async ({ actor }) => {
            const r = await fetch("/api/private/threads", {
              method: "POST",
              headers: {
                "Idempotency-Key": `reopen-competing-${crypto.randomUUID()}`,
                "X-Emorapy-Expected-Principal": actor,
              },
            });
            return { status: r.status, payload: await r.json() };
          },
          { actor },
        );
        expect(result.status).toBe(200);
        competingId = result.payload.data.id;
        expect(competingId).not.toBe(archived.id);
        const active = await pool.query(
          "SELECT id FROM private_threads WHERE fixture_namespace=$1 AND owner_user_id=$2 AND status=$3 AND purpose=(SELECT purpose FROM private_threads WHERE id=$4)",
          [db.DEMO_FIXTURE_NAMESPACE, actor, "active", archived.id],
        );
        expect(active.rows).toEqual([{ id: competingId }]);
      }
      const path = `/api/private/threads/${archived.id}/reopen`;
      let posts = 0,
        firstStatus = 0,
        replayStatus = 0,
        archiveStatus = 0,
        runPosts = 0,
        messagePosts = 0;
      page.on("request", (request) => {
        if (
          request.method() === "POST" &&
          /\/messages$/.test(new URL(request.url()).pathname)
        )
          messagePosts++;
      });
      await page.route("**/api/private/threads/*/runs", (route) => {
        if (route.request().method() !== "POST") return route.continue();
        runPosts++;
        return route.fulfill({
          status: 503,
          json: {
            error: {
              code: "model_unavailable",
              message: "Fictional provider disabled.",
            },
          },
        });
      });
      await page.route(`**${path}`, async (route) => {
        if (route.request().method() !== "POST") return route.continue();
        posts++;
        const key = route.request().headers()["idempotency-key"];
        expect(key).toBeTruthy();
        if (!key) throw new Error("idempotency key required");
        expect(route.request().headers()["x-emorapy-expected-principal"]).toBe(
          actor,
        );
        const body = route.request().postDataJSON();
        const response = await route.fetch();
        firstStatus = response.status();
        if (scenario === "competing-active") {
          expect(firstStatus).toBe(409);
          return route.fulfill({ response });
        }
        expect(firstStatus).toBe(200);
        const initialResult = await response.json();
        expect(initialResult.data.status).toBe("active");
        expect(initialResult.receipt.idempotencyStatus).toBe("created");
        const next = await other.request.post(
          `/api/private/threads/${archived.id}/archive`,
          {
            headers: {
              "Idempotency-Key": `reopen-advanced-${crypto.randomUUID()}`,
              "X-Emorapy-Expected-Principal": actor,
            },
            data: {
              expectedThreadVersion: initialResult.data.version,
              expectedEligibilityEpoch: initialResult.data.eligibilityEpoch,
            },
          },
        );
        archiveStatus = next.status();
        expect(archiveStatus).toBe(200);
        const replay = await other.request.post(path, {
          headers: {
            "Idempotency-Key": key,
            "X-Emorapy-Expected-Principal": actor,
          },
          data: body,
        });
        replayStatus = replay.status();
        expect(replayStatus).toBe(200);
        const replayResult = await replay.json();
        expect(replayResult.receipt.idempotencyStatus).toBe("replayed");
        expect(replayResult.receipt.operationId).toBe(
          initialResult.receipt.operationId,
        );
        expect(replayResult.receipt.resultingVersion).toBe(
          initialResult.receipt.resultingVersion,
        );
        expect(replayResult.data.status).toBe("archived");
        expect(replayResult.data.version).toBeGreaterThan(
          initialResult.data.version,
        );
        return route.fulfill({ response: replay, json: replayResult });
      });
      await page
        .getByRole("button", { name: "Conversation details", exact: true })
        .click();
      const drawer = page.getByRole("dialog", { name: "Conversation details" });
      await drawer
        .getByRole("button", { name: "Reopen conversation", exact: true })
        .click();
      await page
        .getByRole("group", { name: "Reopen this conversation?" })
        .getByRole("button", { name: "Reopen conversation", exact: true })
        .click();
      await expect.poll(() => posts).toBe(1);
      await expect
        .poll(() => firstStatus)
        .toBe(scenario === "competing-active" ? 409 : 200);
      if (scenario === "advanced-replay")
        await expect.poll(() => replayStatus).toBe(200);
      const after = await snapshot();
      const receipts = await pool.query(
        "SELECT actor_user_id,target_id,resulting_version FROM operation_receipts WHERE fixture_namespace=$1 AND actor_user_id=$2 AND target_id=$3 AND command_type='private_thread.reopen'",
        [db.DEMO_FIXTURE_NAMESPACE, actor, archived.id],
      );
      if (scenario === "competing-active") {
        expect(after).toEqual(before);
        expect(receipts.rowCount).toBe(0);
      } else {
        expect(after.status).toBe("archived");
        expect(Number(after.version)).toBe(Number(before.version) + 2);
        expect(Number(after.continuity_epoch)).toBe(
          Number(before.continuity_epoch) + 1,
        );
        expect(Number(after.eligibility_epoch)).toBe(
          Number(before.eligibility_epoch) + 2,
        );
        expect(Number(after.segments)).toBe(Number(before.segments) + 1);
        expect(receipts.rowCount).toBe(1);
        expect(receipts.rows[0]).toMatchObject({
          actor_user_id: actor,
          target_id: archived.id,
          resulting_version: String(Number(before.version) + 1),
        });
      }
      await expect(
        page.getByRole("heading", { name: "Reopen could not be confirmed" }),
      ).toBeVisible();
      await expect(
        page.getByRole("button", { name: "Reopen conversation", exact: true }),
      ).toHaveCount(0);
      await expect(page.locator("#private-message")).toHaveCount(0);
      await expect(
        page.getByRole("button", { name: "Reload", exact: true }),
      ).toBeVisible();
      expect(posts).toBe(1);
      expect(messagePosts).toBe(0);
      expect(runPosts).toBe(0);
    } finally {
      await Promise.all([context.close(), pool.end()]);
    }
  });
}

test("[ACTIVE-101] current-only mode survives a real archive and reopen", async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(60_000);
  if (
    !baseURL ||
    process.env.APP_ENV !== "test" ||
    process.env.MODEL_PROVIDER !== "fake"
  )
    throw new Error("Isolated fake required.");
  const db = parseTestDatabaseEnvironment(process.env);
  await attestTestDatabaseTarget(db.DATABASE_URL);
  const pool = new Pool({ connectionString: db.DATABASE_URL });
  const context = await browser.newContext({ baseURL });
  const page = await context.newPage();
  try {
    await startSession(page, "Maya");
    const actor = (await (await context.request.get("/api/me")).json()).data
      .id as string;
    const headers = (key: string) => ({
      "Idempotency-Key": key,
      "X-Emorapy-Expected-Principal": actor,
    });
    const created = await context.request.post("/api/private/threads", {
      headers: headers(`current-only-setup-${Date.now()}`),
    });
    expect(created.status()).toBe(200);
    const initial = (await created.json()).data;
    const changed = await context.request.post(
      `/api/private/threads/${initial.id}/context-modes/current-segment-only`,
      {
        headers: headers(`current-only-mode-${Date.now()}`),
        data: {
          effectPreviewVersion: privateCurrentSegmentOnlyEffectPreviewVersion,
          expectedThreadVersion: initial.version,
          expectedContextSegmentId: initial.currentContextSegmentId,
          expectedContinuityEpoch: initial.continuityEpoch,
          expectedEligibilityEpoch: initial.eligibilityEpoch,
          expectedModeVersion: initial.contextModeVersion,
        },
      },
    );
    expect(changed.status()).toBe(200);
    const restricted = (await changed.json()).data;
    expect(restricted.contextMode).toBe("current_segment_only");
    const archive = await context.request.post(
      `/api/private/threads/${initial.id}/archive`,
      {
        headers: headers(`current-only-archive-${Date.now()}`),
        data: {
          expectedThreadVersion: restricted.version,
          expectedEligibilityEpoch: restricted.eligibilityEpoch,
        },
      },
    );
    expect(archive.status()).toBe(200);
    const archived = (await archive.json()).data;
    expect(archived.contextMode).toBe("current_segment_only");
    await page.goto(`/private?thread=${initial.id}`);
    let runPosts = 0,
      messagePosts = 0;
    await page.route("**/api/private/threads/*/runs", (route) => {
      if (route.request().method() !== "POST") return route.continue();
      runPosts++;
      return route.fulfill({ status: 503 });
    });
    page.on("request", (request) => {
      if (
        request.method() === "POST" &&
        /\/messages$/.test(new URL(request.url()).pathname)
      )
        messagePosts++;
    });
    const responsePromise = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname ===
          `/api/private/threads/${initial.id}/reopen`,
    );
    await page
      .getByRole("button", { name: "Conversation details", exact: true })
      .click();
    await page
      .getByRole("dialog", { name: "Conversation details" })
      .getByRole("button", { name: "Reopen conversation", exact: true })
      .click();
    await page
      .getByRole("group", { name: "Reopen this conversation?" })
      .getByRole("button", { name: "Reopen conversation", exact: true })
      .click();
    const response = await responsePromise;
    expect(response.status()).toBe(200);
    const result = await response.json();
    expect(result.receipt).toMatchObject({
      commandType: "private_thread.reopen",
      targetId: initial.id,
      idempotencyStatus: "created",
      resultingVersion: archived.version + 1,
    });
    expect(result.data).toMatchObject({
      id: initial.id,
      status: "active",
      version: archived.version + 1,
      contextMode: "current_segment_only",
      contextModeVersion: archived.contextModeVersion,
      continuityEpoch: archived.continuityEpoch + 1,
      eligibilityEpoch: archived.eligibilityEpoch + 1,
    });
    expect(result.data.currentContextSegmentId).not.toBe(
      archived.currentContextSegmentId,
    );
    await expect(page.locator("#private-message")).toBeVisible();
    const row = await pool.query(
      "SELECT t.status,t.version,a.context_mode,a.context_mode_version,a.continuity_epoch,a.eligibility_epoch,a.current_context_segment_id FROM private_threads t JOIN private_thread_context_authorities a ON a.thread_id=t.id AND a.fixture_namespace=t.fixture_namespace WHERE t.fixture_namespace=$1 AND t.id=$2 AND t.owner_user_id=$3",
      [db.DEMO_FIXTURE_NAMESPACE, initial.id, actor],
    );
    expect(row.rows[0]).toMatchObject({
      status: "active",
      version: String(result.data.version),
      context_mode: "current_segment_only",
      context_mode_version: String(archived.contextModeVersion),
      continuity_epoch: String(result.data.continuityEpoch),
      eligibility_epoch: String(result.data.eligibilityEpoch),
      current_context_segment_id: result.data.currentContextSegmentId,
    });
    const receipts = await pool.query(
      "SELECT actor_user_id,target_id,resulting_version FROM operation_receipts WHERE fixture_namespace=$1 AND actor_user_id=$2 AND target_id=$3 AND command_type='private_thread.reopen'",
      [db.DEMO_FIXTURE_NAMESPACE, actor, initial.id],
    );
    expect(receipts.rows).toEqual([
      {
        actor_user_id: actor,
        target_id: initial.id,
        resulting_version: String(result.data.version),
      },
    ]);
    expect(runPosts).toBe(0);
    expect(messagePosts).toBe(0);
  } finally {
    await Promise.all([context.close(), pool.end()]);
  }
});
