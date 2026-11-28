import { expect, test, type BrowserContext, type Page } from "@playwright/test";

import { ensureLinked, startSession } from "./support/active-room";
import { openDetailsPath } from "./support/details-card";

type Envelope<T> = Readonly<{ data: T }>;
type RoomMode = "mention" | "human_only";

async function createProgressiveInvitation(
  inviter: BrowserContext,
  identity: string,
  neutralTopic: string,
) {
  const createdResponse = await inviter.request.post("/api/cases", {
    headers: { "Idempotency-Key": `${identity}_room` },
    data: { entryMode: "progressive_room", neutralTopic },
  });
  expect(createdResponse.status()).toBe(200);
  const created = (await createdResponse.json()) as Envelope<{
    id: string;
    version: number;
  }>;

  const invitationResponse = await inviter.request.post(
    `/api/cases/${created.data.id}/invitations`,
    {
      headers: { "Idempotency-Key": `${identity}_invitation` },
      data: {
        expectedCaseVersion: created.data.version,
        expiresAt: new Date(
          Date.now() + 6 * 24 * 60 * 60 * 1_000,
        ).toISOString(),
      },
    },
  );
  expect(invitationResponse.status()).toBe(200);
  const invitation = (await invitationResponse.json()) as Envelope<{
    id: string;
    caseId: string;
    version: number;
  }>;

  return {
    caseId: created.data.id,
    invitationId: invitation.data.id,
  };
}

async function roomSummary(page: Page, caseId: string) {
  const roomResponse = await page.request.get(`/api/cases/${caseId}/room`);
  expect(roomResponse.status()).toBe(200);
  const room = (await roomResponse.json()) as Envelope<{
    roomId: string;
    neutralTopic: string;
  }>;

  return {
    locator: page
      .getByRole("navigation", { name: "Conversation history" })
      .locator("li")
      .filter({
        has: page.locator(`a[href="/rooms/${room.data.roomId}"]`),
      }),
    neutralTopic: room.data.neutralTopic,
  };
}

async function joinFromHome(
  recipientPage: Page,
  invitationId: string,
  mode: RoomMode,
) {
  await recipientPage.goto("/home");
  const invitationLink = recipientPage.locator(
    `a[href="/invites/${invitationId}"]`,
  );
  await expect(invitationLink).toBeVisible();
  await invitationLink.click();
  await recipientPage
    .getByRole("button", {
      name:
        mode === "mention"
          ? "Join with Emorapy on request"
          : "Join, just the two of us",
    })
    .click();
  await recipientPage.getByRole("button", { name: "Confirm decision" }).click();
  await expect(
    recipientPage.getByText(
      "You joined the Room. Human conversation is available now; private preparation remains optional.",
    ),
  ).toBeVisible();
}

async function openRoomFromHome(page: Page, caseId: string) {
  await page.goto("/chats");
  const summary = await roomSummary(page, caseId);
  // UX-009L: an ordinary active Room shows no status; the row still names
  // its audience and links to the Room.
  await expect(
    summary.locator.getByText("Room active", { exact: true }),
  ).toHaveCount(0);
  await expect(summary.locator).toContainText("Shared ·");
  await expect(summary.locator).toContainText("Maya");
  await expect(summary.locator).toContainText("Daniel");
  const roomLink = summary.locator.getByRole("link");
  const roomHref = await roomLink.getAttribute("href");
  expect(roomHref).toMatch(/^\/rooms\/[0-9a-f-]{36}$/);
  await roomLink.click();
  await expect(page).toHaveURL(new RegExp(`${roomHref}$`));
  await expect(
    page.getByRole("heading", { level: 1, name: summary.neutralTopic }),
  ).toBeVisible();
  await page.getByRole("link", { name: "EMORAPY" }).click();
  await expect(page).toHaveURL(/\/home$/);
}

test("[EMO-SA005-DRYRUN-001][S01-S10] reaches a progressive Room through rendered participant controls", async ({
  baseURL,
  browser,
}) => {
  if (!baseURL) throw new Error("Playwright base URL is required.");
  test.setTimeout(40_000);

  const mayaContext = await browser.newContext({ baseURL });
  const danielContext = await browser.newContext({ baseURL });
  const mayaPage = await mayaContext.newPage();
  const danielPage = await danielContext.newPage();
  const neutralTopic = "Something we want to understand together";

  try {
    await Promise.all([
      startSession(mayaPage, "Maya"),
      startSession(danielPage, "Daniel"),
    ]);
    await ensureLinked(mayaContext, danielContext, "sa005_rendered_entry");

    await mayaPage.goto("/home");
    // UX-010B: Home's shared column offers New Room once a Room can start.
    await mayaPage.getByRole("link", { name: "New Room" }).click();
    await mayaPage.getByRole("radio", { name: neutralTopic }).check();
    await mayaPage.getByRole("button", { name: "Review invitation" }).click();
    await expect(
      mayaPage.getByRole("heading", {
        name: "Here's what Daniel will see.",
      }),
    ).toBeVisible();
    const caseId = new URL(mayaPage.url()).pathname.split("/")[2];
    if (!caseId) throw new Error("Expected a case id in the preparation URL.");
    expect(caseId).toMatch(/^[0-9a-f-]{36}$/);
    await mayaPage.getByRole("button", { name: "Send invitation" }).click();
    await expect(
      mayaPage.getByRole("heading", { name: "Invitation sent." }),
    ).toBeVisible();

    const invitationResponse = await mayaContext.request.get(
      `/api/cases/${caseId}/invitation`,
    );
    expect(invitationResponse.status()).toBe(200);
    const invitation = (await invitationResponse.json()) as Envelope<{
      id: string;
    }>;

    await danielPage.goto("/home");
    await danielPage
      .locator(`a[href="/invites/${invitation.data.id}"]`)
      .click();
    await expect(
      danielPage.getByText(neutralTopic, { exact: true }),
    ).toBeVisible();
    await danielPage
      .getByRole("button", { name: "Join with Emorapy on request" })
      .click();
    await danielPage.getByRole("button", { name: "Confirm decision" }).click();
    await danielPage.getByRole("link", { name: "Open Room" }).click();
    await expect(
      danielPage.getByRole("heading", { level: 1, name: neutralTopic }),
    ).toBeVisible();

    await mayaPage.goto("/chats");
    await (
      await roomSummary(mayaPage, caseId)
    ).locator
      .getByRole("link")
      .click();
    const fictionalMessage =
      "I interpreted the changed plan as a sign that my time did not matter.";
    await mayaPage.getByLabel("Message the room").fill(fictionalMessage);
    await mayaPage.getByRole("button", { name: "Send message" }).click();
    await expect(
      danielPage
        .getByLabel("Room messages")
        .getByText(fictionalMessage, { exact: true }),
    ).toBeVisible();
    await expect(
      danielPage.getByText("Current setting", { exact: true }).locator(".."),
    ).toContainText("Emorapy on request");

    // A no-preparation Room can use conversational AI without a Shared Frame.
    // Its disclosure must distinguish request eligibility from frame assembly.
    for (const page of [mayaPage, danielPage]) {
      const context = await openDetailsPath(
        page,
        "Context & AI settings",
        "Emorapy in this Room",
        "What Emorapy can see",
      );
      await expect(context).toContainText(
        "No shared summary has been prepared.",
      );
      await expect(context).toContainText(
        "it may read the Room's recent messages",
      );
      await expect(context).toContainText(
        "Ordinary messages never trigger Emorapy",
      );
      await expect(context).not.toContainText(
        "Not sent to a model under the current room authority",
      );
      await expect(
        page.locator('article[data-author-type="shared-facilitator"]'),
      ).toHaveCount(0);
    }

    await mayaPage
      .getByLabel("Message the room")
      .fill("@Emorapy, help us understand this changed plan.");
    await mayaPage.getByRole("button", { name: "@ Emorapy" }).click();
    await mayaPage.getByRole("button", { name: "Send message" }).click();
    for (const page of [mayaPage, danielPage]) {
      await expect(
        page.locator('article[data-author-type="shared-facilitator"]'),
      ).toHaveCount(1);
    }
    await mayaPage.reload();
    const contextAfterReply = await openDetailsPath(
      mayaPage,
      "Context & AI settings",
      "Emorapy in this Room",
      "What Emorapy can see",
    );
    await expect(contextAfterReply).toContainText(
      "No shared summary has been prepared.",
    );
    await expect(contextAfterReply).toContainText(
      "it may read the Room's recent messages",
    );
    await expect(
      mayaPage.locator('article[data-author-type="shared-facilitator"]'),
    ).toHaveCount(1);
  } finally {
    await mayaContext.close();
    await danielContext.close();
  }
});

test("[EMO-ACTIVE-023][EMO-ROOM-PROG-010][EMO-ROOM-PROG-012][Phase B] keeps progressive Rooms discoverable for both participant roles", async ({
  baseURL,
  browser,
}) => {
  if (!baseURL) throw new Error("Playwright base URL is required.");
  test.setTimeout(40_000);

  const mayaContext = await browser.newContext({ baseURL });
  const danielContext = await browser.newContext({ baseURL });
  const mayaPage = await mayaContext.newPage();
  const danielPage = await danielContext.newPage();

  try {
    await Promise.all([
      startSession(mayaPage, "Maya"),
      startSession(danielPage, "Daniel"),
    ]);
    await ensureLinked(mayaContext, danielContext, "p0_progressive_discovery");

    const mentionRoom = await createProgressiveInvitation(
      mayaContext,
      "p0_progressive_mention",
      "A plan that changed",
    );
    await joinFromHome(danielPage, mentionRoom.invitationId, "mention");
    await openRoomFromHome(mayaPage, mentionRoom.caseId);
    await openRoomFromHome(danielPage, mentionRoom.caseId);

    await mayaPage.goto("/chats");
    await (
      await roomSummary(mayaPage, mentionRoom.caseId)
    ).locator
      .getByRole("link")
      .click();
    await openDetailsPath(mayaPage, "Room settings", "Safety & private exit");
    // UX-009P (PR-03): the safety entry is matched by its exact link name.
    await mayaPage
      .getByRole("link", { name: "Prepare privately", exact: true })
      .click();
    await expect(
      mayaPage.getByRole("heading", {
        name: "Prepare privately while the Room stays open.",
      }),
    ).toBeVisible();
    await mayaPage
      .getByLabel("Private title")
      .fill("MAYA_POST_ENTRY_PRIVATE_TITLE");
    await mayaPage
      .getByLabel("What happened from your view?")
      .fill("MAYA_POST_ENTRY_PRIVATE_INCIDENT");
    await mayaPage
      .getByLabel("What would feel useful?")
      .fill("MAYA_POST_ENTRY_PRIVATE_OUTCOME");
    await mayaPage.getByRole("button", { name: "Save private draft" }).click();
    await expect(
      mayaPage.getByText("Saved privately.", { exact: true }),
    ).toBeVisible();
    await mayaPage.getByRole("link", { name: "Return to Room" }).click();
    await expect(mayaPage).toHaveURL(/\/rooms\/[0-9a-f-]{36}$/);

    await danielPage.goto("/chats");
    await (
      await roomSummary(danielPage, mentionRoom.caseId)
    ).locator
      .getByRole("link")
      .click();
    await expect(danielPage.locator("body")).not.toContainText(
      "MAYA_POST_ENTRY_PRIVATE",
    );
    await danielPage.getByRole("link", { name: "EMORAPY" }).click();
    await mayaPage.getByRole("link", { name: "EMORAPY" }).click();

    const humanOnlyRoom = await createProgressiveInvitation(
      danielContext,
      "p0_progressive_human_only",
      "A shared responsibility",
    );
    await joinFromHome(mayaPage, humanOnlyRoom.invitationId, "human_only");
    await openRoomFromHome(danielPage, humanOnlyRoom.caseId);
    await openRoomFromHome(mayaPage, humanOnlyRoom.caseId);

    await mayaPage.goto("/chats");
    const mayaSummary = await roomSummary(mayaPage, humanOnlyRoom.caseId);
    // UX-009L: Room actions sit in the row's More menu in both list forms.
    await mayaSummary.locator.getByText("More").click();
    await mayaSummary.locator
      .getByRole("button", { name: "Archive for me" })
      .click();
    await expect(mayaSummary.locator).toHaveCount(0);
    await mayaPage
      .getByRole("button", { name: "Archived", exact: true })
      .click();
    await mayaPage
      .getByRole("navigation", { name: "Conversation history" })
      .getByText("More")
      .first()
      .click();
    await expect(
      mayaPage.getByRole("button", { name: "Unarchive" }).first(),
    ).toBeVisible();

    await danielPage.goto("/chats");
    const danielSummary = await roomSummary(danielPage, humanOnlyRoom.caseId);
    // Archiving is Maya's own preference; Daniel's row is not archived.
    await expect(danielSummary.locator.getByText(/Archived/)).toHaveCount(0);
    await expect(danielSummary.locator.getByRole("link")).toBeVisible();
  } finally {
    await mayaContext.close();
    await danielContext.close();
  }
});
