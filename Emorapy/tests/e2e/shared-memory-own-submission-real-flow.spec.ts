import {
  expect,
  test,
  type APIRequestContext,
  type Page,
} from "@playwright/test";

import type { SharedMemoryActorReadModel } from "@/shared/contracts/memory";
import type { RoomReadModel } from "@/shared/contracts/room";

import { startSession } from "./support/active-room";
import { readPartnerDecisionToken } from "./support/shared-memory";
import { openDetailsPath } from "./support/details-card";
import {
  openNoPlanOutcome,
  submitEligibleOutcome,
} from "./support/outcome-path";

async function readMemory(context: APIRequestContext, caseId: string) {
  const response = await context.get(`/api/cases/${caseId}/shared-memory`);
  expect(response.status()).toBe(200);
  return (await response.json()).data as SharedMemoryActorReadModel;
}

async function openMemory(page: Page) {
  await openDetailsPath(page, "Context & AI settings");
  const panel = page.getByTestId("shared-memory-panel");
  const outer = panel.locator("xpath=..");
  if ((await outer.getAttribute("open")) === null)
    await outer.locator(":scope > summary").click();
  if ((await panel.getAttribute("open")) === null)
    await panel.locator(":scope > summary").click();
  return panel;
}

test("[ACTIVE-071] authenticated reload retains only the actor's actual historical correction", async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(120_000);
  if (
    !baseURL ||
    process.env.APP_ENV !== "test" ||
    process.env.MODEL_PROVIDER !== "fake"
  ) {
    throw new Error(
      "An isolated local test profile with fake models is required.",
    );
  }
  const identity = `memory_own_real_${Date.now()}`;
  const maya = await browser.newContext({ baseURL });
  const daniel = await browser.newContext({ baseURL });
  const author = await maya.newPage();
  const viewer = await daniel.newPage();
  try {
    await Promise.all([
      startSession(author, "Maya"),
      startSession(viewer, "Daniel"),
    ]);
    const caseId = await openNoPlanOutcome(maya, daniel, identity);
    await author.goto(`/cases/${caseId}/outcome`);
    await submitEligibleOutcome(author, "FICTIONAL_OUTCOME_FOR_MUTUAL_MEMORY");
    await author
      .getByRole("button", { name: "Draft a private memory note" })
      .click();
    await expect(
      author.getByRole("button", { name: "Review exact shared effect" }),
    ).toBeVisible();
    const source = (await readMemory(maya.request, caseId)).private.source;
    if (!source)
      throw new Error("Expected the fictional private learning source.");
    const path = `/api/cases/${caseId}/shared-memory`;
    const created = await maya.request.post(path, {
      headers: { "Idempotency-Key": `${identity}_create` },
      data: {
        target: "durable_shared_fact",
        expectedPrivateProposalVersion: source.privateProposalVersion,
      },
    });
    expect(created.status()).toBe(200);
    const draft = ((await created.json()).data as SharedMemoryActorReadModel)
      .private.proposal;
    if (!draft) throw new Error("Expected the fictional mutual memory draft.");
    const decidePath = `${path}/proposals/${draft.id}/decisions`;
    const approved = await maya.request.post(decidePath, {
      headers: { "Idempotency-Key": `${identity}_approve` },
      data: {
        expectedProposalVersion: draft.version,
        decision: "source_approve",
      },
    });
    expect(approved.status()).toBe(200);
    const accepted = await daniel.request.post(decidePath, {
      headers: { "Idempotency-Key": `${identity}_accept` },
      data: {
        decisionToken: await readPartnerDecisionToken(
          daniel.request,
          path,
          draft.id,
        ),
        decision: "accept",
      },
    });
    expect(accepted.status()).toBe(200);
    const item = (
      (await accepted.json()).data as SharedMemoryActorReadModel
    ).shared.items.find(
      (entry) =>
        entry.status === "active" && entry.target === "durable_shared_fact",
    );
    if (!item) throw new Error("Expected an accepted fictional mutual item.");

    const ownText = "FICTIONAL_DANIEL_SUBMITTED_CORRECTION";
    const privateText = "FICTIONAL_MAYA_PRIVATE_EDIT_NEVER_SHARED";
    const corrected = await daniel.request.post(
      `${path}/items/${item.id}/corrections`,
      {
        headers: { "Idempotency-Key": `${identity}_correct` },
        data: { expectedItemVersion: item.version, exactText: ownText },
      },
    );
    expect(corrected.status()).toBe(200);
    const before = await readMemory(daniel.request, caseId);
    const submission = before.shared.proposals.find(
      (entry) => entry.id === draft.id,
    );
    expect(submission).toMatchObject({
      projection: "own_submitted_correction",
      exactText: ownText,
      availableActions: [],
    });

    const roomResponse = await daniel.request.get(`/api/cases/${caseId}/room`);
    expect(roomResponse.status()).toBe(200);
    const room = (await roomResponse.json()).data as RoomReadModel;
    await viewer.goto(`/rooms/${room.roomId}`);
    const initialPanel = await openMemory(viewer);
    await expect(
      initialPanel.getByText(ownText, { exact: true }),
    ).toBeVisible();

    const pending = (await readMemory(maya.request, caseId)).private.proposal;
    if (!pending) throw new Error("Expected the source's correction review.");
    const edited = await maya.request.post(
      `${path}/proposals/${draft.id}/edits`,
      {
        headers: { "Idempotency-Key": `${identity}_private_edit` },
        data: {
          expectedProposalVersion: pending.version,
          exactText: privateText,
        },
      },
    );
    expect(edited.status()).toBe(200);
    const after = await readMemory(daniel.request, caseId);
    expect(after.shared).toEqual(before.shared);
    expect(JSON.stringify(after)).not.toContain(privateText);

    // Reload is explicit: observed Room invalidations require a fresh actor view.
    await viewer.reload();
    const refreshedPanel = await openMemory(viewer);
    const card = refreshedPanel.locator("article").filter({ hasText: ownText });
    await expect(card).toBeVisible();
    await expect(card).toContainText(
      "Your submitted correction · awaiting source review",
    );
    await expect(card.getByRole("button")).toHaveCount(0);
    await expect(
      refreshedPanel.getByText(privateText, { exact: true }),
    ).toHaveCount(0);
  } finally {
    await Promise.all([maya.close(), daniel.close()]);
  }
});
