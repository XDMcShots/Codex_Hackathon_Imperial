import { expect, test, type Locator } from "@playwright/test";

import { createActiveRoom, startSession } from "./support/active-room";
import { openDetailsPath } from "./support/details-card";
import {
  relationshipOverview,
  resetToUnlinked,
} from "./support/relationship-state";

const ink = "rgb(38, 51, 47)";

// Kept for assistive technology but not shown: a 1px clipped box.
async function expectScreenReaderOnly(locator: Locator) {
  await expect(locator).toBeAttached();
  expect((await locator.boundingBox())?.width ?? 0).toBeLessThanOrEqual(1);
}

test("[EMO-TASK-UX-009][CL-07] after closing, the next step leads privately and new Rooms are quiet", async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(120_000);
  if (!baseURL) throw new Error("An isolated loopback test URL is required.");
  const maya = await browser.newContext({
    baseURL,
    viewport: { width: 1280, height: 900 },
  });
  const daniel = await browser.newContext({ baseURL });
  try {
    const page = await maya.newPage();
    await Promise.all([
      startSession(page, "Maya"),
      startSession(await daniel.newPage(), "Daniel"),
    ]);
    const { caseId } = await createActiveRoom(
      maya,
      daniel,
      `ux009r-close-${Date.now()}`,
    );
    const roomId: string = (
      await (await maya.request.get(`/api/cases/${caseId}/room`)).json()
    ).data.roomId;
    // A Room closed before anything was shared keeps no readable history
    // (EMO-ACTIVE-057); one shared message keeps the closed Room readable.
    const me = await (await maya.request.get("/api/me")).json();
    const sent = await maya.request.post(`/api/rooms/${roomId}/messages`, {
      headers: {
        "Idempotency-Key": `ux009r-${crypto.randomUUID()}`,
        "X-Emorapy-Expected-Principal": me.data.id,
      },
      data: {
        text: "One shared message before closing.",
        clientMessageId: crypto.randomUUID(),
        facilitatorRequested: false,
        replyTo: null,
      },
    });
    expect(sent.status()).toBe(200);
    await page.goto(`/cases/${caseId}/room`);
    await openDetailsPath(
      page,
      "Room settings",
      "Pause, close, or unlink",
      "Close this shared case",
    );
    await page.getByRole("button", { name: "Close shared case" }).click();
    await page.getByRole("button", { name: "Close for both of us" }).click();

    await expect(
      page.getByRole("heading", { name: "This Room is closed." }),
    ).toBeVisible();
    await expect(page.getByLabel("Message the room")).toBeHidden();
    await page.reload();
    await expect(page.getByText("Read-only history")).toBeVisible();
    await expect(
      page.getByRole("link", { name: "Start a new Room" }),
    ).toBeVisible();
    await expect(page.getByText("Start a new case")).toHaveCount(0);

    await page.goto(`/cases/${caseId}/closure`);
    const next = page.locator("section[aria-labelledby='next-title']");
    await expect(next).toBeVisible();
    await expect(next).toContainText("starts as a new Room");
    await expect(next.getByRole("link").first()).toHaveCSS(
      "background-color",
      ink,
    );
    for (const quiet of ["Start a new Room", "Return home"]) {
      await expect(
        next.getByRole("link", { name: quiet, exact: true }),
      ).not.toHaveCSS("background-color", ink);
    }
  } finally {
    await Promise.all([maya.close(), daniel.close()]);
  }
});

test("[EMO-TASK-UX-009][RPL-05] a paused Room's Repair Plan explains plainly why nothing can change", async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(120_000);
  if (!baseURL) throw new Error("An isolated loopback test URL is required.");
  const identity = `ux009r_pause_${Date.now()}`;
  const maya = await browser.newContext({ baseURL });
  const daniel = await browser.newContext({ baseURL });
  try {
    const page = await maya.newPage();
    await Promise.all([
      startSession(page, "Maya"),
      startSession(await daniel.newPage(), "Daniel"),
    ]);
    const { caseId } = await createActiveRoom(maya, daniel, identity);
    const { lifecycle } = await relationshipOverview(maya);
    const paused = await daniel.request.post(
      `/api/relationships/${lifecycle!.id}/pause`,
      {
        headers: { "Idempotency-Key": `${identity}_pause` },
        data: { expectedVersion: lifecycle!.version },
      },
    );
    expect(paused.status()).toBe(200);

    await page.goto(`/cases/${caseId}/repair-plan`);
    await expect(
      page.getByText(
        "This Room is paused or closed, so this plan is read-only.",
        { exact: false },
      ),
    ).toBeVisible();
    await expect(page.getByText(/permitted/i)).toHaveCount(0);
  } finally {
    await resetToUnlinked(maya, daniel, identity);
    await Promise.all([maya.close(), daniel.close()]);
  }
});

test("[EMO-TASK-UX-009][X3-12] a new relationship request is announced, not repeated on screen", async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(120_000);
  if (!baseURL) throw new Error("An isolated loopback test URL is required.");
  const identity = `ux009r_rel_${Date.now()}`;
  const maya = await browser.newContext({ baseURL });
  const daniel = await browser.newContext({ baseURL });
  try {
    const page = await maya.newPage();
    await Promise.all([
      startSession(page, "Maya"),
      startSession(await daniel.newPage(), "Daniel"),
    ]);
    await resetToUnlinked(maya, daniel, identity);

    await page.goto("/relationship");
    await page.getByRole("button", { name: "Create proposal" }).click();
    await expect(
      page.getByText(
        "Nothing is shared until you both confirm the same request.",
        { exact: false },
      ),
    ).toBeVisible();
    await expectScreenReaderOnly(
      page.getByText("Request created. You both need to confirm it."),
    );
  } finally {
    await resetToUnlinked(maya, daniel, identity);
    await Promise.all([maya.close(), daniel.close()]);
  }
});
