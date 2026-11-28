import { expect, test, type Page } from "@playwright/test";

import { startSession } from "./support/active-room";
import { homeHeading } from "./support/home";
import {
  decideOpenProposal,
  proposeRelationship,
  relationshipOverview,
  resetToUnlinked,
} from "./support/relationship-state";

type Envelope<T> = Readonly<{ data: T }>;

async function expectRemovedHomeBlocks(page: Page) {
  for (const removed of [
    "Your next steps",
    "Context on your terms",
    "Up to three recently updated conversations",
    "Private by default.",
    "Review your relationship before starting another Room.",
    "A response is available to you.",
    "Resume draft",
  ]) {
    await expect(page.getByText(removed, { exact: false })).toHaveCount(0);
  }
}

test("[EMO-TASK-UX-009][H-01][H-02][H-04][H-06][H-07][H-08][H-10] Home leads with what needs each person now", async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(120_000);
  if (!baseURL) throw new Error("An isolated loopback test URL is required.");
  const identity = `ux009f_${Date.now()}`;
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
    const neverLinked = (await relationshipOverview(maya)).lifecycle === null;

    // Solo: no current partner, nothing waiting.
    // UX-010B: the Next steps section became one "Needs you" hero.
    await mayaPage.goto("/home");
    await expect(homeHeading(mayaPage, "Maya")).toBeVisible();
    await expect(
      mayaPage.getByRole("region", { name: "Needs you" }),
    ).toHaveCount(0);
    // Exact copy for each relationship state is covered by the unit tests.
    await expect(
      mayaPage.getByText(neverLinked ? "Not linked yet" : "No longer linked"),
    ).toBeVisible();
    await expect(
      mayaPage.getByRole("link", {
        name: neverLinked ? "Connect with your partner" : "View relationship",
      }),
    ).toHaveAttribute("href", "/relationship");
    await expect(
      mayaPage.getByRole("link", { name: "Review AI Memory" }),
    ).toBeVisible();
    await expectRemovedHomeBlocks(mayaPage);

    await mayaPage.setViewportSize({ width: 390, height: 844 });
    await mayaPage.goto("/home");
    // UX-010A/B: New private chat lives in the top bar, not on Home.
    const newChat = mayaPage.getByRole("link", { name: "New private chat" });
    const newChatBox = (await newChat.boundingBox())!;
    expect(newChatBox.y + newChatBox.height).toBeLessThanOrEqual(844);
    expect(
      await mayaPage.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
    ).toBe(true);
    await mayaPage.setViewportSize({ width: 1280, height: 900 });

    // Request pending: each side sees whose turn it is.
    await proposeRelationship(maya, identity);

    await danielPage.goto("/home");
    await expect(
      danielPage
        .getByRole("region", { name: "Needs you" })
        .getByRole("heading", { name: "Maya asked to connect with you" }),
    ).toBeVisible();
    await mayaPage.goto("/home");
    await expect(
      mayaPage.getByRole("region", { name: "Needs you" }).getByRole("heading", {
        name: "Confirm your request to connect with Daniel",
      }),
    ).toBeVisible();

    await decideOpenProposal(maya, "accept");
    await mayaPage.goto("/home");
    await expect(
      mayaPage.getByText("Waiting for Daniel to confirm"),
    ).toBeVisible();
    await expect(
      mayaPage.getByRole("region", { name: "Needs you" }),
    ).toHaveCount(0);

    await danielPage.goto("/home");
    await danielPage.getByRole("link", { name: "Review request" }).click();
    await expect(danielPage).toHaveURL(/\/relationship$/);
    await decideOpenProposal(daniel, "accept");

    // Room invitation pending: the invitee sees it as the hero; the inviter
    // sees the preparation as a private row (UX-010B).
    const caseResponse = await maya.request.post("/api/cases", {
      headers: { "Idempotency-Key": `${identity}_case` },
      data: {
        privateTitle: "Maya private Home path",
        neutralTopic: "A plan that changed",
        incidentPrompt: "MAYA_PRIVATE_UX009F_CANARY",
        desiredOutcome: "Open a bounded human room.",
        readiness: "ready_for_structure",
      },
    });
    expect(caseResponse.status()).toBe(200);
    const privateCase = (
      (await caseResponse.json()) as Envelope<{ id: string; version: number }>
    ).data;
    const invited = await maya.request.post(
      `/api/cases/${privateCase.id}/invitations`,
      {
        headers: { "Idempotency-Key": `${identity}_invite` },
        data: {
          expectedCaseVersion: privateCase.version,
          expiresAt: new Date(Date.now() + 6 * 86_400_000).toISOString(),
        },
      },
    );
    expect(invited.status()).toBe(200);

    await danielPage.goto("/home");
    const invitationHero = danielPage.getByRole("region", {
      name: "Needs you",
    });
    await expect(
      invitationHero.getByRole("heading", {
        name: "Maya invited you to a Room",
      }),
    ).toBeVisible();
    await expect(
      invitationHero.getByRole("link", { name: "Open invitation" }),
    ).toBeVisible();
    await expect(
      danielPage.getByRole("heading", { level: 2, name: "With Maya" }),
    ).toBeVisible();
    await expect(
      danielPage.getByText("MAYA_PRIVATE_UX009F_CANARY"),
    ).toHaveCount(0);

    await mayaPage.goto("/home");
    await expect(
      mayaPage.getByRole("link", { name: /Getting ready for a Room/ }).first(),
    ).toBeVisible();
    await expect(
      mayaPage.getByRole("link", { name: "New Room" }),
    ).toBeVisible();
    await expectRemovedHomeBlocks(mayaPage);
    await resetToUnlinked(maya, daniel, `${identity}_cleanup`);
  } finally {
    await Promise.all([maya.close(), daniel.close()]);
  }
});
