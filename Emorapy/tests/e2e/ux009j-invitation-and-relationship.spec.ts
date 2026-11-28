import { expect, test } from "@playwright/test";

import { startSession } from "./support/active-room";
import {
  decideOpenProposal,
  proposeRelationship,
  resetToUnlinked,
} from "./support/relationship-state";

type Envelope<T> = Readonly<{ data: T }>;

test("[EMO-TASK-UX-009][RL-07][RL-08][IV-04][IV-06][IN-02][IN-04][IN-06][IN-07] linking and inviting say whose turn it is in plain words", async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(120_000);
  if (!baseURL) throw new Error("An isolated loopback test URL is required.");
  const identity = `ux009j_${Date.now()}`;
  const maya = await browser.newContext({ baseURL });
  const daniel = await browser.newContext({ baseURL });
  try {
    const mayaPage = await maya.newPage();
    const danielPage = await daniel.newPage();
    await Promise.all([
      startSession(mayaPage, "Maya"),
      startSession(danielPage, "Daniel"),
    ]);
    await resetToUnlinked(maya, daniel, identity);

    await proposeRelationship(maya, identity);
    await mayaPage.goto("/relationship");
    await expect(
      mayaPage.getByRole("heading", {
        level: 1,
        name: "Confirm your request to connect with Daniel.",
      }),
    ).toBeVisible();
    await expect(
      mayaPage.locator("main").getByText(/Version \d|exact/),
    ).toHaveCount(0);
    await danielPage.goto("/relationship");
    await expect(
      danielPage.getByRole("heading", {
        level: 1,
        name: "Maya wants to connect.",
      }),
    ).toBeVisible();
    await decideOpenProposal(maya, "accept");
    await mayaPage.goto("/relationship");
    await expect(
      mayaPage.getByRole("heading", {
        level: 1,
        name: "Waiting for Daniel to confirm.",
      }),
    ).toBeVisible();
    await decideOpenProposal(daniel, "accept");

    const created = await maya.request.post("/api/cases", {
      headers: { "Idempotency-Key": `${identity}_case` },
      data: {
        entryMode: "progressive_room",
        neutralTopic: "A plan that changed",
      },
    });
    expect(created.status()).toBe(200);
    const caseId = ((await created.json()) as Envelope<{ id: string }>).data.id;
    await mayaPage.goto(`/cases/${caseId}/invite`);
    await expect(
      mayaPage.getByRole("heading", {
        level: 1,
        name: "Here's what Daniel will see.",
      }),
    ).toBeVisible();
    const notShared = mayaPage
      .getByRole("heading", { name: "What this does not share" })
      .locator("..");
    await expect(notShared).not.toContainText("Emorapy");
    await expect(
      mayaPage.getByRole("heading", { name: "What happens next" }),
    ).toBeVisible();
    await mayaPage.getByRole("button", { name: "Send invitation" }).click();
    await expect(
      mayaPage.getByRole("heading", { name: "Invitation sent." }),
    ).toBeVisible();

    const invitation = (
      (await (
        await maya.request.get(`/api/cases/${caseId}/invitation`)
      ).json()) as Envelope<{ id: string }>
    ).data;
    await danielPage.goto(`/invites/${invitation.id}`);
    await expect(
      danielPage.getByRole("heading", {
        level: 1,
        name: "Maya invited you to talk in a shared Room.",
      }),
    ).toBeVisible();
    await expect(
      danielPage.getByRole("link", { name: /Return home/ }),
    ).toHaveCount(1);
    await danielPage
      .getByRole("button", { name: "Join with Emorapy on request" })
      .click();
    await danielPage.getByRole("button", { name: "Confirm decision" }).click();
    await expect(
      danielPage.getByRole("heading", {
        level: 1,
        name: "You joined the Room.",
      }),
    ).toBeVisible();
    await expect(
      danielPage.getByRole("link", { name: "Open Room" }),
    ).toBeVisible();

    await resetToUnlinked(maya, daniel, `${identity}_cleanup`);
  } finally {
    await Promise.all([maya.close(), daniel.close()]);
  }
});
