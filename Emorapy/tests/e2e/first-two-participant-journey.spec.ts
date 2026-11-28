import { randomUUID } from "node:crypto";

import { expect, test, type BrowserContext } from "@playwright/test";

import { createDemoSessionService } from "../../src/server/auth/demo-session-service";
import { parseDemoSessionEnvironment } from "../../src/server/config/demo-session-environment";
import { parseTestDatabaseEnvironment } from "../../src/server/config/database-environment";
import { createDatabaseConnection } from "../../src/server/data/database";
import {
  sessionCookieName,
  signSessionReference,
} from "../../src/server/auth/session-cookie";
import { openDetailsPath } from "./support/details-card";
import { homeHeading } from "./support/home";

test("[EMO-TASK-REL-002][FR-REL-002][FR-INV-001..003][FR-ROOM-001] completes the first two-participant Room journey", async ({
  baseURL,
  browser,
}) => {
  test.setTimeout(90_000);
  if (!baseURL) throw new Error("Playwright base URL is required.");

  const testEnvironment = parseTestDatabaseEnvironment(process.env);
  const demoEnvironment = parseDemoSessionEnvironment(process.env);
  const connection = createDatabaseConnection(testEnvironment);
  const reviewerRunId = randomUUID();
  const identityService = createDemoSessionService({
    database: connection.database,
    environment: demoEnvironment,
    createReviewerRunId: () => reviewerRunId,
  });
  const contexts: BrowserContext[] = [];
  const runMarker = reviewerRunId.slice(0, 8);
  const relationshipLabel = `Shared plans ${runMarker}`;
  const neutralTopic = "Something we want to understand together";
  const mayaMessage = `I would like to understand what works for each of us. ${runMarker}`;
  const danielMessage = `I am ready to talk through a next step together. ${runMarker}`;

  try {
    const mayaSession = await identityService.replaceReviewerRunSession(
      null,
      "maya",
    );
    const danielSession = await identityService.replaceReviewerRunSession(
      null,
      "daniel",
    );
    const mayaContext = await browser.newContext({ baseURL });
    contexts.push(mayaContext);
    const danielContext = await browser.newContext({ baseURL });
    contexts.push(danielContext);
    await Promise.all([
      mayaContext.addCookies([
        {
          name: sessionCookieName,
          value: signSessionReference(
            mayaSession.sessionId,
            demoEnvironment.APP_ENV,
            demoEnvironment.SESSION_SIGNING_SECRET,
          ),
          url: baseURL,
          httpOnly: true,
          sameSite: "Lax",
          expires: Math.floor(mayaSession.expiresAt.getTime() / 1_000),
        },
      ]),
      danielContext.addCookies([
        {
          name: sessionCookieName,
          value: signSessionReference(
            danielSession.sessionId,
            demoEnvironment.APP_ENV,
            demoEnvironment.SESSION_SIGNING_SECRET,
          ),
          url: baseURL,
          httpOnly: true,
          sameSite: "Lax",
          expires: Math.floor(danielSession.expiresAt.getTime() / 1_000),
        },
      ]),
    ]);
    const mayaPage = await mayaContext.newPage();
    const danielPage = await danielContext.newPage();
    await Promise.all([mayaPage.goto("/home"), danielPage.goto("/home")]);
    await expect(homeHeading(mayaPage, "Maya")).toBeVisible();
    await expect(homeHeading(danielPage, "Daniel")).toBeVisible();
    // UX-010B/C: the empty state belongs to the "Just you" column, under the
    // launcher.
    await expect(
      mayaPage.getByText("No private conversations yet. Start one above.", {
        exact: true,
      }),
    ).toBeVisible();
    await expect(
      danielPage.getByText("No private conversations yet. Start one above.", {
        exact: true,
      }),
    ).toBeVisible();

    await mayaPage.goto("/relationship");
    await expect(
      mayaPage.getByRole("heading", { name: "Invite Daniel to connect." }),
    ).toBeVisible();
    await mayaPage
      .getByLabel("Neutral relationship label")
      .fill(relationshipLabel);
    await mayaPage.getByRole("button", { name: "Create proposal" }).click();
    await expect(
      mayaPage.getByText("You both need to confirm it."),
    ).toBeVisible();
    await mayaPage.getByRole("button", { name: "Confirm request" }).click();
    await expect(
      mayaPage.getByText(
        "Your confirmation is recorded. Nothing is shared until the other person confirms.",
      ),
    ).toBeVisible();
    await expect(
      mayaPage.getByText("One of you has confirmed. You are not linked yet."),
    ).toBeVisible();

    await danielPage.goto("/relationship");
    await expect(
      danielPage.getByRole("heading", { name: "Maya wants to connect." }),
    ).toBeVisible();
    await danielPage.getByRole("button", { name: "Confirm request" }).click();
    await expect(
      danielPage.getByRole("heading", { name: "You and Maya are linked." }),
    ).toBeVisible();
    await mayaPage.reload();
    await expect(
      mayaPage.getByRole("heading", { name: "You and Daniel are linked." }),
    ).toBeVisible();

    await mayaPage.goto("/home");
    // UX-010B: Home's shared column offers New Room once a Room can start.
    await mayaPage.getByRole("link", { name: "New Room" }).click();
    await expect(
      mayaPage.getByRole("heading", {
        name: "What would you like to talk about?",
      }),
    ).toBeVisible();
    await mayaPage.getByRole("radio", { name: neutralTopic }).check();
    await mayaPage.getByRole("button", { name: "Review invitation" }).click();
    await expect(
      mayaPage.getByRole("heading", {
        name: "Here's what Daniel will see.",
      }),
    ).toBeVisible();
    await expect(
      mayaPage.getByRole("heading", { name: "What this does not share" }),
    ).toBeVisible();
    await expect(
      mayaPage.getByText(
        "Your private title, your notes on what happened, what you hope for, or anything your companion wrote.",
        { exact: true },
      ),
    ).toBeVisible();
    await mayaPage.getByRole("button", { name: "Send invitation" }).click();
    await expect(
      mayaPage.getByRole("heading", { name: "Invitation sent." }),
    ).toBeVisible();

    await danielPage.goto("/home");
    // UX-010B: the invitation is Home's "Needs you" hero.
    await danielPage
      .getByRole("region", { name: "Needs you" })
      .getByRole("link", { name: "Open invitation" })
      .click();
    await expect(
      danielPage.getByRole("heading", {
        name: "Maya invited you to talk in a shared Room.",
      }),
    ).toBeVisible();
    await expect(
      danielPage.getByText(neutralTopic, { exact: true }),
    ).toBeVisible();
    await expect(
      danielPage.getByText(
        /Looking at this page does not join the Room or approve anything/,
      ),
    ).toBeVisible();
    await expect(
      danielPage.getByRole("term").filter({ hasText: "Current state" }),
    ).toHaveCount(0);
    await danielPage
      .getByRole("button", { name: "Join, just the two of us" })
      .click();
    await expect(
      danielPage.getByRole("heading", { name: "Confirm joining" }),
    ).toBeVisible();
    await expect(
      danielPage.getByText(/Emorapy will not reply in this Room/),
    ).toBeVisible();
    await danielPage.getByRole("button", { name: "Confirm decision" }).click();
    await danielPage.getByRole("link", { name: "Open Room" }).click();
    await expect(danielPage).toHaveURL(/\/rooms\/[0-9a-f-]{36}$/);

    await mayaPage.goto("/home");
    await mayaPage
      .getByRole("region", { name: "With Daniel" })
      .getByRole("link")
      .filter({ hasText: neutralTopic })
      .click();
    await expect(mayaPage).toHaveURL(/\/rooms\/[0-9a-f-]{36}$/);
    const roomURL = mayaPage.url();
    await expect(danielPage).toHaveURL(roomURL);
    await Promise.all([
      expect(mayaPage.locator('[data-state="live"]')).toHaveCount(1),
      expect(danielPage.locator('[data-state="live"]')).toHaveCount(1),
    ]);
    await expect(
      mayaPage.getByRole("heading", { name: neutralTopic }),
    ).toBeVisible();
    await expect(
      danielPage.getByRole("heading", { name: neutralTopic }),
    ).toBeVisible();

    const trustLedger = await openDetailsPath(
      danielPage,
      "Context & AI settings",
      "Emorapy in this Room",
    );
    const sharedFacilitator = trustLedger.getByRole("region", {
      name: "What Emorapy can do here",
    });
    await expect(
      sharedFacilitator.getByText("Emorapy cannot reply in this setting."),
    ).toBeVisible();
    await expect(
      sharedFacilitator.getByText(
        "This setting does not allow @Emorapy requests.",
      ),
    ).toBeVisible();

    await mayaPage.getByLabel("Message the room").fill(mayaMessage);
    await mayaPage.getByRole("button", { name: "Send message" }).click();
    await expect(
      danielPage
        .getByLabel("Room messages")
        .getByText(mayaMessage, { exact: true }),
    ).toBeVisible();
    await danielPage.getByLabel("Message the room").fill(danielMessage);
    await danielPage.getByRole("button", { name: "Send message" }).click();
    await expect(
      mayaPage
        .getByLabel("Room messages")
        .getByText(danielMessage, { exact: true }),
    ).toBeVisible();

    await Promise.all([mayaPage.reload(), danielPage.reload()]);
    await Promise.all([
      expect(mayaPage).toHaveURL(roomURL),
      expect(danielPage).toHaveURL(roomURL),
      expect(
        mayaPage
          .getByLabel("Room messages")
          .getByText(mayaMessage, { exact: true }),
      ).toBeVisible(),
      expect(
        mayaPage
          .getByLabel("Room messages")
          .getByText(danielMessage, { exact: true }),
      ).toBeVisible(),
      expect(
        danielPage
          .getByLabel("Room messages")
          .getByText(mayaMessage, { exact: true }),
      ).toBeVisible(),
      expect(
        danielPage
          .getByLabel("Room messages")
          .getByText(danielMessage, { exact: true }),
      ).toBeVisible(),
    ]);

    await Promise.all([
      mayaPage.getByRole("link", { name: "EMORAPY", exact: true }).click(),
      danielPage.getByRole("link", { name: "EMORAPY", exact: true }).click(),
    ]);
    // UX-010B: each shared Room is one whole-row link in the shared column.
    const mayaConversation = mayaPage
      .getByRole("region", { name: "With Daniel" })
      .getByRole("link")
      .filter({ hasText: neutralTopic });
    const danielConversation = danielPage
      .getByRole("region", { name: "With Maya" })
      .getByRole("link")
      .filter({ hasText: neutralTopic });
    await Promise.all([
      expect(mayaConversation).toBeVisible(),
      expect(danielConversation).toBeVisible(),
    ]);
    await Promise.all([mayaConversation.click(), danielConversation.click()]);
    await Promise.all([
      expect(mayaPage).toHaveURL(roomURL),
      expect(danielPage).toHaveURL(roomURL),
      expect(
        mayaPage
          .getByLabel("Room messages")
          .getByText(mayaMessage, { exact: true }),
      ).toBeVisible(),
      expect(
        mayaPage
          .getByLabel("Room messages")
          .getByText(danielMessage, { exact: true }),
      ).toBeVisible(),
      expect(
        danielPage
          .getByLabel("Room messages")
          .getByText(mayaMessage, { exact: true }),
      ).toBeVisible(),
      expect(
        danielPage
          .getByLabel("Room messages")
          .getByText(danielMessage, { exact: true }),
      ).toBeVisible(),
    ]);
  } finally {
    await Promise.all(contexts.map((context) => context.close()));
    await connection.close();
  }
});
