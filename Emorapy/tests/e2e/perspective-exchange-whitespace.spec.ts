import { expect, test } from "@playwright/test";
import { Pool } from "pg";
import { attestTestDatabaseTarget } from "../../scripts/database/postgresql-major-attestation";
import { parseTestDatabaseEnvironment } from "../../src/server/config/database-environment";
import type {
  PerspectiveExchangeReadModel,
  RoomReadModel,
} from "@/shared/contracts/room";
import { createActiveRoom, startSession } from "./support/active-room";
import { openDetailsPath } from "./support/details-card";

test("[ACTIVE-080] whitespace normalization and truthful save/share guidance", async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(120_000);
  if (
    !baseURL ||
    process.env.APP_ENV !== "test" ||
    process.env.MODEL_PROVIDER !== "fake" ||
    !process.env.DATABASE_URL
  )
    throw new Error("isolated fake profile required");
  const database = parseTestDatabaseEnvironment(process.env);
  await attestTestDatabaseTarget(database.DATABASE_URL);
  const identity = `exchange_whitespace_${Date.now()}`;
  const maya = await browser.newContext({ baseURL });
  const daniel = await browser.newContext({ baseURL });
  const pool = new Pool({ connectionString: database.DATABASE_URL });
  const page = await maya.newPage();
  try {
    await Promise.all([
      startSession(page, "Maya"),
      startSession(await daniel.newPage(), "Daniel"),
    ]);
    const { caseId } = await createActiveRoom(maya, daniel, identity);
    const initial = (
      await (await maya.request.get(`/api/cases/${caseId}/room`)).json()
    ).data as RoomReadModel;
    const offer = await maya.request.post(
      `/api/cases/${caseId}/modules/perspective-exchange`,
      {
        headers: { "Idempotency-Key": `${identity}_offer` },
        data: { expectedRoomVersion: initial.roomVersion },
      },
    );
    expect(offer.status()).toBe(200);
    const proposal = (await offer.json()).data as PerspectiveExchangeReadModel;
    for (const [context, suffix] of [
      [maya, "maya"],
      [daniel, "daniel"],
    ] as const) {
      const response = await context.request.post(
        `/api/cases/${caseId}/modules/${proposal.id}/decisions`,
        {
          headers: { "Idempotency-Key": `${identity}_${suffix}` },
          data: {
            decision: "accept",
            expectedProposalVersion: proposal.proposalVersion,
            expectedStateVersion: proposal.stateVersion,
          },
        },
      );
      expect(response.status()).toBe(200);
    }
    const active = (
      await (await maya.request.get(`/api/rooms/${initial.roomId}`)).json()
    ).data as RoomReadModel;
    expect(active.perspectiveExchange).toMatchObject({
      status: "active",
      currentStep: "first_perspective",
    });
    await page.addInitScript(() => {
      class OpenEventSource extends EventTarget {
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
      Object.defineProperty(window, "EventSource", { value: OpenEventSource });
    });
    await page.goto(`/rooms/${initial.roomId}`);
    await openDetailsPath(
      page,
      "Perspective Exchange",
      "Represent before responding",
    );
    const textarea = page.getByLabel("Draft your perspective");
    const raw = "\n  Fictional first line\n  Fictional second line  \n";
    const normalized = "Fictional first line\n  Fictional second line";
    let uiDraftText: unknown;
    page.on("request", (request) => {
      if (
        request.method() === "POST" &&
        request.url().endsWith(`/modules/${proposal.id}/draft`)
      )
        uiDraftText = request.postDataJSON().exactText;
    });
    await textarea.fill(raw);
    await expect(textarea).toHaveValue(raw);
    const workspace = page.getByRole("region", { name: "Current turn" });
    const guidance = await workspace.innerText();

    await page.getByRole("button", { name: "Save private draft" }).click();
    await expect(
      page.getByText("Private draft saved. It was not published to the room."),
    ).toBeVisible();
    expect(uiDraftText).toBe(normalized);
    const draft1 = await pool.query(
      "select exact_text, version from perspective_exchange_drafts where module_id = $1 and fixture_namespace = $2",
      [proposal.id, process.env.DEMO_FIXTURE_NAMESPACE],
    );
    expect(draft1.rows).toMatchObject([
      { exact_text: normalized, version: "1" },
    ]);
    const partnerBefore = (
      await (await daniel.request.get(`/api/rooms/${initial.roomId}`)).json()
    ).data as RoomReadModel;
    expect(partnerBefore.perspectiveExchange?.privateDraft).toBeNull();
    // Exercise actual server normalization independently of the browser's trimming.
    const direct = await maya.request.post(
      `/api/cases/${caseId}/modules/${proposal.id}/draft`,
      {
        headers: { "Idempotency-Key": `${identity}_direct_raw` },
        data: {
          step: "first_perspective",
          exactText: raw,
          expectedDraftVersion: 1,
          expectedProposalVersion: active.perspectiveExchange!.proposalVersion,
          expectedStateVersion: active.perspectiveExchange!.stateVersion,
        },
      },
    );
    expect(direct.status()).toBe(200);
    const draft2 = await pool.query(
      "select exact_text, version from perspective_exchange_drafts where module_id = $1 and fixture_namespace = $2",
      [proposal.id, process.env.DEMO_FIXTURE_NAMESPACE],
    );
    expect(draft2.rows).toMatchObject([
      { exact_text: normalized, version: "2" },
    ]);
    await page.reload();
    await openDetailsPath(
      page,
      "Perspective Exchange",
      "Represent before responding",
    );
    await textarea.fill(raw);
    let sharedText: unknown;
    page.on("request", (request) => {
      if (
        request.method() === "POST" &&
        request.url().endsWith(`/modules/${proposal.id}/actions`)
      )
        sharedText = request.postDataJSON().exactText;
    });
    await page.getByRole("button", { name: "Submit perspective" }).click();
    await expect(
      page.getByText("Perspective submitted to the shared exchange."),
    ).toBeVisible();
    expect(sharedText).toBe(normalized);
    const entry = await pool.query(
      "select exact_text from perspective_exchange_entries where module_id = $1 and fixture_namespace = $2 and entry_type = 'perspective'",
      [proposal.id, process.env.DEMO_FIXTURE_NAMESPACE],
    );
    expect(entry.rows).toEqual([{ exact_text: normalized }]);
    const partnerAfter = (
      await (await daniel.request.get(`/api/rooms/${initial.roomId}`)).json()
    ).data as RoomReadModel;
    expect(
      partnerAfter.perspectiveExchange?.entries.map((entry) => entry.text),
    ).toContain(normalized);
    console.log(
      "CHARACTERIZATION VERIFIED: UI and server independently trim outer whitespace; DB and partner preserve inner newline.",
    );
    // Red: the guidance must disclose existing normalization for both operations.
    expect(guidance).toContain(
      "Leading and trailing whitespace is removed when saving or submitting.",
    );
    expect(guidance).not.toContain(
      "Submitting publishes the exact text shown here",
    );
  } finally {
    await pool.end();
    await Promise.all([maya.close(), daniel.close()]);
  }
});
