import type { Page } from "@playwright/test";

export function detailsCard(page: Page, label: string) {
  return page
    .getByText(label, { exact: true })
    .locator("xpath=ancestor-or-self::summary[1]/..");
}

export async function openDetailsPath(page: Page, ...labels: string[]) {
  let card = detailsCard(page, labels.at(-1) ?? "");
  const roomTools = page.getByRole("button", { name: "Open Room tools" });
  await roomTools.waitFor({ state: "visible" });
  const usesMobileSupport = true;
  if (usesMobileSupport) {
    await roomTools.waitFor({ state: "visible" });
    if ((await roomTools.getAttribute("aria-expanded")) !== "true") {
      await roomTools.click();
    }
    const root = labels.at(0);
    const tab =
      root === "Context & AI settings"
        ? "Context"
        : root === "Room settings"
          ? "Room"
          : "Work together";
    const tabControl = page.getByRole("tab", { name: tab });
    await tabControl.click();
    card = detailsCard(page, labels.at(-1) ?? "");
  }
  for (const label of labels) {
    card = detailsCard(page, label);
    if ((await card.getAttribute("open")) === null) {
      await card.locator(":scope > summary").click();
    }
  }
  return card;
}
