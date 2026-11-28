import { expect } from "@playwright/test";
import { Pool } from "pg";
import { startSession } from "./support/active-room";
import { test } from "./support/isolated-fictional-app";

for (const scenario of [
  "headers",
  "body",
  "headers-late-401",
  "headers-unmount-late-401",
  "headers-unmount-late-200",
  "normal",
] as const) {
  test(`[ACTIVE-085] confirmed relationship overview ${scenario}`, async ({
    browser,
    isolatedFixture,
  }) => {
    test.setTimeout(45_000);
    const { origin: baseURL, databaseUrl, namespace } = isolatedFixture;
    const db = new Pool({ connectionString: databaseUrl });
    const maya = await browser.newContext({ baseURL });
    const daniel = await browser.newContext({ baseURL });
    const page = await daniel.newPage();
    try {
      await Promise.all([
        startSession(await maya.newPage(), "Maya"),
        startSession(page, "Daniel"),
      ]);
      const danielId = (await (await daniel.request.get("/api/me")).json()).data
        .id as string;
      const create = await maya.request.post("/api/relationships", {
        headers: {
          "Idempotency-Key": `overview_stall_${scenario}_${Date.now()}`,
        },
        data: {
          inviteeUserId: danielId,
          neutralLabel: "Fictional bilateral relationship",
          expiresAt: "2099-08-01T12:34:56.789Z",
        },
      });
      expect(create.status()).toBe(200);
      const proposal = (await create.json()).data;
      const first = await maya.request.post(
        `/api/relationships/${proposal.id}/decisions`,
        {
          data: {
            proposalVersion: proposal.version,
            expectedVersion: proposal.version,
            decision: "accept",
          },
        },
      );
      expect(first.status()).toBe(200);
      await page.goto("/relationship");
      await expect(
        page.getByRole("button", { name: "Confirm request" }),
      ).toBeEnabled();
      await page.clock.install();
      await page.evaluate((scenario) => {
        const originalFetch = window.fetch.bind(window);
        const state = window as unknown as {
          __overviewMode: string;
          __overviewRequests: number;
          __releaseOverview: (status: number, payload: unknown) => void;
          __overviewReleased: boolean;
        };
        state.__overviewMode = scenario;
        state.__overviewRequests = 0;
        window.fetch = (input, init) => {
          const url =
            typeof input === "string"
              ? input
              : input instanceof URL
                ? input.toString()
                : input.url;
          if (
            new URL(url, location.href).pathname === "/api/relationships" &&
            (!init?.method || init.method === "GET")
          ) {
            state.__overviewRequests++;
            if (state.__overviewMode.startsWith("headers"))
              return new Promise<Response>((resolve) => {
                state.__releaseOverview = (status, payload) => {
                  resolve(
                    status === 401
                      ? new Response(null, { status: 401 })
                      : Response.json(payload),
                  );
                  state.__overviewReleased = true;
                };
              });
            if (state.__overviewMode === "body")
              return Promise.resolve(
                new Response(
                  new ReadableStream({
                    start(controller) {
                      state.__releaseOverview = (_status, payload) => {
                        controller.enqueue(
                          new TextEncoder().encode(JSON.stringify(payload)),
                        );
                        controller.close();
                        state.__overviewReleased = true;
                      };
                    },
                  }),
                  {
                    status: 200,
                    headers: { "Content-Type": "application/json" },
                  },
                ),
              );
          }
          return originalFetch(input, init);
        };
      }, scenario);
      let receipt: {
        operationId: string;
        commandType: string;
        targetId: string;
        resultingVersion: number;
        idempotencyStatus: string;
      } | null = null;
      let acceptedRelationshipId = "";
      let decisionPosts = 0;
      await page.route(
        `**/api/relationships/${proposal.id}/decisions`,
        async (route) => {
          decisionPosts++;
          expect(
            route.request().headers()["x-emorapy-expected-principal"],
          ).toBe(danielId);
          const response = await route.fetch();
          expect(response.status()).toBe(200);
          const payload = await response.json();
          expect(payload.data).toMatchObject({
            id: proposal.id,
            version: proposal.version,
            status: "confirmed",
            currentActorDecision: "accept",
            acceptanceCount: 2,
          });
          expect(payload.data.relationshipId).toBeTruthy();
          expect(payload.receipt).toMatchObject({
            commandType: "relationship.proposal.decide",
            targetId: proposal.id,
            resultingVersion: proposal.version,
            idempotencyStatus: "not_applicable",
          });
          receipt = payload.receipt;
          acceptedRelationshipId = payload.data.relationshipId;
          await route.fulfill({ response, json: payload });
        },
      );
      await page.getByRole("button", { name: "Confirm request" }).click();
      await expect.poll(() => receipt).not.toBeNull();
      await expect
        .poll(() =>
          page.evaluate(
            () =>
              (window as unknown as { __overviewRequests: number })
                .__overviewRequests,
          ),
        )
        .toBe(1);
      const committed = await db.query<{
        status: string;
        decisions: string;
        relationship_id: string;
      }>(
        `select p.status, (select count(*)::text from relationship_proposal_decisions d where d.proposal_id=p.id and d.decision='accept') as decisions, (select r.id from relationships r where r.established_by_proposal_id=p.id and r.fixture_namespace=p.fixture_namespace) as relationship_id from relationship_proposals p where p.id=$1 and p.fixture_namespace=$2`,
        [proposal.id, namespace],
      );
      expect(committed.rows[0]).toEqual({
        status: "confirmed",
        decisions: "2",
        relationship_id: acceptedRelationshipId,
      });
      expect(decisionPosts).toBe(1);
      if (scenario === "normal") {
        await expect(
          page.getByRole("heading", { name: /You and Maya are linked/ }),
        ).toBeVisible();
        await expect(
          page.getByRole("link", { name: "Reload relationship" }),
        ).toHaveCount(0);
      } else {
        await page.clock.fastForward(10_001);
        await expect(
          page.getByText("You both confirmed this proposal."),
        ).toBeVisible();
        await expect(
          page.getByRole("link", { name: "Reload relationship" }),
        ).toBeVisible();
        await expect(
          page.getByText(
            "Your confirmation was recorded. The current connection status could not be verified",
            { exact: false },
          ),
        ).toBeVisible();
        await expect(
          page.getByRole("heading", { name: /You and Maya are linked/ }),
        ).toHaveCount(0);
        if (scenario === "headers" || scenario === "body") {
          const current = await (
            await daniel.request.get("/api/relationships")
          ).json();
          expect(current.data.proposal.status).toBe("confirmed");
          expect(current.data.lifecycle.id).toBe(acceptedRelationshipId);
          await page.evaluate(
            (payload) =>
              (
                window as unknown as {
                  __releaseOverview: (status: number, payload: unknown) => void;
                }
              ).__releaseOverview(200, payload),
            current,
          );
          await expect
            .poll(() =>
              page.evaluate(
                () =>
                  (window as unknown as { __overviewReleased: boolean })
                    .__overviewReleased,
              ),
            )
            .toBe(true);
          await page.clock.runFor(100);
          await expect(
            page.getByRole("link", { name: "Reload relationship" }),
          ).toBeVisible();
          await expect(
            page.getByRole("heading", { name: /You and Maya are linked/ }),
          ).toHaveCount(0);
        } else {
          if (
            scenario === "headers-unmount-late-401" ||
            scenario === "headers-unmount-late-200"
          ) {
            await page.evaluate(() => {
              (
                window as unknown as { __sameDocument: boolean }
              ).__sameDocument = true;
            });
            await page
              .getByRole("link", { name: "EMORAPY", exact: true })
              .click();
            await expect(page).toHaveURL(/\/home$/);
            expect(
              await page.evaluate(
                () =>
                  (window as unknown as { __sameDocument?: boolean })
                    .__sameDocument,
              ),
            ).toBe(true);
            await page
              .getByRole("textbox", { name: "Start a private chat" })
              .fill("Fictional new Home draft.");
          }
          const lateStatus =
            scenario === "headers-unmount-late-200" ? 200 : 401;
          const latePayload =
            lateStatus === 200
              ? await (await daniel.request.get("/api/relationships")).json()
              : null;
          await page.evaluate(
            ({ status, payload }) =>
              (
                window as unknown as {
                  __releaseOverview: (status: number, payload: unknown) => void;
                }
              ).__releaseOverview(status, payload),
            { status: lateStatus, payload: latePayload },
          );
          await expect
            .poll(() =>
              page.evaluate(
                () =>
                  (window as unknown as { __overviewReleased: boolean })
                    .__overviewReleased,
              ),
            )
            .toBe(true);
          await page.clock.runFor(100);
          if (scenario === "headers-late-401")
            await expect(
              page.getByRole("heading", { name: "Sign in to continue" }),
            ).toBeVisible();
          else
            await expect(
              page.getByRole("textbox", { name: "Start a private chat" }),
            ).toHaveValue("Fictional new Home draft.");
        }
      }
      console.log(
        JSON.stringify({
          scenario,
          confirmed: true,
          decisionPosts,
          overviewRequests: 1,
          linkExists: true,
          observedVirtualWaitSeconds: scenario === "normal" ? 0 : 10,
        }),
      );
    } finally {
      await Promise.all([maya.close(), daniel.close(), db.end()]);
    }
  });
}
