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
import { PrivateConversationWorkspace, useConversationSessionDenial } from "@/features/chats/conversation-workspace";
const thread = { id: "${threadId}", purpose: "daily_reflection", status: "active", version: 1,
 continuityEpoch: 1, eligibilityEpoch: 1, currentContextSegmentId: "00000000-0000-4000-8000-000000000003",
 contextMode: "ordinary", contextModeVersion: 1,
 lifecycleCapabilities: { canStartNewConversation: true, canArchive: true, canReopen: false, canResetContinuity: true, canEnterCurrentSegmentOnly: true }, messages: [], latestRun: null };
window.__raceRequests = [];
window.__fixtureMode = "transport";
window.fetch = (url, init) => {
 window.__raceRequests.push({ url: String(url), method: init?.method ?? "GET", actor: new Headers(init?.headers).get("X-Emorapy-Expected-Principal") });
 if (window.__fixtureMode === "body") {
   const stream = new ReadableStream({ start(controller) {
     init?.signal?.addEventListener("abort", () => controller.error(new DOMException("Aborted", "AbortError")), { once: true });
     window.__releaseBody = () => {
     const data = { ...thread, version: 2, continuityEpoch: 2, eligibilityEpoch: 2, currentContextSegmentId: "00000000-0000-4000-8000-000000000004" };
     const receipt = { operationId: "00000000-0000-4000-8000-000000000005", commandType: "private_thread.reset_continuity", targetId: thread.id, resultingVersion: 2, idempotencyStatus: "created", committedAt: "2026-01-01T00:00:00.000Z" };
     controller.enqueue(new TextEncoder().encode(JSON.stringify({ data, receipt }))); controller.close(); window.__bodyReleased = true;
   }; } });
   return Promise.resolve(new Response(stream, { status: 200, headers: { "Content-Type": "application/json" } }));
 }
 return new Promise((_, reject) => init?.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true }));
};
function DenyControl() { const deny = useConversationSessionDenial(); return <button onClick={() => deny?.()}>Simulate other 401</button> }
createRoot(document.getElementById("root")).render(<PrivateConversationWorkspace>
 <DenyControl />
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

for (const mode of ["transport", "body"] as const) {
  test(`[ACTIVE-100] controlled pending ${mode} reaches unconfirmed state`, async ({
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
    await expect(page.locator("#private-message")).toBeVisible();
    await page
      .locator("#private-message")
      .fill("Fictional draft retained through timeout");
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
      .toBe(1);
    await page.clock.fastForward(120_000);
    await expect(
      page.getByRole("heading", { name: "Reset could not be confirmed" }),
    ).toBeVisible({ timeout: 1500 });
    await expect(page.getByLabel("Unsent private draft")).toHaveValue(
      "Fictional draft retained through timeout",
    );
    expect(
      await page.evaluate(
        () =>
          (window as unknown as { __raceRequests: unknown[] }).__raceRequests
            .length,
      ),
    ).toBe(1);
  });
}

test("[ACTIVE-100] controlled body after same-workspace denial cannot start list read", async ({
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
  await page.evaluate(() => {
    const target = window as unknown as {
      __fixtureMode: string;
      __privateRace: { reset(): Promise<void> };
    };
    target.__fixtureMode = "body";
    void target.__privateRace.reset();
  });
  await expect
    .poll(async () =>
      page.evaluate(
        () =>
          typeof (window as unknown as { __releaseBody?: unknown })
            .__releaseBody,
      ),
    )
    .toBe("function");
  await page.getByRole("button", { name: "Simulate other 401" }).click();
  await expect(
    page.getByRole("heading", { name: "Sign in to continue" }),
  ).toBeVisible();
  await page.evaluate(() =>
    (window as unknown as { __releaseBody(): void }).__releaseBody(),
  );
  await expect
    .poll(async () =>
      page.evaluate(
        () => (window as unknown as { __bodyReleased: boolean }).__bodyReleased,
      ),
    )
    .toBe(true);
  await page.evaluate(
    () => new Promise<void>((resolve) => setTimeout(resolve, 0)),
  );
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
  await expect(
    page.getByRole("heading", { name: "Sign in to continue" }),
  ).toBeVisible();
});
