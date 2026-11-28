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
const message = { id:"00000000-0000-4000-8000-000000000007", version:1, authorType:"human", content:"Fictional source", createdAt:"2026-01-01T00:00:00.000Z", rememberedContext:[], futureModelUseState:"eligible", futureModelUseVersion:1, canStructure:true, canWithdrawFutureUse:true };
const thread = { id:"${threadId}", purpose:"daily_reflection", status:"active", version:1, continuityEpoch:1, eligibilityEpoch:1, currentContextSegmentId:"00000000-0000-4000-8000-000000000003", contextMode:"ordinary", contextModeVersion:1, lifecycleCapabilities:{canStartNewConversation:true,canArchive:true,canReopen:false,canResetContinuity:true,canEnterCurrentSegmentOnly:true}, messages:[message], latestRun:null };
window.__raceRequests = [];
window.__fixtureStatus = 403;
window.__fixtureCode = "forbidden";
window.__holdResponse = false;
window.fetch = (url, init) => {
 const request = {url:String(url), method:init?.method ?? "GET", actor:new Headers(init?.headers).get("X-Emorapy-Expected-Principal")};
 window.__raceRequests.push(request);
 if (!request.url.endsWith("/runs")) throw new Error("Unexpected test request " + request.url);
 const response=()=>new Response(JSON.stringify({error:{code:window.__fixtureCode,message:"Fictional action failure."}}),{status:window.__fixtureStatus,headers:{"Content-Type":"application/json"}});
 if (window.__holdResponse) return new Promise(resolve=>{window.__releaseResponse=()=>{resolve(response());window.__responseReleased=true;};});
 return Promise.resolve(response());
};
function Harness() { const [mounted,setMounted]=React.useState(true); window.__unmountChat=()=>setMounted(false); return <PrivateConversationWorkspace>{mounted ? <PrivateChat principal={{id:"${actor}",displayName:"Fictional Maya"}} initialThread={thread} initialThreadList={{threads:[],olderCursor:null}} modelProvider="fake" /> : <p>Replacement page</p>}</PrivateConversationWorkspace> }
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
          `  (globalThis as unknown as { __privateRace: unknown }).__privateRace = { conversation: () => runConversation(thread!, "00000000-0000-4000-8000-000000000007").catch(() => {}), reflection: () => structureMessage("00000000-0000-4000-8000-000000000007"), thread };\n${anchor}`,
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

type Harness = {
  __fixtureStatus: number;
  __fixtureCode: string;
  __holdResponse: boolean;
  __raceRequests: Array<{ url: string; method: string; actor: string }>;
  __privateRace: Record<"conversation" | "reflection", () => Promise<void>>;
  __releaseResponse(): void;
  __responseReleased: boolean;
  __unmountChat(): void;
};
async function setup(page: import("@playwright/test").Page) {
  const script = await bundle();
  await page.route("https://private-run.fixture.test/", (route) =>
    route.fulfill({
      status: 200,
      contentType: "text/html",
      body: '<!doctype html><html><body><div id="root"></div></body></html>',
    }),
  );
  await page.goto("https://private-run.fixture.test/");
  await page.addScriptTag({ content: script });
  await page.locator("#private-message").fill("Fictional unsent draft");
}
for (const kind of ["conversation", "reflection"] as const)
  for (const scenario of [
    { status: 403, code: "forbidden", hold: true },
    { status: 404, code: "not_found", hold: true },
    { status: 429, code: "rate_limited", hold: false },
    { status: 429, code: "unknown", hold: true },
  ] as const) {
    test(`[ACTIVE-082] controlled ${kind} ${scenario.status} ${scenario.code}`, async ({
      page,
    }) => {
      await setup(page);
      await page.evaluate(
        ({ kind, status, code }) => {
          const w = window as unknown as Harness;
          w.__fixtureStatus = status;
          w.__fixtureCode = code;
          void w.__privateRace[kind]();
        },
        { kind, status: scenario.status, code: scenario.code },
      );
      await expect
        .poll(() =>
          page.evaluate(
            () => (window as unknown as Harness).__raceRequests.length,
          ),
        )
        .toBe(1);
      if (kind === "conversation") {
        if (scenario.hold)
          await expect(
            page.getByRole("button", { name: "Check for updates" }),
          ).toBeVisible();
        else {
          await expect(
            page.getByRole("button", { name: "Check for updates" }),
          ).toHaveCount(0);
        }
      } else {
        if (scenario.hold)
          await expect(
            page
              .getByRole("status")
              .filter({ hasText: "The reflection could not be confirmed." }),
          ).toBeVisible();
        else
          await expect(
            page.getByText(
              "The reflection was not completed. You can try again.",
              { exact: false },
            ),
          ).toBeVisible();
      }
      await expect(
        page.getByRole("heading", { name: "Sign in to continue" }),
      ).toHaveCount(0);
      await expect(page.locator("#private-message")).toBeVisible();
      await expect(page.locator("#private-message")).toHaveValue(
        "Fictional unsent draft",
      );
      const requests = await page.evaluate(
        () => (window as unknown as Harness).__raceRequests,
      );
      expect(requests).toHaveLength(1);
      expect(requests[0]?.actor).toBe(actor);
    });
  }
for (const kind of ["conversation", "reflection"] as const) {
  test(`[ACTIVE-082] controlled ${kind} 401 after unmount leaves replacement`, async ({
    page,
  }) => {
    await setup(page);
    await page.evaluate((kind) => {
      const w = window as unknown as Harness;
      w.__fixtureStatus = 401;
      w.__fixtureCode = "unauthenticated";
      w.__holdResponse = true;
      void w.__privateRace[kind]();
    }, kind);
    await expect
      .poll(() =>
        page.evaluate(
          () => typeof (window as unknown as Harness).__releaseResponse,
        ),
      )
      .toBe("function");
    await page.evaluate(() => (window as unknown as Harness).__unmountChat());
    await expect(page.getByText("Replacement page")).toBeVisible();
    await page.evaluate(() =>
      (window as unknown as Harness).__releaseResponse(),
    );
    await expect
      .poll(() =>
        page.evaluate(() => (window as unknown as Harness).__responseReleased),
      )
      .toBe(true);
    await expect(page.getByText("Replacement page")).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "Sign in to continue" }),
    ).toHaveCount(0);
    const requests = await page.evaluate(
      () => (window as unknown as Harness).__raceRequests,
    );
    expect(requests).toHaveLength(1);
    expect(requests[0]?.actor).toBe(actor);
  });
}
