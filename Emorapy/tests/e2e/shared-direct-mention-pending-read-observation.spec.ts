import { expect, test } from "@playwright/test";
import {
  createActiveRoom,
  enableMention,
  startSession,
} from "./support/active-room";

for (const phase of ["headers", "body"] as const) {
  for (const scenario of phase === "headers"
    ? ([
        "timeout",
        "new-mention",
        "late-success",
        "late-401",
        "late-401-unmount",
        "late-redirect",
        "late-redirect-unmount",
      ] as const)
    : (["timeout", "late-success"] as const)) {
    test(`[ACTIVE-067] Direct Mention ${phase}: ${scenario}`, async ({
      browser,
      baseURL,
    }) => {
      test.setTimeout(30_000);
      if (
        !baseURL ||
        process.env.APP_ENV !== "test" ||
        process.env.MODEL_PROVIDER !== "fake"
      )
        throw new Error("isolated fictional fake required");
      const maya = await browser.newContext({ baseURL });
      const daniel = await browser.newContext({ baseURL });
      const page = await maya.newPage();
      const other = await daniel.newPage();
      try {
        await Promise.all([
          startSession(page, "Maya"),
          startSession(other, "Daniel"),
        ]);
        const identity = `mention_hold_${phase}_${Date.now()}`;
        const { caseId } = await createActiveRoom(maya, daniel, identity);
        const roomId = await enableMention(maya, daniel, caseId, identity);
        console.log("fictional room ready");
        await page.addInitScript(
          ({ phase, caseId }) => {
            class HeldEventSource extends EventTarget {
              static OPEN = 1;
              readyState = 0;
              onopen: ((event: Event) => void) | null = null;
              onerror = null;
              constructor() {
                super();
                queueMicrotask(() => {
                  if (this.readyState !== 2) {
                    this.readyState = 1;
                    this.onopen?.(new Event("open"));
                  }
                });
              }
              close() {
                this.readyState = 2;
              }
            }
            Object.defineProperty(window, "EventSource", {
              value: HeldEventSource,
            });
            const originalFetch = window.fetch;
            const state = window as unknown as {
              __heldMentionPosts: number;
              __heldMentionHeaders: string[];
              __heldMentionBodies: string[];
              __releaseMention: (status: number, payload: unknown) => void;
              __mentionReleased: boolean;
            };
            state.__heldMentionPosts = 0;
            state.__heldMentionHeaders = [];
            state.__heldMentionBodies = [];
            window.fetch = (input, init) => {
              const url =
                typeof input === "string"
                  ? input
                  : input instanceof URL
                    ? input.toString()
                    : input.url;
              if (
                url === `/api/cases/${caseId}/interventions` &&
                init?.method === "POST"
              ) {
                state.__heldMentionPosts++;
                state.__heldMentionHeaders.push(
                  new Headers(init.headers).get(
                    "X-Emorapy-Expected-Principal",
                  ) ?? "",
                );
                state.__heldMentionBodies.push(String(init.body));
                if (phase === "headers")
                  return new Promise<Response>((resolve) => {
                    state.__releaseMention = (status, payload) => {
                      const response =
                        status === 401
                          ? new Response(null, { status: 401 })
                          : Response.json(payload);
                      if (status === 302)
                        Object.defineProperty(response, "redirected", {
                          value: true,
                        });
                      resolve(response);
                      state.__mentionReleased = true;
                    };
                  });
                return Promise.resolve(
                  new Response(
                    new ReadableStream({
                      start(controller) {
                        state.__releaseMention = (_status, payload) => {
                          controller.enqueue(
                            new TextEncoder().encode(JSON.stringify(payload)),
                          );
                          controller.close();
                          state.__mentionReleased = true;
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
          },
          { phase, caseId },
        );
        await page.goto(`/rooms/${roomId}`);
        console.log("room loaded");
        await page.clock.install();
        const first = "@Emorapy, consider these fictional alternatives.";
        await page.getByLabel("Message the room").fill(first);
        await page.getByRole("button", { name: "@ Emorapy" }).click();
        await page.getByRole("button", { name: "Send message" }).click();
        console.log("mention send clicked");
        await expect
          .poll(() =>
            page.evaluate(
              () =>
                (window as unknown as { __heldMentionPosts: number })
                  .__heldMentionPosts,
            ),
          )
          .toBe(1);
        await expect(page.getByText(first, { exact: true })).toBeVisible();
        const draft = "A fictional human message while AI is held.";
        await page.getByLabel("Message the room").fill(draft);
        console.log("mention pending and draft entered");
        await page.clock.fastForward(10_001);
        if (scenario === "timeout") {
          await expect(
            page.locator('[data-ai-request-status="unconfirmed"]'),
          ).toBeVisible();
          await expect(
            page.getByText("Emorapy is preparing a reply.", { exact: true }),
          ).toHaveCount(0);
          await page
            .getByRole("button", { name: "Check AI response", exact: true })
            .click();
          await expect(
            page.getByRole("button", { name: "Resume AI response" }),
          ).toHaveCount(0);
          expect(
            await page.evaluate(
              () =>
                (window as unknown as { __heldMentionPosts: number })
                  .__heldMentionPosts,
            ),
          ).toBe(1);
        }
        await expect(page.getByLabel("Message the room")).toHaveValue(draft);
        await page.getByRole("button", { name: "Send message" }).click();
        console.log("ordinary message send clicked");
        await expect(
          page
            .getByLabel("Room messages", { exact: true })
            .getByText(draft, { exact: true }),
        ).toBeVisible();
        const laterDraft = "A separate fictional unsent human draft.";
        await page.getByLabel("Message the room").fill(laterDraft);
        await expect(page.getByLabel("Message the room")).toHaveValue(
          laterDraft,
        );
        if (scenario === "new-mention") {
          await page
            .getByLabel("Message the room")
            .fill("@Emorapy, a different fictional request.");
          await page.getByRole("button", { name: "@ Emorapy" }).click();
          await page.getByRole("button", { name: "Send message" }).click();
          await expect
            .poll(() =>
              page.evaluate(
                () =>
                  (window as unknown as { __heldMentionPosts: number })
                    .__heldMentionPosts,
              ),
            )
            .toBe(2);
          const bodies = await page.evaluate(() =>
            (
              window as unknown as { __heldMentionBodies: string[] }
            ).__heldMentionBodies.map((body) => JSON.parse(body)),
          );
          expect(bodies[0].directMentionMessageId).not.toBe(
            bodies[1].directMentionMessageId,
          );
        }
        if (scenario === "late-success") {
          const current = (
            await (await maya.request.get(`/api/rooms/${roomId}`)).json()
          ).data;
          const payload = {
            data: {
              roomVersion: current.roomVersion + 1,
              message: {
                id: "00000000-0000-4000-8000-000000000099",
                authorType: "shared_facilitator",
                authorUserId: null,
                authorDisplayName: "Shared Facilitator",
                authorAvatarKey: "emorapy",
                isCurrentUser: false,
                messageType: "facilitator_intervention",
                text: "Fictional late old AI reply.",
                status: "saved",
                version: 1,
                createdAt: new Date().toISOString(),
                intervention: {
                  id: "00000000-0000-4000-8000-000000000098",
                  triggerId: "explicit_mention",
                  triggerLabel: "Requested",
                  charterRuleId: "direct_mention_v1",
                  charterVersion: 2,
                  charterMode: "mention",
                  timing: "direct_request",
                  requestedByDisplayName: "Maya",
                  outputType: "reflection",
                  rationale: "fictional",
                  sources: [],
                  contextBoundary: "fictional",
                  uncertainties: [],
                  proposedSummary: null,
                  moduleOffer: null,
                },
              },
            },
          };
          await page.evaluate(
            (payload) =>
              (
                window as unknown as {
                  __releaseMention: (status: number, payload: unknown) => void;
                }
              ).__releaseMention(200, payload),
            payload,
          );
          await expect
            .poll(() =>
              page.evaluate(
                () =>
                  (window as unknown as { __mentionReleased: boolean })
                    .__mentionReleased,
              ),
            )
            .toBe(true);
          await page.clock.runFor(100);
          await expect(
            page.getByText("Fictional late old AI reply."),
          ).toHaveCount(0);
          await expect(page.getByLabel("Message the room")).toHaveValue(
            laterDraft,
          );
        }
        if (
          scenario === "late-401" ||
          scenario === "late-401-unmount" ||
          scenario === "late-redirect" ||
          scenario === "late-redirect-unmount"
        ) {
          if (scenario.endsWith("unmount")) {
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
          await page.evaluate(
            (status) =>
              (
                window as unknown as {
                  __releaseMention: (status: number, payload: unknown) => void;
                }
              ).__releaseMention(status, null),
            scenario.startsWith("late-401") ? 401 : 302,
          );
          await expect
            .poll(() =>
              page.evaluate(
                () =>
                  (window as unknown as { __mentionReleased: boolean })
                    .__mentionReleased,
              ),
            )
            .toBe(true);
          await page.clock.runFor(100);
          if (!scenario.endsWith("unmount"))
            await expect(
              page.getByRole("heading", {
                name: "Reload this room to continue.",
              }),
            ).toBeVisible();
          else
            await expect(
              page.getByRole("textbox", { name: "Start a private chat" }),
            ).toHaveValue("Fictional new Home draft.");
        }
        expect(
          await page.evaluate(
            () =>
              (window as unknown as { __heldMentionPosts: number })
                .__heldMentionPosts,
          ),
        ).toBe(scenario === "new-mention" ? 2 : 1);
        console.log(
          JSON.stringify({
            phase,
            scenario,
            heldAiPosts: scenario === "new-mention" ? 2 : 1,
            ordinaryHumanSent: true,
            observedVirtualWaitSeconds: 10,
          }),
        );
      } finally {
        await Promise.all([maya.close(), daniel.close()]);
      }
    });
  }
}
