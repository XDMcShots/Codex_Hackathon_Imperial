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
 const request={url:String(url),method:init?.method??"GET",actor:new Headers(init?.headers).get("X-Emorapy-Expected-Principal"),body:init?.body};
 window.__requests.push(request);
 const n=window.__requests.filter(x=>x.method==="POST" && x.url.endsWith("/messages")).length;
 if(window.__mode.startsWith("stale-") && request.method==="POST") {
   const response=Response.json({error:{code:window.__mode==="stale-other-code"?"invalid_transition":"stale_version"}},{status:409});
   if(window.__mode==="stale-redirect") Object.defineProperty(response,"redirected",{value:true});
   return Promise.resolve(response);
 }
 if(window.__mode.startsWith("stale-") && request.method==="GET") {
   const mode=window.__mode;
   if(mode==="stale-403" || mode==="stale-500") return Promise.resolve(Response.json({error:{code:"unavailable"}},{status:Number(mode.slice(6))}));
   if(mode==="stale-late-401") return new Promise(resolve=>{window.__release401=()=>resolve(new Response(null,{status:401}));});
   const data=mode==="stale-malformed"?{}:{...savedThread,...(mode==="stale-wrong-thread"?{id:actor}:{}),...(mode==="stale-version"?{version:1}:{}),...(mode==="stale-archived"?{status:"archived"}:{})};
   const response=Response.json({data});
   if(mode==="stale-read-redirect") Object.defineProperty(response,"redirected",{value:true});
   return Promise.resolve(response);
 }
 if(["retry-401","late-get-body","bad-receipt","failed-get","archived-get"].includes(window.__mode) && request.method==="POST" && n===1) return Promise.resolve(Response.json({error:{code:"internal_failure",message:"Fictional uncertain response."}},{status:500}));
 if(window.__mode==="late-headers-body") return new Promise(resolve=>{window.__releaseHeaders=()=>resolve(new Response(new ReadableStream({start(){}}),{status:200}));});
 if(window.__mode==="low-version") return new Promise(resolve=>{window.__releaseHeaders=()=>resolve(Response.json({...envelope,data:{...envelope.data,thread:{...savedThread,version:1}},receipt:{...envelope.receipt,resultingVersion:1}}));});
 if(window.__mode==="late-get-body" && request.method==="POST") return Promise.resolve(Response.json(envelope));
 if(window.__mode==="late-get-body" && request.method==="GET") return new Promise(resolve=>{window.__releaseHeaders=()=>resolve(new Response(new ReadableStream({start(){}}),{status:200}));});
 if(window.__mode==="bad-receipt" && request.method==="POST") return Promise.resolve(Response.json({...envelope,receipt:{...envelope.receipt,targetId:threadId}}));
 if(["failed-get","archived-get"].includes(window.__mode) && request.method==="POST") return Promise.resolve(Response.json(envelope));
 if(window.__mode==="failed-get" && request.method==="GET") return Promise.resolve(Response.json({error:{code:"internal_failure"}},{status:500}));
 if(window.__mode==="archived-get" && request.method==="GET") return Promise.resolve(Response.json({data:{...savedThread,status:"archived"}}));
 if(window.__mode==="body") return Promise.resolve(new Response(new ReadableStream({start(controller){window.__releaseBody=()=>{controller.close();};}}),{status:200,headers:{"Content-Type":"application/json"}}));
 return new Promise(resolve=>{window.__release401=()=>{const response=new Response(null,{status:401});Object.defineProperty(response,"status",{get(){window.__late401Observed=true;return 401;}});resolve(response);};});
};
const archivedThread={id:"00000000-0000-4000-8000-000000000005",purpose:"daily_reflection",status:"archived",version:1,createdAt:"2026-01-01T00:00:00.000Z",updatedAt:"2026-01-01T00:00:00.000Z"};
const privatePage={threads:[archivedThread],olderCursor:"fictional-older"};
const index={privatePage,cases:[],relationship:null,privateUnavailable:false,sharedUnavailable:false};
function Harness(){const [mounted,setMounted]=React.useState(true);window.__unmount=()=>setMounted(false);return mounted?<PrivateConversationWorkspace><PrivateChat principal={{id:actor,displayName:"Fictional Maya"}} initialThread={thread} initialThreadList={privatePage} conversationIndex={index} modelProvider="fake" /><a href="/fictional-next">Fictional leave</a></PrivateConversationWorkspace>:<p>Fictional replacement page</p>;}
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
  __late401Observed?: boolean;
  __releaseHeaders(): void;
  __unmount(): void;
};
async function setup(page: Page, mode: string) {
  const result = await esbuild.build({
    stdin: {
      contents: fixture,
      resolveDir: process.cwd(),
      sourcefile: "active094-message.fixture.tsx",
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
  if (!script) throw new Error("No component test bundle was generated.");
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
  await page.getByRole("button", { name: "Send privately" }).click();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as unknown as Harness).__requests.filter(
            (x) => x.method === "POST" && x.url.endsWith("/messages"),
          ).length,
      ),
    )
    .toBe(1);
  await page.locator("#private-message").fill("Fictional later draft B");
}

for (const mode of ["stale-other-code", "stale-redirect"]) {
  test(`[ACTIVE-094] ${mode} keeps exact-message unknown recovery`, async ({
    page,
  }) => {
    await setup(page, mode);
    await expect(
      page.getByRole("button", { name: "Retry original message" }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Review latest messages" }),
    ).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "Send privately" }),
    ).toBeDisabled();
  });
}

for (const mode of [
  "stale-403",
  "stale-500",
  "stale-malformed",
  "stale-wrong-thread",
  "stale-version",
  "stale-archived",
  "stale-read-redirect",
]) {
  test(`[ACTIVE-094] ${mode} cannot release a rejected-message draft`, async ({
    page,
  }) => {
    await setup(page, mode);
    const review = page.getByRole("button", { name: "Review latest messages" });
    await review.click();
    await expect(
      page.getByText(
        "The latest messages could not be verified. Your draft is still here.",
      ),
    ).toBeVisible();
    await expect(review).toBeEnabled();
    await expect(
      page.getByRole("button", { name: "Send privately" }),
    ).toBeDisabled();
    await expect(page.locator("#private-message")).toHaveValue(
      "Fictional later draft B",
    );
    const requests = await page.evaluate(
      () => (window as unknown as Harness).__requests,
    );
    expect(
      requests.filter((request) => request.method === "POST"),
    ).toHaveLength(1);
    expect(requests.filter((request) => request.method === "GET")).toHaveLength(
      1,
    );
    expect(
      requests.every(
        (request) => request.actor === "00000000-0000-4000-8000-000000000001",
      ),
    ).toBe(true);
  });
}

test("[ACTIVE-094] a verified review after failure preserves later draft and requires an explicit new send", async ({
  page,
}) => {
  await setup(page, "stale-500");
  const review = page.getByRole("button", { name: "Review latest messages" });
  await review.click();
  await expect(
    page.getByText(
      "The latest messages could not be verified. Your draft is still here.",
    ),
  ).toBeVisible();
  await page.evaluate(() => {
    (window as unknown as Harness).__mode = "stale-valid";
  });
  await review.click();
  await expect(review).toHaveCount(0);
  await expect(page.locator("#private-message")).toHaveValue(
    "Fictional later draft B",
  );
  await expect(
    page.getByRole("button", { name: "Send privately" }),
  ).toBeEnabled();
  const before = await page.evaluate(
    () => (window as unknown as Harness).__requests,
  );
  expect(before.filter((request) => request.method === "POST")).toHaveLength(1);
  expect(before.filter((request) => request.method === "GET")).toHaveLength(2);
  await page.getByRole("button", { name: "Send privately" }).click();
  const after = await page.evaluate(
    () => (window as unknown as Harness).__requests,
  );
  const posts = after.filter((request) => request.method === "POST");
  expect(posts).toHaveLength(2);
  const first = JSON.parse(posts[0]!.body);
  const second = JSON.parse(posts[1]!.body);
  expect(second.clientMessageId).not.toBe(first.clientMessageId);
  expect(second).toMatchObject({
    text: "Fictional later draft B",
    expectedThreadVersion: 2,
  });
  expect(after.some((request) => request.url.includes("/runs"))).toBe(false);
});

test("[ACTIVE-094] late review 401 still removes the original private view", async ({
  page,
}) => {
  await setup(page, "stale-late-401");
  await page.getByRole("button", { name: "Review latest messages" }).click();
  await page.clock.fastForward(16_000);
  await expect(
    page.getByRole("button", { name: "Review latest messages" }),
  ).toBeEnabled();
  await page.evaluate(() => (window as unknown as Harness).__release401());
  await expect(page.locator("#private-message")).not.toBeVisible();
  const requests = await page.evaluate(
    () => (window as unknown as Harness).__requests,
  );
  expect(requests.filter((request) => request.method === "POST")).toHaveLength(
    1,
  );
});
test("[ACTIVE-094] unconfirmed message visibly disables thread-changing controls", async ({
  page,
}) => {
  await setup(page, "retry-401");
  await expect(
    page.getByRole("button", { name: "Retry original message" }),
  ).toBeVisible();
  await page
    .getByRole("combobox", { name: "Filter conversations" })
    .selectOption("archived");
  await expect
    .soft(
      page.locator(
        'button[data-thread-id="00000000-0000-4000-8000-000000000005"]',
      ),
    )
    .toBeDisabled({ timeout: 500 });
  await expect
    .soft(page.getByRole("button", { name: "Load older conversations" }))
    .toBeEnabled();
  await page.getByRole("button", { name: "Conversation details" }).click();
  const drawer = page.getByRole("dialog", { name: "Conversation details" });
  for (const name of [
    "New conversation",
    "Archive conversation",
    "Reset continuity",
    "Use current conversation only",
  ]) {
    await expect
      .soft(drawer.getByRole("button", { name, exact: true }))
      .toBeDisabled({ timeout: 500 });
  }
});
test("[ACTIVE-094] an unconfirmed operation warns before leaving even with an empty later draft", async ({
  page,
}) => {
  await setup(page, "retry-401");
  await expect(
    page.getByRole("button", { name: "Retry original message" }),
  ).toBeVisible();
  await page.locator("#private-message").fill("");
  const blocked = await page.evaluate(() => {
    const event = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(event);
    return event.defaultPrevented;
  });
  expect(blocked).toBe(true);
  const dialog = page.waitForEvent("dialog");
  const leave = page.getByRole("link", { name: "Fictional leave" }).click();
  const confirmation = await dialog;
  expect(confirmation.message()).toMatch(/unconfirmed.*recovery state/i);
  await confirmation.dismiss();
  await leave;
  await expect(
    page.getByRole("button", { name: "Retry original message" }),
  ).toBeVisible();
});
for (const mode of ["bad-receipt", "failed-get", "archived-get"] as const) {
  test(`[ACTIVE-094] ${mode} does not clear the exact-message hold`, async ({
    page,
  }) => {
    await setup(page, mode);
    const retry = page.getByRole("button", { name: "Retry original message" });
    await expect(retry).toBeVisible();
    await retry.click();
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            (window as unknown as Harness).__requests.filter(
              (x) => x.method === "POST" && x.url.endsWith("/messages"),
            ).length,
        ),
      )
      .toBe(2);
    if (mode !== "bad-receipt")
      await expect
        .poll(() =>
          page.evaluate(
            () =>
              (window as unknown as Harness).__requests.filter(
                (x) =>
                  x.method === "GET" &&
                  x.url.endsWith(
                    "/threads/00000000-0000-4000-8000-000000000002",
                  ),
              ).length,
          ),
        )
        .toBe(1);
    await expect(retry).toBeEnabled();
    await expect(page.locator("#private-message")).toHaveValue(
      "Fictional later draft B",
    );
    const requests = await page.evaluate(
      () => (window as unknown as Harness).__requests,
    );
    expect(
      requests.filter((x) => x.method === "POST" && x.url.endsWith("/runs")),
    ).toHaveLength(0);
  });
}
test("[ACTIVE-094] a receipt version not newer than the frozen expected version stays unconfirmed", async ({
  page,
}) => {
  await setup(page, "low-version");
  await page.evaluate(() => (window as unknown as Harness).__releaseHeaders());
  await expect(
    page.getByRole("button", { name: "Retry original message" }),
  ).toBeVisible();
  await expect(page.locator("#private-message")).toHaveValue(
    "Fictional later draft B",
  );
  const requests = await page.evaluate(
    () => (window as unknown as Harness).__requests,
  );
  expect(
    requests.filter((x) => x.method === "POST" && x.url.endsWith("/messages")),
  ).toHaveLength(1);
  expect(
    requests.filter((x) => x.method === "POST" && x.url.endsWith("/runs")),
  ).toHaveLength(0);
});
for (const mode of ["late-headers-body", "late-get-body"] as const) {
  test(`[ACTIVE-094] ${mode} shares its exchange's 10-second deadline`, async ({
    page,
  }) => {
    await setup(page, mode);
    if (mode === "late-get-body") {
      const retry = page.getByRole("button", {
        name: "Retry original message",
      });
      await expect(retry).toBeVisible();
      await retry.click();
      await expect
        .poll(() =>
          page.evaluate(
            () =>
              (window as unknown as Harness).__requests.filter(
                (x) => x.method === "POST" && x.url.endsWith("/messages"),
              ).length,
          ),
        )
        .toBe(2);
    }
    if (mode === "late-get-body") {
      await expect
        .poll(() =>
          page.evaluate(
            () =>
              (window as unknown as Harness).__requests.filter(
                (x) =>
                  x.method === "GET" &&
                  x.url.endsWith(
                    "/threads/00000000-0000-4000-8000-000000000002",
                  ),
              ).length,
          ),
        )
        .toBe(1);
    }
    await page.clock.fastForward(9_000);
    await page.evaluate(() =>
      (window as unknown as Harness).__releaseHeaders(),
    );
    await page.clock.fastForward(1_001);
    const retry = page.getByRole("button", { name: "Retry original message" });
    await expect(retry).toBeVisible();
    await expect(retry).toBeEnabled();
    await expect(page.locator("#private-message")).toHaveValue(
      "Fictional later draft B",
    );
    const requests = await page.evaluate(
      () => (window as unknown as Harness).__requests,
    );
    expect(
      requests.filter(
        (x) => x.method === "POST" && x.url.endsWith("/messages"),
      ),
    ).toHaveLength(mode === "late-get-body" ? 2 : 1);
    expect(
      requests.filter((x) => x.method === "POST" && x.url.endsWith("/runs")),
    ).toHaveLength(0);
  });
}
for (const mode of ["headers", "body"] as const) {
  test(`[ACTIVE-094] stalled message ${mode} enters a bounded unknown hold without automatic replay`, async ({
    page,
  }) => {
    await setup(page, mode);
    await page.clock.fastForward(60_000);
    await expect(
      page.getByRole("button", { name: "Retry original message" }),
    ).toBeVisible();
    await expect(page.getByText(/first time/i)).toBeVisible();
    await expect(page.locator("#private-message")).toHaveValue(
      "Fictional later draft B",
    );
    await expect(
      page.getByRole("button", { name: "Send privately" }),
    ).toBeDisabled();
    const requests = await page.evaluate(
      () => (window as unknown as Harness).__requests,
    );
    expect(
      requests.filter(
        (x) => x.method === "POST" && x.url.endsWith("/messages"),
      ),
    ).toHaveLength(1);
    expect(
      requests.filter((x) => x.method === "POST" && x.url.endsWith("/runs")),
    ).toHaveLength(0);
  });
}
for (const unmounted of [false, true]) {
  test(`[ACTIVE-094] late retry 401 ${unmounted ? "cannot affect a replacement page" : "invalidates the mounted private workspace"}`, async ({
    page,
  }) => {
    await setup(page, "retry-401");
    const retry = page.getByRole("button", { name: "Retry original message" });
    await expect(retry).toBeVisible();
    await retry.click();
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            (window as unknown as Harness).__requests.filter(
              (x) => x.method === "POST" && x.url.endsWith("/messages"),
            ).length,
        ),
      )
      .toBe(2);
    await page.clock.fastForward(60_000);
    if (unmounted) {
      await page.evaluate(() => (window as unknown as Harness).__unmount());
      await expect(page.getByText("Fictional replacement page")).toBeVisible();
    }
    await page.evaluate(() => (window as unknown as Harness).__release401());
    await expect
      .poll(() =>
        page.evaluate(() => (window as unknown as Harness).__late401Observed),
      )
      .toBe(true);
    if (unmounted) {
      await expect(page.getByText("Fictional replacement page")).toBeVisible();
      await expect(
        page.getByRole("heading", { name: "Sign in to continue" }),
      ).toHaveCount(0);
    } else {
      await expect(
        page.getByRole("heading", { name: "Sign in to continue" }),
      ).toBeVisible();
      await expect(page.locator("#private-message")).toBeHidden();
    }
    const requests = await page.evaluate(
      () => (window as unknown as Harness).__requests,
    );
    const posts = requests.filter(
      (x) => x.method === "POST" && x.url.endsWith("/messages"),
    );
    expect(posts).toHaveLength(2);
    expect(posts[1]).toEqual(posts[0]);
    expect(
      requests.filter((x) => x.method === "POST" && x.url.endsWith("/runs")),
    ).toHaveLength(0);
  });
}
