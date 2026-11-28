import { expect, test, type Page } from "@playwright/test";

import { ensureLinked, startSession } from "./support/active-room";
import { resetToUnlinked } from "./support/relationship-state";

type Envelope<T> = Readonly<{ data: T }>;

const greeting = /^(Good morning|Good afternoon|Good evening), (Maya|Daniel)$/;

async function expectNoOldSections(page: Page) {
  for (const name of ["Next steps", "Conversations", "Relationship"]) {
    await expect(
      page.getByRole("heading", { level: 2, name, exact: true }),
    ).toHaveCount(0);
  }
  await expect(
    page.locator("main").getByRole("link", { name: "New chat", exact: true }),
  ).toHaveCount(0);
}

test("[EMO-TASK-UX-010] Home without a partner greets, lists private items and explains the shared space", async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(120_000);
  if (!baseURL) throw new Error("An isolated loopback test URL is required.");
  const identity = `ux010b_solo_${Date.now()}`;
  const maya = await browser.newContext({ baseURL });
  const daniel = await browser.newContext({ baseURL });
  try {
    const page = await maya.newPage();
    await Promise.all([
      startSession(page, "Maya"),
      startSession(await daniel.newPage(), "Daniel"),
    ]);
    await resetToUnlinked(maya, daniel, identity);

    for (const width of [1280, 390]) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto("/home");
      await expect(page.getByRole("heading", { level: 1 })).toHaveText(
        greeting,
      );
      await expect(
        page.getByRole("heading", { level: 2, name: "Just you" }),
      ).toBeVisible();
      await expect(
        page.getByRole("heading", { level: 2, name: "Shared space" }),
      ).toBeVisible();
      await expect(page.getByRole("region", { name: "Needs you" })).toHaveCount(
        0,
      );
      await expectNoOldSections(page);
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= window.innerWidth,
        ),
      ).toBe(true);
    }
  } finally {
    await Promise.all([maya.close(), daniel.close()]);
  }
});

test("[EMO-TASK-UX-010][H-15] a Room invitation becomes the one hero, named from the partner", async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(120_000);
  if (!baseURL) throw new Error("An isolated loopback test URL is required.");
  const identity = `ux010b_invite_${Date.now()}`;
  const maya = await browser.newContext({ baseURL });
  const daniel = await browser.newContext({ baseURL });
  let invitation: { id: string; version: number } | null = null;
  try {
    const danielPage = await daniel.newPage();
    await Promise.all([
      startSession(await maya.newPage(), "Maya"),
      startSession(danielPage, "Daniel"),
    ]);
    await ensureLinked(maya, daniel, identity);
    const createdResponse = await maya.request.post("/api/cases", {
      headers: { "Idempotency-Key": `${identity}_case` },
      data: {
        privateTitle: "Maya private note",
        neutralTopic: "A plan that changed",
        incidentPrompt: "MAYA_PRIVATE_UX010B_CANARY",
        desiredOutcome: "Talk it through.",
        readiness: "ready_for_structure",
      },
    });
    expect(createdResponse.status(), await createdResponse.text()).toBe(200);
    const created = (
      (await createdResponse.json()) as Envelope<{
        id: string;
        version: number;
      }>
    ).data;
    const sent = await maya.request.post(
      `/api/cases/${created.id}/invitations`,
      {
        headers: { "Idempotency-Key": `${identity}_invite` },
        data: {
          expectedCaseVersion: created.version,
          expiresAt: new Date(Date.now() + 6 * 86_400_000).toISOString(),
        },
      },
    );
    expect(sent.status()).toBe(200);
    invitation = (
      (await sent.json()) as Envelope<{ id: string; version: number }>
    ).data;

    await danielPage.goto("/home");
    const hero = danielPage.getByRole("region", { name: "Needs you" });
    await expect(hero).toHaveCount(1);
    await expect(hero).toContainText("From Maya");
    await expect(
      hero.getByRole("heading", { name: "Maya invited you to a Room" }),
    ).toBeVisible();
    const heroAction = hero.getByRole("link", { name: "Open invitation" });
    await expect(heroAction).toHaveAttribute(
      "href",
      `/invites/${invitation.id}`,
    );
    // UX-009Q: primary actions share the ink fill.
    await expect(heroAction).toHaveCSS("background-color", "rgb(38, 51, 47)");
    // O4: the hero names the inviter but never the topic.
    await expect(hero).not.toContainText("A plan that changed");
    await expect(
      danielPage.getByRole("heading", { level: 2, name: "With Maya" }),
    ).toBeVisible();
    await expectNoOldSections(danielPage);
  } finally {
    if (invitation) {
      await daniel.request.post(`/api/invitations/${invitation.id}/decisions`, {
        headers: { "Idempotency-Key": `${identity}_decline` },
        data: { invitationVersion: invitation.version, decision: "decline" },
      });
    }
    await Promise.all([maya.close(), daniel.close()]);
  }
});
