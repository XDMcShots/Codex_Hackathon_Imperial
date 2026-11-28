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
    callback: () => { contents: string; loader: "js"; resolveDir?: string },
  ): void;
};
const projectRequire = createRequire(path.join(process.cwd(), "package.json"));
const esbuild = createRequire(projectRequire.resolve("tsx"))(
  "esbuild",
) as Builder;
const actor = "00000000-0000-4000-8000-000000000001";
const sourceA = "00000000-0000-4000-8000-000000000007";
const sourceB = "00000000-0000-4000-8000-000000000008";
const fixture = String.raw`
import React from "react";
import { createRoot } from "react-dom/client";
import { PrivateChat } from "@/features/private-conversation/private-chat";
import { PrivateConversationWorkspace } from "@/features/chats/conversation-workspace";
const message=(id,content)=>({id,version:1,authorType:"human",content,createdAt:"2026-01-01T00:00:00.000Z",rememberedContext:[],futureModelUseState:"eligible",futureModelUseVersion:1,canStructure:true,canWithdrawFutureUse:true});
const thread={id:"00000000-0000-4000-8000-000000000002",purpose:"daily_reflection",status:"active",version:1,continuityEpoch:1,eligibilityEpoch:1,currentContextSegmentId:"00000000-0000-4000-8000-000000000003",contextMode:"ordinary",contextModeVersion:1,lifecycleCapabilities:{canStartNewConversation:true,canArchive:true,canReopen:false,canResetContinuity:true,canEnterCurrentSegmentOnly:true},messages:[message("${sourceA}","Fictional original source A"),message("${sourceB}","Fictional explicit source B")],latestRun:null};
window.__requests=[];window.__status=409;window.__code="conflict";
window.fetch=(url,init)=>{
  const headers=new Headers(init?.headers);const request={url:String(url),method:init?.method??"GET",actor:headers.get("X-Emorapy-Expected-Principal"),key:headers.get("Idempotency-Key"),body:init?.body};window.__requests.push(request);
  if(request.method!=="POST"||!request.url.endsWith("/runs"))throw new Error("Unexpected test request");
  return Promise.resolve(Response.json({error:{code:window.__code,message:"Fictional claim status."}},{status:window.__status}));
};
createRoot(document.getElementById("root")).render(<PrivateConversationWorkspace><PrivateChat principal={{id:"${actor}",displayName:"Fictional owner"}} initialThread={thread} initialThreadList={{threads:[],olderCursor:null}} modelProvider="fake" /></PrivateConversationWorkspace>);
`;
const plugin = {
  name: "private-reflection-claim-status",
  setup(build: Plugin) {
    build.onResolve({ filter: /\.css$/ }, ({ path: value }) => ({
      path: value,
      namespace: "css",
    }));
    build.onLoad({ filter: /.*/, namespace: "css" }, () => ({
      contents: "export default new Proxy({}, {get: (_, key) => String(key)});",
      loader: "js",
    }));
    build.onResolve({ filter: /^next\/link$/ }, ({ path: value }) => ({
      path: value,
      namespace: "link",
    }));
    build.onLoad({ filter: /.*/, namespace: "link" }, () => ({
      contents:
        'import React from "react"; export default function Link({children, href, ...props}) { return React.createElement("a", {href, ...props}, children) }',
      loader: "js",
      resolveDir: process.cwd(),
    }));
    build.onResolve({ filter: /^next\/navigation$/ }, ({ path: value }) => ({
      path: value,
      namespace: "navigation",
    }));
    build.onLoad({ filter: /.*/, namespace: "navigation" }, () => ({
      contents:
        "export function useRouter() { return { push() {}, refresh() {} }; }",
      loader: "js",
    }));
  },
};
type Harness = {
  __status: number;
  __code: string;
  __requests: Array<{
    url: string;
    method: string;
    actor: string;
    key: string;
    body: string;
  }>;
};

for (const scenario of [
  { status: 409, code: "conflict" },
  { status: 503, code: "delivery_unknown" },
] as const) {
  test(`[ACTIVE-063] controlled ${scenario.status} holds only the original Reflection source`, async ({
    page,
  }) => {
    const bundle = await esbuild.build({
      stdin: {
        contents: fixture,
        resolveDir: process.cwd(),
        sourcefile: "reflection-claim.fixture.tsx",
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
    const script = bundle.outputFiles[0]?.text;
    if (!script) throw new Error("Missing controlled component bundle.");
    await page.route("https://active063-reflection.fixture.test/", (route) =>
      route.fulfill({
        status: 200,
        contentType: "text/html",
        body: '<!doctype html><html><body><div id="root"></div></body></html>',
      }),
    );
    await page.goto("https://active063-reflection.fixture.test/");
    await page.addScriptTag({ content: script });
    await page.evaluate(({ status, code }) => {
      const w = window as unknown as Harness;
      w.__status = status;
      w.__code = code;
    }, scenario);
    const draft = page.locator("#private-message");
    await draft.fill("Fictional unsent later draft");
    const original = page
      .locator("article")
      .filter({ hasText: "Fictional original source A" });
    const other = page
      .locator("article")
      .filter({ hasText: "Fictional explicit source B" });
    await original.locator('summary[aria-label="Message actions"]').click();
    const originalAction = original.getByRole("button", {
      name: "Organize my thoughts",
    });
    await originalAction.click();
    await expect(original.getByRole("status")).toContainText(
      "The reflection could not be confirmed.",
    );
    await expect(originalAction).toBeDisabled();
    await expect(draft).toHaveValue("Fictional unsent later draft");
    await other.locator('summary[aria-label="Message actions"]').click();
    const otherAction = other.getByRole("button", {
      name: "Organize my thoughts",
    });
    await expect(otherAction).toBeEnabled();
    await otherAction.click();
    await expect(other.getByRole("status")).toContainText(
      "The reflection could not be confirmed.",
    );
    const requests = await page.evaluate(
      () => (window as unknown as Harness).__requests,
    );
    expect(requests).toHaveLength(2);
    expect(
      requests.map((item) => JSON.parse(item.body).sourceMessageId),
    ).toEqual([sourceA, sourceB]);
    expect(requests.every((item) => item.actor === actor)).toBe(true);
    expect(requests[0]?.key).not.toBe(requests[1]?.key);
    await expect(draft).toHaveValue("Fictional unsent later draft");
  });
}
