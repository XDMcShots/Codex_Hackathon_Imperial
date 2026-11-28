import { expect, test } from "@playwright/test";

test("source review guidance does not promise every record is openable", async ({
  page,
}) => {
  await page.goto("/local/session");
  await page.getByRole("button", { name: "Open Maya's account" }).click();
  await expect(page).toHaveURL(/\/home$/);
  await page.goto("/memory");
  const guidance = page.getByRole("complementary").filter({
    has: page.getByRole("heading", {
      name: "Where to change or remove something",
    }),
  });
  await expect(guidance).toContainText(
    "Some source reviews may be unavailable",
  );
  await expect(guidance).not.toContainText(
    "To change or stop using something, open it from its row above; each page shows what you can do there.",
  );
});
