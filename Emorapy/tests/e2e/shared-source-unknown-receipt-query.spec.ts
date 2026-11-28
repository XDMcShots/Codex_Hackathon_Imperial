import { expect, test } from "@playwright/test";

import { parseDemoSessionEnvironment } from "@/server/config/demo-session-environment";
import { createDatabaseConnection } from "@/server/data/database";
import { createRoomEventService } from "@/server/domain/room/room-event-service";
import type { RoomReadModel } from "@/shared/contracts/room";

import {
  createActiveRoom,
  enableMention,
  startSession,
} from "./support/active-room";
import { openDetailsPath } from "./support/details-card";

for (const outcome of [
  "matched",
  "not_observed",
  "tampered",
  "denied",
  "identity_switch",
  "malformed_absence",
  "newer_event",
  "retry_rejected",
] as const) {
  test(`[EMO-ACTIVE-070] a source receipt ${outcome} cannot bypass an authorized current Room read`, async ({
    baseURL,
    browser,
  }) => {
    test.setTimeout(90_000);
    if (!baseURL) throw new Error("Playwright base URL is required.");
    const identity = `source_query_${outcome}_${Date.now()}`;
    const maya = await browser.newContext({
      baseURL,
      viewport: { width: 390, height: 844 },
    });
    const daniel = await browser.newContext({ baseURL });
    const page = await maya.newPage();
    const other = await daniel.newPage();
    let releaseReadback = () => {};
    let releaseQuery = () => {};
    try {
      await Promise.all([
        startSession(page, "Maya"),
        startSession(other, "Daniel"),
      ]);
      const { caseId } = await createActiveRoom(maya, daniel, identity);
      const roomId = await enableMention(maya, daniel, caseId, identity);
      const me = await maya.request.get("/api/me");
      expect(me.status()).toBe(200);
      const actorId = (await me.json()).data.id as string;
      const partnerMe = await daniel.request.get("/api/me");
      expect(partnerMe.status()).toBe(200);
      const partnerId = (await partnerMe.json()).data.id as string;
      expect(partnerId).not.toBe(actorId);
      const initialResponse = await maya.request.get(`/api/rooms/${roomId}`);
      expect(initialResponse.status()).toBe(200);
      const initial = (await initialResponse.json()).data as RoomReadModel;
      const frameResponse = await maya.request.post(
        `/api/cases/${caseId}/frames/runs`,
        {
          headers: { "Idempotency-Key": `${identity}_frame` },
          data: {
            expectedRoomVersion: initial.roomVersion,
            expectedCharterVersion: initial.charter.version,
          },
        },
      );
      expect(frameResponse.status()).toBe(200);
      const framedResponse = await maya.request.get(`/api/rooms/${roomId}`);
      expect(framedResponse.status()).toBe(200);
      const framed = (await framedResponse.json()).data as RoomReadModel;
      if (!framed.sharedFrame) throw new Error("Expected a shared frame.");

      // This direct reply does not depend on the Frame and should return after
      // authoritative reconciliation, without another model request.
      const mentionId = crypto.randomUUID();
      const humanResponse = await maya.request.post(
        `/api/rooms/${roomId}/messages`,
        {
          headers: {
            "Idempotency-Key": `${identity}_mention`,
            "X-Emorapy-Expected-Principal": actorId,
          },
          data: {
            text: "@Emorapy, consider this fictional message.",
            clientMessageId: mentionId,
            expectedRoomVersion: framed.roomVersion,
            facilitatorRequested: true,
          },
        },
      );
      expect(humanResponse.status()).toBe(200);
      const sent = (await humanResponse.json()).data as RoomReadModel;
      const intervention = await maya.request.post(
        `/api/cases/${caseId}/interventions`,
        {
          headers: { "Idempotency-Key": `${identity}_intervention` },
          data: {
            directMentionMessageId: mentionId,
            expectedRoomVersion: sent.roomVersion,
            expectedCharterVersion: sent.charter.version,
          },
        },
      );
      expect(intervention.status()).toBe(200);
      const reply = (await intervention.json()).data.message as {
        id: string;
        text: string;
      };
      const beforeChangeResponse = await maya.request.get(
        `/api/rooms/${roomId}`,
      );
      expect(beforeChangeResponse.status()).toBe(200);
      const beforeChange = (await beforeChangeResponse.json())
        .data as RoomReadModel;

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
            (
              window as unknown as {
                testRoomStreamReady: boolean;
                testRoomSource: EventTarget;
              }
            ).testRoomStreamReady = true;
            (
              window as unknown as { testRoomSource: EventTarget }
            ).testRoomSource = this;
          }
          close() {
            this.readyState = 2;
          }
        }
        Object.defineProperty(window, "EventSource", {
          value: HeldEventSource,
        });
        const originalFetch = window.fetch.bind(window);
        window.fetch = async (...args) => {
          const response = await originalFetch(...args);
          if (
            response.url &&
            new URL(response.url).pathname.endsWith(
              "/corrections/receipt-query",
            )
          ) {
            (
              window as unknown as { testSourceQueryDelivered: boolean }
            ).testSourceQueryDelivered = true;
          }
          return response;
        };
      });
      await page.goto(`/rooms/${roomId}`);
      await expect
        .poll(() =>
          page.evaluate(() =>
            Boolean(
              (window as unknown as { testRoomStreamReady?: boolean })
                .testRoomStreamReady,
            ),
          ),
        )
        .toBe(true);
      const timeline = page.getByLabel("Room messages", { exact: true });
      await expect(
        timeline.getByText(reply.text, { exact: true }),
      ).toBeVisible();
      const draft = "Fictional unsent human draft while checking the source.";
      await page.getByLabel("Message the room").fill(draft);
      const draftKey = `emorapy:room-draft:v1:${actorId}:${roomId}`;
      await expect
        .poll(() =>
          page.evaluate((key) => {
            const raw = sessionStorage.getItem(key);
            return raw ? JSON.parse(raw).text : null;
          }, draftKey),
        )
        .toBe(draft);

      let sourceWrites = 0;
      let aiPosts = 0;
      let sourcePath = "";
      let sourceBody: unknown;
      let sourceKey = "";
      let retryOperationId = "";
      const sourceAttempts: Array<{
        path: string;
        body: unknown;
        key: string;
        actor: string;
      }> = [];
      let committedRoomVersion: number | null = null;
      let queryCount = 0;
      let queryBody: unknown;
      let queryKey = "";
      let queryActor = "";
      let queryState = "";
      let queryCache = "";
      let queryHeld = false;
      let heldRoomRead = false;
      let holdReadback = false;
      const roomReadGate = new Promise<void>((resolve) => {
        releaseReadback = resolve;
      });
      const queryGate = new Promise<void>((resolve) => {
        releaseQuery = resolve;
      });
      page.on("request", (request) => {
        const pathname = new URL(request.url()).pathname;
        if (
          request.method() === "POST" &&
          (pathname.startsWith(`/api/cases/${caseId}/interventions`) ||
            pathname === `/api/cases/${caseId}/frames/runs`)
        ) {
          aiPosts += 1;
        }
      });
      await page.route(
        (url) =>
          url.pathname.startsWith(`/api/cases/${caseId}/shared-claims/`) &&
          url.pathname.endsWith("/corrections"),
        async (route) => {
          if (route.request().method() !== "POST") return route.continue();
          sourceWrites += 1;
          const request = {
            path: new URL(route.request().url()).pathname,
            body: route.request().postDataJSON(),
            key: route.request().headers()["idempotency-key"] ?? "",
            actor:
              route.request().headers()["x-emorapy-expected-principal"] ?? "",
          };
          sourceAttempts.push(request);
          if (sourceWrites === 1) {
            sourcePath = request.path;
            sourceBody = request.body;
            sourceKey = request.key;
          } else {
            expect(["not_observed", "retry_rejected"]).toContain(outcome);
            const response = await route.fetch();
            if (outcome === "retry_rejected") {
              expect(response.status()).toBe(409);
              expect((await response.json()).error.code).toBe("stale_version");
              return route.fulfill({ response });
            }
            expect(response.status()).toBe(200);
            const result = await response.json();
            expect(result.data).toMatchObject({
              action: "corrected",
              invalidatedFrame: true,
            });
            expect(result.receipt).toMatchObject({
              commandType: "shared_source.change",
              idempotencyStatus: "created",
            });
            retryOperationId = result.receipt.operationId as string;
            committedRoomVersion = result.data.roomVersion as number;
            return route.fulfill({ response });
          }
          if (
            !["not_observed", "malformed_absence", "retry_rejected"].includes(
              outcome,
            )
          ) {
            const response = await route.fetch();
            expect(response.status()).toBe(200);
            const result = await response.json();
            expect(result.data).toMatchObject({
              action: "corrected",
              invalidatedFrame: true,
            });
            committedRoomVersion = result.data.roomVersion as number;
          }
          // The browser receives no authoritative command acknowledgment.
          return route.fulfill({
            status: 503,
            json: { error: { code: "internal_failure" } },
          });
        },
      );
      await page.route(
        (url) =>
          url.pathname.startsWith(`/api/cases/${caseId}/shared-claims/`) &&
          url.pathname.endsWith("/corrections/receipt-query"),
        async (route) => {
          if (route.request().method() !== "POST") return route.continue();
          queryCount += 1;
          queryBody = route.request().postDataJSON();
          queryKey = route.request().headers()["idempotency-key"] ?? "";
          queryActor =
            route.request().headers()["x-emorapy-expected-principal"] ?? "";
          if (outcome === "denied") {
            queryState = "denied";
            queryCache = "no-store";
            return route.fulfill({
              status: 403,
              headers: { "cache-control": "no-store" },
              json: { error: { code: "forbidden" } },
            });
          }
          const response = await route.fetch();
          expect(response.status()).toBe(200);
          queryCache = response.headers()["cache-control"] ?? "";
          const payload = await response.json();
          queryState = payload.data.state as string;
          if (outcome === "identity_switch" || outcome === "newer_event") {
            expect(queryState).toBe("matched");
            queryHeld = true;
            await queryGate;
          }
          if (outcome === "malformed_absence") {
            expect(queryState).toBe("not_observed");
            return route.fulfill({
              status: 200,
              headers: { "cache-control": "no-store" },
              json: { data: { state: "not_observed" } },
            });
          }
          if (outcome === "tampered") {
            expect(queryState).toBe("matched");
            payload.data.change.claimId = crypto.randomUUID();
            return route.fulfill({
              status: 200,
              headers: { "cache-control": "no-store" },
              json: payload,
            });
          }
          return route.fulfill({ response });
        },
      );

      const frame = await openDetailsPath(page, "Shared summary");
      await frame
        .getByText("See where each point came from", { exact: true })
        .click();
      const ownerSource = frame
        .locator("article")
        .filter({
          has: page.getByRole("button", { name: "Correct my source" }),
        })
        .first();
      await ownerSource
        .getByRole("button", { name: "Correct my source" })
        .click();
      await ownerSource
        .getByLabel("Exact corrected wording")
        .fill(
          "A fictional corrected source whose acknowledgment is unavailable.",
        );
      await ownerSource.getByLabel("Source label").selectOption("perspective");
      const changeResponse = page.waitForResponse(
        (response) =>
          response.request().method() === "POST" &&
          new URL(response.url()).pathname.endsWith("/corrections"),
      );
      await ownerSource
        .getByRole("button", { name: "Save exact correction" })
        .click();
      expect((await changeResponse).status()).toBe(503);
      if (await page.getByRole("dialog", { name: "Room tools" }).isVisible()) {
        await page.getByRole("button", { name: "Close Room tools" }).click();
      }
      await expect(
        page.locator('[data-source-reconciliation="unconfirmed"]'),
      ).toBeVisible();
      await expect(timeline.getByText(reply.text, { exact: true })).toHaveCount(
        0,
      );
      await expect(page.getByLabel("Message the room")).toHaveValue(draft);
      await expect(
        page.getByRole("button", { name: "Safety & leave" }),
      ).toBeVisible();
      expect(sourceWrites).toBe(1);
      expect(aiPosts).toBe(0);
      const realAfterChange = await maya.request.get(`/api/rooms/${roomId}`);
      expect(realAfterChange.status()).toBe(200);
      const authoritative = (await realAfterChange.json())
        .data as RoomReadModel;
      if (
        !["not_observed", "malformed_absence", "retry_rejected"].includes(
          outcome,
        )
      ) {
        expect(authoritative.sharedFrame).toBeNull();
        expect(authoritative.roomVersion).toBe(committedRoomVersion);
      } else {
        expect(authoritative.sharedFrame?.id).toBe(
          beforeChange.sharedFrame?.id,
        );
        expect(authoritative.roomVersion).toBe(beforeChange.roomVersion);
      }

      // In the matched case, hold the separate fresh Room GET after the query.
      // The receipt alone must not display a stale Frame or other AI content.
      if (outcome === "matched") {
        holdReadback = true;
        await page.route(
          (url) =>
            url.pathname === `/api/rooms/${roomId}` &&
            !url.searchParams.has("cursor"),
          async (route) => {
            if (route.request().method() !== "GET" || !holdReadback)
              return route.continue();
            holdReadback = false;
            const response = await route.fetch();
            expect(response.status()).toBe(200);
            const room = (await response.json()).data as RoomReadModel;
            expect(room.roomVersion).toBeGreaterThanOrEqual(
              committedRoomVersion ?? 0,
            );
            heldRoomRead = true;
            await roomReadGate;
            return route.fulfill({ response });
          },
        );
      }
      const checkSourceStatus = page.getByRole("button", {
        name: "Check source change status",
      });
      await expect(checkSourceStatus).toBeVisible();
      const queryResponse = page.waitForResponse(
        (response) =>
          response.request().method() === "POST" &&
          new URL(response.url()).pathname.endsWith(
            "/corrections/receipt-query",
          ),
      );
      await checkSourceStatus.click();
      if (outcome === "newer_event") {
        await expect.poll(() => queryHeld).toBe(true);
        const partnerSource = beforeChange.sharedFrame?.sources.find(
          (source) => source.sourceUserId === partnerId,
        );
        if (!partnerSource)
          throw new Error("Expected the partner's shared source.");
        const partnerChange = await daniel.request.post(
          `/api/cases/${caseId}/shared-claims/${partnerSource.claimId}/corrections`,
          {
            headers: {
              "Idempotency-Key": `${identity}_partner_withdraw`,
              "X-Emorapy-Expected-Principal": partnerId,
            },
            data: {
              action: "withdraw",
              expectedClaimVersion: partnerSource.sourceVersion,
              expectedSourceCapsuleVersion: partnerSource.sourceCapsuleVersion,
              expectedRoomVersion: authoritative.roomVersion,
            },
          },
        );
        expect(partnerChange.status()).toBe(200);
        const newer = await partnerChange.json();
        expect(newer.data.roomVersion).toBe(authoritative.roomVersion + 1);
        let reads: "failed" | "stale" | "current" = "failed";
        let failedReads = 0;
        let staleReads = 0;
        await page.route(
          (url) =>
            url.pathname === `/api/rooms/${roomId}` &&
            !url.searchParams.has("cursor"),
          async (route) => {
            if (route.request().method() !== "GET") return route.continue();
            if (reads === "failed") {
              failedReads += 1;
              return route.fulfill({
                status: 503,
                json: { error: { code: "internal_failure" } },
              });
            }
            if (reads === "stale") {
              staleReads += 1;
              // Actual actor-authorized Room response captured after the
              // first correction, before the partner's later withdrawal.
              return route.fulfill({
                status: 200,
                json: { data: authoritative },
              });
            }
            return route.continue();
          },
        );
        const environment = parseDemoSessionEnvironment(process.env);
        const connection = createDatabaseConnection(environment);
        try {
          const events = createRoomEventService({
            database: connection.database,
            fixtureNamespace: environment.DEMO_FIXTURE_NAMESPACE,
            cursorSecret: environment.SESSION_SIGNING_SECRET,
          });
          const batch = await events.readEventsByRoomId(
            actorId,
            roomId,
            beforeChange.eventCursor,
          );
          if (batch.kind !== "events")
            throw new Error("Expected actual Room events.");
          const invalidation = batch.events.find(
            (event) =>
              event.eventType === "room.snapshot_changed" &&
              event.payload.reason === "shared_source_invalidated" &&
              event.caseVersion === newer.data.roomVersion,
          );
          expect(invalidation).toBeTruthy();
          await page.evaluate((event) => {
            (
              window as unknown as { testRoomSource: EventTarget }
            ).testRoomSource.dispatchEvent(
              new MessageEvent("room.snapshot_changed", {
                data: JSON.stringify(event),
              }),
            );
          }, invalidation);
          await expect.poll(() => failedReads).toBeGreaterThan(0);
          await expect(
            page.locator('[data-source-reconciliation="unconfirmed"]'),
          ).toBeVisible();
          reads = "stale";
          releaseQuery();
          expect((await queryResponse).status()).toBe(200);
          await expect.poll(() => staleReads).toBeGreaterThan(0);
          await expect(
            page.locator("[data-source-reconciliation]"),
          ).toBeVisible();
          await expect(
            timeline.getByText(reply.text, { exact: true }),
          ).toHaveCount(0);
          await expect(page.getByLabel("Message the room")).toHaveValue(draft);
          expect(sourceWrites).toBe(1);
          expect(queryCount).toBe(1);
          expect(queryKey).toBe(sourceKey);
          expect(queryActor).toBe(actorId);
          expect(queryBody).toEqual(sourceBody);
          expect(aiPosts).toBe(0);
          reads = "current";
          await openDetailsPath(page, "Room settings");
          const refresh = page.waitForResponse(
            (response) =>
              response.request().method() === "GET" &&
              new URL(response.url()).pathname === `/api/rooms/${roomId}`,
          );
          await page.getByRole("button", { name: "Refresh messages" }).click();
          expect((await refresh).status()).toBe(200);
          await page.getByRole("button", { name: "Close Room tools" }).click();
          await expect(
            page.locator("[data-source-reconciliation]"),
          ).toHaveCount(0);
          await expect(
            timeline.getByText(reply.text, { exact: true }),
          ).toBeVisible();
          await expect(page.getByLabel("Message the room")).toHaveValue(draft);
          return;
        } finally {
          await connection.close();
        }
      }
      if (outcome === "identity_switch") {
        await expect.poll(() => queryHeld).toBe(true);
        await openDetailsPath(page, "Room settings");
        const switched = await maya.request.post("/api/demo/session", {
          data: { fictionalPrincipalKey: "daniel" },
        });
        expect(switched.status()).toBe(200);
        const switchedMe = await maya.request.get("/api/me");
        expect(switchedMe.status()).toBe(200);
        expect((await switchedMe.json()).data.id).toBe(partnerId);
        const headRead = page.waitForResponse(
          (response) =>
            response.request().method() === "GET" &&
            new URL(response.url()).pathname === `/api/rooms/${roomId}`,
        );
        await page.getByRole("button", { name: "Refresh messages" }).click();
        expect((await headRead).status()).toBe(401);
        await expect(
          page.getByRole("heading", { name: "Reload this room to continue." }),
        ).toBeVisible();
        await expect(page.getByLabel("Message the room")).toHaveCount(0);
        await expect(page.getByText(draft, { exact: true })).toHaveCount(0);
        let laterRoomReads = 0;
        page.on("request", (request) => {
          if (
            request.method() === "GET" &&
            new URL(request.url()).pathname === `/api/rooms/${roomId}`
          ) {
            laterRoomReads += 1;
          }
        });
        releaseQuery();
        expect((await queryResponse).status()).toBe(200);
        await expect
          .poll(() =>
            page.evaluate(() =>
              Boolean(
                (window as unknown as { testSourceQueryDelivered?: boolean })
                  .testSourceQueryDelivered,
              ),
            ),
          )
          .toBe(true);
        await page.evaluate(
          () =>
            new Promise<void>((resolve) =>
              requestAnimationFrame(() => resolve()),
            ),
        );
        await expect(
          page.getByRole("heading", { name: "Reload this room to continue." }),
        ).toBeVisible();
        await expect(page.getByLabel("Message the room")).toHaveCount(0);
        await expect(page.getByText(draft, { exact: true })).toHaveCount(0);
        expect(laterRoomReads).toBe(0);
        expect(sourceWrites).toBe(1);
        expect(queryCount).toBe(1);
        expect(queryKey).toBe(sourceKey);
        expect(queryActor).toBe(actorId);
        expect(queryBody).toEqual(sourceBody);
        expect(aiPosts).toBe(0);
        expect(
          await page.evaluate((key) => {
            const raw = sessionStorage.getItem(key);
            return raw ? JSON.parse(raw).text : null;
          }, draftKey),
        ).toBe(draft);
        return;
      }
      expect((await queryResponse).status()).toBe(
        outcome === "denied" ? 403 : 200,
      );
      expect(queryState).toBe(
        outcome === "tampered"
          ? "matched"
          : outcome === "malformed_absence" || outcome === "retry_rejected"
            ? "not_observed"
            : outcome,
      );
      expect(queryCache).toContain("no-store");
      expect(queryCount).toBe(1);
      expect(queryKey).toBe(sourceKey);
      expect(queryActor).toBe(actorId);
      expect(queryBody).toEqual(sourceBody);
      expect(sourceAttempts[0]?.actor).toBe(actorId);
      expect(sourcePath).toMatch(
        new RegExp(`^/api/cases/${caseId}/shared-claims/.+/corrections$`),
      );
      expect(sourceWrites).toBe(1);
      expect(aiPosts).toBe(0);
      if (outcome === "denied") {
        await expect(
          page.getByRole("heading", { name: "Reload this room to continue." }),
        ).toBeVisible();
        await expect(page.getByLabel("Message the room")).toHaveCount(0);
        await expect(page.getByText(draft, { exact: true })).toHaveCount(0);
        await expect
          .poll(() =>
            page.evaluate((key) => {
              const raw = sessionStorage.getItem(key);
              return raw ? JSON.parse(raw).text : null;
            }, draftKey),
          )
          .toBe(draft);
        return;
      }
      if (outcome === "tampered" || outcome === "malformed_absence") {
        await expect(
          page.locator('[data-source-reconciliation="unconfirmed"]'),
        ).toBeVisible();
        await expect(
          page.getByRole("button", { name: "Retry original source change" }),
        ).toHaveCount(0);
        await expect(
          timeline.getByText(reply.text, { exact: true }),
        ).toHaveCount(0);
        await expect(page.getByLabel("Message the room")).toHaveValue(draft);
        await openDetailsPath(page, "Room settings");
        const refresh = page.waitForResponse(
          (response) =>
            response.request().method() === "GET" &&
            new URL(response.url()).pathname === `/api/rooms/${roomId}`,
        );
        await page.getByRole("button", { name: "Refresh messages" }).click();
        expect((await refresh).status()).toBe(200);
        await page.getByRole("button", { name: "Close Room tools" }).click();
        await expect(
          page.locator('[data-source-reconciliation="unconfirmed"]'),
        ).toBeVisible();
        await expect(
          timeline.getByText(reply.text, { exact: true }),
        ).toHaveCount(0);
        expect(sourceWrites).toBe(1);
        expect(aiPosts).toBe(0);
        return;
      }
      if (outcome === "matched") {
        await expect.poll(() => heldRoomRead).toBe(true);
        await expect(
          page.locator("[data-source-reconciliation]"),
        ).toBeVisible();
        await expect(
          timeline.getByText(reply.text, { exact: true }),
        ).toHaveCount(0);
        await expect(page.getByLabel("Message the room")).toHaveValue(draft);
        releaseReadback();
        await expect(page.locator("[data-source-reconciliation]")).toHaveCount(
          0,
        );
        await expect(
          timeline.getByText(reply.text, { exact: true }),
        ).toBeVisible();
        await expect(page.getByLabel("Message the room")).toHaveValue(draft);
      } else {
        await expect(
          page.locator('[data-source-reconciliation="unconfirmed"]'),
        ).toBeVisible();
        await expect(
          timeline.getByText(reply.text, { exact: true }),
        ).toHaveCount(0);
        await expect(page.getByLabel("Message the room")).toHaveValue(draft);
        await openDetailsPath(page, "Room settings");
        const refresh = page.waitForResponse(
          (response) =>
            response.request().method() === "GET" &&
            new URL(response.url()).pathname === `/api/rooms/${roomId}`,
        );
        await page.getByRole("button", { name: "Refresh messages" }).click();
        expect((await refresh).status()).toBe(200);
        await page.getByRole("button", { name: "Close Room tools" }).click();
        await expect(
          page.locator('[data-source-reconciliation="unconfirmed"]'),
        ).toBeVisible();
        await expect(
          timeline.getByText(reply.text, { exact: true }),
        ).toHaveCount(0);
        await expect(page.getByText(/first time/i)).toBeVisible();
        const retry = page.getByRole("button", {
          name: "Retry original source change",
        });
        await expect(retry).toBeEnabled();
        expect(sourceWrites).toBe(1);
        if (outcome === "retry_rejected") {
          const partnerMessage = await daniel.request.post(
            `/api/rooms/${roomId}/messages`,
            {
              headers: {
                "Idempotency-Key": `${identity}_partner_message`,
                "X-Emorapy-Expected-Principal": partnerId,
              },
              data: {
                text: "A fictional partner message advances the Room version.",
                clientMessageId: crypto.randomUUID(),
                expectedRoomVersion: authoritative.roomVersion,
                facilitatorRequested: false,
              },
            },
          );
          expect(partnerMessage.status()).toBe(200);
          const partnerRoom = (await partnerMessage.json())
            .data as RoomReadModel;
          expect(partnerRoom.roomVersion).toBe(authoritative.roomVersion + 1);
          const rejectedRetry = page.waitForResponse(
            (response) =>
              response.request().method() === "POST" &&
              new URL(response.url()).pathname === sourcePath,
          );
          await retry.click();
          expect((await rejectedRetry).status()).toBe(409);
          await expect(
            page.locator('[data-source-reconciliation="unconfirmed"]'),
          ).toBeVisible();
          await expect(
            page.getByRole("button", { name: "Retry original source change" }),
          ).toHaveCount(0);
          await expect(
            page.getByRole("button", { name: "Check source change status" }),
          ).toBeEnabled();
          await expect(
            page.getByText(
              /source change was not saved|correction was not saved|source change failed/i,
            ),
          ).toHaveCount(0);
          await expect(
            timeline.getByText(reply.text, { exact: true }),
          ).toHaveCount(0);
          await expect(page.getByLabel("Message the room")).toHaveValue(draft);
          expect(sourceAttempts[1]).toEqual(sourceAttempts[0]);
          expect(sourceWrites).toBe(2);
          expect(queryCount).toBe(1);
          expect(aiPosts).toBe(0);
          const finalResponse = await maya.request.get(`/api/rooms/${roomId}`);
          expect(finalResponse.status()).toBe(200);
          const finalRoom = (await finalResponse.json()).data as RoomReadModel;
          expect(finalRoom.roomVersion).toBe(beforeChange.roomVersion + 1);
          expect(finalRoom.sharedFrame?.id).toBe(beforeChange.sharedFrame?.id);
          return;
        }
        holdReadback = true;
        await page.route(
          (url) =>
            url.pathname === `/api/rooms/${roomId}` &&
            !url.searchParams.has("cursor"),
          async (route) => {
            if (route.request().method() !== "GET" || !holdReadback)
              return route.continue();
            holdReadback = false;
            const response = await route.fetch();
            expect(response.status()).toBe(200);
            const room = (await response.json()).data as RoomReadModel;
            expect(room.roomVersion).toBeGreaterThanOrEqual(
              committedRoomVersion ?? 0,
            );
            heldRoomRead = true;
            await roomReadGate;
            return route.fulfill({ response });
          },
        );
        const retried = page.waitForResponse(
          (response) =>
            response.request().method() === "POST" &&
            new URL(response.url()).pathname === sourcePath,
        );
        await retry.click();
        expect((await retried).status()).toBe(200);
        await expect.poll(() => heldRoomRead).toBe(true);
        expect(sourceAttempts[1]).toEqual(sourceAttempts[0]);
        expect(sourceWrites).toBe(2);
        expect(aiPosts).toBe(0);
        await expect(
          page.locator("[data-source-reconciliation]"),
        ).toBeVisible();
        await expect(
          timeline.getByText(reply.text, { exact: true }),
        ).toHaveCount(0);
        await expect(page.getByLabel("Message the room")).toHaveValue(draft);
        releaseReadback();
        await expect(page.locator("[data-source-reconciliation]")).toHaveCount(
          0,
        );
        await expect(
          timeline.getByText(reply.text, { exact: true }),
        ).toBeVisible();
        const finalResponse = await maya.request.get(`/api/rooms/${roomId}`);
        expect(finalResponse.status()).toBe(200);
        const finalRoom = (await finalResponse.json()).data as RoomReadModel;
        expect(finalRoom.roomVersion).toBe(beforeChange.roomVersion + 1);
        expect(finalRoom.latestSourceChange).toMatchObject({
          operationId: retryOperationId,
          sourceUserId: actorId,
          action: "corrected",
        });
        expect(finalRoom.sharedFrame).toBeNull();
        await expect(page.getByLabel("Message the room")).toHaveValue(draft);
      }
      expect(sourceWrites).toBe(outcome === "matched" ? 1 : 2);
      expect(queryCount).toBe(1);
      expect(aiPosts).toBe(0);
    } finally {
      releaseReadback();
      releaseQuery();
      await Promise.all([maya.close(), daniel.close()]);
    }
  });
}
