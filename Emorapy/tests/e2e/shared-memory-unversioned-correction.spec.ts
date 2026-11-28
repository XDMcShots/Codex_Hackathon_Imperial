import { Pool } from "pg";
import { expect, test } from "@playwright/test";
import type { SharedMemoryActorReadModel } from "@/shared/contracts/memory";
import type { RoomReadModel } from "@/shared/contracts/room";
import { startSession } from "./support/active-room";
import { openDetailsPath } from "./support/details-card";
import {
  openNoPlanOutcome,
  submitEligibleOutcome,
} from "./support/outcome-path";

test("[ACTIVE-071] a source correction stays private until its exact version is approved", async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(120_000);
  if (
    !baseURL ||
    !process.env.DATABASE_URL ||
    !process.env.DEMO_FIXTURE_NAMESPACE
  )
    throw new Error("Isolated local test database and namespace required.");
  const namespace = process.env.DEMO_FIXTURE_NAMESPACE;
  const identity = `memory_same_version_${Date.now()}`;
  const maya = await browser.newContext({ baseURL });
  const daniel = await browser.newContext({
    baseURL,
    viewport: { width: 390, height: 844 },
  });
  const author = await maya.newPage();
  const viewer = await daniel.newPage();
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  try {
    await Promise.all([
      startSession(author, "Maya"),
      startSession(viewer, "Daniel"),
    ]);
    const caseId = await openNoPlanOutcome(maya, daniel, identity);
    await author.goto(`/cases/${caseId}/outcome`);
    await submitEligibleOutcome(author, "FICTIONAL_SAME_VERSION_PRIVATE");
    await author
      .getByRole("button", { name: "Draft a private memory note" })
      .click();
    await author
      .getByRole("button", { name: "Review exact shared effect" })
      .click();
    const original = "I need a clear update when a shared plan changes.";
    const first = "A first correction about shared plans.";
    const revised = "A revised correction about shared plans.";
    await author
      .getByLabel("Exact wording under private review")
      .fill(original);
    await author.getByRole("button", { name: "Save shared wording" }).click();
    await author
      .getByRole("button", { name: "Approve exact shared effect" })
      .click();
    await expect(
      author.getByText("Current proposal status: active.", { exact: false }),
    ).toBeVisible();
    const designPath = `/api/cases/${caseId}/shared-memory`;
    const beforeCorrection = await maya.request.get(designPath);
    expect(beforeCorrection.status()).toBe(200);
    const initial = (await beforeCorrection.json())
      .data as SharedMemoryActorReadModel;
    const item = initial.shared.items.find(
      (entry) => entry.exactText === original && entry.status === "active",
    );
    if (!item) throw new Error("Expected an active source-perspective item.");
    const corrected = await maya.request.post(
      `/api/cases/${caseId}/shared-memory/items/${item.id}/corrections`,
      {
        headers: { "Idempotency-Key": `${identity}_correction` },
        data: { expectedItemVersion: item.version, exactText: first },
      },
    );
    expect(corrected.status()).toBe(200);
    const correctionRead = await maya.request.get(designPath);
    expect(correctionRead.status()).toBe(200);
    const current = (await correctionRead.json())
      .data as SharedMemoryActorReadModel;
    const proposal = current.private.proposal;
    if (!proposal)
      throw new Error("Expected the source's private correction proposal.");
    expect(proposal).toMatchObject({
      exactText: first,
      status: "correction_pending",
    });
    const partnerBefore = await daniel.request.get(designPath);
    expect(JSON.stringify(await partnerBefore.json())).not.toContain(first);
    const roomResponse = await daniel.request.get(`/api/cases/${caseId}/room`);
    expect(roomResponse.status()).toBe(200);
    const baseline = (await roomResponse.json()).data as RoomReadModel;
    const eventCount = async () => {
      const result = await pool.query<{ count: string }>(
        "select count(*)::text as count from room_domain_events where fixture_namespace = $1 and room_id = $2",
        [namespace, baseline.roomId],
      );
      return Number(result.rows[0]?.count);
    };
    const beforeEvents = await eventCount();
    await viewer.addInitScript(() => {
      class ControlledSource extends EventTarget {
        static OPEN = 1;
        readyState = 0;
        onopen: ((event: Event) => void) | null = null;
        onerror = null;
        constructor() {
          super();
          queueMicrotask(() => {
            if (this.readyState !== 2) {
              this.readyState = 1;
              this.onopen?.(new Event("open"));
            }
          });
        }
        close() {
          this.readyState = 2;
        }
      }
      Object.defineProperty(window, "EventSource", { value: ControlledSource });
    });
    const initialRead = viewer.waitForResponse(
      (response) =>
        response.request().method() === "GET" &&
        new URL(response.url()).pathname === designPath,
    );
    await viewer.goto(`/rooms/${baseline.roomId}`);
    expect((await initialRead).status()).toBe(200);
    await openDetailsPath(viewer, "Context & AI settings");
    const panel = viewer.getByTestId("shared-memory-panel");
    const outer = panel.locator("xpath=..");
    if ((await outer.getAttribute("open")) === null)
      await outer.locator(":scope > summary").click();
    if ((await panel.getAttribute("open")) === null)
      await panel.locator(":scope > summary").click();
    await expect(panel.getByText(first, { exact: true })).toHaveCount(0);
    const edit = await maya.request.post(
      `/api/cases/${caseId}/shared-memory/proposals/${proposal.id}/edits`,
      {
        headers: { "Idempotency-Key": `${identity}_edit` },
        data: { expectedProposalVersion: proposal.version, exactText: revised },
      },
    );
    expect(edit.status()).toBe(200);
    const independentlyRead = await daniel.request.get(designPath);
    expect(independentlyRead.status()).toBe(200);
    const afterMemory = (await independentlyRead.json())
      .data as SharedMemoryActorReadModel;
    expect(JSON.stringify(afterMemory)).not.toContain(revised);
    const sourceAfter = await maya.request.get(designPath);
    const updated = (
      (await sourceAfter.json()).data as SharedMemoryActorReadModel
    ).private.proposal;
    expect(updated).toMatchObject({
      version: proposal.version + 1,
      exactText: revised,
      status: "correction_pending",
    });
    const afterRoomResponse = await daniel.request.get(
      `/api/rooms/${baseline.roomId}`,
    );
    expect(afterRoomResponse.status()).toBe(200);
    const afterRoom = (await afterRoomResponse.json()).data as RoomReadModel;
    expect(afterRoom.roomVersion).toBe(baseline.roomVersion);
    expect(await eventCount()).toBe(beforeEvents);
    await expect(panel.getByText(revised, { exact: true })).toHaveCount(0);
    const approved = await maya.request.post(
      `/api/cases/${caseId}/shared-memory/proposals/${proposal.id}/decisions`,
      {
        headers: { "Idempotency-Key": `${identity}_approve` },
        data: {
          expectedProposalVersion: proposal.version + 1,
          decision: "source_approve",
        },
      },
    );
    expect(approved.status()).toBe(200);
    const partnerAfterApproval = await daniel.request.get(designPath);
    const approvedMemory = (await partnerAfterApproval.json())
      .data as SharedMemoryActorReadModel;
    const approvedProposal = approvedMemory.shared.proposals.find(
      (entry) => entry.id === proposal.id,
    );
    expect(approvedProposal).toMatchObject({
      exactText: revised,
      decisionToken: expect.stringMatching(/^sm1\.[A-Za-z0-9_-]{43}$/),
    });
    expect(approvedProposal).not.toHaveProperty("version");
  } finally {
    await Promise.all([pool.end(), maya.close(), daniel.close()]);
  }
});
