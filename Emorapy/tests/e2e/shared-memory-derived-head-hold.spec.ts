import { expect, test } from "@playwright/test";
import { Pool } from "pg";

import { attestTestDatabaseTarget } from "../../scripts/database/postgresql-major-attestation";
import { parseTestDatabaseEnvironment } from "../../src/server/config/database-environment";
import type { SharedMemoryActorReadModel } from "@/shared/contracts/memory";
import type { RoomReadModel } from "@/shared/contracts/room";

import { startSession } from "./support/active-room";
import { openDetailsPath } from "./support/details-card";
import {
  openNoPlanOutcome,
  submitEligibleOutcome,
} from "./support/outcome-path";

test("[EMO-ACTIVE-071] Memory invalidation hides dependent Frame and Guide before Room head completes", async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(120_000);
  if (!baseURL) throw new Error("An isolated loopback test URL is required.");
  const environment = parseTestDatabaseEnvironment(process.env);
  await attestTestDatabaseTarget(environment.DATABASE_URL);
  const pool = new Pool({ connectionString: environment.DATABASE_URL });
  const maya = await browser.newContext({
    baseURL,
    viewport: { width: 390, height: 844 },
  });
  const daniel = await browser.newContext({ baseURL });
  const page = await maya.newPage();
  const partner = await daniel.newPage();
  let releaseHead = () => {};
  try {
    await Promise.all([
      startSession(page, "Maya"),
      startSession(partner, "Daniel"),
    ]);
    const identity = `memory_derived_${Date.now()}`;
    const caseId = await openNoPlanOutcome(maya, daniel, identity);
    await page.goto(`/cases/${caseId}/outcome`);
    await submitEligibleOutcome(page, "FICTIONAL_DERIVED_OUTCOME");
    await page
      .getByRole("button", { name: "Draft a private memory note" })
      .click();
    await page
      .getByRole("button", { name: "Review exact shared effect" })
      .click();
    const wording = "I need a clear update when a shared plan changes.";
    await page.getByLabel("Exact wording under private review").fill(wording);
    await page.getByRole("button", { name: "Save shared wording" }).click();
    await page
      .getByRole("button", { name: "Approve exact shared effect" })
      .click();
    await expect(
      page.getByText("Current proposal status: active.", { exact: false }),
    ).toBeVisible();
    const memoryResponse = await maya.request.get(
      `/api/cases/${caseId}/shared-memory`,
    );
    expect(memoryResponse.status()).toBe(200);
    const memory = (await memoryResponse.json())
      .data as SharedMemoryActorReadModel;
    const item = memory.shared.items.find(
      (entry) => entry.exactText === wording && entry.status === "active",
    );
    if (!item) throw new Error("Expected fictional active Shared Memory.");
    const roomResponse = await maya.request.get(`/api/cases/${caseId}/room`);
    expect(roomResponse.status()).toBe(200);
    const room = (await roomResponse.json()).data as RoomReadModel;
    const roomId = room.roomId;
    const generated = await maya.request.post(
      `/api/cases/${caseId}/frames/runs`,
      {
        headers: { "Idempotency-Key": `${identity}_frame_with_memory` },
        data: {
          expectedRoomVersion: room.roomVersion,
          expectedCharterVersion: room.charter.version,
        },
      },
    );
    expect(generated.status()).toBe(200);
    const frame = (await generated.json()).data.frame as {
      id: string;
      memorySources: Array<{ memoryItemId: string; text: string }>;
    };
    expect(frame.memorySources).toContainEqual(
      expect.objectContaining({ memoryItemId: item.id, text: wording }),
    );
    const beforeGuide = await maya.request.get(`/api/rooms/${roomId}`);
    expect(beforeGuide.status()).toBe(200);
    const framed = (await beforeGuide.json()).data as RoomReadModel;
    const proposedResponse = await maya.request.post(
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
    expect(proposedResponse.status()).toBe(200);
    const proposed = (await proposedResponse.json()).data as RoomReadModel;
    if (!proposed.pendingCharter)
      throw new Error("Expected the Guide proposal.");
    const approvedResponse = await daniel.request.post(
      `/api/rooms/${roomId}/charters/${proposed.pendingCharter.version}/decisions`,
      {
        headers: { "Idempotency-Key": `${identity}_guide_approval` },
        data: {
          decision: "approve",
          expectedRoomVersion: proposed.roomVersion,
          expectedEffectiveCharterVersion: proposed.charter.version,
          expectedPendingCharterVersion: proposed.pendingCharter.version,
        },
      },
    );
    expect(approvedResponse.status()).toBe(200);
    const approved = (await approvedResponse.json()).data as RoomReadModel;
    const me = await maya.request.get("/api/me");
    expect(me.status()).toBe(200);
    const actorId = (await me.json()).data.id as string;
    const selectedId = crypto.randomUUID();
    const source = await maya.request.post(`/api/rooms/${roomId}/messages`, {
      headers: {
        "Idempotency-Key": `${identity}_source`,
        "X-Emorapy-Expected-Principal": actorId,
      },
      data: {
        text: "A fictional message selected for clarification.",
        clientMessageId: selectedId,
        expectedRoomVersion: approved.roomVersion,
        facilitatorRequested: false,
      },
    });
    expect(source.status()).toBe(200);
    const selected = (await source.json()).data as RoomReadModel;
    const guideRequestId = crypto.randomUUID();
    const guideRequest = await maya.request.post(
      `/api/rooms/${roomId}/messages`,
      {
        headers: {
          "Idempotency-Key": `${identity}_guide_message`,
          "X-Emorapy-Expected-Principal": actorId,
        },
        data: {
          text: "@Emorapy, help clarify this fictional message.",
          clientMessageId: guideRequestId,
          expectedRoomVersion: selected.roomVersion,
          facilitatorRequested: true,
          requestKind: "selected_message_clarification",
          replyTo: { messageId: selectedId, messageVersion: 1 },
        },
      },
    );
    expect(guideRequest.status()).toBe(200);
    const sent = (await guideRequest.json()).data as RoomReadModel;
    const guideResponse = await maya.request.post(
      `/api/cases/${caseId}/interventions/guide`,
      {
        headers: { "Idempotency-Key": `${identity}_guide_run` },
        data: {
          directMentionMessageId: guideRequestId,
          selectedMessageId: selectedId,
          expectedRoomVersion: sent.roomVersion,
          expectedCharterVersion: sent.charter.version,
        },
      },
    );
    expect(guideResponse.status()).toBe(200);
    const guideId = (
      (await guideResponse.json()).data.message as { id: string }
    ).id;
    const dependencies = await pool.query<{
      status: string;
      invalidated_at: Date | null;
    }>(
      "select f.status, d.invalidated_at from shared_frames f join shared_frame_memory_dependencies d on d.frame_id = f.id where f.fixture_namespace = $1 and f.id = $2 and d.item_id = $3 and d.item_version = $4",
      [environment.DEMO_FIXTURE_NAMESPACE, frame.id, item.id, item.version],
    );
    expect(dependencies.rows).toMatchObject([
      { status: "current", invalidated_at: null },
    ]);
    await page.addInitScript(() => {
      const state = window as unknown as { memoryDerivedEvents: string[] };
      state.memoryDerivedEvents = [];
      const Native = window.EventSource;
      class Tracked extends Native {
        constructor(url: string | URL, options?: EventSourceInit) {
          super(url, options);
          this.addEventListener("room.snapshot_changed", (event) =>
            state.memoryDerivedEvents.push(
              (event as MessageEvent<string>).data,
            ),
          );
        }
      }
      Object.defineProperty(window, "EventSource", { value: Tracked });
    });
    await page.goto(`/rooms/${roomId}`);
    await expect(
      page.locator('[role="status"][data-state="live"]'),
    ).toHaveCount(1);
    const timeline = page.getByLabel("Room messages", { exact: true });
    const summary = timeline.getByText("A shared summary is ready.", {
      exact: true,
    });
    const guide = page.locator(`[data-message-id="${guideId}"]`);
    await expect(summary).toBeVisible();
    await expect(guide).toBeVisible();
    const draft = "Fictional draft preserved during the memory event.";
    await page.getByLabel("Message the room").fill(draft);
    await openDetailsPath(page, "Context & AI settings");
    const panel = page.getByTestId("shared-memory-panel");
    const outer = panel.locator("xpath=..");
    if ((await outer.getAttribute("open")) === null)
      await outer.locator(":scope > summary").click();
    if ((await panel.getAttribute("open")) === null)
      await panel.locator(":scope > summary").click();
    const active = panel
      .locator('article[data-status="active"]')
      .filter({ hasText: wording });
    await expect(active).toBeVisible();
    await page.getByRole("button", { name: "Close Room tools" }).click();
    let headHeld = false;
    let heldHead: RoomReadModel | null = null;
    const gate = new Promise<void>((resolve) => {
      releaseHead = resolve;
    });
    await page.route(
      (url) =>
        url.pathname === `/api/rooms/${roomId}` &&
        !url.searchParams.has("cursor"),
      async (route) => {
        const response = await route.fetch();
        expect(response.status()).toBe(200);
        heldHead = (await response.json()).data as RoomReadModel;
        headHeld = true;
        await gate;
        await route.fulfill({ response }).catch(() => undefined);
      },
    );
    let automaticPosts = 0;
    page.on("request", (request) => {
      const path = new URL(request.url()).pathname;
      if (
        request.method() === "POST" &&
        (path.startsWith(`/api/cases/${caseId}/shared-memory`) ||
          path.startsWith(`/api/cases/${caseId}/interventions`) ||
          path === `/api/cases/${caseId}/frames/runs`)
      )
        automaticPosts++;
    });
    const withdrawal = await daniel.request.post(
      `/api/cases/${caseId}/shared-memory/items/${item.id}/withdraw`,
      {
        headers: { "Idempotency-Key": `${identity}_withdraw` },
        data: { expectedItemVersion: item.version },
      },
    );
    expect(withdrawal.status()).toBe(200);
    const withdrawn = await withdrawal.json();
    const after = await pool.query<{
      status: string;
      invalidated_at: Date | null;
      invalidated_by_operation_id: string | null;
    }>(
      "select f.status, d.invalidated_at, d.invalidated_by_operation_id from shared_frames f join shared_frame_memory_dependencies d on d.frame_id = f.id where f.fixture_namespace = $1 and f.id = $2 and d.item_id = $3 and d.item_version = $4",
      [environment.DEMO_FIXTURE_NAMESPACE, frame.id, item.id, item.version],
    );
    expect(after.rows).toHaveLength(1);
    expect(after.rows[0]).toMatchObject({
      status: "invalidated",
      invalidated_by_operation_id: withdrawn.receipt.operationId,
    });
    expect(after.rows[0]!.invalidated_at).not.toBeNull();
    const independent = await daniel.request.get(`/api/rooms/${roomId}`);
    expect(independent.status()).toBe(200);
    expect(
      ((await independent.json()).data as RoomReadModel).sharedFrame,
    ).toBeNull();
    await expect
      .poll(() =>
        page.evaluate(() =>
          (
            window as unknown as { memoryDerivedEvents: string[] }
          ).memoryDerivedEvents.some((raw) => {
            try {
              return (
                JSON.parse(raw).payload?.reason === "shared_memory_changed"
              );
            } catch {
              return false;
            }
          }),
        ),
      )
      .toBe(true);
    await expect.poll(() => headHeld).toBe(true);
    expect((heldHead as RoomReadModel | null)?.sharedFrame).toBeNull();
    await expect.soft(summary).not.toBeVisible();
    await expect.soft(guide).not.toBeVisible();
    const openTools = page.getByRole("button", { name: "Open Room tools" });
    if (await openTools.isEnabled()) {
      await openTools.click();
      const contextTab = page.getByRole("tab", { name: "Context" });
      if (await contextTab.isEnabled()) {
        await openDetailsPath(page, "Context & AI settings");
        if (await panel.isVisible()) {
          const currentOuter = panel.locator("xpath=..");
          if ((await currentOuter.getAttribute("open")) === null)
            await currentOuter.locator(":scope > summary").click();
          if ((await panel.getAttribute("open")) === null)
            await panel.locator(":scope > summary").click();
        }
        await expect.soft(active).not.toBeVisible();
      }
      await page.getByRole("button", { name: "Close Room tools" }).click();
    }
    await expect(page.getByLabel("Message the room")).toHaveValue(draft);
    await expect(
      page.getByRole("button", { name: "Safety & leave" }),
    ).toBeVisible();
    expect(automaticPosts).toBe(0);
  } finally {
    releaseHead();
    await Promise.all([maya.close(), daniel.close(), pool.end()]);
  }
});
