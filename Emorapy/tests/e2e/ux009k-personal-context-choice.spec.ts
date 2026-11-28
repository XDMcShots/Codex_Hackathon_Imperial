import { expect, test } from "@playwright/test";

import { personalContextPreferenceKinds as kinds } from "../../src/shared/contracts/personal-context";

import { startSession } from "./support/active-room";

type Envelope<T> = Readonly<{ data: T }>;

// Earlier specs in the shared namespace may have saved some preferences, so
// the never-saved checks apply to whichever kinds have no stored item.
test("[EMO-TASK-UX-009][PC-01][PC-04][PC-05][PC-06] preferences show no choice until the person makes one", async ({
  page,
  context,
}) => {
  await startSession(page, "Maya");
  const stored = (
    (await (
      await context.request.get("/api/private/context")
    ).json()) as Envelope<{ items: readonly { kind: string }[] }>
  ).data.items.map((item) => item.kind);

  await page.goto("/private/context");
  for (const term of [
    "Private boundary",
    "audit receipt",
    "provider processing",
    "action authority",
  ]) {
    await expect(page.getByText(term, { exact: false })).toHaveCount(0);
  }
  await expect(
    page.getByText("never used in shared Rooms", { exact: false }),
  ).toBeVisible();

  const unsaved = kinds.filter((kind) => !stored.includes(kind));
  for (const kind of unsaved) {
    const select = page.locator(`#preference-${kind}`);
    await expect(select).toHaveValue("");
    const card = page.locator("form").filter({ has: select });
    await expect(
      card.getByRole("button", { name: "Save preference" }),
    ).toBeDisabled();
    await expect(
      card.getByText("Your companion doesn't use this."),
    ).toBeVisible();
  }
  if (unsaved.length > 0) {
    const kind = unsaved[0]!;
    const select = page.locator(`#preference-${kind}`);
    const firstValue = await select
      .locator("option:not([disabled])")
      .first()
      .getAttribute("value");
    await select.selectOption(firstValue!);
    const card = page.locator("form").filter({ has: select });
    await card.getByRole("button", { name: "Save preference" }).click();
    await expect(card.getByText("Active", { exact: true })).toBeVisible();
    await card.getByRole("button", { name: "Stop using" }).click();
    await expect(card.getByText("Not active", { exact: true })).toBeVisible();
  }
});
