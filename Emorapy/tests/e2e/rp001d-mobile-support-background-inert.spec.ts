import { expect, test, type APIRequestContext } from "@playwright/test";

import { createActiveRoom, startSession } from "./support/active-room";

type Envelope<T> = Readonly<{ data: T }>;

async function resolveRoomId(request: APIRequestContext, caseId: string) {
  const response = await request.get(`/api/cases/${caseId}/room`);
  expect(response.status()).toBe(200);
  const result = (await response.json()) as Envelope<{ roomId: string }>;
  return result.data.roomId;
}

// Regression: RP001D-MOBILE-SUPPORT-BACKGROUND-INERTNESS — a visible mobile
// support dialog must make the conversation background non-interactive.
// Added during RP-001D incremental verification on 2026-09-16.
test("[RP-001D][NFR-A11Y-001] makes the mobile support background inert", async ({
  baseURL,
  browser,
}) => {
  test.setTimeout(120_000);
  if (!baseURL) throw new Error("Playwright base URL is required.");

  const identity = `rp001d_mobile_support_inert_${Date.now()}`;
  const mayaContext = await browser.newContext({
    baseURL,
    viewport: { width: 390, height: 844 },
  });
  const danielContext = await browser.newContext({ baseURL });
  const mayaPage = await mayaContext.newPage();
  const danielPage = await danielContext.newPage();

  try {
    await Promise.all([
      startSession(mayaPage, "Maya"),
      startSession(danielPage, "Daniel"),
    ]);
    const { caseId } = await createActiveRoom(
      mayaContext,
      danielContext,
      identity,
      { neutralTopic: "A communication difficulty" },
    );
    const roomId = await resolveRoomId(mayaContext.request, caseId);

    await mayaPage.goto(`/rooms/${roomId}`);
    const chat = mayaPage.locator('section[aria-labelledby="room-title"]');
    const roomToolsTrigger = mayaPage.getByRole("button", {
      name: "Open Room tools",
    });
    await expect(chat).toHaveCount(1);
    await expect(roomToolsTrigger).toBeVisible();

    await roomToolsTrigger.click();
    const supportDialog = mayaPage.getByRole("dialog", {
      name: "Room tools",
    });
    await expect(supportDialog).toBeVisible();
    await expect(supportDialog).toHaveAttribute("aria-modal", "true");
    await expect(chat).toHaveAttribute("inert", "");

    await mayaPage.getByRole("button", { name: "Close Room tools" }).click();
    await expect(supportDialog).toBeHidden();
    await expect(chat).not.toHaveAttribute("inert");
    await expect(roomToolsTrigger).toBeFocused();
  } finally {
    await mayaContext.close();
    await danielContext.close();
  }
});
