import { expect, test } from "@playwright/test";
import { Pool } from "pg";
import { attestTestDatabaseTarget } from "../../scripts/database/postgresql-major-attestation";
import { parseTestDatabaseEnvironment } from "@/server/config/database-environment";
import type { RoomReadModel } from "@/shared/contracts/room";
import {
  createActiveRoom,
  enableMention,
  startSession,
} from "./support/active-room";
import { openDetailsPath } from "./support/details-card";

for (const mode of [
  "committed-abort",
  "not-forwarded-abort",
  "true-200",
] as const) {
  test(`[ACTIVE-067] Shared Frame POST ${mode}`, async ({
    browser,
    baseURL,
  }) => {
    test.setTimeout(90000);
    if (
      !baseURL ||
      process.env.APP_ENV !== "test" ||
      process.env.MODEL_PROVIDER !== "fake"
    )
      throw new Error("fictional fake profile required");
    const env = parseTestDatabaseEnvironment(process.env);
    await attestTestDatabaseTarget(env.DATABASE_URL);
    const db = new Pool({ connectionString: env.DATABASE_URL });
    const maya = await browser.newContext({
      baseURL,
      viewport: { width: 390, height: 844 },
    });
    const daniel = await browser.newContext({ baseURL });
    const page = await maya.newPage();
    try {
      await Promise.all([
        startSession(page, "Maya"),
        startSession(await daniel.newPage(), "Daniel"),
      ]);
      const identity = `frame_post_${mode.replaceAll("-", "_")}_${Date.now()}`;
      const { caseId } = await createActiveRoom(maya, daniel, identity);
      const roomId = await enableMention(maya, daniel, caseId, identity);
      const actor = (await (await maya.request.get("/api/me")).json()).data
        .id as string;
      // Deliberately suppress SSE delivery to isolate the POST result; OPEN is
      // real for this fake and no external or provider traffic is used.
      await page.addInitScript(() => {
        class QuietEventSource extends EventTarget {
          static OPEN = 1;
          readyState = 0;
          onopen: ((event: Event) => void) | null = null;
          onerror = null;
          constructor() {
            super();
            queueMicrotask(() => {
              if (this.readyState === 2) return;
              this.readyState = 1;
              this.onopen?.(new Event("open"));
              (
                window as unknown as { quietStreamOpen: boolean }
              ).quietStreamOpen = true;
            });
          }
          close() {
            this.readyState = 2;
          }
        }
        Object.defineProperty(window, "EventSource", {
          value: QuietEventSource,
        });
      });
      await page.goto(`/rooms/${roomId}`);
      await expect
        .poll(() =>
          page.evaluate(
            () =>
              (window as unknown as { quietStreamOpen?: boolean })
                .quietStreamOpen,
          ),
        )
        .toBe(true);
      const draft = "Fictional human text retained through Frame ambiguity.";
      const composer = page.getByLabel("Message the room");
      await composer.fill(draft);
      const initial = (
        await (await maya.request.get(`/api/rooms/${roomId}`)).json()
      ).data as RoomReadModel;
      expect(initial.sharedFrame).toBeNull();
      let posts = 0,
        originalStatus = 0,
        forwarded = false,
        operationId = "",
        frameId = "",
        principal = "";
      await page.route(`**/api/cases/${caseId}/frames/runs`, async (route) => {
        if (route.request().method() !== "POST") return route.continue();
        posts++;
        principal =
          route.request().headers()["x-emorapy-expected-principal"] ?? "";
        if (mode === "not-forwarded-abort") return route.abort();
        forwarded = true;
        const response = await route.fetch();
        originalStatus = response.status();
        expect(originalStatus).toBe(200);
        const payload = await response.json();
        expect(payload.receipt).toMatchObject({
          commandType: "shared_frame.generate",
          targetId: caseId,
          idempotencyStatus: "created",
        });
        operationId = payload.receipt.operationId;
        frameId = payload.data.frame.id;
        if (mode === "committed-abort") return route.abort();
        return route.fulfill({ response, json: payload });
      });
      await openDetailsPath(
        page,
        "Context & AI settings",
        "Emorapy in this Room",
        "What a shared summary uses",
      );
      await page
        .getByRole("button", { name: "Prepare a shared summary" })
        .click();
      await expect.poll(() => posts).toBe(1);
      if (mode === "true-200")
        await expect(
          page.getByText("Shared summary added. Your draft is unchanged."),
        ).toBeVisible();
      else
        await expect(
          page.getByText(
            "The shared summary could not be confirmed. It may have been added or may still be processing.",
          ),
        ).toBeVisible();
      await expect(composer).toHaveValue(draft);
      expect(principal).toBe(actor);
      const runs = await db.query<{
        id: string;
        actor_user_id: string;
        status: string;
        frame_id: string | null;
      }>(
        `select r.id,r.actor_user_id,r.status,f.id as frame_id from shared_frame_runs r left join shared_frames f on f.run_id=r.id and f.fixture_namespace=r.fixture_namespace where r.fixture_namespace=$1 and r.case_id=$2`,
        [env.DEMO_FIXTURE_NAMESPACE, caseId],
      );
      const attempts = await db.query<{
        provider: string;
        attempt_number: number;
        result_class: string;
      }>(
        `select e.provider,e.attempt_number,e.result_class from model_execution_receipts e join shared_frame_runs r on r.id=e.operation_id and r.fixture_namespace=e.fixture_namespace where r.fixture_namespace=$1 and r.case_id=$2 and e.attempt_number is not null`,
        [env.DEMO_FIXTURE_NAMESPACE, caseId],
      );
      if (mode === "not-forwarded-abort") {
        expect(forwarded).toBe(false);
        expect(runs.rowCount).toBe(0);
        expect(attempts.rowCount).toBe(0);
      } else {
        expect(forwarded).toBe(true);
        expect(originalStatus).toBe(200);
        expect(runs.rows).toEqual([
          {
            id: operationId,
            actor_user_id: actor,
            status: "validated",
            frame_id: frameId,
          },
        ]);
        expect(attempts.rows).toEqual([
          { provider: "fake", attempt_number: 1, result_class: "completed" },
        ]);
        const authorized = await maya.request.get(`/api/rooms/${roomId}`);
        expect(authorized.status()).toBe(200);
        expect(
          ((await authorized.json()).data as RoomReadModel).sharedFrame?.id,
        ).toBe(frameId);
      }
      expect(posts).toBe(1);
      if (mode !== "true-200") {
        await expect(
          page.getByText(/the shared summary was not added/i),
        ).toHaveCount(0);
        await expect(
          page.getByText(
            /shared summary.*(could not be confirmed|unconfirmed|may have)/i,
          ),
        ).toBeVisible();
      }
    } finally {
      await Promise.all([maya.close(), daniel.close(), db.end()]);
    }
  });
}
