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
window.__fixtureMode = "transport";
window.fetch = (url, init) => {
 const request = {url:String(url), method:init?.method ?? "GET", actor:new Headers(init?.headers).get("X-Emorapy-Expected-Principal"), key:new Headers(init?.headers).get("Idempotency-Key"), body:init?.body};
 window.__raceRequests.push(request);
 if (request.url.endsWith("/runs") && window.__fixtureMode === "retry-release") {
  return new Promise(resolve => { window.__releaseRetry=()=>resolve(Response.json({error:{code:"invalid_request",message:"Fictional validation failure."}},{status:400})); });
 }
 if (request.url.includes("future-use-withdrawals") && window.__fixtureMode === "body") {
  const stream = new ReadableStream({ start(controller) {
   init?.signal?.addEventListener("abort", () => controller.error(new DOMException("Aborted", "AbortError")), {once:true});
   window.__releaseBody = () => {
    const updated = {...message, futureModelUseState:"withdrawn", futureModelUseVersion:2, canStructure:false, canWithdrawFutureUse:false};
    const data = { thread:{...thread, eligibilityEpoch:2, messages:[updated]}, dependencyClosure:{dependentRunCount:0,dependentOutputCount:0} };
    const receipt = { operationId:"00000000-0000-4000-8000-000000000005",commandType:"private_message.withdraw_future_use",targetId:message.id,resultingVersion:2,idempotencyStatus:"created",committedAt:"2026-01-01T00:00:00.000Z" };
    controller.enqueue(new TextEncoder().encode(JSON.stringify({data,receipt}))); controller.close(); window.__bodyReleased = true;
   };
  }});
  return Promise.resolve(new Response(stream,{status:200,headers:{"Content-Type":"application/json"}}));
 }
 return new Promise((_, reject) => init?.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), {once:true}));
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
          `  (globalThis as unknown as { __privateRace: unknown }).__privateRace = { withdraw: withdrawMessageFutureUse, send: sendMessage, retry: retryConversation, reflection: () => structureMessage("00000000-0000-4000-8000-000000000007"), reset: () => applyLifecycleTransition("reset"), thread };\n${anchor}`,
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
  __fixtureMode: string;
  __raceRequests: Array<{
    url: string;
    method: string;
    actor: string;
    key: string;
    body: string;
  }>;
  __privateRace: Record<
    "withdraw" | "send" | "retry" | "reflection" | "reset",
    () => Promise<void>
  >;
  __releaseBody(): void;
  __releaseRetry(): void;
  __bodyReleased: boolean;
  __unmountChat(): void;
};
async function setup(page: import("@playwright/test").Page) {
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
    article.getByRole("group", { name: "Stop future AI use of this message?" }),
  ).toBeVisible();
}
for (const mode of ["transport", "body"] as const) {
  test(`[ACTIVE-102] controlled withdrawal ${mode} deadline holds draft and never retries`, async ({
    page,
  }) => {
    await setup(page);
    await page.evaluate((mode) => {
      const w = window as unknown as Harness;
      w.__fixtureMode = mode;
      void w.__privateRace.withdraw();
    }, mode);
    await expect
      .poll(() =>
        page.evaluate(
          () => (window as unknown as Harness).__raceRequests.length,
        ),
      )
      .toBe(1);
    await page.clock.fastForward(10_001);
    await expect(
      page.getByRole("heading", {
        name: "Future AI use could not be confirmed",
      }),
    ).toBeVisible();
    await expect(page.getByLabel("Unsent private draft")).toHaveValue(
      "Fictional unsent draft",
    );
    await page.clock.fastForward(60_000);
    const requests = await page.evaluate(
      () => (window as unknown as Harness).__raceRequests,
    );
    expect(requests).toHaveLength(1);
    expect(requests[0]?.actor).toBe(actor);
    expect(requests[0]?.url).toContain("future-use-withdrawals");
  });
}
for (const other of ["send", "retry", "reflection", "reset"] as const)
  for (const first of ["withdraw", other] as const) {
    test(`[ACTIVE-102] controlled same tick ${first} before ${first === "withdraw" ? other : "withdraw"}`, async ({
      page,
    }) => {
      await setup(page);
      await page.evaluate(
        ({ first, other }) => {
          const w = window as unknown as Harness;
          void w.__privateRace[first]();
          void w.__privateRace[first === "withdraw" ? other : "withdraw"]();
        },
        { first, other },
      );
      await expect
        .poll(() =>
          page.evaluate(
            () => (window as unknown as Harness).__raceRequests.length,
          ),
        )
        .toBeGreaterThan(0);
      const requests = await page.evaluate(
        () => (window as unknown as Harness).__raceRequests,
      );
      expect(requests).toHaveLength(1);
      expect(requests[0]?.actor).toBe(actor);
      expect(requests[0]?.url.includes("future-use-withdrawals")).toBe(
        first === "withdraw",
      );
    });
  }
test("[ACTIVE-102] controlled standalone conversation retry dispatches for its eligible source", async ({
  page,
}) => {
  await setup(page);
  await page.evaluate(
    () => void (window as unknown as Harness).__privateRace.retry(),
  );
  await expect
    .poll(() =>
      page.evaluate(() => (window as unknown as Harness).__raceRequests.length),
    )
    .toBe(1);
  const requests = await page.evaluate(
    () => (window as unknown as Harness).__raceRequests,
  );
  expect(requests[0]?.actor).toBe(actor);
  expect(requests[0]?.url).toBe(`/api/private/threads/${threadId}/runs`);
  expect(requests[0]?.method).toBe("POST");
  expect(requests[0]?.key).toBeTruthy();
  expect(JSON.parse(requests[0]!.body)).toEqual({
    sourceMessageId: "00000000-0000-4000-8000-000000000007",
    taskId: "AI-PRI-CONVERSE-001",
  });
});

test("[ACTIVE-102] controlled pending retry keeps the visible future-use confirmation disabled", async ({
  page,
}) => {
  await setup(page);
  const confirmation = page.getByRole("group", {
    name: "Stop future AI use of this message?",
  });
  const withdraw = confirmation.getByRole("button", {
    name: "Stop future AI use",
    exact: true,
  });
  await expect(withdraw).toBeEnabled();
  await page.getByRole("button", { name: "Retry response" }).click();
  await expect
    .poll(() =>
      page.evaluate(() => (window as unknown as Harness).__raceRequests.length),
    )
    .toBe(1);
  await expect(withdraw).toBeDisabled();
  await page.clock.fastForward(120_000);
  await expect(withdraw).toBeDisabled();
  const requests = await page.evaluate(
    () => (window as unknown as Harness).__raceRequests,
  );
  expect(requests).toHaveLength(1);
  expect(requests[0]?.url).toBe(`/api/private/threads/${threadId}/runs`);
  expect(requests[0]?.actor).toBe(actor);
  await expect(page.locator("#private-message")).toHaveValue(
    "Fictional unsent draft",
  );
});

test("[ACTIVE-102] controlled completed retry releases the future-use confirmation", async ({
  page,
}) => {
  await setup(page);
  await page.evaluate(
    () => ((window as unknown as Harness).__fixtureMode = "retry-release"),
  );
  const withdraw = page
    .getByRole("group", { name: "Stop future AI use of this message?" })
    .getByRole("button", { name: "Stop future AI use", exact: true });
  await expect(withdraw).toBeEnabled();
  await page.getByRole("button", { name: "Retry response" }).click();
  await expect(withdraw).toBeDisabled();
  await page.evaluate(() => (window as unknown as Harness).__releaseRetry());
  await expect(withdraw).toBeEnabled();
  const requests = await page.evaluate(
    () => (window as unknown as Harness).__raceRequests,
  );
  expect(requests).toHaveLength(1);
  expect(requests[0]?.url).toBe(`/api/private/threads/${threadId}/runs`);
  expect(requests[0]?.actor).toBe(actor);
  await expect(page.locator("#private-message")).toHaveValue(
    "Fictional unsent draft",
  );
});
for (const mode of ["denied-body", "unmount-body"] as const) {
  test(`[ACTIVE-102] controlled late withdrawal body ${mode}`, async ({
    page,
  }) => {
    await setup(page);
    await page.evaluate(() => {
      const w = window as unknown as Harness;
      w.__fixtureMode = "body";
      void w.__privateRace.withdraw();
    });
    await expect
      .poll(() =>
        page.evaluate(
          () => typeof (window as unknown as Harness).__releaseBody,
        ),
      )
      .toBe("function");
    if (mode === "denied-body") {
      await page.getByRole("button", { name: "Simulate other 401" }).click();
      await expect(
        page.getByRole("heading", { name: "Sign in to continue" }),
      ).toBeVisible();
    } else {
      await page.evaluate(() => (window as unknown as Harness).__unmountChat());
      await expect(page.getByText("Replacement page")).toBeVisible();
    }
    await page.evaluate(() => (window as unknown as Harness).__releaseBody());
    await expect
      .poll(() =>
        page.evaluate(() => (window as unknown as Harness).__bodyReleased),
      )
      .toBe(true);
    await page.clock.runFor(100);
    const requests = await page.evaluate(
      () => (window as unknown as Harness).__raceRequests,
    );
    expect(requests).toHaveLength(1);
    expect(requests[0]?.actor).toBe(actor);
    if (mode === "denied-body") {
      await expect(
        page.getByRole("heading", { name: "Sign in to continue" }),
      ).toBeVisible();
      await expect(page.locator("#private-message")).toBeHidden();
      await expect(page.locator("#private-message")).toHaveValue(
        "Fictional unsent draft",
      );
    } else await expect(page.getByText("Replacement page")).toBeVisible();
  });
}
