import { expect } from "@playwright/test";

import { test } from "./support/isolated-fictional-app";

import type { RelationshipProposalReadModel } from "@/shared/contracts/relationship";
import { startSession } from "./support/active-room";

test("[ACTIVE-085] a still-valid short expiry permits a label-only edit without changing its instant", async ({
  browser,
  isolatedFixture,
}) => {
  test.setTimeout(60_000);
  const { origin: baseURL } = isolatedFixture;
  const maya = await browser.newContext({ baseURL });
  const daniel = await browser.newContext({ baseURL });
  const page = await maya.newPage();
  try {
    await Promise.all([
      startSession(page, "Maya"),
      startSession(await daniel.newPage(), "Daniel"),
    ]);
    const danielId = (await (await daniel.request.get("/api/me")).json()).data
      .id as string;
    const shortExpiry = new Date(
      Date.now() + 48 * 60 * 60 * 1_000,
    ).toISOString();
    const created = await maya.request.post("/api/relationships", {
      headers: { "Idempotency-Key": `short_expiry_${Date.now()}` },
      data: {
        inviteeUserId: danielId,
        neutralLabel: "Fictional original label",
        expiresAt: shortExpiry,
      },
    });
    expect(created.status()).toBe(200);
    const initial = (await created.json())
      .data as RelationshipProposalReadModel;
    expect(initial.expiresAt).toBe(shortExpiry);
    expect(Date.parse(shortExpiry)).toBeGreaterThan(Date.now());
    await page.goto("/relationship");
    const date = page.getByLabel("Proposal expires on");
    const label = page.getByLabel("Neutral relationship label");
    await expect(date).toHaveValue(shortExpiry.slice(0, 10));
    await expect(
      page
        .getByRole("region", { name: "Saved proposal" })
        .getByText(shortExpiry, { exact: true }),
    ).toBeVisible();
    await label.fill("Fictional revised label");
    let patchCount = 0;
    page.on("request", (request) => {
      if (
        request.method() === "PATCH" &&
        new URL(request.url()).pathname === `/api/relationships/${initial.id}`
      )
        patchCount += 1;
    });
    await page.getByRole("button", { name: "Save changes" }).click();
    const validity = await date.evaluate((input: HTMLInputElement) => ({
      min: input.min,
      value: input.value,
      rangeUnderflow: input.validity.rangeUnderflow,
    }));
    console.log(JSON.stringify({ shortExpiry, ...validity, patchCount }));
    expect(validity.rangeUnderflow).toBe(false);
    await expect.poll(() => patchCount).toBe(1);
    await expect(
      page
        .getByRole("region", { name: "Saved proposal" })
        .getByText("Fictional revised label", { exact: true }),
    ).toBeVisible();
    const after = await maya.request.get(`/api/relationships/${initial.id}`);
    expect(after.status()).toBe(200);
    const updated = (await after.json()).data as RelationshipProposalReadModel;
    expect(updated.version).toBe(initial.version + 1);
    expect(updated.expiresAt).toBe(shortExpiry);
    expect(updated.neutralLabel).toBe("Fictional revised label");

    await date.fill("2000-01-01");
    await expect(date).toHaveJSProperty("value", "2000-01-01");
    expect(
      await date.evaluate(
        (input: HTMLInputElement) => input.validity.rangeUnderflow,
      ),
    ).toBe(true);
    await page.getByRole("button", { name: "Save changes" }).click();
    expect(patchCount).toBe(1);
  } finally {
    await Promise.all([maya.close(), daniel.close()]);
  }
});
