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
    callback: () => { contents: string; loader: "js"; resolveDir?: string },
  ): void;
};
const projectRequire = createRequire(path.join(process.cwd(), "package.json"));
const esbuild = createRequire(projectRequire.resolve("tsx"))(
  "esbuild",
) as Builder;
const fixture = String.raw`
import React from "react";
import { createRoot } from "react-dom/client";
import { PrivateChat } from "@/features/private-conversation/private-chat";
import { PrivateConversationWorkspace } from "@/features/chats/conversation-workspace";
const actor="00000000-0000-4000-8000-000000000001", threadId="00000000-0000-4000-8000-000000000002";
const thread={id:threadId,purpose:"daily_reflection",status:"active",version:1,continuityEpoch:1,eligibilityEpoch:1,currentContextSegmentId:"00000000-0000-4000-8000-000000000003",contextMode:"ordinary",contextModeVersion:1,lifecycleCapabilities:{canStartNewConversation:true,canArchive:true,canReopen:false,canResetContinuity:true,canEnterCurrentSegmentOnly:true},messages:[],latestRun:null};
const messageId="00000000-0000-4000-8000-000000000004";
const message={id:messageId,version:1,authorType:"human",content:"Fictional original message A",createdAt:"2026-01-01T00:00:00.000Z",rememberedContext:[],futureModelUseState:"eligible",futureModelUseVersion:1,canStructure:true,canWithdrawFutureUse:true};
const savedThread={...thread,version:2,messages:[message]};
const envelope={data:{thread:savedThread,messageId},receipt:{operationId:messageId,targetId:messageId,commandType:"private_message.create",resultingVersion:2,idempotencyStatus:"replayed",committedAt:"2026-01-01T00:00:00.000Z"}};
window.__requests=[]; window.__mode="headers";
window.fetch=(url,init)=>{
 const request={url:String(url),method:init?.method??"GET",actor:new Headers(init?.headers).get("X-Emorapy-Expected-Principal"),body:init?.body};window.__requests.push(request);
 if(request.method==="POST" && request.url==="/api/private/threads") {
  if(window.__mode==="body")return Promise.resolve(new Response(new ReadableStream({start(){}}),{status:200,headers:{"Content-Type":"application/json"}}));
  if(window.__mode==="normal" || window.__mode.startsWith("list-"))return Promise.resolve(Response.json({data:thread,receipt:{operationId:threadId,targetId:threadId,commandType:"private_thread.create",resultingVersion:1,idempotencyStatus:"created",committedAt:"2026-01-01T00:00:00.000Z"}}));
  return new Promise(resolve=>{window.__release200=()=>resolve(Response.json({data:thread,receipt:{operationId:threadId,targetId:threadId,commandType:"private_thread.create",resultingVersion:1,idempotencyStatus:"created",committedAt:"2026-01-01T00:00:00.000Z"}}));window.__release401=()=>{const response=new Response(null,{status:401});Object.defineProperty(response,"status",{get(){window.__late401Observed=true;return 401;}});resolve(response);};});
 }
 if(request.method==="POST" && request.url.endsWith("/messages"))return Promise.resolve(Response.json(envelope));
 if(request.method==="POST" && request.url.endsWith("/runs"))return new Promise(()=>{});
 if(request.method==="GET" && request.url.startsWith("/api/private/threads?status=all") && window.__mode==="list-headers")return new Promise(resolve=>{window.__release200=()=>resolve(Response.json({data:privatePage}));window.__release401=()=>{const response=new Response(null,{status:401});Object.defineProperty(response,"status",{get(){window.__late401Observed=true;return 401;}});resolve(response);};});
 if(request.method==="GET" && request.url.startsWith("/api/private/threads?status=all") && window.__mode==="list-body")return Promise.resolve(new Response(new ReadableStream({start(){}}),{status:200,headers:{"Content-Type":"application/json"}}));
 if(request.method==="GET" && request.url.startsWith("/api/private/threads?status=all") && ["list-missing-data","list-empty-object","list-bad-threads","list-202","list-valid-absent","list-complete-absent","list-conflict-status","list-conflict-version","list-other-active"].includes(window.__mode))return new Promise(resolve=>{window.__releaseList=()=>{const conflict={...archivedThread,id:window.__mode==="list-other-active"?archivedThread.id:threadId,status:window.__mode==="list-conflict-status"?"archived":"active",version:window.__mode==="list-conflict-version"?99:1};const payload=window.__mode==="list-missing-data"?{}:window.__mode==="list-empty-object"?{data:{}}:window.__mode==="list-bad-threads"?{data:{threads:"wrong",olderCursor:null}}:window.__mode==="list-complete-absent"?{data:{threads:[archivedThread],olderCursor:null}}:window.__mode.startsWith("list-conflict-")||window.__mode==="list-other-active"?{data:{threads:[conflict],olderCursor:null}}:{data:privatePage};resolve(Response.json(payload,{status:window.__mode==="list-202"?202:200}));};});
 if(request.method==="GET" && request.url.startsWith("/api/private/threads"))return Promise.resolve(Response.json({data:request.url.endsWith(threadId)?savedThread:request.url.endsWith(archivedThread.id)?{...thread,id:archivedThread.id,status:"archived",lifecycleCapabilities:{...thread.lifecycleCapabilities,canArchive:false,canReopen:true}}:privatePage}));
 throw new Error("Unexpected request "+request.method+" "+request.url);
};
const archivedThread={id:"00000000-0000-4000-8000-000000000005",purpose:"daily_reflection",status:"archived",version:1,createdAt:"2026-01-01T00:00:00.000Z",updatedAt:"2026-01-01T00:00:00.000Z"};
const privatePage={threads:[archivedThread],olderCursor:"fictional-older"};
const index={privatePage,cases:[],relationship:null,privateUnavailable:false,sharedUnavailable:false};
function Harness(){const [mounted,setMounted]=React.useState(true);const [workspace,setWorkspace]=React.useState(true);const [owner,setOwner]=React.useState(actor);window.__unmount=()=>setMounted(false);window.__replaceWorkspace=()=>setWorkspace(false);window.__changeActor=()=>setOwner("00000000-0000-4000-8000-000000000099");return workspace?<PrivateConversationWorkspace key={owner}>{mounted?<PrivateChat key={owner} principal={{id:owner,displayName:"Fictional person"}} initialThread={null} initialThreadList={privatePage} conversationIndex={index} modelProvider="fake"/>:<p>Fictional replacement page</p>}</PrivateConversationWorkspace>:<p>Fictional workspace replacement</p>;}
createRoot(document.getElementById("root")).render(<Harness/>);
`;
const plugin = {
  name: "active094-controlled-fixture",
  setup(build: Plugin) {
    build.onResolve({ filter: /\.css$/ }, ({ path: name }) => ({
      path: name,
      namespace: "css",
    }));
    build.onLoad({ filter: /.*/, namespace: "css" }, () => ({
      contents: "export default new Proxy({}, {get: (_, key) => String(key)});",
      loader: "js",
    }));
    build.onResolve({ filter: /^next\/link$/ }, ({ path: name }) => ({
      path: name,
      namespace: "link",
    }));
    build.onLoad({ filter: /.*/, namespace: "link" }, () => ({
      contents:
        'import React from "react"; export default function Link({children, href, ...props}) { return React.createElement("a", {href, ...props}, children) }',
      loader: "js",
      resolveDir: process.cwd(),
    }));
    build.onResolve({ filter: /^next\/navigation$/ }, ({ path: name }) => ({
      path: name,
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
  __mode: string;
  __requests: Array<{
    url: string;
    method: string;
    actor: string;
    body: string;
  }>;
  __release401(): void;
  __release200(): void;
  __releaseList(): void;
  __late401Observed?: boolean;
  __releaseHeaders(): void;
  __unmount(): void;
  __replaceWorkspace(): void;
  __changeActor(): void;
  __sameTickEnabled?: boolean;
  __confirmCount?: number;
};
async function setup(page: Page, mode: string, send = true) {
  const result = await esbuild.build({
    stdin: {
      contents: fixture,
      resolveDir: process.cwd(),
      sourcefile: "active094-ensure-thread.fixture.tsx",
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
  if (!script) throw new Error("No test bundle");
  await page.clock.install();
  await page.route("https://active094.fixture.test/", (route) =>
    route.fulfill({
      status: 200,
      contentType: "text/html",
      body: '<!doctype html><html><body><div id="root"></div></body></html>',
    }),
  );
  await page.goto("https://active094.fixture.test/");
  await page.addScriptTag({ content: script });
  await page.evaluate((value) => {
    (window as unknown as Harness).__mode = value;
  }, mode);
  await page.locator("#private-message").fill("Fictional original message A");
  if (!send) return;
  await page.getByRole("button", { name: "Send privately" }).click();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as unknown as Harness).__requests.filter(
            (r) => r.method === "POST" && r.url === "/api/private/threads",
          ).length,
      ),
    )
    .toBe(1);
}
async function writes(page: Page) {
  return page.evaluate(() =>
    (window as unknown as Harness).__requests.filter(
      (r) => r.method === "POST",
    ),
  );
}
for (const mode of ["list-headers", "list-body"] as const)
  test(`[ACTIVE-094] created thread but ${mode} readback deadline retains drafts and does not send`, async ({
    page,
  }) => {
    await setup(page, mode);
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            (window as unknown as Harness).__requests.filter(
              (r) =>
                r.method === "GET" &&
                r.url.startsWith("/api/private/threads?status=all"),
            ).length,
        ),
      )
      .toBe(1);
    await page.locator("#private-message").fill("Fictional later draft B");
    await page.clock.fastForward(10001);
    await expect(
      page.getByText(
        /conversation.*(history|list).*(could not|unverified|confirm)/i,
      ),
    ).toBeVisible();
    await expect(page.locator("#private-message")).toHaveValue(
      "Fictional later draft B",
    );
    await expect(page.getByLabel("Original unsent message")).toHaveValue(
      "Fictional original message A",
    );
    await expect(page.getByLabel("Original unsent message")).toHaveAttribute(
      "readonly",
      "",
    );
    expect(await writes(page)).toHaveLength(1);
  });
for (const mode of ["headers", "body"] as const)
  test(`[ACTIVE-094] first thread ${mode} deadline holds original A and later B without sending`, async ({
    page,
  }) => {
    await setup(page, mode);
    await page.locator("#private-message").fill("Fictional later draft B");
    await page.clock.fastForward(10001);
    await expect(
      page.getByText("Your conversation could not be confirmed.", {
        exact: true,
      }),
    ).toBeVisible();
    await expect(page.getByLabel("Original unsent message")).toHaveValue(
      "Fictional original message A",
    );
    await expect(page.getByLabel("Original unsent message")).toHaveAttribute(
      "readonly",
      "",
    );
    await expect(page.locator("#private-message")).toHaveValue(
      "Fictional later draft B",
    );
    await expect(
      page.getByRole("button", { name: "Send privately" }),
    ).toBeDisabled();
    expect(await writes(page)).toHaveLength(1);
  });
for (const phase of ["headers", "list-headers"] as const)
  for (const replaced of ["none", "panel", "workspace", "actor"] as const)
    test(`[ACTIVE-094] first thread ${phase} late 401 respects ${replaced} scope`, async ({
      page,
    }) => {
      await setup(page, phase);
      if (phase === "list-headers") {
        await expect
          .poll(() =>
            page.evaluate(
              () =>
                (window as unknown as Harness).__requests.filter(
                  (r) =>
                    r.method === "GET" &&
                    r.url.startsWith("/api/private/threads?status=all"),
                ).length,
            ),
          )
          .toBe(1);
      }
      await page.clock.fastForward(10001);
      if (replaced === "panel") {
        await page.evaluate(() => (window as unknown as Harness).__unmount());
        await expect(
          page.getByText("Fictional replacement page"),
        ).toBeVisible();
      }
      if (replaced === "workspace") {
        await page.evaluate(() =>
          (window as unknown as Harness).__replaceWorkspace(),
        );
        await expect(
          page.getByText("Fictional workspace replacement"),
        ).toBeVisible();
      }
      if (replaced === "actor") {
        await page.evaluate(() =>
          (window as unknown as Harness).__changeActor(),
        );
        await expect(page.locator("#private-message")).toHaveValue("");
      }
      await page.evaluate(() => (window as unknown as Harness).__release401());
      await expect
        .poll(() =>
          page.evaluate(() => (window as unknown as Harness).__late401Observed),
        )
        .toBe(true);
      if (replaced === "none" || replaced === "panel")
        await expect(
          page.getByText(/Reload this page to verify your session/i),
        ).toBeVisible();
      else
        await expect(
          page.getByText(/Reload this page to verify your session/i),
        ).toHaveCount(0);
      expect(await writes(page)).toHaveLength(1);
    });
test("[ACTIVE-094] normal first thread creation sends the first message once", async ({
  page,
}) => {
  await setup(page, "normal");
  await expect
    .poll(
      async () =>
        (await writes(page)).filter((r) => r.url.endsWith("/messages")).length,
    )
    .toBe(1);
  expect(
    (await writes(page)).filter((r) => r.url === "/api/private/threads"),
  ).toHaveLength(1);
});
for (const mode of [
  "list-missing-data",
  "list-empty-object",
  "list-bad-threads",
  "list-202",
  "list-conflict-status",
  "list-conflict-version",
  "list-other-active",
  "list-complete-absent",
] as const)
  test(`[ACTIVE-094] ${mode} cannot verify history or dispatch the first message`, async ({
    page,
  }) => {
    await setup(page, mode);
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            (window as unknown as Harness).__requests.filter(
              (r) =>
                r.method === "GET" &&
                r.url.startsWith("/api/private/threads?status=all"),
            ).length,
        ),
      )
      .toBe(1);
    await page.locator("#private-message").fill("Fictional later draft B");
    await page.evaluate(() => (window as unknown as Harness).__releaseList());
    await page.clock.runFor(100);
    expect(await writes(page)).toHaveLength(1);
    await expect(
      page.getByText(
        /conversation.*(history|list).*(could not|unverified|confirm)/i,
      ),
    ).toBeVisible();
    await expect(page.locator("#private-message")).toHaveValue(
      "Fictional later draft B",
    );
    expect(await writes(page)).toHaveLength(1);
  });
test("[ACTIVE-094] valid paginated history without the returned thread permits first send", async ({
  page,
}) => {
  await setup(page, "list-valid-absent");
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as unknown as Harness).__requests.filter(
            (r) =>
              r.method === "GET" &&
              r.url.startsWith("/api/private/threads?status=all"),
          ).length,
      ),
    )
    .toBe(1);
  await page.locator("#private-message").fill("Fictional later draft B");
  await page.evaluate(() => (window as unknown as Harness).__releaseList());
  await expect
    .poll(
      async () =>
        (await writes(page)).filter((r) => r.url.endsWith("/messages")).length,
    )
    .toBe(1);
  await expect(page.locator("#private-message")).toHaveValue(
    "Fictional later draft B",
  );
  expect(
    (await writes(page)).filter((r) => r.url === "/api/private/threads"),
  ).toHaveLength(1);
});
test("[ACTIVE-094] same-tick first send fences another thread selection", async ({
  page,
}) => {
  await setup(page, "headers", false);
  await page
    .getByRole("combobox", { name: "Filter conversations" })
    .selectOption("archived");
  const target = page.locator(
    'button[data-thread-id="00000000-0000-4000-8000-000000000005"]',
  );
  await expect(target).toBeEnabled();
  await page.evaluate(() => {
    const harness = window as unknown as Harness;
    window.confirm = () => {
      harness.__confirmCount = (harness.__confirmCount ?? 0) + 1;
      return true;
    };
    const field =
      document.querySelector<HTMLTextAreaElement>("#private-message");
    const item = document.querySelector<HTMLButtonElement>(
      'button[data-thread-id="00000000-0000-4000-8000-000000000005"]',
    );
    if (!field?.form || !item) throw new Error("Expected first-send controls");
    field.form.requestSubmit();
    harness.__sameTickEnabled = !item.disabled;
    item.click();
  });
  await page.clock.runFor(100);
  expect
    .soft(
      await page.evaluate(
        () => (window as unknown as Harness).__sameTickEnabled,
      ),
    )
    .toBe(true);
  expect
    .soft(
      await page.evaluate(
        () => (window as unknown as Harness).__confirmCount ?? 0,
      ),
    )
    .toBe(0);
  const requests = await page.evaluate(
    () => (window as unknown as Harness).__requests,
  );
  expect
    .soft(
      requests.filter(
        (r) =>
          r.method === "GET" &&
          r.url.includes("00000000-0000-4000-8000-000000000005"),
      ),
    )
    .toHaveLength(0);
  await expect
    .soft(page.locator("#private-message"))
    .toHaveValue("Fictional original message A");
});
for (const phase of ["headers", "list-headers"] as const)
  test(`[ACTIVE-094] ${phase} late 200 cannot resume first send or replace later B`, async ({
    page,
  }) => {
    await setup(page, phase);
    if (phase === "list-headers")
      await expect
        .poll(() =>
          page.evaluate(
            () =>
              (window as unknown as Harness).__requests.filter(
                (r) =>
                  r.method === "GET" &&
                  r.url.startsWith("/api/private/threads?status=all"),
              ).length,
          ),
        )
        .toBe(1);
    await page.locator("#private-message").fill("Fictional later draft B");
    await page.clock.fastForward(10001);
    await expect(page.getByLabel("Original unsent message")).toHaveValue(
      "Fictional original message A",
    );
    await page.evaluate(() => (window as unknown as Harness).__release200());
    await page.clock.runFor(100);
    await expect(page.locator("#private-message")).toHaveValue(
      "Fictional later draft B",
    );
    await expect(page.getByLabel("Original unsent message")).toHaveValue(
      "Fictional original message A",
    );
    expect(await writes(page)).toHaveLength(1);
  });
