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
    loadRoom={async () => { window.__readbacks++; return room; }} replaceRoom={() => true}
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
  "decision-headers",
  "decision-body",
  "proposal-headers",
  "proposal-body",
  "late-401",
  "late-410",
  "late-423",
  "panel-unmount-401",
  "room-unmount-423",
  "status-408",
  "status-429",
  "normal-403",
  "normal-200",
] as const) {
  test(`[ACTIVE-081] controlled Agreement human command ${mode}`, async ({
    page,
  }) => {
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
        __requests: Array<{
          actor: string | null;
          key: string | null;
          method: string;
        }>;
        __release(status: number): void;
        __readbacks: number;
      };
      w.__proposalMode = selected.startsWith("proposal");
      w.__requests = [];
      w.__readbacks = 0;
      const result = {
        data: { id: "agreement" },
        receipt: {
          commandType: w.__proposalMode
            ? "agreement.propose"
            : "agreement.decide",
          targetId: "agreement",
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
        });
        if (selected === "normal-200")
          return Promise.resolve(Response.json(result));
        if (selected.startsWith("status-"))
          return Promise.resolve(
            Response.json(
              {
                error: {
                  code: "rate_limited",
                  message: "Fictional rate limit",
                },
              },
              { status: Number(selected.slice(7)) },
            ),
          );
        if (selected === "normal-403")
          return Promise.resolve(
            Response.json(
              { error: { code: "forbidden", message: "Fictional forbidden" } },
              { status: 403 },
            ),
          );
        if (
          selected.endsWith("body") ||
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
    if (mode.startsWith("proposal")) {
      await page.getByText("Make expectations explicit").click();
      await page.getByRole("button", { name: "Write exact proposal" }).click();
      for (const label of [
        "Exact agreement wording",
        "Purpose",
        "Responsibility detail",
        "Trigger",
        "Expected action",
        "Fallback",
        "Review condition",
      ])
        await page
          .getByLabel(label, { exact: true })
          .fill(`fictional ${label}`);
      await page
        .getByRole("button", { name: "Publish exact proposal" })
        .click();
    } else await page.getByRole("button", { name: "Accept exact v1" }).click();
    if (mode === "normal-200")
      await expect(
        page.getByText(/Your acceptance was saved separately/),
      ).toBeVisible();
    else if (mode === "normal-403")
      await expect(page.getByText("Fictional forbidden")).toBeVisible();
    else {
      if (!mode.startsWith("status-")) {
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
        "The agreement state could not be confirmed.",
      );
      await expect(hold).toContainText(
        "the earlier request may still complete after reload.",
      );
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
      if (!mode.startsWith("status-"))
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
            "The agreement state could not be confirmed.",
          );
      }
    }
    await expect(page.getByLabel("Room draft")).toHaveValue("fictional draft");
    const result = await page.evaluate(() => {
      const w = window as unknown as {
        __requests: Array<{
          actor: string | null;
          key: string | null;
          method: string;
        }>;
        __readbacks: number;
      };
      return { requests: w.__requests, readbacks: w.__readbacks };
    });
    expect(result.requests).toHaveLength(1);
    expect(result.requests[0]).toMatchObject({ method: "POST", actor });
    expect(result.requests[0]?.key).toMatch(/^agreement_/);
    expect(result.readbacks).toBe(mode === "normal-200" ? 1 : 0);
  });
}
