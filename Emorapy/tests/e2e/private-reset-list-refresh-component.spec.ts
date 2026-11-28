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
window.__fixtureMode = "pending";
window.fetch = (url, init) => {
 const request = { url: String(url), method: init?.method ?? "GET", actor: new Headers(init?.headers).get("X-Emorapy-Expected-Principal") };
 window.__raceRequests.push(request);
 if (request.method === "POST" && request.url.endsWith("/reset-continuity")) {
   const data = { ...thread, version: 2, continuityEpoch: 2, eligibilityEpoch: 2, currentContextSegmentId: "00000000-0000-4000-8000-000000000004" };
   const receipt = { operationId: "00000000-0000-4000-8000-000000000005", commandType: "private_thread.reset_continuity", targetId: thread.id, resultingVersion: 2, idempotencyStatus: "created", committedAt: "2026-01-01T00:00:00.000Z" };
   return Promise.resolve(new Response(JSON.stringify({ data, receipt }), { status: 200, headers: { "Content-Type": "application/json" } }));
 }
 if (request.url === "/api/private/threads?status=all") {
   if (window.__fixtureMode === "401-body") {
     window.__headers401 = true;
     return Promise.resolve(new Response(new ReadableStream({ start() {} }), { status: 401, headers: { "Content-Type": "application/json" } }));
   }
   if (window.__fixtureMode.startsWith("pending")) return new Promise((resolve) => {
     window.__releaseList = (status) => {
       const payload = status === 401 ? { error: { code: "unauthenticated", message: "Fictional session denial" } } : { data: { threads: [{ id: "00000000-0000-4000-8000-000000000099", purpose: "daily_reflection", status: "active", version: 1, createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z" }], olderCursor: null } };
       resolve(new Response(JSON.stringify(payload), { status, headers: { "Content-Type": "application/json" } })); window.__listReleased = true;
     };
   });
   if (window.__fixtureMode === "fail") return Promise.resolve(new Response(JSON.stringify({ error: { code: "internal_failure", message: "Fictional list failure" } }), { status: 500, headers: { "Content-Type": "application/json" } }));
   return Promise.resolve(new Response(JSON.stringify({ data: { threads: [], olderCursor: null } }), { status: 200, headers: { "Content-Type": "application/json" } }));
 }
 throw new Error("Unexpected fixture request " + request.url);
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
          `  (globalThis as unknown as { __privateRace: unknown }).__privateRace = { current: enterCurrentSegmentOnly, newConversation: startNewConversation, reset: () => applyLifecycleTransition("reset"), thread, threadList };\n${anchor}`,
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
  "pending",
  "fail",
  "success",
  "pending-late-200",
  "pending-late-401",
] as const) {
  test(`[ACTIVE-100] controlled confirmed reset list ${mode}`, async ({
    page,
  }) => {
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
    const composer = page.locator("#private-message");
    await expect(composer).toBeVisible();
    await composer.fill("Fictional pending list draft");
    await page.evaluate((selected) => {
      const target = window as unknown as {
        __fixtureMode: string;
        __privateRace: { reset(): Promise<void> };
      };
      target.__fixtureMode = selected;
      void target.__privateRace.reset();
    }, mode);
    await expect
      .poll(async () =>
        page.evaluate(
          () =>
            (window as unknown as { __raceRequests: unknown[] }).__raceRequests
              .length,
        ),
      )
      .toBe(2);
    await page.clock.fastForward(120_000);
    await expect(composer).toHaveValue("Fictional pending list draft");
    const send = page
      .locator("form")
      .filter({ has: composer })
      .getByRole("button", { name: "Send" });
    await expect(send).toBeEnabled();
    if (mode !== "success")
      await expect(
        page.getByText(
          /reset, but conversation history could not be refreshed/i,
        ),
      ).toBeVisible();
    await expect
      .poll(async () =>
        page.evaluate(
          () =>
            (
              window as unknown as {
                __privateRace: { thread: { version: number } };
              }
            ).__privateRace.thread.version,
        ),
      )
      .toBe(2);
    if (mode === "pending-late-200" || mode === "pending-late-401") {
      await page.evaluate(
        (status) =>
          (
            window as unknown as { __releaseList(status: number): void }
          ).__releaseList(status),
        mode === "pending-late-200" ? 200 : 401,
      );
      await expect
        .poll(async () =>
          page.evaluate(
            () =>
              (window as unknown as { __listReleased: boolean }).__listReleased,
          ),
        )
        .toBe(true);
      if (mode === "pending-late-401") {
        await expect(
          page.getByRole("heading", { name: "Sign in to continue" }),
        ).toBeVisible();
      } else {
        await page.clock.runFor(100);
        expect(
          await page.evaluate(
            () =>
              (
                window as unknown as {
                  __privateRace: { threadList: { threads: unknown[] } };
                }
              ).__privateRace.threadList.threads.length,
          ),
        ).toBe(0);
      }
    }
    await expect(
      page.getByRole("heading", { name: "Reset could not be confirmed" }),
    ).toHaveCount(0);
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
    expect(requests).toHaveLength(2);
    expect(requests[0]).toMatchObject({
      method: "POST",
      actor,
      url: `/api/private/threads/${threadId}/reset-continuity`,
    });
    expect(requests[1]).toMatchObject({
      method: "GET",
      actor,
      url: "/api/private/threads?status=all",
    });
  });
}

test("[ACTIVE-100] controlled list 401 headers neutralize before its held body", async ({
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
  const composer = page.locator("#private-message");
  await expect(composer).toBeVisible();
  await composer.fill("Fictional unsent draft before 401 headers");
  await page.evaluate(() => {
    const target = window as unknown as {
      __fixtureMode: string;
      __privateRace: { reset(): Promise<void> };
    };
    target.__fixtureMode = "401-body";
    void target.__privateRace.reset();
  });
  await expect
    .poll(async () =>
      page.evaluate(
        () => (window as unknown as { __headers401?: boolean }).__headers401,
      ),
    )
    .toBe(true);
  await expect(
    page.getByRole("heading", { name: "Sign in to continue" }),
  ).toBeVisible({ timeout: 1500 });
  await expect(composer).toBeHidden();
  await expect(composer).toHaveValue(
    "Fictional unsent draft before 401 headers",
  );
  const requests = await page.evaluate(
    () =>
      (
        window as unknown as {
          __raceRequests: Array<{ url: string; method: string; actor: string }>;
        }
      ).__raceRequests,
  );
  expect(requests).toHaveLength(2);
  expect(requests[1]).toMatchObject({
    method: "GET",
    actor,
    url: "/api/private/threads?status=all",
  });
});
