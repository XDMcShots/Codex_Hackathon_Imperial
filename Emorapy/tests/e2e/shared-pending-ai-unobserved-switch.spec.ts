import { expect, test } from "@playwright/test";
import { Pool } from "pg";

import { attestTestDatabaseTarget } from "../../scripts/database/postgresql-major-attestation";
import { parseTestDatabaseEnvironment } from "../../src/server/config/database-environment";
import type { RoomReadModel } from "@/shared/contracts/room";
import {
  createActiveRoom,
  enableMention,
  startSession,
} from "./support/active-room";

for (const kind of ["direct", "guide"] as const) {
  for (const mode of kind === "guide"
    ? (["switch", "same", "partner_post"] as const)
    : (["switch", "same"] as const)) {
    const switched = mode === "switch";
    test(`[ACTIVE-069] ${kind} after delayed human response ${mode}`, async ({
      baseURL,
      browser,
    }) => {
      test.setTimeout(120_000);
      if (!baseURL)
        throw new Error("An isolated loopback test URL is required.");
      const db = parseTestDatabaseEnvironment(process.env);
      await attestTestDatabaseTarget(db.DATABASE_URL);
      const pool = new Pool({ connectionString: db.DATABASE_URL });
      const maya = await browser.newContext({
        baseURL,
        viewport: { width: 390, height: 844 },
      });
      const daniel = await browser.newContext({ baseURL });
      const observer = await browser.newContext({ baseURL });
      const page = await maya.newPage();
      const partner = await daniel.newPage();
      const observerPage = await observer.newPage();
      let releaseHuman = () => {};
      try {
        await Promise.all([
          startSession(page, "Maya"),
          startSession(partner, "Daniel"),
          startSession(observerPage, "Maya"),
        ]);
        const identity = `pending_ai_${kind}_${switched}_${Date.now()}`;
        const { caseId } = await createActiveRoom(maya, daniel, identity);
        const roomId = await enableMention(maya, daniel, caseId, identity);
        const mayaId = (await (await maya.request.get("/api/me")).json()).data
          .id as string;
        const danielId = (await (await daniel.request.get("/api/me")).json())
          .data.id as string;
        expect(mayaId).not.toBe(danielId);
        let selectedId: string | null = null;
        if (kind === "guide") {
          const initial = (
            await (await maya.request.get(`/api/rooms/${roomId}`)).json()
          ).data as RoomReadModel;
          const frame = await maya.request.post(
            `/api/cases/${caseId}/frames/runs`,
            {
              headers: { "Idempotency-Key": `${identity}_frame` },
              data: {
                expectedRoomVersion: initial.roomVersion,
                expectedCharterVersion: initial.charter.version,
              },
            },
          );
          expect(frame.status()).toBe(200);
          const framed = (
            await (await maya.request.get(`/api/rooms/${roomId}`)).json()
          ).data as RoomReadModel;
          const proposal = await maya.request.post(
            `/api/rooms/${roomId}/charters`,
            {
              headers: { "Idempotency-Key": `${identity}_guide` },
              data: {
                mode: "guide",
                triggerIds: ["clarify_fact_perspective_boundary"],
                expectedRoomVersion: framed.roomVersion,
                expectedEffectiveCharterVersion: framed.charter.version,
                expectedPendingCharterVersion: null,
              },
            },
          );
          expect(proposal.status()).toBe(200);
          const proposed = (await proposal.json()).data as RoomReadModel;
          if (!proposed.pendingCharter)
            throw new Error("Expected Guide proposal.");
          const approved = await daniel.request.post(
            `/api/rooms/${roomId}/charters/${proposed.pendingCharter.version}/decisions`,
            {
              headers: { "Idempotency-Key": `${identity}_guide_approve` },
              data: {
                decision: "approve",
                expectedRoomVersion: proposed.roomVersion,
                expectedEffectiveCharterVersion: proposed.charter.version,
                expectedPendingCharterVersion: proposed.pendingCharter.version,
              },
            },
          );
          expect(approved.status(), JSON.stringify(await approved.json())).toBe(
            200,
          );
          const approvedRoom = (await approved.json()).data as RoomReadModel;
          selectedId = crypto.randomUUID();
          const selected = await daniel.request.post(
            `/api/rooms/${roomId}/messages`,
            {
              headers: {
                "Idempotency-Key": `${identity}_selected`,
                "X-Emorapy-Expected-Principal": danielId,
              },
              data: {
                text: "I felt uncertain when our fictional plan changed.",
                clientMessageId: selectedId,
                expectedRoomVersion: approvedRoom.roomVersion,
                facilitatorRequested: false,
              },
            },
          );
          expect(selected.status()).toBe(200);
        }
        await page.addInitScript(() => {
          class HeldEventSource extends EventTarget {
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
              });
            }
            close() {
              this.readyState = 2;
            }
          }
          Object.defineProperty(window, "EventSource", {
            value: HeldEventSource,
          });
        });
        await page.goto(`/rooms/${roomId}`);
        let humanSaved = false;
        let messageId = "";
        const humanGate = new Promise<void>((resolve) => {
          releaseHuman = resolve;
        });
        await page.route(`**/api/rooms/${roomId}/messages`, async (route) => {
          if (route.request().method() !== "POST") return route.continue();
          const response = await route.fetch();
          expect(response.status()).toBe(200);
          const body = await response.json();
          messageId = body.receipt.targetId;
          humanSaved = true;
          await humanGate;
          await route.fulfill({ response });
        });
        if (kind === "guide") {
          const selected = page.locator(
            `article[data-message-id="${selectedId}"]`,
          );
          await expect(selected).toBeVisible();
          await selected
            .getByRole("button", { name: "Clarify with Emorapy" })
            .click();
        } else {
          await page
            .getByLabel("Message the room")
            .fill("@Emorapy, a fictional direct request.");
          await page.getByRole("button", { name: "@ Emorapy" }).click();
        }
        const aiPath = `/api/cases/${caseId}/interventions${kind === "guide" ? "/guide" : ""}`;
        const aiPromise = page.waitForResponse(
          (response) =>
            response.request().method() === "POST" &&
            new URL(response.url()).pathname === aiPath,
        );
        await page
          .getByRole("button", { name: "Send message", exact: true })
          .click();
        await expect.poll(() => humanSaved).toBe(true);
        const committed = (
          await (await observer.request.get(`/api/rooms/${roomId}`)).json()
        ).data as RoomReadModel;
        expect(
          committed.messages.some(
            (message) =>
              message.id === messageId && message.authorUserId === mayaId,
          ),
        ).toBe(true);
        const nextDraft = "MAYA_PENDING_FICTIONAL_DRAFT_CANARY";
        await page.getByLabel("Message the room").fill(nextDraft);
        const before = await pool.query<{
          id: string;
          actor_user_id: string | null;
          status: string;
          task_id: string;
        }>(
          "select id, actor_user_id, status, task_id from ai_interventions where direct_mention_message_id = $1 and fixture_namespace = $2",
          [messageId, db.DEMO_FIXTURE_NAMESPACE],
        );
        if (mode === "partner_post") {
          expect(before.rows).toHaveLength(1);
          expect(before.rows[0]).toMatchObject({
            actor_user_id: mayaId,
            status: "pending",
          });
          const posted = await daniel.request.post(aiPath, {
            headers: {
              "Idempotency-Key": `${identity}_partner_direct`,
              "X-Emorapy-Expected-Principal": danielId,
            },
            data: {
              directMentionMessageId: messageId,
              selectedMessageId: selectedId,
              expectedRoomVersion: committed.roomVersion,
              expectedCharterVersion: committed.charter.version,
            },
          });
          const after = await pool.query<{
            actor_user_id: string;
            status: string;
          }>(
            "select actor_user_id, status from ai_interventions where id = $1",
            [before.rows[0]!.id],
          );
          const receipts = await pool.query<{
            provider: string;
            attempt_number: number | null;
            result_class: string;
          }>(
            "select provider, attempt_number, result_class from model_execution_receipts where operation_id = $1",
            [before.rows[0]!.id],
          );
          console.log(
            JSON.stringify({
              kind,
              mode,
              status: posted.status(),
              after: after.rows,
              receipts: receipts.rows,
            }),
          );
          expect(posted.status()).toBe(204);
          expect(after.rows[0]).toMatchObject({
            actor_user_id: mayaId,
            status: "pending",
          });
          expect(
            receipts.rows.filter((row) => row.attempt_number !== null),
          ).toHaveLength(0);
          releaseHuman();
          const ownerResponse = await aiPromise;
          expect(ownerResponse.status()).toBe(200);
          expect(
            ownerResponse.request().headers()["x-emorapy-expected-principal"],
          ).toBe(mayaId);
          const afterOwner = await pool.query<{ status: string }>(
            "select status from ai_interventions where id = $1",
            [before.rows[0]!.id],
          );
          const ownerReceipts = await pool.query<{
            provider: string;
            attempt_number: number | null;
          }>(
            "select provider, attempt_number from model_execution_receipts where operation_id = $1",
            [before.rows[0]!.id],
          );
          expect(afterOwner.rows[0]?.status).toBe("displayed");
          expect(
            ownerReceipts.rows.filter(
              (row) => row.provider === "fake" && row.attempt_number !== null,
            ),
          ).toHaveLength(1);
          return;
        }
        if (switched) {
          expect(
            (
              await maya.request.post("/api/demo/session", {
                data: { fictionalPrincipalKey: "daniel" },
              })
            ).status(),
          ).toBe(200);
          expect(
            (await (await maya.request.get("/api/me")).json()).data.id,
          ).toBe(danielId);
        }
        releaseHuman();
        const ai = await aiPromise;
        const status = ai.status();
        expect(ai.request().headers()["x-emorapy-expected-principal"]).toBe(
          mayaId,
        );
        if (switched) {
          expect(status).toBe(401);
          await expect(
            page.getByRole("heading", {
              name: "Reload this room to continue.",
            }),
          ).toBeVisible();
        }
        const after = await pool.query<{
          id: string;
          actor_user_id: string | null;
          status: string;
          task_id: string;
        }>(
          "select id, actor_user_id, status, task_id from ai_interventions where direct_mention_message_id = $1 and fixture_namespace = $2",
          [messageId, db.DEMO_FIXTURE_NAMESPACE],
        );
        const receipts = after.rows[0]
          ? await pool.query<{
              provider: string;
              attempt_number: number | null;
              result_class: string;
            }>(
              "select provider, attempt_number, result_class from model_execution_receipts where operation_id = $1",
              [after.rows[0].id],
            )
          : { rows: [] };
        const head = await page
          .getByRole("heading", { name: "Reload this room to continue." })
          .isVisible();
        const composerVisible = await page
          .getByLabel("Message the room")
          .isVisible();
        const draftShown = composerVisible
          ? await page.getByLabel("Message the room").inputValue()
          : null;
        const storedDraft = await page.evaluate((key) => {
          const value = sessionStorage.getItem(key);
          return value ? JSON.parse(value).text : null;
        }, `emorapy:room-draft:v1:${mayaId}:${roomId}`);
        console.log(
          JSON.stringify({
            kind,
            switched,
            status,
            aiExpectedActor:
              ai.request().headers()["x-emorapy-expected-principal"] ?? null,
            mayaId,
            danielId,
            before: before.rows,
            after: after.rows,
            receipts: receipts.rows,
            neutralView: head,
            draftShown,
            storedDraft,
          }),
        );
        if (!switched) {
          expect(status).toBe(200);
          expect(after.rows.some((row) => row.status === "displayed")).toBe(
            true,
          );
          expect(draftShown).toBe(nextDraft);
          expect(
            receipts.rows.filter(
              (row) => row.provider === "fake" && row.attempt_number !== null,
            ),
          ).toHaveLength(1);
        } else {
          expect(after.rows.some((row) => row.status === "displayed")).toBe(
            false,
          );
          expect(
            receipts.rows.filter((row) => row.attempt_number !== null),
          ).toHaveLength(0);
          expect(storedDraft).toBe(nextDraft);
        }
      } finally {
        releaseHuman();
        await Promise.all([
          maya.close(),
          daniel.close(),
          observer.close(),
          pool.end(),
        ]);
      }
    });
  }
}
