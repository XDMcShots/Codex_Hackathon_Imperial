import { expect, test } from "@playwright/test";
import { Pool } from "pg";
import { parseTestDatabaseEnvironment } from "@/server/config/database-environment";
import { attestTestDatabaseTarget } from "../../scripts/database/postgresql-major-attestation";
import type { RelationshipLifecycleReadModel } from "@/shared/contracts/relationship";
import {
  createActiveRoom,
  enableMention,
  startSession,
} from "./support/active-room";
import { openDetailsPath } from "./support/details-card";

test("[ACTIVE-067] a saved Frame invalidated by pause offers an honest reload after resume", async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(90_000);
  if (
    !baseURL ||
    process.env.APP_ENV !== "test" ||
    process.env.MODEL_PROVIDER !== "fake"
  )
    throw new Error("fictional fake only");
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
    const identity = `frame_pause_${Date.now()}`;
    const { caseId } = await createActiveRoom(maya, daniel, identity);
    const roomId = await enableMention(maya, daniel, caseId, identity);
    const room = (await (await maya.request.get(`/api/rooms/${roomId}`)).json())
      .data;
    const initialLifecycleResponse = await maya.request.get(
      `/api/relationships/${room.relationshipId}/lifecycle`,
    );
    expect(initialLifecycleResponse.status()).toBe(200);
    const initialLifecycle = (await initialLifecycleResponse.json())
      .data as RelationshipLifecycleReadModel;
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
      Object.defineProperty(window, "EventSource", { value: QuietEventSource });
    });
    await page.goto(`/rooms/${roomId}`);
    const draft = "Fictional unsent human draft across pause and resume.";
    await page.getByLabel("Message the room").fill(draft);
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let sent = 0;
    let status = 0;
    let operationId = "";
    let savedVersion = 0;
    let savedFrameId = "";
    await page.route(`**/api/cases/${caseId}/frames/runs`, async (route) => {
      sent++;
      expect(route.request().headers()["x-emorapy-expected-principal"]).toBe(
        actor,
      );
      const response = await route.fetch();
      status = response.status();
      const body = await response.json();
      operationId = body.receipt?.operationId ?? "";
      savedVersion = body.data?.roomVersion ?? 0;
      savedFrameId = body.data?.frame?.id ?? "";
      await gate;
      await route.fulfill({ response, json: body });
    });
    await openDetailsPath(
      page,
      "Context & AI settings",
      "Emorapy in this Room",
      "What a shared summary uses",
    );
    await page
      .getByRole("button", { name: "Prepare a shared summary", exact: true })
      .click();
    await expect.poll(() => status).toBe(200);
    expect(operationId).toBeTruthy();
    const stored = await db.query(
      "select id, actor_user_id, status from shared_frame_runs where fixture_namespace=$1 and case_id=$2",
      [env.DEMO_FIXTURE_NAMESPACE, caseId],
    );
    expect(stored.rows).toEqual([
      { id: operationId, actor_user_id: actor, status: "validated" },
    ]);
    await openDetailsPath(
      page,
      "Room settings",
      "Relationship controls",
      "Connection",
    );
    await page.getByRole("button", { name: "Pause shared activity" }).click();
    await expect(
      page.getByRole("heading", { name: "Shared activity is paused." }),
    ).toBeVisible();
    await expect(page.getByLabel("Preserved unsent draft")).toHaveValue(draft);
    const delivered = page.waitForResponse(
      (r) =>
        r.request().method() === "POST" &&
        new URL(r.url()).pathname === `/api/cases/${caseId}/frames/runs` &&
        r.status() === 200,
    );
    release();
    await delivered;
    const readLifecycle = async () =>
      (
        await (
          await maya.request.get(
            `/api/relationships/${room.relationshipId}/lifecycle`,
          )
        ).json()
      ).data as RelationshipLifecycleReadModel;
    const paused = await readLifecycle();
    expect(paused.status).toBe("paused");
    expect(paused.version).toBeGreaterThan(initialLifecycle.version);
    const proposalResponse = await maya.request.post(
      `/api/relationships/${room.relationshipId}/resume-proposals`,
      {
        headers: { "Idempotency-Key": `${identity}_resume` },
        data: {
          expectedRelationshipVersion: paused.version,
          expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
        },
      },
    );
    expect(proposalResponse.status()).toBe(200);
    const proposal = (await proposalResponse.json())
      .data as RelationshipLifecycleReadModel;
    if (!proposal.resumeProposal) throw new Error("missing proposal");
    const accepted = await daniel.request.post(
      `/api/relationships/${room.relationshipId}/resume-proposals/${proposal.resumeProposal.id}/decisions`,
      {
        headers: { "Idempotency-Key": `${identity}_accept_d` },
        data: {
          proposalVersion: proposal.resumeProposal.version,
          expectedRelationshipVersion: proposal.version,
          decision: "accept",
        },
      },
    );
    expect(accepted.status()).toBe(200);
    const beforeMaya = await readLifecycle();
    const acceptedMaya = await maya.request.post(
      `/api/relationships/${room.relationshipId}/resume-proposals/${proposal.resumeProposal.id}/decisions`,
      {
        headers: { "Idempotency-Key": `${identity}_accept_m` },
        data: {
          proposalVersion: proposal.resumeProposal.version,
          expectedRelationshipVersion: beforeMaya.version,
          decision: "accept",
        },
      },
    );
    expect(acceptedMaya.status()).toBe(200);
    const linked = await readLifecycle();
    expect(linked.status).toBe("linked");
    expect(linked.version).toBeGreaterThan(paused.version);
    const invalidated = await db.query(
      "select id, status from shared_frames where fixture_namespace=$1 and case_id=$2",
      [env.DEMO_FIXTURE_NAMESPACE, caseId],
    );
    expect(invalidated.rows).toEqual([
      { id: savedFrameId, status: "invalidated" },
    ]);
    const latestResponse = await maya.request.get(`/api/rooms/${roomId}`);
    expect(latestResponse.status()).toBe(200);
    const latest = (await latestResponse.json()).data;
    expect(latest.roomVersion).toBe(savedVersion);
    expect(latest.sharedFrame).toBeNull();
    expect(latest.unavailableSupport).not.toContain("shared_frame");
    console.log(
      JSON.stringify({
        initialRelationshipVersion: initialLifecycle.version,
        pausedRelationshipVersion: paused.version,
        resumedRelationshipVersion: linked.version,
        receiptRoomVersion: savedVersion,
        latestRoomVersion: latest.roomVersion,
        latestSharedFrame: latest.sharedFrame,
        unavailableSupport: latest.unavailableSupport,
        persistedFrameStatus: invalidated.rows[0]?.status,
      }),
    );
    const connection = page
      .getByText("Connection", { exact: true })
      .locator("xpath=ancestor-or-self::summary[1]/..");
    if (!(await connection.getAttribute("open")))
      await connection.locator(":scope > summary").click();
    await page.getByRole("button", { name: "Refresh status" }).click();
    await expect(page.getByLabel("Message the room")).toHaveValue(draft);
    expect(sent).toBe(1);
    await expect(
      page.getByText(
        "The shared summary was saved. Refresh messages in Room settings to see the latest conversation.",
      ),
    ).toBeVisible();
    await page.getByRole("button", { name: "Refresh messages" }).click();
    await expect(
      page.getByText(
        "Room state could not be confirmed. Try refreshing again.",
      ),
    ).toBeVisible();
    await expect(
      page.getByText(
        "The shared summary was saved. Refresh messages in Room settings to see the latest conversation.",
      ),
    ).toBeVisible();
    await expect(page.getByLabel("Message the room")).toHaveValue(draft);
    expect(sent).toBe(1);
    await page.getByRole("button", { name: "Close Room tools" }).click();
    await expect(
      page.getByText(/unsaved.*Room tools.*may be lost/i),
    ).toBeVisible();
    const reload = page.getByRole("link", { name: "Reload Room" });
    await expect(reload).toHaveAttribute("href", `/rooms/${roomId}`);
    await reload.click();
    await expect(page.getByLabel("Message the room")).toHaveValue(draft);
    await expect(
      page.getByText(
        "The shared summary was saved. Refresh messages in Room settings to see the latest conversation.",
      ),
    ).toHaveCount(0);
    await openDetailsPath(
      page,
      "Context & AI settings",
      "Emorapy in this Room",
      "What a shared summary uses",
    );
    await expect(
      page.getByRole("button", {
        name: "Prepare a shared summary",
        exact: true,
      }),
    ).toBeEnabled();
    expect(sent).toBe(1);
  } finally {
    release();
    await Promise.all([maya.close(), daniel.close(), db.end()]);
  }
});
