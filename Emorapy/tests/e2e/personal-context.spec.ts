import { test } from "./support/isolated-fictional-app";
import { expect, type Page } from "@playwright/test";
import { openAccountMenu } from "./support/account-menu";
import {
  decideOpenProposal,
  proposeRelationship,
  relationshipOverview,
  resetToUnlinked,
} from "./support/relationship-state";
import { sharedDeploymentPolicy } from "./support/shared-runtime-application-fixture";

type ContextItem = Readonly<{
  id: string;
  kind: string;
  value: string;
  status: "active" | "withdrawn";
  version: number;
}>;

async function startSession(page: Page, name: "Maya" | "Daniel") {
  await page.goto("/local/session");
  await page.getByRole("button", { name: `Open ${name}'s account` }).click();
  await expect(page).toHaveURL(/\/home$/);
}

test("[EMO-CONTEXT-C1-001][003][006] lets only the owner save, change, withdraw, and reactivate presentation settings", async ({
  baseURL,
  browser,
}) => {
  if (!baseURL) {
    throw new Error("Playwright base URL is required.");
  }

  const mayaContext = await browser.newContext({ baseURL });
  const danielContext = await browser.newContext({ baseURL });
  const mayaPage = await mayaContext.newPage();
  const danielPage = await danielContext.newPage();

  try {
    await Promise.all([
      startSession(mayaPage, "Maya"),
      startSession(danielPage, "Daniel"),
    ]);

    // UX-009F: Home no longer repeats this account utility; use the menu.
    // UX-010A (X1-05): account utilities and Sign out are in the account menu.
    await openAccountMenu(mayaPage);
    await mayaPage.getByRole("link", { name: "How I want support" }).click();
    await expect(mayaPage).toHaveURL(/\/private\/context$/);
    await expect(
      mayaPage.getByRole("heading", { name: "How I want support" }),
    ).toBeVisible();
    await expect(
      mayaPage.getByText("Settings stay on until you change or stop them"),
    ).toBeVisible();
    await expect(
      mayaPage.getByText("nothing expires or asks you to confirm again", {
        exact: false,
      }),
    ).toBeVisible();
    await expect(
      mayaPage.getByText("never used in shared Rooms", { exact: false }),
    ).toBeVisible();
    await expect(mayaPage.getByRole("combobox")).toHaveCount(5);

    const responseLengthCard = mayaPage.locator("form").filter({
      has: mayaPage.getByRole("heading", { name: "Response length" }),
    });
    await responseLengthCard.getByRole("combobox").selectOption("concise");
    await responseLengthCard
      .getByRole("button", { name: "Save preference" })
      .click();
    await expect(
      mayaPage.getByText("Response length was saved."),
    ).toBeVisible();
    await expect(
      responseLengthCard.getByText("Active", { exact: true }),
    ).toBeVisible();
    await expect(responseLengthCard.getByText("Last changed")).toBeVisible();
    await expect(responseLengthCard).toContainText(
      "Keep the response concise while preserving material uncertainty",
    );

    await mayaPage.reload();
    await expect(
      mayaPage.getByRole("combobox", { name: "Your preference" }).first(),
    ).toHaveValue("concise");
    const reloadedCard = mayaPage.locator("form").filter({
      has: mayaPage.getByRole("heading", { name: "Response length" }),
    });
    await reloadedCard.getByRole("combobox").selectOption("detailed");
    await reloadedCard.getByRole("button", { name: "Save change" }).click();
    await expect(
      mayaPage.getByText("Response length was changed."),
    ).toBeVisible();
    await reloadedCard.getByRole("button", { name: "Stop using" }).click();
    await expect(
      mayaPage.getByText("Response length is no longer used."),
    ).toBeVisible();
    await expect(
      reloadedCard.getByText("Not active", { exact: true }),
    ).toBeVisible();

    const mayaContextResponse = await mayaContext.request.get(
      "/api/private/context",
    );
    expect(mayaContextResponse.status()).toBe(200);
    const mayaPayload = (await mayaContextResponse.json()) as {
      data: { items: ContextItem[] };
    };
    const mayaItem = mayaPayload.data.items.find(
      (item) => item.kind === "response_length",
    );
    expect(mayaItem).toMatchObject({
      value: "detailed",
      status: "withdrawn",
      version: 2,
    });

    const forbidden = await danielContext.request.patch(
      `/api/private/context/items/${mayaItem?.id}`,
      {
        headers: {
          "Idempotency-Key": "daniel-foreign-context-change",
        },
        data: {
          action: "reactivate",
          expectedVersion: 2,
          value: "concise",
        },
      },
    );
    expect(forbidden.status()).toBe(404);
    const danielContextResponse = await danielContext.request.get(
      "/api/private/context",
    );
    expect(danielContextResponse.status()).toBe(200);
    const danielPayload = (await danielContextResponse.json()) as {
      data: { items: ContextItem[] };
    };
    expect(danielPayload.data.items).toEqual([]);

    await reloadedCard.getByRole("button", { name: "Use again" }).click();
    await expect(
      mayaPage.getByText("Response length is active again."),
    ).toBeVisible();
    await expect(
      reloadedCard.getByText("Active", { exact: true }),
    ).toBeVisible();
    await expect(reloadedCard.getByText("Last changed")).toBeVisible();
  } finally {
    await mayaContext.close();
    await danielContext.close();
  }
});

test.describe("Shared fixed preference settings", () => {
  test.use({
    isolatedSharedFixedPreferencesPolicy: JSON.stringify({
      ...sharedDeploymentPolicy(
        "d2-fixed-preferences-settings",
        "room_participant_v1",
      ),
      sharedRelationshipSupportProjection: "fixed_preferences_v1",
    }),
  });

  test("[ECR-D2-SETTINGS-001] saves, reloads, and withdraws only the signed-in owner's Shared preferences", async ({
    baseURL,
    browser,
  }) => {
    if (!baseURL) {
      throw new Error("Playwright base URL is required.");
    }

    const identity = `d2_shared_preferences_${Date.now()}`;
    const mayaContext = await browser.newContext({ baseURL });
    const danielContext = await browser.newContext({ baseURL });
    const mayaPage = await mayaContext.newPage();
    const danielPage = await danielContext.newPage();

    try {
      await Promise.all([
        startSession(mayaPage, "Maya"),
        startSession(danielPage, "Daniel"),
      ]);
      await resetToUnlinked(mayaContext, danielContext, identity);
      await proposeRelationship(mayaContext, identity);
      await decideOpenProposal(mayaContext, "accept");
      await decideOpenProposal(danielContext, "accept");

      const mayaId = (await (await mayaContext.request.get("/api/me")).json())
        .data.id as string;
      const danielId = (
        await (await danielContext.request.get("/api/me")).json()
      ).data.id as string;
      expect(mayaId).not.toBe(danielId);

      await mayaPage.goto("/private/context");
      const sharedSettings = mayaPage.getByRole("region", {
        name: "Shared preferences",
      });
      await expect(sharedSettings).toBeVisible();
      await expect(sharedSettings).toContainText(
        "eligible Shared Rooms with your current linked relationship",
      );
      await expect(sharedSettings).toContainText(
        "They change only response style.",
      );
      await sharedSettings
        .getByRole("combobox", { name: "Response length" })
        .selectOption("concise");
      await sharedSettings
        .getByRole("combobox", { name: "Question style" })
        .selectOption("practical");
      await sharedSettings
        .getByRole("combobox", { name: "Pacing" })
        .selectOption("standard");

      const submittedBodies: unknown[] = [];
      const submittedPrincipals: Array<string | undefined> = [];
      mayaPage.on("request", (request) => {
        if (
          request.method() === "PUT" &&
          new URL(request.url()).pathname ===
            "/api/private/context/shared-preferences"
        ) {
          submittedBodies.push(request.postDataJSON());
          submittedPrincipals.push(
            request.headers()["x-emorapy-expected-principal"],
          );
        }
      });

      await sharedSettings
        .getByRole("button", { name: "Save shared preferences" })
        .click();
      await expect(
        sharedSettings.getByText("Your shared preferences were saved."),
      ).toBeVisible();
      expect(submittedBodies).toHaveLength(1);
      expect(submittedPrincipals).toEqual([mayaId]);
      expect(Object.keys(submittedBodies[0] as object).sort()).toEqual([
        "expectedVersion",
        "preferences",
        "relationshipId",
      ]);

      await mayaPage.reload();
      const reloadedSettings = mayaPage.getByRole("region", {
        name: "Shared preferences",
      });
      await expect(
        reloadedSettings.getByRole("combobox", { name: "Response length" }),
      ).toHaveValue("concise");
      await expect(
        reloadedSettings.getByRole("combobox", { name: "Question style" }),
      ).toHaveValue("practical");
      await expect(
        reloadedSettings.getByRole("combobox", { name: "Pacing" }),
      ).toHaveValue("standard");

      const danielResponse = await danielContext.request.get(
        "/api/private/context/shared-preferences",
        { headers: { "X-Emorapy-Expected-Principal": danielId } },
      );
      expect(danielResponse.status()).toBe(200);
      const danielSettings = (await danielResponse.json()).data;
      expect(danielSettings).toMatchObject({
        kind: "available",
        setting: {
          version: 0,
          preferences: {
            responseLength: null,
            questionStyle: null,
            pacing: null,
          },
        },
      });

      await reloadedSettings
        .getByRole("button", { name: "Stop using in Shared Rooms" })
        .click();
      await expect(
        reloadedSettings.getByText("Your shared preferences were withdrawn."),
      ).toBeVisible();
      await mayaPage.reload();
      const withdrawn = await mayaContext.request.get(
        "/api/private/context/shared-preferences",
        { headers: { "X-Emorapy-Expected-Principal": mayaId } },
      );
      expect(withdrawn.status()).toBe(200);
      expect((await withdrawn.json()).data).toMatchObject({
        kind: "available",
        setting: {
          version: 2,
          preferences: {
            responseLength: null,
            questionStyle: null,
            pacing: null,
          },
        },
      });
      await resetToUnlinked(mayaContext, danielContext, `${identity}_cleanup`);
    } finally {
      await Promise.all([mayaContext.close(), danielContext.close()]);
    }
  });
});

test("[ECR-D2-SETTINGS-OFF-001] hides and rejects Shared preference settings when rollout is off", async ({
  baseURL,
  browser,
}) => {
  if (!baseURL) {
    throw new Error("Playwright base URL is required.");
  }

  const identity = `d2_shared_preferences_off_${Date.now()}`;
  const mayaContext = await browser.newContext({ baseURL });
  const danielContext = await browser.newContext({ baseURL });
  const mayaPage = await mayaContext.newPage();
  const danielPage = await danielContext.newPage();

  try {
    await Promise.all([
      startSession(mayaPage, "Maya"),
      startSession(danielPage, "Daniel"),
    ]);
    await resetToUnlinked(mayaContext, danielContext, identity);
    await proposeRelationship(mayaContext, identity);
    await decideOpenProposal(mayaContext, "accept");
    await decideOpenProposal(danielContext, "accept");

    const mayaId = (await (await mayaContext.request.get("/api/me")).json())
      .data.id as string;
    const { lifecycle } = await relationshipOverview(mayaContext);
    if (!lifecycle) throw new Error("Expected the linked relationship.");

    const settingsRead = mayaPage.waitForResponse(
      (response) =>
        response.request().method() === "GET" &&
        new URL(response.url()).pathname ===
          "/api/private/context/shared-preferences",
    );
    await mayaPage.goto("/private/context");
    const settingsResponse = await settingsRead;
    expect(settingsResponse.status()).toBe(200);
    expect(
      settingsResponse.request().headers()["x-emorapy-expected-principal"],
    ).toBe(mayaId);
    expect((await settingsResponse.json()).data).toEqual({
      kind: "unavailable",
      reason: "feature_not_enabled",
    });
    await expect(
      mayaPage.getByRole("region", { name: "Shared preferences" }),
    ).toHaveCount(0);

    const rejectedSave = await mayaContext.request.put(
      "/api/private/context/shared-preferences",
      {
        headers: { "X-Emorapy-Expected-Principal": mayaId },
        data: {
          relationshipId: lifecycle.id,
          expectedVersion: 0,
          preferences: {
            responseLength: "concise",
            questionStyle: null,
            pacing: null,
          },
        },
      },
    );
    expect(rejectedSave.status()).toBe(403);
  } finally {
    await Promise.all([mayaContext.close(), danielContext.close()]);
  }
});
