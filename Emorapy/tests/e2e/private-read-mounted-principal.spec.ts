import { expect } from "@playwright/test";
import { Pool } from "pg";
import { startSession } from "./support/active-room";
import { test } from "./support/isolated-fictional-app";

for (const stage of ["thread", "activity"] as const) {
  for (const mode of [
    "switched",
    "same",
    "controlled403",
    "real-owner404",
  ] as const) {
    test(`[ACTIVE-092] ${stage} ${mode}`, async ({
      browser,
      isolatedFixture,
    }) => {
      test.setTimeout(60_000);
      const { origin: baseURL, databaseUrl, namespace } = isolatedFixture;
      const pool = new Pool({ connectionString: databaseUrl });
      const maya = await browser.newContext({ baseURL });
      const daniel = await browser.newContext({ baseURL });
      const page = await maya.newPage();
      try {
        await Promise.all([
          startSession(page, "Maya"),
          startSession(await daniel.newPage(), "Daniel"),
        ]);
        const mayaId = (await (await maya.request.get("/api/me")).json()).data
          .id;
        const danielId = (await (await daniel.request.get("/api/me")).json())
          .data.id;
        const created = await maya.request.post("/api/private/threads", {
          headers: { "Idempotency-Key": `read-actor-maya-${Date.now()}` },
        });
        expect(created.status()).toBe(200);
        const thread = (await created.json()).data;
        const otherCreated = await daniel.request.post("/api/private/threads", {
          headers: { "Idempotency-Key": `read-actor-daniel-${Date.now()}` },
        });
        expect(otherCreated.status()).toBe(200);
        const otherThread = (await otherCreated.json()).data;
        const sourceText = `Fictional Maya private source ${stage} ${mode}`;
        const saved = await maya.request.post(
          `/api/private/threads/${thread.id}/messages`,
          {
            data: {
              text: sourceText,
              clientMessageId: `source-${Date.now()}`,
              expectedThreadVersion: thread.version,
            },
          },
        );
        expect(saved.status()).toBe(200);
        await page.goto(`/private?thread=${thread.id}`);
        const composer = page.getByLabel("Message your companion");
        const draft = `Fictional Maya unsent ${stage} ${mode}`;
        await composer.fill(draft);
        await expect(page.getByText(sourceText)).toBeVisible();
        const runPath = `/api/private/threads/${thread.id}/runs`;
        const targetPath =
          stage === "thread" ? `/api/private/threads/${thread.id}` : runPath;
        let runPosts = 0;
        if (stage === "thread") {
          await page.route(`**${runPath}`, async (route) => {
            runPosts++;
            return route.fulfill({
              status: 409,
              json: {
                error: {
                  code: "conflict",
                  message: "Fictional setup conflict.",
                },
              },
            });
          });
          await page.getByRole("button", { name: "Retry response" }).click();
          await expect(
            page.getByRole("button", { name: "Check for updates" }),
          ).toBeVisible();
          await page.unroute(`**${runPath}`);
        }
        if (mode === "switched")
          expect(
            (
              await maya.request.post("/api/demo/session", {
                data: { fictionalPrincipalKey: "daniel" },
              })
            ).status(),
          ).toBe(200);
        let actualStatus: number | null = null;
        let sessionDenialCode: string | undefined;
        if (mode !== "same") {
          await page.route(`**${targetPath}`, async (route) => {
            if (route.request().method() !== "GET") return route.continue();
            if (mode === "switched") {
              const actual = await route.fetch();
              sessionDenialCode = (await actual.json()).error?.code;
              return route.fulfill({ response: actual });
            }
            if (mode === "controlled403")
              return route.fulfill({
                status: 403,
                json: {
                  error: {
                    code: "forbidden",
                    message: "Fictional scoped denial.",
                  },
                },
              });
            const foreignPath =
              stage === "thread"
                ? `/api/private/threads/${otherThread.id}`
                : `/api/private/threads/${otherThread.id}/runs`;
            const actual = await route.fetch({
              url: new URL(foreignPath, baseURL).toString(),
            });
            actualStatus = actual.status();
            return route.fulfill({ response: actual });
          });
        }
        const responsePromise = page.waitForResponse(
          (r) =>
            r.request().method() === "GET" &&
            new URL(r.url()).pathname === targetPath,
        );
        await page
          .getByRole("button", {
            name: stage === "thread" ? "Check for updates" : "AI activity",
            exact: true,
          })
          .click();
        const response = await responsePromise;
        const expected =
          mode === "same"
            ? 200
            : mode === "switched"
              ? 401
              : mode === "controlled403"
                ? 403
                : 404;
        expect(response.status()).toBe(expected);
        if (mode === "real-owner404") expect(actualStatus).toBe(404);
        if (mode === "switched") {
          expect(sessionDenialCode).toBe("unauthenticated");
        } else if (mode !== "same") {
          expect((await response.json()).error.code).toBe(
            mode === "controlled403" ? "forbidden" : "not_found",
          );
        }
        expect(
          response.request().headers()["x-emorapy-expected-principal"],
        ).toBe(mayaId);
        if (mode === "switched") {
          await expect(
            page.getByRole("heading", { name: "Sign in to continue" }),
          ).toBeVisible();
          await expect(page.getByText(sourceText)).toBeHidden();
          await expect(composer).toBeHidden();
          await expect(
            page.getByText(/unsaved private text will be lost/i),
          ).toBeVisible();
        } else {
          await expect(page.getByText(sourceText)).toBeVisible();
          await expect(composer).toBeVisible();
          await expect(
            page.getByRole("heading", { name: "Sign in to continue" }),
          ).toHaveCount(0);
        }
        await expect(composer).toHaveValue(draft);
        const rows = await pool.query(
          "SELECT owner_user_id,content FROM private_messages WHERE fixture_namespace=$1",
          [namespace],
        );
        expect(rows.rows).toMatchObject([
          { owner_user_id: mayaId, content: sourceText },
        ]);
        expect(rows.rows.some((row) => row.owner_user_id === danielId)).toBe(
          false,
        );
        expect(runPosts).toBe(stage === "thread" ? 1 : 0);
        console.log(
          JSON.stringify({
            stage,
            mode,
            status: response.status(),
            actualStatus,
            principalHeader:
              response.request().headers()["x-emorapy-expected-principal"] ??
              null,
            visibleSource: await page.getByText(sourceText).isVisible(),
            draftVisible: await composer.isVisible(),
            runPosts,
            rows: rows.rowCount,
          }),
        );
      } finally {
        await Promise.all([maya.close(), daniel.close(), pool.end()]);
      }
    });
  }
}
