import { expect, test, type BrowserContext } from "@playwright/test";
import { signOut } from "./support/account-menu";
import { homeHeading } from "./support/home";

type MeResponse = Readonly<{
  data: Readonly<{
    id: string;
    displayName: string;
  }>;
}>;

async function currentPrincipal(context: BrowserContext) {
  const response = await context.request.get("/api/me");
  expect(response.status()).toBe(200);
  return (await response.json()) as MeResponse;
}

test("[EMO-REL-SESSION-007][FR-REL-001][FR-REL-004][NFR-PRIV-001] keeps Maya and Daniel isolated across real browser contexts", async ({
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
      mayaPage.goto("/local/session"),
      danielPage.goto("/local/session"),
    ]);
    await Promise.all([
      mayaPage.getByRole("button", { name: "Open Maya's account" }).click(),
      danielPage.getByRole("button", { name: "Open Daniel's account" }).click(),
    ]);

    await expect(mayaPage).toHaveURL(/\/home$/);
    await expect(danielPage).toHaveURL(/\/home$/);

    const [maya, daniel] = await Promise.all([
      currentPrincipal(mayaContext),
      currentPrincipal(danielContext),
    ]);
    expect(maya.data.displayName).toBe("Maya");
    expect(daniel.data.displayName).toBe("Daniel");
    expect(maya.data.id).not.toBe(daniel.data.id);

    const [mayaCookie] = (await mayaContext.cookies()).filter(
      (cookie) => cookie.name === "emorapy_session",
    );
    const [danielCookie] = (await danielContext.cookies()).filter(
      (cookie) => cookie.name === "emorapy_session",
    );
    expect(mayaCookie?.value).toBeTruthy();
    expect(danielCookie?.value).toBeTruthy();
    expect(mayaCookie?.value).not.toBe(danielCookie?.value);

    if (!mayaCookie) {
      throw new Error("Maya session cookie was not created.");
    }

    await mayaPage.goto("/local/session");
    await expect(
      mayaPage.getByText("Maya's separate fictional account"),
    ).toBeVisible();
    await expect(
      mayaPage.getByText("Ends Maya's browser session"),
    ).toBeVisible();
    await expect(
      mayaPage.getByText(
        "Switching ends and replaces only this browser session.",
      ),
    ).toBeVisible();
    await expect(
      mayaPage.getByRole("button", { name: "Return to Maya's account" }),
    ).toBeVisible();
    await mayaPage
      .getByRole("button", { name: "Return to Maya's account" })
      .click();
    await expect(mayaPage).toHaveURL(/\/home$/);
    const [returnedMayaCookie] = (await mayaContext.cookies()).filter(
      (cookie) => cookie.name === "emorapy_session",
    );
    expect(returnedMayaCookie?.value).toBe(mayaCookie.value);

    await mayaPage.goto("/local/session");
    await mayaPage
      .getByRole("button", { name: "Switch to Daniel's account" })
      .click();
    await expect(homeHeading(mayaPage, "Daniel")).toBeVisible();
    await expect(homeHeading(mayaPage, "Maya")).toHaveCount(0);
    expect(
      await mayaPage.evaluate(async () => ({
        localStorage: window.localStorage.length,
        sessionStorage: window.sessionStorage.length,
        cacheStorage: (await window.caches.keys()).length,
        indexedDatabases:
          typeof indexedDB.databases === "function"
            ? (await indexedDB.databases()).length
            : 0,
        serviceWorkers: (await navigator.serviceWorker.getRegistrations())
          .length,
      })),
    ).toEqual({
      localStorage: 0,
      sessionStorage: 0,
      cacheStorage: 0,
      indexedDatabases: 0,
      serviceWorkers: 0,
    });

    const replayContext = await browser.newContext({ baseURL });

    try {
      await replayContext.addCookies([mayaCookie]);
      const replayResponse = await replayContext.request.get("/api/me");
      expect(replayResponse.status()).toBe(401);
    } finally {
      await replayContext.close();
    }

    // UX-010A (X1-05): account utilities and Sign out are in the account menu.
    await signOut(mayaPage);
    await expect(mayaPage).toHaveURL(/\/$/);

    const unaffectedDaniel = await currentPrincipal(danielContext);
    expect(unaffectedDaniel.data.displayName).toBe("Daniel");

    await signOut(danielPage);
    await expect(danielPage).toHaveURL(/\/$/);
  } finally {
    await mayaContext.close();
    await danielContext.close();
  }
});
