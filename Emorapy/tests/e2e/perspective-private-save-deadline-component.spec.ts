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
import { PerspectiveExchangeCard } from "@/features/room/perspective-exchange-card";
const authority = () => "current";
const actor = "${actor}";
const exchange = { id: "exchange", status: window.__decisionMode ? "offered" : "active", proposalVersion: 1, stateVersion: 1, currentStep: "perspective", currentTurnUserId: actor, currentStepLabel: "Perspective", actorDecision: null, privateDraft: null, rules: { purpose: "Fictional purpose", sequence: [], visibility: "Private", exitBoundary: "Leave", effect: "None" }, entries: [], availableActions: ["submit_perspective"] };
const room = { caseId: "case", roomId: "room", roomVersion: 1, availableActions: [], perspectiveExchange: exchange };
function Room({ onDenial }) {
  const [visible, setVisible] = useState(true);
  const mounted = useRef(false);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  window.__exchangeHarness.unmountPanel = () => setVisible(false);
  return visible ? <PerspectiveExchangeCard room={room} currentUserId={actor} getAuthorityToken={authority}
    loadRoom={async () => { window.__readbacks++; return room; }} replaceRoom={() => true}
    onAccessDenied={() => { if (mounted.current) onDenial("Room denied"); }}
    onSessionDenied={() => { if (mounted.current) onDenial("Session denied"); }} /> : <p>Replacement panel</p>;
}
function Harness() {
  const [roomVisible, setRoomVisible] = useState(true);
  const [denial, setDenial] = useState("");
  window.__exchangeHarness = { ...window.__exchangeHarness, unmountRoom: () => setRoomVisible(false) };
  return <main><label>Room draft<textarea defaultValue="fictional human draft" /></label>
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
  "429",
  "408",
  "late-401",
  "late-410",
  "late-423",
  "panel-unmount-401",
  "room-unmount-423",
  "normal-403",
  "normal-200",
  "decision-headers",
  "decision-200",
] as const) {
  test(`[ACTIVE-080] controlled Exchange command ${mode}`, async ({ page }) => {
    const script = await bundle();
    await page.clock.install();
    await page.route("https://exchange.fixture.test/", (route) =>
      route.fulfill({
        status: 200,
        contentType: "text/html",
        body: '<!doctype html><html><body><div id="root"></div></body></html>',
      }),
    );
    await page.goto("https://exchange.fixture.test/");
    await page.evaluate((selected) => {
      const w = window as unknown as {
        __decisionMode: boolean;
        __requests: Array<{
          actor: string | null;
          key: string | null;
          method: string;
          body: string;
        }>;
        __release(status: number): void;
        __readbacks: number;
      };
      w.__decisionMode = selected.startsWith("decision-");
      w.__requests = [];
      w.__readbacks = 0;
      const result = {
        data: { id: "exchange" },
        receipt: {
          commandType: w.__decisionMode
            ? "perspective_exchange.decide"
            : "perspective_exchange.draft.save",
          targetId: "exchange",
          operationId: "operation",
          resultingVersion: 1,
          idempotencyStatus: "created",
        },
      };
      window.fetch = (_input, init) => {
        const headers = new Headers(init?.headers);
        w.__requests.push({
          method: init?.method ?? "GET",
          actor: headers.get("X-Emorapy-Expected-Principal"),
          key: headers.get("Idempotency-Key"),
          body: String(init?.body),
        });
        if (selected === "decision-200")
          return Promise.resolve(Response.json(result));
        if (
          selected === "normal-403" ||
          selected === "429" ||
          selected === "408"
        )
          return Promise.resolve(
            Response.json(
              {
                error: {
                  code:
                    selected === "normal-403" ? "forbidden" : "rate_limited",
                  message: "Fictional rejection",
                },
              },
              { status: selected === "normal-403" ? 403 : Number(selected) },
            ),
          );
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
                        ? result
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
                : Response.json(result),
            );
        });
      };
    }, mode);
    await page.addScriptTag({ content: script });
    if (mode.startsWith("decision-"))
      await page.getByRole("button", { name: "Accept privately" }).click();
    else {
      const field = page.getByLabel("Draft your perspective");
      await field.fill("fictional private draft A");
      await page.getByRole("button", { name: "Save private draft" }).click();
      if (!["normal-403", "408", "429"].includes(mode))
        await field.fill("fictional later draft B");
    }
    if (mode === "normal-200") {
      await page.evaluate(() =>
        (window as unknown as { __release(status: number): void }).__release(
          200,
        ),
      );
      await expect(page.getByLabel("Draft your perspective")).toHaveValue(
        "fictional later draft B",
      );
      await expect(
        page.getByText(
          "Your earlier private draft was saved. Your newer edits are not saved yet.",
        ),
      ).toBeVisible();
    } else if (mode === "decision-200")
      await expect(
        page.getByText(/Your acceptance was saved separately/),
      ).toBeVisible();
    else if (mode === "normal-403")
      await expect(page.getByText("Fictional rejection")).toBeVisible();
    else {
      if (mode !== "408" && mode !== "429") {
        await expect
          .poll(() =>
            page.evaluate(
              () =>
                typeof (window as unknown as { __release?: () => void })
                  .__release,
            ),
          )
          .toBe("function");
        if (!mode.startsWith("decision-"))
          await expect(page.getByLabel("Draft your perspective")).toHaveValue(
            "fictional later draft B",
          );
        await page.clock.fastForward(10_001);
      }
      const hold = page.getByLabel("Perspective Exchange", { exact: true });
      await expect(hold).toContainText(
        "The exchange change may have been saved.",
      );
      await expect(hold).toContainText("Unsaved tool drafts may be lost.");
      await expect(hold).toContainText(
        "The earlier request may still complete after reload.",
      );
      await expect(
        hold.getByRole("link", { name: "Reload Room" }),
      ).toBeVisible();
      if (mode.includes("unmount")) {
        await page.evaluate(
          (panelOnly) =>
            (
              window as unknown as {
                __exchangeHarness: {
                  unmountPanel(): void;
                  unmountRoom(): void;
                };
              }
            ).__exchangeHarness[panelOnly ? "unmountPanel" : "unmountRoom"](),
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
      if (mode !== "408" && mode !== "429") {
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
            await expect(hold).toContainText(
              "The exchange change may have been saved.",
            );
        }
      }
    }
    await expect(page.getByLabel("Room draft")).toHaveValue(
      "fictional human draft",
    );
    const result = await page.evaluate(() => {
      const w = window as unknown as {
        __requests: Array<{
          actor: string | null;
          key: string | null;
          method: string;
          body: string;
        }>;
        __readbacks: number;
      };
      return { requests: w.__requests, readbacks: w.__readbacks };
    });
    expect(result.requests).toHaveLength(1);
    expect(result.requests[0]).toMatchObject({ method: "POST", actor });
    expect(result.requests[0]?.key).toMatch(/^perspective_exchange_/);
    if (!mode.startsWith("decision-"))
      expect(JSON.parse(result.requests[0]!.body).exactText).toBe(
        "fictional private draft A",
      );
    expect(result.readbacks).toBe(mode.endsWith("200") ? 1 : 0);
  });
}
