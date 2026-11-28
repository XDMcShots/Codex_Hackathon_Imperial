import { expect, test } from "@playwright/test";

import type { RoomReadModel } from "@/shared/contracts/room";
import {
  createActiveRoom,
  enableMention,
  startSession,
} from "./support/active-room";
import { openDetailsPath } from "./support/details-card";

type Envelope<T> = Readonly<{ data: T }>;

test("[EMO-TASK-UX-009][RM-02] explains a typed @Emorapy address before Emorapy is chosen", async ({
  baseURL,
  browser,
}) => {
  test.setTimeout(90_000);
  if (!baseURL) throw new Error("Playwright base URL is required.");
  const identity = `ux009a_mention_${Date.now()}`;
  const maya = await browser.newContext({ baseURL });
  const daniel = await browser.newContext({ baseURL });
  try {
    const mayaPage = await maya.newPage();
    const danielPage = await daniel.newPage();
    await Promise.all([
      startSession(mayaPage, "Maya"),
      startSession(danielPage, "Daniel"),
    ]);
    const { caseId } = await createActiveRoom(maya, daniel, identity);
    const roomId = await enableMention(maya, daniel, caseId, identity);
    await mayaPage.goto(`/rooms/${roomId}`);

    const send = mayaPage.getByRole("button", { name: "Send message" });
    await mayaPage
      .getByLabel("Message the room")
      .fill("@Emorapy could you help us slow down?");
    await expect(send).toBeDisabled();
    await expect(mayaPage.locator("#composer-status")).toContainText(
      "To ask Emorapy, choose @ Emorapy. To send this as an ordinary message, remove the leading @Emorapy.",
    );

    await mayaPage.getByRole("button", { name: "@ Emorapy" }).click();
    await expect(send).toBeEnabled();
    await expect(mayaPage.locator("#composer-status")).not.toContainText(
      "To ask Emorapy, choose @ Emorapy.",
    );
  } finally {
    await maya.close();
    await daniel.close();
  }
});

test("[EMO-TASK-UX-009][M-02] shows no unusable next-page control in the context registry", async ({
  page,
}) => {
  await startSession(page, "Maya");
  await page.goto("/memory");
  const summaries = page.locator("main details > summary");
  const count = await summaries.count();
  for (let index = 0; index < count; index += 1) {
    await summaries.nth(index).click();
  }
  await expect(page.getByText("Refresh this list").first()).toBeVisible();
  const nextButtons = page.getByRole("button", { name: /Next records/ });
  const nextCount = await nextButtons.count();
  for (let index = 0; index < nextCount; index += 1) {
    await expect(nextButtons.nth(index)).toBeEnabled();
  }
});

test("[EMO-TASK-UX-009][CL-01] asks for confirmation before closing a shared case for both people", async ({
  baseURL,
  browser,
}) => {
  test.setTimeout(90_000);
  if (!baseURL) throw new Error("Playwright base URL is required.");
  const identity = `ux009a_close_${Date.now()}`;
  const maya = await browser.newContext({ baseURL });
  const daniel = await browser.newContext({ baseURL });
  try {
    const mayaPage = await maya.newPage();
    const danielPage = await daniel.newPage();
    await Promise.all([
      startSession(mayaPage, "Maya"),
      startSession(danielPage, "Daniel"),
    ]);
    const { caseId } = await createActiveRoom(maya, daniel, identity);
    await mayaPage.goto(`/cases/${caseId}/room`);
    await openDetailsPath(
      mayaPage,
      "Room settings",
      "Pause, close, or unlink",
      "Close this shared case",
    );

    await mayaPage.getByRole("button", { name: "Close shared case" }).click();
    const confirmation = mayaPage.getByRole("group", {
      name: "Confirm closing this shared case",
    });
    await expect(confirmation).toContainText(
      "Closing stops new messages and Emorapy for both of you",
    );
    await expect(confirmation).toContainText("This cannot be undone.");
    await expect(
      confirmation.getByRole("button", { name: "Keep the Room open" }),
    ).toBeFocused();
    const beforeConfirm = await maya.request.get(`/api/cases/${caseId}/room`);
    expect(
      ((await beforeConfirm.json()) as Envelope<RoomReadModel>).data,
    ).toMatchObject({ status: "room_active" });

    await confirmation
      .getByRole("button", { name: "Keep the Room open" })
      .click();
    await expect(confirmation).toHaveCount(0);

    await mayaPage.getByRole("button", { name: "Close shared case" }).click();
    await mayaPage
      .getByRole("button", { name: "Close for both of us" })
      .click();
    await mayaPage.getByRole("link", { name: /^Reload room$/i }).click();
    await expect(
      mayaPage.getByRole("heading", { name: "This Room is unavailable." }),
    ).toBeVisible();
    await mayaPage.goto(`/cases/${caseId}/closure`);
    await expect(
      mayaPage.getByRole("heading", { name: "What this Room left behind" }),
    ).toBeVisible();
    await expect(
      mayaPage.getByRole("button", { name: "Export unavailable" }),
    ).toBeDisabled();
  } finally {
    await maya.close();
    await daniel.close();
  }
});
