import { createRequire } from "node:module";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";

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
const actor = "00000000-0000-4000-8000-000000000001";
const threadId = "00000000-0000-4000-8000-000000000002";
const fixture = String.raw`
import React from "react";
import { createRoot } from "react-dom/client";
import { PrivateChat } from "@/features/private-conversation/private-chat";
import { PrivateConversationWorkspace, useConversationSessionDenial } from "@/features/chats/conversation-workspace";
const message = { id:"00000000-0000-4000-8000-000000000007", version:1, authorType:"human", content:"Fictional source", createdAt:"2026-01-01T00:00:00.000Z", rememberedContext:[], futureModelUseState:"eligible", futureModelUseVersion:1, canStructure:true, canWithdrawFutureUse:true };
const thread = { id:"${threadId}", purpose:"daily_reflection", status:"active", version:1, continuityEpoch:1, eligibilityEpoch:1, currentContextSegmentId:"00000000-0000-4000-8000-000000000003", contextMode:"ordinary", contextModeVersion:1, lifecycleCapabilities:{canStartNewConversation:true,canArchive:true,canReopen:false,canResetContinuity:true,canEnterCurrentSegmentOnly:true}, messages:[message], latestRun:null };
const aiMessage = {id:"00000000-0000-4000-8000-000000000009",version:1,authorType:"private_ai",content:"FICTIONAL_OLD_AI_RESPONSE",createdAt:"2026-01-01T00:00:01.000Z",rememberedContext:[],futureModelUseState:"legacy_unknown",futureModelUseVersion:1,canStructure:false,canWithdrawFutureUse:false};
window.__raceRequests = [];
window.fetch = (url, init) => {
 const request = {url:String(url), method:init?.method ?? "GET", actor:new Headers(init?.headers).get("X-Emorapy-Expected-Principal"), key:new Headers(init?.headers).get("Idempotency-Key"), body:init?.body};
 window.__raceRequests.push(request);
 if (request.url.endsWith("/runs")) return new Promise(resolve => { window.__releaseRun=(status=200)=>resolve(status===401 ? new Response(null,{status:401}) : Response.json({data:{...thread,messages:[message,aiMessage],latestRun:null},receipt:{operationId:"00000000-0000-4000-8000-000000000010",commandType:"private_conversation.run",targetId:thread.id,idempotencyStatus:"created"}})); });
 if (request.url.includes("future-use-withdrawals")) return new Promise((resolve,reject)=>{
   init?.signal?.addEventListener("abort",()=>reject(new DOMException("Aborted","AbortError")),{once:true});
   window.__releaseWithdrawal=(status=200)=>{
    if(status!==200) return resolve(Response.json({error:{code:"internal_failure"}},{status}));
    const updated = {...message,futureModelUseState:"withdrawn",futureModelUseVersion:2,canStructure:false,canWithdrawFutureUse:false};
    resolve(Response.json({data:{thread:{...thread,eligibilityEpoch:2,messages:[updated,{...aiMessage,futureModelUseState:"legacy_unknown"}]},dependencyClosure:{dependentRunCount:1,dependentOutputCount:1}},receipt:{operationId:"00000000-0000-4000-8000-000000000005",commandType:"private_message.withdraw_future_use",targetId:message.id,resultingVersion:2,idempotencyStatus:"created",committedAt:"2026-01-01T00:00:00.000Z"}}));
   };
 });
 return new Promise(()=>{});
};
function DenyControl() { const deny=useConversationSessionDenial(); return <button onClick={() => deny?.()}>Simulate other 401</button> }
function Harness() { const [mounted,setMounted]=React.useState(true); window.__unmountChat=()=>setMounted(false); return <PrivateConversationWorkspace><DenyControl />{mounted ? <PrivateChat principal={{id:"${actor}",displayName:"Fictional Maya"}} initialThread={thread} initialThreadList={{threads:[],olderCursor:null}} modelProvider="fake" /> : <p>Replacement page</p>}</PrivateConversationWorkspace> }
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
  __raceRequests: Array<{
    url: string;
    method: string;
    actor: string;
    key: string;
  }>;
  __releaseRun(status?: number): void;
  __releaseWithdrawal(status?: number): void;
};
async function setup(page: Page) {
  const script = await bundle();
  await page.clock.install();
  await page.route("https://withdraw.fixture.test/", (route) =>
    route.fulfill({
      status: 200,
      contentType: "text/html",
      body: '<!doctype html><html><body><div id="root"></div></body></html>',
    }),
  );
  await page.goto("https://withdraw.fixture.test/");
  await page.addScriptTag({ content: script });
  await page.locator("#private-message").fill("Fictional unsent draft");
  const article = page
    .locator("article")
    .filter({ hasText: "Fictional source" });
  await article.locator('summary[aria-label="Message actions"]').click();
  await article
    .getByRole("button", { name: "Stop future AI use", exact: true })
    .click();
  await expect(
    page.getByRole("group", { name: "Stop future AI use of this message?" }),
  ).toBeVisible();
}
for (const mode of [
  "withdraw-pending",
  "withdraw-confirmed",
  "withdraw-unknown",
  "late-401",
  "retry-only",
  "reflection-only",
  "message-save",
] as const) {
  test(`[ACTIVE-102] natural controlled retry and withdrawal ${mode}`, async ({
    page,
  }) => {
    await setup(page);
    const button = page
      .getByRole("group", { name: "Stop future AI use of this message?" })
      .getByRole("button", { name: "Stop future AI use", exact: true });
    if (mode === "reflection-only")
      await page.getByRole("button", { name: "Organize my thoughts" }).click();
    else if (mode === "message-save")
      await page.getByRole("button", { name: "Send privately" }).click();
    else await page.getByRole("button", { name: "Retry response" }).click();
    await expect
      .poll(() =>
        page.evaluate(
          () => (window as unknown as Harness).__raceRequests.length,
        ),
      )
      .toBe(1);
    if (mode === "reflection-only" || mode === "message-save") {
      await expect(button).toBeDisabled();
    } else if (mode === "retry-only") {
      await page.evaluate(() =>
        (window as unknown as Harness).__releaseRun(200),
      );
      await expect(page.getByText("FICTIONAL_OLD_AI_RESPONSE")).toBeVisible();
    } else if (mode === "late-401") {
      await expect(button).toBeDisabled();
      await page.evaluate(() =>
        (window as unknown as Harness).__releaseRun(401),
      );
      await expect(
        page.getByRole("heading", { name: "Sign in to continue" }),
      ).toBeVisible();
      await expect(page.getByText("FICTIONAL_OLD_AI_RESPONSE")).toHaveCount(0);
    } else {
      // One mounted UI serializes commands. Complete the retry before sending
      // withdrawal; cross-client in-flight withdrawal is a domain race test.
      await expect(button).toBeDisabled();
      await page.evaluate(() =>
        (window as unknown as Harness).__releaseRun(200),
      );
      await expect(page.getByText("FICTIONAL_OLD_AI_RESPONSE")).toBeVisible();
      await expect(button).toBeEnabled();
      await button.click();
      await expect
        .poll(() =>
          page.evaluate(
            () => (window as unknown as Harness).__raceRequests.length,
          ),
        )
        .toBe(2);
      if (mode === "withdraw-confirmed") {
        await page.evaluate(() =>
          (window as unknown as Harness).__releaseWithdrawal(200),
        );
        await expect(button).toHaveCount(0);
        await expect(page.getByText("FICTIONAL_OLD_AI_RESPONSE")).toBeVisible();
        await expect(
          page
            .getByRole("status")
            .filter({ hasText: "Not used for future AI" }),
        ).toBeVisible();
      } else if (mode === "withdraw-unknown") {
        await page.evaluate(() =>
          (window as unknown as Harness).__releaseWithdrawal(500),
        );
        await expect(
          page.getByRole("heading", {
            name: "Future AI use could not be confirmed",
          }),
        ).toBeVisible();
        await expect(page.getByText("FICTIONAL_OLD_AI_RESPONSE")).toHaveCount(
          0,
        );
      } else
        await expect(
          page.getByRole("button", { name: "Stopping…", exact: true }),
        ).toBeDisabled();
    }
    if (mode !== "late-401" && mode !== "withdraw-unknown")
      await expect(page.locator("#private-message")).toHaveValue(
        "Fictional unsent draft",
      );
    if (mode === "withdraw-unknown")
      await expect(page.getByLabel("Unsent private draft")).toHaveValue(
        "Fictional unsent draft",
      );
    const requests = await page.evaluate(
      () => (window as unknown as Harness).__raceRequests,
    );
    expect(requests).toHaveLength(
      ["reflection-only", "message-save", "retry-only", "late-401"].includes(
        mode,
      )
        ? 1
        : 2,
    );
    expect(requests.every((x) => x.actor === actor)).toBe(true);
  });
}
