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
  const continuousRoomHistory = window.__historyHarness?.continuousRoomHistory === true;
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  window.__historyHarness.unmountPanel = () => setVisible(false);
  return visible ? <SharedLongHistoryPanel roomId="room" caseId="case" actorUserId="${actor}"
    {...(continuousRoomHistory ? { continuousRoomHistory: true } : {})}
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
  "initial-headers",
  "initial-body",
  "refresh-headers",
  "refresh-body",
  "late-401",
  "late-410",
  "late-423",
  "late-423-other",
  "unmount-401",
  "unmount-423",
  "panel-unmount-401",
  "panel-unmount-423",
  "normal-403",
  "normal-null",
  "normal-200",
  "continuous-empty",
  "initial-continuous-existing",
] as const) {
  test(`[ACTIVE-079] controlled history read ${mode}`, async ({ page }) => {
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
          path: string;
          body: string | null;
        }>;
        __release(status: number): void;
        __historyHarness: { continuousRoomHistory: boolean };
      };
      w.__requests = [];
      w.__historyHarness = {
        continuousRoomHistory:
          selected === "continuous-empty" ||
          selected === "initial-continuous-existing",
      };
      const charter = {
        id: "00000000-0000-4000-8000-000000000003",
        version: 1,
        status: "effective",
        authorityState: "current",
        proposalHash: "fictionalhash",
        prospectiveStartSequence: null,
        retrospectiveRange: {
          fromSequence: 1,
          throughSequence: 2,
          sourceCount: 2,
        },
        capabilityRevision: 1,
        expiresAt: "2030-12-01T00:00:00.000Z",
        reviewAt: null,
        reviewDue: false,
        createdAt: "2026-01-01T00:00:00.000Z",
        effectiveAt: "2026-01-01T00:00:00.000Z",
        endedAt: null,
        participants: [
          {
            userId: "00000000-0000-4000-8000-000000000001",
            displayName: "Maya",
            isCurrentUser: true,
            participantSlot: "participant_slot_1",
            decision: "approve",
            decidedAt: "2026-01-01T00:00:00.000Z",
          },
          {
            userId: "00000000-0000-4000-8000-000000000002",
            displayName: "Daniel",
            isCurrentUser: false,
            participantSlot: "participant_slot_2",
            decision: "approve",
            decidedAt: "2026-01-01T00:00:00.000Z",
          },
        ],
      };
      const hasExistingPermission = selected === "initial-continuous-existing";
      const result = {
        data: {
          caseId: "case",
          roomId: "room",
          sourceBoundary: {
            included: "human_room_messages",
            privateSourcesIncluded: false,
            historicalFacilitatorMessagesIncluded: false,
            opaqueContinuityIncluded: false,
          },
          currentCharter: hasExistingPermission ? charter : null,
          availableActions: hasExistingPermission ? ["withdraw"] : ["propose"],
        },
      };
      const withdrawnResult = {
        data: {
          ...result.data,
          currentCharter: {
            ...charter,
            version: 2,
            status: "withdrawn",
            endedAt: "2026-01-02T00:00:00.000Z",
          },
          availableActions: [],
        },
        receipt: {
          operationId: "00000000-0000-4000-8000-000000000004",
          commandType: "room.shared_long_history_charter.withdraw",
          targetId: charter.id,
          resultingVersion: 2,
          idempotencyStatus: "created",
          committedAt: "2026-01-02T00:00:00.000Z",
        },
      };
      window.fetch = (input, init) => {
        const requestPath =
          input instanceof Request ? input.url : String(input);
        w.__requests.push({
          method: init?.method ?? "GET",
          actor: new Headers(init?.headers).get("X-Emorapy-Expected-Principal"),
          path: new URL(requestPath, window.location.href).pathname,
          body: typeof init?.body === "string" ? init.body : null,
        });
        if (init?.method === "POST")
          return Promise.resolve(Response.json(withdrawnResult));
        const controlled = selected.startsWith("initial-")
          ? w.__requests.length === 1
          : w.__requests.length === 2;
        if (
          !controlled ||
          selected === "normal-200" ||
          selected === "continuous-empty" ||
          selected === "initial-continuous-existing"
        )
          return Promise.resolve(Response.json(result));
        if (selected === "normal-403")
          return Promise.resolve(
            Response.json({ error: { code: "forbidden" } }, { status: 403 }),
          );
        if (selected === "normal-null")
          return Promise.resolve(Response.json(null));
        if (
          selected.endsWith("body") ||
          selected === "late-410" ||
          selected.includes("423")
        ) {
          const status =
            selected === "late-410"
              ? 410
              : selected.includes("423")
                ? 423
                : 200;
          return Promise.resolve(
            new Response(
              new ReadableStream({
                start(controller) {
                  w.__release = () => {
                    const payload =
                      status === 200
                        ? result
                        : {
                            error: {
                              code:
                                status === 410
                                  ? "case_closed"
                                  : selected === "late-423-other"
                                    ? "other"
                                    : "relationship_paused",
                            },
                          };
                    controller.enqueue(
                      new TextEncoder().encode(JSON.stringify(payload)),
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
                : Response.json(result),
            );
        });
      };
    }, mode);
    await page.addScriptTag({ content: script });
    await page.clock.fastForward(1);
    const panel = page.getByLabel("Shared long-history authority");
    if (!mode.startsWith("initial-")) {
      await expect(
        panel.getByRole("button", { name: "Refresh long-history authority" }),
      ).toBeVisible();
      await panel
        .getByRole("button", { name: "Refresh long-history authority" })
        .click();
    }
    if (mode === "continuous-empty") {
      await expect(panel).toContainText(
        "No specific message permissions have been set.",
      );
      await expect(
        panel.getByRole("button", { name: "Propose future shared history" }),
      ).toHaveCount(0);
    } else if (mode === "initial-continuous-existing") {
      await expect(panel).toContainText("Status: effective");
      await expect(
        panel.getByRole("button", { name: "Withdraw this permission" }),
      ).toBeVisible();
      await expect(
        panel.getByRole("button", { name: "Propose future shared history" }),
      ).toHaveCount(0);
      await panel
        .getByRole("button", { name: "Withdraw this permission" })
        .click();
      await expect(panel).toContainText("Long-history authority updated.");
      await expect(panel).toContainText("Status: withdrawn");
      await expect(
        panel.getByRole("button", { name: "Withdraw this permission" }),
      ).toHaveCount(0);
    } else if (mode === "normal-200") {
      await expect(
        panel.getByRole("button", { name: "Refresh long-history authority" }),
      ).toBeVisible();
      await expect(panel).toContainText(
        "No long-history authority exists. A proposal applies prospectively only.",
      );
      await expect(
        panel.getByRole("button", { name: "Propose future shared history" }),
      ).toBeVisible();
    } else if (mode === "normal-403" || mode === "normal-null") {
      await expect(panel).toContainText(
        "Reload this Room to check the current long-history authority.",
      );
    } else {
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
      await expect(panel).toContainText(
        "Reload this Room to check the current long-history authority.",
      );
      await expect(
        panel.getByRole("button", { name: "Refresh long-history authority" }),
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
      await page.evaluate(
        async (status) => {
          (window as unknown as { __release(status: number): void }).__release(
            status,
          );
          await new Promise<void>((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
          );
        },
        mode.endsWith("401") ? 401 : 200,
      );
      if (mode === "late-401" || mode === "panel-unmount-401")
        await expect(page.getByText("Session denied")).toBeVisible();
      else if (
        mode === "late-410" ||
        mode === "late-423" ||
        mode === "panel-unmount-423"
      )
        await expect(page.getByText("Room denied")).toBeVisible();
      else {
        await expect(page.getByText("Session denied")).toHaveCount(0);
        await expect(page.getByText("Room denied")).toHaveCount(0);
        if (!mode.startsWith("unmount"))
          await expect(panel).toContainText(
            "Reload this Room to check the current long-history authority.",
          );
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
              path: string;
              body: string | null;
            }>;
          }
        ).__requests,
    );
    expect(requests).toHaveLength(
      mode === "initial-continuous-existing"
        ? 2
        : mode.startsWith("initial-")
          ? 1
          : 2,
    );
    expect(requests.every((request) => request.actor === actor)).toBe(true);
    if (mode === "initial-continuous-existing") {
      expect(requests[0]?.method).toBe("GET");
      expect(requests[1]).toMatchObject({
        method: "POST",
        path: "/api/rooms/room/long-history-charters/1/withdrawals",
      });
      expect(JSON.parse(requests[1]?.body ?? "{}")).toEqual({
        proposalHash: "fictionalhash",
        expectedCapabilityRevision: 1,
      });
    } else {
      expect(requests.every((request) => request.method === "GET")).toBe(true);
    }
  });
}
