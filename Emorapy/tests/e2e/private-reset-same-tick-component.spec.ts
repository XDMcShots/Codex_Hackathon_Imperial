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
const thread = { id: "${threadId}", purpose: "daily_reflection", status: "active", version: 1,
 continuityEpoch: 1, eligibilityEpoch: 1, currentContextSegmentId: "00000000-0000-4000-8000-000000000003",
 contextMode: "ordinary", contextModeVersion: 1,
 lifecycleCapabilities: { canStartNewConversation: true, canArchive: true, canReopen: false, canResetContinuity: true, canEnterCurrentSegmentOnly: true }, messages: [], latestRun: null };
window.__raceRequests = [];
window.fetch = (url, init) => {
 window.__raceRequests.push({ url: String(url), method: init?.method ?? "GET", actor: new Headers(init?.headers).get("X-Emorapy-Expected-Principal") });
 return new Promise(() => {});
};
createRoot(document.getElementById("root")).render(<PrivateConversationWorkspace>
 <PrivateChat principal={{ id: "${actor}", displayName: "Fictional Maya" }} initialThread={thread}
 initialThreadList={{ threads: [], olderCursor: null }} modelProvider="fake" />
</PrivateConversationWorkspace>);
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
          `  (globalThis as unknown as { __privateRace: unknown }).__privateRace = { current: enterCurrentSegmentOnly, newConversation: startNewConversation, reset: () => applyLifecycleTransition("reset") };\n${anchor}`,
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
for (const first of ["current", "newConversation"] as const) {
  test(`[ACTIVE-100] controlled same-tick ${first} before reset`, async ({
    page,
  }) => {
    const script = await bundle();
    await page.route("https://reset.fixture.test/", (route) =>
      route.fulfill({
        status: 200,
        contentType: "text/html",
        body: '<!doctype html><html><body><div id="root"></div></body></html>',
      }),
    );
    await page.goto("https://reset.fixture.test/");
    await page.addScriptTag({ content: script });
    await expect(page.locator("#private-message")).toBeVisible();
    await page.evaluate((firstOperation) => {
      const state = window as unknown as {
        __privateRace: {
          current(): Promise<void>;
          newConversation(): Promise<void>;
          reset(): Promise<void>;
        };
      };
      void state.__privateRace[firstOperation]();
      void state.__privateRace.reset();
    }, first);
    const requests = await page.evaluate(
      () =>
        (
          window as unknown as {
            __raceRequests: Array<{
              url: string;
              method: string;
              actor: string;
            }>;
          }
        ).__raceRequests,
    );
    expect(requests.filter((r) => r.method === "POST")).toHaveLength(1);
    expect(requests[0]?.actor).toBe(actor);
    expect(requests[0]?.url).toContain(
      first === "current" ? "current-segment-only" : "/api/private/threads",
    );
  });
}
