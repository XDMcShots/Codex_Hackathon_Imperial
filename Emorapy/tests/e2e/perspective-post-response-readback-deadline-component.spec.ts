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
const exchange = { id: "00000000-0000-4000-8000-000000000005", status: window.__decisionMode ? "offered" : "active", proposalVersion: 1, stateVersion: 1, currentStep: "perspective", currentTurnUserId: actor, currentStepLabel: "Perspective", actorDecision: null, privateDraft: null, rules: { purpose: "Fictional purpose", sequence: [], visibility: "Private", exitBoundary: "Leave", effect: "None" }, entries: [], availableActions: ["submit_perspective"] };
const room = { caseId: "case", roomId: "room", roomVersion: 1, availableActions: [], perspectiveExchange: exchange };
function Room({ onDenial }) {
  const [visible, setVisible] = useState(true);
  const [hidden, setHidden] = useState(false);
  const mounted = useRef(false);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  window.__exchangeHarness.unmountPanel = () => setVisible(false);
  window.__exchangeHarness.setHidden = setHidden;
  return visible ? <React.Activity mode={hidden ? "hidden" : "visible"}><PerspectiveExchangeCard room={room} currentUserId={actor} getAuthorityToken={authority}
    loadRoom={async () => { window.__readbacks++; const response=await fetch("/fictional-room-read",{headers:{"X-Emorapy-Expected-Principal":actor}}); if(response.status===401){if(mounted.current)onDenial("Session denied");throw new Error("denied");} if(response.status===410||response.status===423){const body=await response.json();if(mounted.current && ["case_closed","relationship_paused"].includes(body.error?.code))onDenial("Room denied");throw new Error("denied");} if(!response.ok)throw new Error("read failed");const body=await response.json();return body.data; }} replaceRoom={() => {window.__replacements++;return true;}}
    onAccessDenied={() => { if (mounted.current) onDenial("Room denied"); }}
    onSessionDenied={() => { if (mounted.current) onDenial("Session denied"); }} /></React.Activity> : <p>Replacement panel</p>;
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

type Harness = {
  __requests: Array<{
    method: string;
    url: string;
    body: string;
    actor: string | null;
  }>;
  __readbacks: number;
  __replacements: number;
  __releasePost(): void;
  __releaseHeaders(status: number): void;
  __releaseBody(): void;
  __exchangeHarness: {
    unmountPanel(): void;
    unmountRoom(): void;
    setHidden(value: boolean): void;
  };
};
for (const mode of [
  "headers",
  "body",
  "late-headers-body",
  "late-401",
  "panel-401",
  "room-401",
  "late-410",
  "late-423",
  "normal",
  "activity-hidden-expire-show",
  "activity-hidden-show-expire",
  "activity-post-pending",
  "activity-second-post-pending",
] as const)
  test(`[ACTIVE-080] post-response Room read ${mode}`, async ({ page }) => {
    const script = await bundle();
    await page.clock.install();
    await page.route("https://exchange-read.fixture.test/", (route) =>
      route.fulfill({
        status: 200,
        contentType: "text/html",
        body: '<!doctype html><html><body><div id="root"></div></body></html>',
      }),
    );
    await page.goto("https://exchange-read.fixture.test/");
    await page.evaluate((selected) => {
      const w = window as unknown as Harness;
      w.__requests = [];
      w.__readbacks = 0;
      w.__replacements = 0;
      const actor = "00000000-0000-4000-8000-000000000001";
      const room = {
        caseId: "case",
        roomId: "room",
        roomVersion: 1,
        availableActions: [],
        perspectiveExchange: {
          id: "00000000-0000-4000-8000-000000000005",
          status: "active",
          proposalVersion: 1,
          stateVersion: 1,
          currentStep: "perspective",
          currentTurnUserId: actor,
          currentStepLabel: "Perspective",
          actorDecision: null,
          privateDraft: { version: 1, text: "fictional private draft A" },
          rules: {
            purpose: "Fictional purpose",
            sequence: [],
            visibility: "Private",
            exitBoundary: "Leave",
            effect: "None",
          },
          entries: [],
          availableActions: ["submit_perspective"],
        },
      };
      const result = {
        data: room.perspectiveExchange,
        receipt: {
          commandType: "perspective_exchange.draft.save",
          targetId: "00000000-0000-4000-8000-000000000005",
          operationId: "00000000-0000-4000-8000-000000000006",
          resultingVersion: 1,
          idempotencyStatus: "created",
          committedAt: "2026-01-01T00:00:00.000Z",
        },
      };
      const bodyResponse = () =>
        new Response(
          new ReadableStream({
            start(controller) {
              w.__releaseBody = () => {
                controller.enqueue(
                  new TextEncoder().encode(JSON.stringify({ data: room })),
                );
                controller.close();
              };
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      window.fetch = (url, init) => {
        const method = init?.method ?? "GET";
        w.__requests.push({
          method,
          url: String(url),
          body: String(init?.body),
          actor: new Headers(init?.headers).get("X-Emorapy-Expected-Principal"),
        });
        if (method === "POST")
          return new Promise((resolve) => {
            w.__releasePost = () => resolve(Response.json(result));
          });
        if (
          selected === "normal" ||
          selected === "activity-second-post-pending"
        )
          return Promise.resolve(Response.json({ data: room }));
        if (selected === "body") return Promise.resolve(bodyResponse());
        return new Promise((resolve) => {
          w.__releaseHeaders = (status) =>
            resolve(
              status === 200 && selected === "late-headers-body"
                ? bodyResponse()
                : status === 200
                  ? Response.json({ data: room })
                  : status === 401
                    ? new Response(null, { status })
                    : Response.json(
                        {
                          error: {
                            code:
                              status === 410
                                ? "case_closed"
                                : "relationship_paused",
                          },
                        },
                        { status },
                      ),
            );
        });
      };
    }, mode);
    await page.addScriptTag({ content: script });
    const field = page.getByLabel("Draft your perspective");
    await field.fill("fictional private draft A");
    await page.getByRole("button", { name: "Save private draft" }).click();
    await field.fill("fictional later draft B");
    if (mode === "activity-post-pending") {
      await page.evaluate(() =>
        (window as unknown as Harness).__exchangeHarness.setHidden(true),
      );
      await expect(field).toBeHidden();
      await page.evaluate(() =>
        (window as unknown as Harness).__exchangeHarness.setHidden(false),
      );
      await expect(
        page.getByLabel("Perspective Exchange", { exact: true }),
      ).toContainText("The exchange change may have been saved.");
      expect(
        await page.evaluate(
          () =>
            (window as unknown as Harness).__requests.filter(
              (r) => r.method === "POST",
            ).length,
        ),
      ).toBe(1);
      return;
    }
    await page.evaluate(() => (window as unknown as Harness).__releasePost());
    await expect
      .poll(() =>
        page.evaluate(() => (window as unknown as Harness).__readbacks),
      )
      .toBe(1);
    await expect(field).toHaveValue("fictional later draft B");
    if (mode === "activity-second-post-pending") {
      await expect(
        page.getByText(
          "Your earlier private draft was saved. Your newer edits are not saved yet.",
        ),
      ).toBeVisible();
      await page.getByRole("button", { name: "Save private draft" }).click();
      await page.evaluate(() =>
        (window as unknown as Harness).__exchangeHarness.setHidden(true),
      );
      await expect(field).toBeHidden();
      await page.evaluate(() =>
        (window as unknown as Harness).__exchangeHarness.setHidden(false),
      );
      await expect(
        page.getByLabel("Perspective Exchange", { exact: true }),
      ).toContainText("The exchange change may have been saved.");
      expect(
        await page.evaluate(
          () =>
            (window as unknown as Harness).__requests.filter(
              (r) => r.method === "POST",
            ).length,
        ),
      ).toBe(2);
      return;
    }
    if (mode.startsWith("activity-")) {
      await page.evaluate(() =>
        (window as unknown as Harness).__exchangeHarness.setHidden(true),
      );
      await expect(field).toBeHidden();
      if (mode === "activity-hidden-expire-show")
        await page.clock.fastForward(10001);
      await page.evaluate(() =>
        (window as unknown as Harness).__exchangeHarness.setHidden(false),
      );
      const hold = page.getByLabel("Perspective Exchange", { exact: true });
      await expect(hold).toContainText(
        "An exchange response was received, but the current Room could not be verified.",
      );
      if (mode === "activity-hidden-show-expire") {
        await page.clock.fastForward(10001);
        await expect(hold).toContainText(
          "An exchange response was received, but the current Room could not be verified.",
        );
      }
      await expect(page.getByLabel("Room draft")).toHaveValue(
        "fictional human draft",
      );
      expect(
        await page.evaluate(
          () =>
            (window as unknown as Harness).__requests.filter(
              (r) => r.method === "POST",
            ).length,
        ),
      ).toBe(1);
      return;
    }
    if (mode === "normal") {
      await expect(
        page.getByText(
          "Your earlier private draft was saved. Your newer edits are not saved yet.",
        ),
      ).toBeVisible();
      expect(
        await page.evaluate(
          () => (window as unknown as Harness).__replacements,
        ),
      ).toBe(1);
    } else {
      if (mode === "late-headers-body") {
        await page.clock.fastForward(9000);
        await page.evaluate(() =>
          (window as unknown as Harness).__releaseHeaders(200),
        );
        await expect
          .poll(() =>
            page.evaluate(
              () => typeof (window as unknown as Harness).__releaseBody,
            ),
          )
          .toBe("function");
        await page.clock.fastForward(1001);
      } else await page.clock.fastForward(10001);
      const hold = page.getByLabel("Perspective Exchange", { exact: true });
      await expect(hold).toContainText(
        "An exchange response was received, but the current Room could not be verified.",
      );
      await expect(hold).toContainText("Unsaved tool drafts may be lost.");
      await expect(
        hold.getByRole("link", { name: "Reload Room" }),
      ).toBeVisible();
      if (mode === "panel-401" || mode === "room-401") {
        await page.evaluate(
          (panel) =>
            (window as unknown as Harness).__exchangeHarness[
              panel ? "unmountPanel" : "unmountRoom"
            ](),
          mode === "panel-401",
        );
        await expect(
          page.getByText(
            mode === "panel-401" ? "Replacement panel" : "Replacement room",
          ),
        ).toBeVisible();
      }
      if (mode === "body" || mode === "late-headers-body")
        await page.evaluate(() =>
          (window as unknown as Harness).__releaseBody(),
        );
      else
        await page.evaluate(
          (status) => (window as unknown as Harness).__releaseHeaders(status),
          mode.endsWith("401")
            ? 401
            : mode === "late-410"
              ? 410
              : mode === "late-423"
                ? 423
                : 200,
        );
      await page.clock.runFor(100);
      if (mode.endsWith("401") && mode !== "room-401")
        await expect(page.getByText("Session denied")).toBeVisible();
      else if (mode === "late-410" || mode === "late-423")
        await expect(page.getByText("Room denied")).toBeVisible();
      else {
        await expect(page.getByText("Session denied")).toHaveCount(0);
        await expect(page.getByText("Room denied")).toHaveCount(0);
      }
      expect(
        await page.evaluate(
          () => (window as unknown as Harness).__replacements,
        ),
      ).toBe(0);
    }
    await expect(page.getByLabel("Room draft")).toHaveValue(
      "fictional human draft",
    );
    const posts = await page.evaluate(() =>
      (window as unknown as Harness).__requests.filter(
        (r) => r.method === "POST",
      ),
    );
    expect(posts).toHaveLength(1);
    expect(posts[0]?.actor).toBe(actor);
    expect(JSON.parse(posts[0]!.body).exactText).toBe(
      "fictional private draft A",
    );
  });
