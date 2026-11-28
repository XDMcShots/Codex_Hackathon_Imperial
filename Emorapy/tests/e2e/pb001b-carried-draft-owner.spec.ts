import { expect, test } from "@playwright/test";

import { startSession } from "./support/active-room";

for (const [writer, nextKey] of [
  ["Maya", "daniel"],
  ["Daniel", "maya"],
] as const) {
  test(`[EMO-ACTIVE-060] does not carry ${writer}'s draft into another principal's Private page`, async ({
    page,
    context,
  }) => {
    await startSession(page, writer);
    await expect(page.locator("html")).toHaveAttribute(
      "data-authenticated-page-freshness-ready",
      "true",
    );
    await expect(page.locator("html")).not.toHaveAttribute(
      "data-authenticated-page-stale",
      "true",
    );
    const launcher = page.getByRole("region", { name: "Start a private chat" });
    const text = `PRIVATE_SWITCH_CANARY_${writer}`;
    await launcher
      .getByLabel("Start a private chat", { exact: true })
      .fill(text);
    const previousPrincipalId: string = (
      await (await context.request.get("/api/me")).json()
    ).data.id;

    // Replace the fictional browser session without reloading the old Home
    // document, to exercise the ordering window independently of Clerk UI.
    const switched = await context.request.post("/api/demo/session", {
      data: { fictionalPrincipalKey: nextKey },
    });
    expect(switched.status()).toBe(200);
    const current = await context.request.get("/api/me");
    expect(current.status()).toBe(200);
    const nextPrincipalId: string = (await current.json()).data.id;
    expect(nextPrincipalId).not.toBe(previousPrincipalId);

    await launcher.getByRole("button", { name: "Open private chat" }).click();
    await expect(page).toHaveURL(/\/private#new-conversation$/);
    await expect(page.getByLabel("Account menu")).toContainText(
      nextKey === "maya" ? "Maya" : "Daniel",
    );
    await expect(page.getByLabel("Message your companion")).toHaveValue("");
    await expect(page.getByText(text)).toHaveCount(0);
    await expect(page.getByText("From Home.", { exact: false })).toHaveCount(0);
  });
}

for (const [writer, nextKey] of [
  ["Maya", "daniel"],
  ["Daniel", "maya"],
] as const) {
  test(`[EMO-ACTIVE-060] a same-document Home account change cannot relabel ${writer}'s draft`, async ({
    page,
    context,
  }) => {
    await startSession(page, writer);
    await expect(page.locator("html")).toHaveAttribute(
      "data-authenticated-page-freshness-ready",
      "true",
    );
    await expect(page.locator("html")).not.toHaveAttribute(
      "data-authenticated-page-stale",
      "true",
    );
    const field = page
      .getByRole("region", { name: "Start a private chat" })
      .getByLabel("Start a private chat", { exact: true });
    await field.fill("PRIVATE_HOME_RERENDER_CANARY");
    await page.evaluate(() => {
      (window as unknown as Record<string, unknown>).__active060SameDocument =
        true;
    });

    const switched = await context.request.post("/api/demo/session", {
      data: { fictionalPrincipalKey: nextKey },
    });
    expect(switched.status()).toBe(200);
    await page
      .getByRole("navigation", { name: "Primary" })
      .getByRole("link", { name: "Home", exact: true })
      .click();

    await expect(page.getByLabel("Account menu")).toContainText(
      nextKey === "maya" ? "Maya" : "Daniel",
    );
    expect(
      await page.evaluate(
        () =>
          (window as unknown as Record<string, unknown>)
            .__active060SameDocument,
      ),
    ).toBe(true);
    await expect(field).toHaveValue("");
  });
}

test("[EMO-ACTIVE-060] same-principal Home navigation preserves the unsent draft", async ({
  page,
}) => {
  await startSession(page, "Maya");
  const field = page
    .getByRole("region", { name: "Start a private chat" })
    .getByLabel("Start a private chat", { exact: true });
  await field.fill("SAME_PRINCIPAL_DRAFT");
  await page
    .getByRole("navigation", { name: "Primary" })
    .getByRole("link", { name: "Home", exact: true })
    .click();
  await expect(field).toHaveValue("SAME_PRINCIPAL_DRAFT");
});
