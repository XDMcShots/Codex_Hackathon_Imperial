import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { expect, test } from "@playwright/test";

type Builder = {
  build(
    options: Record<string, unknown>,
  ): Promise<{ outputFiles: Array<{ text: string }> }>;
};
type Plugin = {
  onResolve(
    options: { filter: RegExp },
    callback: (args: { path: string }) => { path: string; namespace: string },
  ): void;
  onLoad(
    options: { filter: RegExp; namespace: string },
    callback: (args: { path: string }) => {
      contents: string;
      loader: "js" | "tsx";
      resolveDir?: string;
    },
  ): void;
};
const requireProject = createRequire(path.join(process.cwd(), "package.json"));
const esbuild = createRequire(requireProject.resolve("tsx"))(
  "esbuild",
) as Builder;
const sourcePath = path.join(
  process.cwd(),
  "src/features/private-conversation/private-chat.tsx",
);
const actor = "00000000-0000-4000-8000-000000000001";
const threadId = "00000000-0000-4000-8000-000000000002";
const fixture = String.raw`
import React from "react";
import { createRoot } from "react-dom/client";
import { PrivateChat } from "@/features/private-conversation/private-chat";
import { PrivateConversationWorkspace } from "@/features/chats/conversation-workspace";
const thread = { id: "${threadId}", purpose: "daily_reflection", status: "archived", version: 1,
 continuityEpoch: 1, eligibilityEpoch: 1, currentContextSegmentId: "00000000-0000-4000-8000-000000000003",
 contextMode: "ordinary", contextModeVersion: 1,
 lifecycleCapabilities: { canStartNewConversation: true, canArchive: false, canReopen: true, canResetContinuity: false, canEnterCurrentSegmentOnly: true }, messages: [], latestRun: null };
window.__raceRequests = [];
window.__fixtureMode = "success";
window.fetch = (url, init) => {
 const request = { url: String(url), method: init?.method ?? "GET", actor: new Headers(init?.headers).get("X-Emorapy-Expected-Principal") };
 window.__raceRequests.push(request);
 if (request.method === "POST") {
   if (!request.url.endsWith("/reopen")) return new Promise(() => {});
   if (window.__fixtureMode === "pending-transport") return new Promise((_, reject) => init?.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true }));
   const data = { ...thread, status: "active", version: 2, continuityEpoch: 2, eligibilityEpoch: 2, currentContextSegmentId: "00000000-0000-4000-8000-000000000004" };
   const receipt = { operationId: "00000000-0000-4000-8000-000000000005", commandType: "private_thread.reopen", targetId: thread.id, resultingVersion: 2, idempotencyStatus: "created", committedAt: "2026-01-01T00:00:00.000Z" };
   if (window.__fixtureMode === "pending-body" || window.__fixtureMode === "unmount-body") {
     const stream = new ReadableStream({ start(controller) {
       init?.signal?.addEventListener("abort", () => controller.error(new DOMException("Aborted", "AbortError")), { once: true });
       window.__releaseBody = () => { controller.enqueue(new TextEncoder().encode(JSON.stringify({ data, receipt }))); controller.close(); window.__bodyReleased = true; };
     } });
     return Promise.resolve(new Response(stream, { status: 200, headers: { "Content-Type": "application/json" } }));
   }
   return Promise.resolve(new Response(JSON.stringify({ data, receipt }), { status: 200, headers: { "Content-Type": "application/json" } }));
 }
 if (request.url === "/api/private/threads?status=all") {
   if (window.__fixtureMode === "pending-list") return new Promise((resolve) => { window.__releaseList = (status) => { const body = status === 401 ? { error: { code: "unauthenticated" } } : { data: { threads: [], olderCursor: null } }; resolve(new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } })); window.__listReleased = true; }; });
   return Promise.resolve(new Response(JSON.stringify({ data: { threads: [], olderCursor: null } }), { status: 200, headers: { "Content-Type": "application/json" } }));
 }
 throw new Error("Unexpected fixture request " + request.url);
};
function Harness() { const [mounted, setMounted] = React.useState(true); window.__unmountChat = () => setMounted(false); return <PrivateConversationWorkspace>{mounted ? <PrivateChat principal={{ id: "${actor}", displayName: "Fictional Maya" }} initialThread={thread} initialThreadList={{ threads: [], olderCursor: null }} modelProvider="fake" /> : <p>Replacement page</p>}</PrivateConversationWorkspace> }
createRoot(document.getElementById("root")).render(<Harness />);
`;
const plugin = {
  name: "controlled-private-race-hooks",
  setup(build: Plugin) {
    build.onResolve({ filter: /\.css$/ }, ({ path: cssPath }) => ({
      path: cssPath,
      namespace: "test-css",
    }));
    build.onLoad({ filter: /.*/, namespace: "test-css" }, () => ({
      contents: "export default new Proxy({}, {get: (_, key) => String(key)});",
      loader: "js",
    }));
    build.onResolve({ filter: /^next\/link$/ }, ({ path: name }) => ({
      path: name,
      namespace: "test-link",
    }));
    build.onLoad({ filter: /.*/, namespace: "test-link" }, () => ({
      contents:
        'import React from "react"; export default function Link({children, href, ...props}) { return React.createElement("a", {href, ...props}, children) }',
      loader: "js",
      resolveDir: process.cwd(),
    }));
    build.onResolve({ filter: /^next\/navigation$/ }, ({ path: name }) => ({
      path: name,
      namespace: "test-navigation",
    }));
    build.onLoad({ filter: /.*/, namespace: "test-navigation" }, () => ({
      contents:
        "export function useRouter() { return { push() {}, refresh() {} }; }",
      loader: "js",
    }));
    build.onResolve(
      { filter: /private-chat(?:\.tsx)?$/ },
      ({ path: name }) => ({
        path: name,
        namespace: "private-source",
      }),
    );
    build.onLoad({ filter: /.*/, namespace: "private-source" }, () => {
      const source = readFileSync(sourcePath, "utf8");
      const anchor =
        "  if (deniedPrivateThread && deniedPrivateThread.thread === thread) {";
      if (source.split(anchor).length !== 2)
        throw new Error("PrivateChat test hook anchor changed");
      return {
        contents: source.replace(
          anchor,
          `  (globalThis as unknown as { __privateRace: unknown }).__privateRace = { current: enterCurrentSegmentOnly, newConversation: startNewConversation, reset: () => applyLifecycleTransition("reset"), reopen: () => applyLifecycleTransition("reopen"), thread, threadList };\n${anchor}`,
        ),
        loader: "tsx",
        resolveDir: path.dirname(sourcePath),
      };
    });
  },
};
async function bundle() {
  const result = await esbuild.build({
    stdin: {
      contents: fixture,
      resolveDir: process.cwd(),
      sourcefile: "reset-race.fixture.tsx",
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
  if (!result.outputFiles[0]?.text) throw new Error("No test bundle");
  return result.outputFiles[0].text;
}

for (const mode of [
  "pending-transport",
  "pending-body",
  "pending-list",
  "same-tick-current",
  "same-tick-new",
  "unmount-body",
] as const) {
  test(`[ACTIVE-101] controlled Reopen ${mode}`, async ({ page }) => {
    const script = await bundle();
    await page.clock.install();
    await page.route("https://reset.fixture.test/", (route) =>
      route.fulfill({
        status: 200,
        contentType: "text/html",
        body: '<!doctype html><html><body><div id="root"></div></body></html>',
      }),
    );
    await page.goto("https://reset.fixture.test/");
    await page.addScriptTag({ content: script });
    await expect
      .poll(async () =>
        page.evaluate(
          () =>
            typeof (window as unknown as { __privateRace?: unknown })
              .__privateRace,
        ),
      )
      .toBe("object");
    await page.evaluate((selected) => {
      const target = window as unknown as {
        __fixtureMode: string;
        __privateRace: {
          current(): Promise<void>;
          newConversation(): Promise<void>;
          reopen(): Promise<void>;
        };
      };
      target.__fixtureMode = selected;
      if (selected === "same-tick-current") void target.__privateRace.current();
      if (selected === "same-tick-new")
        void target.__privateRace.newConversation();
      void target.__privateRace.reopen();
    }, mode);
    await expect
      .poll(async () =>
        page.evaluate(
          () =>
            (window as unknown as { __raceRequests: unknown[] }).__raceRequests
              .length,
        ),
      )
      .toBe(mode === "pending-list" ? 2 : 1);
    if (mode === "same-tick-current" || mode === "same-tick-new") {
      const requests = await page.evaluate(
        () =>
          (
            window as unknown as {
              __raceRequests: Array<{ url: string; actor: string }>;
            }
          ).__raceRequests,
      );
      expect(requests).toHaveLength(1);
      expect(requests[0]?.actor).toBe(actor);
      expect(requests[0]?.url).not.toContain("/reopen");
      return;
    }
    if (mode === "unmount-body") {
      await expect
        .poll(async () =>
          page.evaluate(
            () =>
              typeof (window as unknown as { __releaseBody?: unknown })
                .__releaseBody,
          ),
        )
        .toBe("function");
      await page.evaluate(() =>
        (window as unknown as { __unmountChat(): void }).__unmountChat(),
      );
      await expect(page.getByText("Replacement page")).toBeVisible();
      await page.evaluate(() =>
        (window as unknown as { __releaseBody(): void }).__releaseBody(),
      );
      await expect
        .poll(async () =>
          page.evaluate(
            () =>
              (window as unknown as { __bodyReleased: boolean }).__bodyReleased,
          ),
        )
        .toBe(true);
      await page.clock.runFor(100);
      const requests = await page.evaluate(
        () =>
          (window as unknown as { __raceRequests: unknown[] }).__raceRequests,
      );
      expect(requests).toHaveLength(1);
      await expect(page.getByText("Replacement page")).toBeVisible();
      return;
    }
    await page.clock.fastForward(120_000);
    if (mode === "pending-list") {
      await expect(
        page.getByText(
          /reopened, but conversation history could not be refreshed/i,
        ),
      ).toBeVisible();
      await expect(page.locator("#private-message")).toBeVisible();
      await page.evaluate(() =>
        (
          window as unknown as { __releaseList(status: number): void }
        ).__releaseList(401),
      );
      await expect
        .poll(async () =>
          page.evaluate(
            () =>
              (window as unknown as { __listReleased: boolean }).__listReleased,
          ),
        )
        .toBe(true);
      await expect(
        page.getByRole("heading", { name: "Sign in to continue" }),
      ).toBeVisible();
    } else {
      await expect(
        page.getByRole("heading", { name: "Reopen could not be confirmed" }),
      ).toBeVisible();
      await expect(
        page.getByText("An earlier request may still finish."),
      ).toBeVisible();
    }
    const requests = await page.evaluate(
      () =>
        (
          window as unknown as {
            __raceRequests: Array<{ url: string; actor: string }>;
          }
        ).__raceRequests,
    );
    expect(requests.filter((r) => r.url.endsWith("/reopen"))).toHaveLength(1);
    expect(requests[0]?.actor).toBe(actor);
  });
}
