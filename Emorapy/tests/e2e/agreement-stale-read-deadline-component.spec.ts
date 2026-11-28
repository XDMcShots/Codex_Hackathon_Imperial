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
import { AgreementCard } from "@/features/room/agreement-card";
const authority = () => "current";
const actor = "${actor}";
const pending = { version: 1, exactText: "Fictional terms", purpose: "Fictional purpose", responsibility: { details: ["Together"] }, trigger: "Trigger", expectedAction: "Action", exceptions: [], fallback: "Fallback", reviewCondition: "Review", unresolvedItems: [], actorDecision: null, authorKind: "human" };
const room = { caseId: "case", roomId: "room", roomVersion: 1, charter: { version: 1 }, participants: [{ id: actor, isCurrentUser: true, displayName: "Maya" }], sharedFrame: { id: "frame", version: 1, manifestHash: "hash" }, aiOperations: { agreementDraft: { state: "unavailable", recoveryDisposition: "none" } }, availableActions: window.__proposalMode ? ["propose_agreement"] : [], agreement: window.__proposalMode ? null : { id: "agreement", latestVersion: 1, pending, active: null, latestUnresolved: null } };
function Room({ onDenial }) {
  const [visible, setVisible] = useState(true);
  const mounted = useRef(false);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  window.__agreementHarness.unmountPanel = () => setVisible(false);
  return visible ? <AgreementCard room={room} currentUserId={actor} getAuthorityToken={authority}
    loadRoom={async () => {
      window.__readbacks++;
      const response = await fetch("/api/rooms/room", { headers: { "X-Emorapy-Expected-Principal": actor } });
      if (response.status === 401) { if (mounted.current) onDenial("Session denied"); throw new Error("denied"); }
      if (!response.ok) {
        const value = await response.json();
        if (mounted.current && (response.status === 403 || response.status === 404 || ["case_closed", "relationship_paused"].includes(value.error?.code))) onDenial("Room denied");
        throw new Error("read failed");
      }
      return (await response.json()).data;
    }} replaceRoom={() => { window.__replacements++; return !window.__rejectReplace; }}
    onAccessDenied={() => { if (mounted.current) onDenial("Room denied"); }}
    onSessionDenied={() => { if (mounted.current) onDenial("Session denied"); }} /> : <p>Replacement panel</p>;
}
function Harness() {
  const [roomVisible, setRoomVisible] = useState(true);
  const [denial, setDenial] = useState("");
  window.__agreementHarness = { ...window.__agreementHarness, unmountRoom: () => setRoomVisible(false) };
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
  "failure",
  "replace-false",
  "late-401",
  "late-410",
  "late-423",
  "panel-unmount-401",
  "room-unmount-423",
  "normal-200",
] as const) {
  test(`[ACTIVE-081] controlled stale read ${mode}`, async ({ page }) => {
    const script = await bundle();
    await page.clock.install();
    await page.route("https://agreement.fixture.test/", (route) =>
      route.fulfill({
        status: 200,
        contentType: "text/html",
        body: '<!doctype html><html><body><div id="root"></div></body></html>',
      }),
    );
    await page.goto("https://agreement.fixture.test/");
    await page.evaluate((selected) => {
      const w = window as unknown as {
        __proposalMode: boolean;
        __requests: Array<{ method: string; actor: string | null }>;
        __release(status: number): void;
        __readbacks: number;
        __replacements: number;
        __rejectReplace: boolean;
      };
      w.__proposalMode = false;
      w.__requests = [];
      w.__readbacks = 0;
      w.__replacements = 0;
      w.__rejectReplace = selected === "replace-false";
      window.fetch = (_input, init) => {
        const method = init?.method ?? "GET";
        w.__requests.push({
          method,
          actor: new Headers(init?.headers).get("X-Emorapy-Expected-Principal"),
        });
        if (method === "POST")
          return Promise.resolve(
            Response.json(
              { error: { code: "stale_version" } },
              { status: 409 },
            ),
          );
        const data = { data: { caseId: "case", roomId: "room" } };
        if (selected === "normal-200" || selected === "replace-false")
          return Promise.resolve(Response.json(data));
        if (selected === "failure")
          return Promise.resolve(
            Response.json(
              { error: { code: "internal_failure" } },
              { status: 500 },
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
                        ? data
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
                : Response.json(data),
            );
        });
      };
    }, mode);
    await page.addScriptTag({ content: script });
    await page.getByRole("button", { name: "Accept exact v1" }).click();
    if (mode === "normal-200")
      await expect(
        page.getByText(
          "The agreement state changed. Current saved state was loaded; review before trying again.",
        ),
      ).toBeVisible();
    else {
      if (mode !== "failure" && mode !== "replace-false") {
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
      const hold = page.getByLabel("Agreement", { exact: true });
      await expect(hold).toContainText(
        "The agreement action was not saved because the Room or agreement changed.",
      );
      await expect(hold).toContainText(
        "Current agreement state could not be verified.",
      );
      await expect(hold).toContainText("unsaved tool drafts may be lost");
      await expect(
        hold.getByRole("link", { name: "Reload Room" }),
      ).toBeVisible();
      if (mode.includes("unmount")) {
        await page.evaluate(
          (panelOnly) =>
            (
              window as unknown as {
                __agreementHarness: {
                  unmountPanel(): void;
                  unmountRoom(): void;
                };
              }
            ).__agreementHarness[panelOnly ? "unmountPanel" : "unmountRoom"](),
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
      if (mode !== "failure" && mode !== "replace-false") {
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
              "Current agreement state could not be verified.",
            );
        }
      }
    }
    await expect(page.getByLabel("Room draft")).toHaveValue("fictional draft");
    const result = await page.evaluate(() => {
      const w = window as unknown as {
        __requests: Array<{ actor: string | null; method: string }>;
        __readbacks: number;
        __replacements: number;
      };
      return {
        requests: w.__requests,
        readbacks: w.__readbacks,
        replacements: w.__replacements,
      };
    });
    expect(result.requests.map((request) => request.method)).toEqual([
      "POST",
      "GET",
    ]);
    expect(result.requests.every((request) => request.actor === actor)).toBe(
      true,
    );
    expect(result.readbacks).toBe(1);
    expect(result.replacements).toBe(
      mode === "normal-200" || mode === "replace-false" ? 1 : 0,
    );
  });
}
