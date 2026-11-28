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

for (const first of ["committed", "not-forwarded"] as const) {
  test(`[ACTIVE-067] Shared Frame unknown and exact retry after ${first} abort`, async ({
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
      const identity = `frame_retry_${first.replaceAll("-", "_")}_${Date.now()}`;
      const { caseId } = await createActiveRoom(maya, daniel, identity);
      const roomId = await enableMention(maya, daniel, caseId, identity);
      const actor = (await (await maya.request.get("/api/me")).json()).data
        .id as string;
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
      const draft = "Fictional human draft during an exact Frame retry.";
      const composer = page.getByLabel("Message the room");
      await composer.fill(draft);
      const initial = (
        await (await maya.request.get(`/api/rooms/${roomId}`)).json()
      ).data as RoomReadModel;
      expect(initial.sharedFrame).toBeNull();
      const requests: Array<{ key: string; actor: string; body: string }> = [];
      const firstReceipts: Array<{
        operationId: string;
        idempotencyStatus: string;
        resultingVersion: number;
      }> = [];
      let secondReceipt: {
        operationId: string;
        idempotencyStatus: string;
        resultingVersion: number;
      } | null = null;
      let secondFrameId = "";
      let secondStatus = 0;
      await page.route(`**/api/cases/${caseId}/frames/runs`, async (route) => {
        if (route.request().method() !== "POST") return route.continue();
        const headers = route.request().headers();
        requests.push({
          key: headers["idempotency-key"] ?? "",
          actor: headers["x-emorapy-expected-principal"] ?? "",
          body: route.request().postData() ?? "",
        });
        if (requests.length === 1 && first === "not-forwarded")
          return route.abort();
        const response = await route.fetch();
        const body = await response.json();
        if (requests.length === 1) {
          expect(response.status()).toBe(200);
          firstReceipts.push(body.receipt);
          return route.abort();
        }
        secondStatus = response.status();
        secondReceipt = body.receipt;
        secondFrameId = body.data.frame.id;
        return route.fulfill({ response, json: body });
      });
      await openDetailsPath(
        page,
        "Context & AI settings",
        "Emorapy in this Room",
        "What a shared summary uses",
      );
      const prepare = page.getByRole("button", {
        name: "Prepare a shared summary",
        exact: true,
      });
      await prepare.click();
      await expect(
        page.getByText(
          "The shared summary could not be confirmed. It may have been added or may still be processing.",
        ),
      ).toBeVisible();
      await expect(
        page.getByText(
          "Retrying may run AI for the first time if the earlier request did not reach the server.",
        ),
      ).toBeVisible();
      await expect(
        page.getByText(/the shared summary was not added/i),
      ).toHaveCount(0);
      expect(requests).toHaveLength(1);
      await expect(composer).toHaveValue(draft);
      const retry = page.getByRole("button", {
        name: "Retry same summary request",
        exact: true,
      });
      await expect(retry).toBeEnabled();
      await retry.click();
      await expect.poll(() => secondStatus).toBe(200);
      await expect(
        page.getByText("Shared summary added. Your draft is unchanged."),
      ).toBeVisible();
      expect(requests).toHaveLength(2);
      expect(requests[0]).toEqual(requests[1]);
      expect(requests[0]?.key).toBeTruthy();
      expect(requests[0]?.actor).toBe(actor);
      expect(secondReceipt).toMatchObject({
        idempotencyStatus: first === "committed" ? "replayed" : "created",
      });
      expect(firstReceipts).toHaveLength(first === "committed" ? 1 : 0);
      if (firstReceipts[0])
        expect(secondReceipt).toMatchObject({
          operationId: firstReceipts[0].operationId,
          resultingVersion: firstReceipts[0].resultingVersion,
        });
      const runs = await db.query<{
        id: string;
        actor_user_id: string;
        status: string;
        frame_id: string;
      }>(
        `select r.id,r.actor_user_id,r.status,f.id as frame_id from shared_frame_runs r join shared_frames f on f.run_id=r.id and f.fixture_namespace=r.fixture_namespace where r.fixture_namespace=$1 and r.case_id=$2`,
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
      expect(runs.rows).toEqual([
        {
          id: secondReceipt!.operationId,
          actor_user_id: actor,
          status: "validated",
          frame_id: secondFrameId,
        },
      ]);
      expect(attempts.rows).toEqual([
        { provider: "fake", attempt_number: 1, result_class: "completed" },
      ]);
      expect(
        (
          (await (await maya.request.get(`/api/rooms/${roomId}`)).json())
            .data as RoomReadModel
        ).sharedFrame?.id,
      ).toBe(secondFrameId);
      await expect(composer).toHaveValue(draft);
    } finally {
      await Promise.all([maya.close(), daniel.close(), db.end()]);
    }
  });
}
