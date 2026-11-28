import { createRequire } from "node:module";
import path from "node:path";
import { expect, test } from "@playwright/test";

type Builder = {
  build(
    options: Record<string, unknown>,
  ): Promise<{ outputFiles: Array<{ text: string }> }>;
};
type BuildPlugin = {
  onResolve(
    options: { filter: RegExp },
    callback: (args: { path: string }) => { path: string; namespace: string },
  ): void;
  onLoad(
    options: { filter: RegExp; namespace: string },
    callback: () => { contents: string; loader: "js" },
  ): void;
};
const fromProject = createRequire(path.join(process.cwd(), "package.json"));
const esbuild = createRequire(fromProject.resolve("tsx"))("esbuild") as Builder;
const actor = "00000000-0000-4000-8000-000000000001";
const fixture = String.raw`
import React, { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { SharedLongHistoryPanel } from "@/features/room/shared-long-history-panel";
const authority = () => "current";
function Room({ onDenial }) {
  const [visible, setVisible] = useState(true);
  const mounted = useRef(false);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  window.__historyHarness.unmountPanel = () => setVisible(false);
  return visible ? <SharedLongHistoryPanel roomId="room" caseId="case" actorUserId="${actor}"
    getAuthorityToken={authority} onAccessDenied={() => { if (mounted.current) onDenial("Room denied"); }}
    onSessionDenied={() => { if (mounted.current) onDenial("Session denied"); }} /> : <p>Replacement panel</p>;
}
function Harness() {
  const [roomVisible, setRoomVisible] = useState(true);
  const [denial, setDenial] = useState("");
  window.__historyHarness = { ...window.__historyHarness, unmountRoom: () => setRoomVisible(false) };
  return <main><label>Room draft<textarea defaultValue="fictional draft" /></label>
    <p>{denial}</p>{roomVisible ? <Room onDenial={setDenial} /> : <p>Replacement room</p>}
  </main>;
}
createRoot(document.getElementById("root")).render(<Harness />);
`;
const plugin = {
  name: "history-component-css",
  setup(build: BuildPlugin) {
    build.onResolve({ filter: /\.css$/ }, ({ path: cssPath }) => ({
      path: cssPath,
      namespace: "fixture-css",
    }));
    build.onLoad({ filter: /.*/, namespace: "fixture-css" }, () => ({
      contents:
        "export default new Proxy({}, { get: (_, key) => String(key) });",
      loader: "js",
    }));
  },
};
async function bundle() {
  const result = await esbuild.build({
    stdin: {
      contents: fixture,
      resolveDir: process.cwd(),
      sourcefile: "history.fixture.tsx",
      loader: "tsx",
    },
    alias: { "@": path.join(process.cwd(), "src") },
    bundle: true,
    define: { "process.env.NODE_ENV": '"development"' },
    format: "iife",
    jsx: "automatic",
    platform: "browser",
    plugins: [plugin],
    target: "es2022",
    write: false,
  });
  const script = result.outputFiles[0]?.text;
  if (!script) throw new Error("No component bundle");
  return script;
}

for (const mode of [
  "headers",
  "body",
  "408",
  "429",
  "late-401",
  "late-410",
  "late-423",
  "panel-unmount-401",
  "room-unmount-423",
  "403",
  "404",
  "200",
] as const) {
  test(`[ACTIVE-079] controlled history command ${mode}`, async ({ page }) => {
    const script = await bundle();
    await page.clock.install();
    await page.route("https://history.fixture.test/", (route) =>
      route.fulfill({
        status: 200,
        contentType: "text/html",
        body: '<!doctype html><html><body><div id="root"></div></body></html>',
      }),
    );
    await page.goto("https://history.fixture.test/");
    await page.evaluate((selected) => {
      const w = window as unknown as {
        __requests: Array<{
          method: string;
          actor: string | null;
          key: string | null;
        }>;
        __release(status: number): void;
      };
      w.__requests = [];
      const boundary = {
        included: "human_room_messages",
        privateSourcesIncluded: false,
        historicalFacilitatorMessagesIncluded: false,
        opaqueContinuityIncluded: false,
      };
      const read = {
        data: {
          caseId: "case",
          roomId: "room",
          sourceBoundary: boundary,
          currentCharter: null,
          availableActions: ["propose"],
        },
      };
      const charter = {
        id: "00000000-0000-4000-8000-000000000003",
        version: 1,
        status: "pending",
        authorityState: "current",
        proposalHash: "fictionalhash",
        prospectiveStartSequence: null,
        retrospectiveRange: null,
        capabilityRevision: 1,
        expiresAt: "2030-12-01T00:00:00.000Z",
        reviewAt: null,
        reviewDue: false,
        createdAt: "2026-01-01T00:00:00.000Z",
        effectiveAt: null,
        endedAt: null,
        participants: [
          {
            userId: "00000000-0000-4000-8000-000000000001",
            displayName: "Maya",
            isCurrentUser: true,
            participantSlot: "participant_slot_1",
            decision: null,
            decidedAt: null,
          },
        ],
      };
      const success = {
        data: { ...read.data, currentCharter: charter, availableActions: [] },
        receipt: {
          operationId: "00000000-0000-4000-8000-000000000004",
          commandType: "room.shared_long_history_charter.propose",
          targetId: charter.id,
          resultingVersion: 1,
          idempotencyStatus: "created",
          committedAt: "2026-01-01T00:00:00.000Z",
        },
      };
      window.fetch = (_input, init) => {
        const headers = new Headers(init?.headers);
        const method = init?.method ?? "GET";
        w.__requests.push({
          method,
          actor: headers.get("X-Emorapy-Expected-Principal"),
          key: headers.get("Idempotency-Key"),
        });
        if (method === "GET") return Promise.resolve(Response.json(read));
        if (["408", "429", "403", "404"].includes(selected))
          return Promise.resolve(
            Response.json(
              {
                error: {
                  code:
                    selected === "429"
                      ? "rate_limited"
                      : selected === "408"
                        ? "invalid_request"
                        : selected === "403"
                          ? "forbidden"
                          : "not_found",
                  message: "Fictional failure",
                },
              },
              { status: Number(selected) },
            ),
          );
        if (selected === "200") return Promise.resolve(Response.json(success));
        if (
          selected === "body" ||
          selected === "late-410" ||
          selected.endsWith("423")
        ) {
          const status =
            selected === "late-410"
              ? 410
              : selected.endsWith("423")
                ? 423
                : 200;
          return Promise.resolve(
            new Response(
              new ReadableStream({
                start(controller) {
                  w.__release = () => {
                    const value =
                      status === 200
                        ? success
                        : {
                            error: {
                              code:
                                status === 410
                                  ? "case_closed"
                                  : "relationship_paused",
                            },
                          };
                    controller.enqueue(
                      new TextEncoder().encode(JSON.stringify(value)),
                    );
                    controller.close();
                  };
                },
              }),
              { status, headers: { "Content-Type": "application/json" } },
            ),
          );
        }
        return new Promise<Response>((resolve) => {
          w.__release = (status) =>
            resolve(
              status === 401
                ? new Response(null, { status })
                : Response.json(success),
            );
        });
      };
    }, mode);
    await page.addScriptTag({ content: script });
    await page.clock.fastForward(1);
    const panel = page.getByLabel("Shared long-history authority");
    await panel
      .getByRole("button", { name: "Propose future shared history" })
      .click();
    if (mode === "200") {
      await expect(panel).toContainText("Long-history authority updated.");
    } else {
      if (!["408", "429", "403", "404"].includes(mode)) {
        await expect
          .poll(() =>
            page.evaluate(
              () =>
                typeof (window as unknown as { __release?: () => void })
                  .__release,
            ),
          )
          .toBe("function");
        await page.clock.fastForward(10_001);
      }
      await expect(panel).toContainText(
        "The long-history change may have been saved.",
      );
      await expect(panel).toContainText(
        "The earlier request may still complete after you reload.",
      );
      await expect(
        panel.getByRole("link", { name: "Reload Room" }),
      ).toBeVisible();
      await expect(
        panel.getByRole("button", { name: "Propose future shared history" }),
      ).toHaveCount(0);
      if (mode.includes("unmount")) {
        await page.evaluate(
          (panelOnly) =>
            (
              window as unknown as {
                __historyHarness: { unmountPanel(): void; unmountRoom(): void };
              }
            ).__historyHarness[panelOnly ? "unmountPanel" : "unmountRoom"](),
          mode.startsWith("panel-"),
        );
        await expect(
          page.getByText(
            mode.startsWith("panel-")
              ? "Replacement panel"
              : "Replacement room",
          ),
        ).toBeVisible();
      }
      if (!["408", "429", "403", "404"].includes(mode)) {
        await page.evaluate(
          async (status) => {
            (
              window as unknown as { __release(status: number): void }
            ).__release(status);
            await new Promise<void>((resolve) =>
              requestAnimationFrame(() =>
                requestAnimationFrame(() => resolve()),
              ),
            );
          },
          mode.endsWith("401") ? 401 : 200,
        );
        if (mode === "late-401" || mode === "panel-unmount-401")
          await expect(page.getByText("Session denied")).toBeVisible();
        else if (mode === "late-410" || mode === "late-423")
          await expect(page.getByText("Room denied")).toBeVisible();
        else {
          await expect(page.getByText("Session denied")).toHaveCount(0);
          await expect(page.getByText("Room denied")).toHaveCount(0);
          if (!mode.includes("unmount"))
            await expect(panel).toContainText(
              "The long-history change may have been saved.",
            );
        }
      }
    }
    await expect(page.getByLabel("Room draft")).toHaveValue("fictional draft");
    const requests = await page.evaluate(
      () =>
        (
          window as unknown as {
            __requests: Array<{
              method: string;
              actor: string | null;
              key: string | null;
            }>;
          }
        ).__requests,
    );
    expect(requests).toHaveLength(2);
    expect(requests[0]?.method).toBe("GET");
    expect(requests[1]?.method).toBe("POST");
    expect(requests.every((request) => request.actor === actor)).toBe(true);
    expect(requests[1]?.key).toMatch(/^long_history_/);
  });
}
