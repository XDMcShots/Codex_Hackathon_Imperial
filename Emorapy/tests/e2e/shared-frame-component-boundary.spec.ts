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
  "src/features/room/repair-room.tsx",
);
const actor = "00000000-0000-4000-8000-000000000001";

const fixture = String.raw`
import React from "react";
import { createRoot } from "react-dom/client";
import { RepairRoom } from "@/features/room/repair-room";
import { ConversationWorkspace } from "@/features/chats/conversation-workspace";
const room = {"roomId":"00000000-0000-4000-8000-000000000002","caseId":"00000000-0000-4000-8000-000000000003","relationshipId":"00000000-0000-4000-8000-000000000004","neutralTopic":"Fictional Room","roomVersion":8,"status":"room_active","interaction":"active","readOnlyReason":null,"participants":[{"id":"00000000-0000-4000-8000-000000000005","displayName":"Daniel","avatarKey":"daniel","isCurrentUser":false},{"id":"00000000-0000-4000-8000-000000000001","displayName":"Maya","avatarKey":"maya","isCurrentUser":true}],"aiOperations":{"directConversation":{"state":"available","reason":null},"agreementDraft":{"state":"not_available","recoveryDisposition":"none"}},"charter":{"version":2,"policyVersion":1,"mode":"mention","triggers":[],"status":"effective","resolutionKind":"bilateral_approval","proposerUserId":"00000000-0000-4000-8000-000000000001","proposerDisplayName":"Maya","decisions":[{"participantUserId":"00000000-0000-4000-8000-000000000005","participantDisplayName":"Daniel","decision":"approve","decidedAt":"2026-10-28T21:56:14.709Z"},{"participantUserId":"00000000-0000-4000-8000-000000000001","participantDisplayName":"Maya","decision":"approve","decidedAt":"2026-10-28T21:56:14.685Z"}],"ordinaryAiOutputEnabled":false,"outputAvailability":"shared_frame_only","boundary":"Emorapy on request: Emorapy replies only when one of you writes @Emorapy. A shared summary is optional and needs its own request.","createdAt":"2026-10-28T21:56:14.685Z"},"pendingCharter":null,"sharedFrame":null,"latestSourceChange":null,"perspectiveExchange":null,"agreement":null,"activity":null,"unavailableSupport":[],"trustLedger":{"schemaVersion":1,"aiAuthority":{"mode":"mention","status":"effective","sourceLabel":"Room setting both of you agreed","ordinaryAiOutputEnabled":false,"boundary":"Emorapy on request: Emorapy replies only when one of you writes @Emorapy. A shared summary is optional and needs its own request."},"context":{"status":"not_assembled","eligibleSharedSources":[{"key":"shared_human_conversation","label":"This Room's messages","ownership":"Each message shows who wrote it; Emorapy's earlier replies are context only","scope":"This Room only","currentUse":"When one of you writes @Emorapy and Emorapy is available, it may read the Room's recent messages. Its own earlier replies are context, not evidence. Ordinary messages never trigger Emorapy."},{"key":"effective_room_charter","label":"Rules for this Room","ownership":"Shared by both of you","scope":"This Room only","currentUse":"Sets what Emorapy may do here. Each request is still checked before Emorapy replies."}]},"privateBoundary":{"categories":["Each person's private conversations with their companion","Private notes and drafts","Words not approved for sharing","Private follow-ups and safety details"],"explanation":"These are kinds of private information, not a report that either person has any."},"decisionCore":{"status":"not_assembled","explanation":"No shared summary has been prepared. This does not describe separate requests to Emorapy."},"consent":{"scope":"case_limited","privateSourceStatus":"no_private_source_in_use","explanation":"No private words are currently shared with Emorapy."}},"messages":[],"olderCursor":null,"nextCursor":null,"eventCursor":"fictional-cursor","availableActions":["send_message","propose_charter","generate_shared_frame","request_direct_mention","propose_perspective_exchange"]};
window.__frameRequests=[]; window.__frameReads=0; window.__readDenied=false; window.__frameMode="transport";
class Stream extends EventTarget { static OPEN=1; readyState=0; onopen=null; onerror=null; constructor(){super();queueMicrotask(()=>{if(this.readyState===2)return;this.readyState=1;this.onopen?.(new Event("open"));});} close(){this.readyState=2;} }
window.EventSource=Stream;
window.fetch=(url,init)=>{
 const request={url:String(url),method:init?.method??"GET",actor:new Headers(init?.headers).get("X-Emorapy-Expected-Principal"),key:new Headers(init?.headers).get("Idempotency-Key"),body:init?.body};
 if(request.method!=="POST") { if(request.url.startsWith("/api/rooms/")){window.__frameReads++;return Promise.resolve(window.__readDenied ? Response.json({error:{code:"forbidden"}},{status:403}) : Response.json({data:room}));} throw new Error("Unexpected GET "+request.url); }
 window.__frameRequests.push(request);
 if(window.__frameMode==="transport")return new Promise((_,reject)=>init?.signal?.addEventListener("abort",()=>reject(new DOMException("Aborted","AbortError")),{once:true}));
 if(window.__frameMode==="held-401")return new Promise(resolve=>{window.__releaseResponse=()=>{resolve(new Response(null,{status:401}));window.__released=true;};});
 if(window.__frameMode==="held-200")return new Promise(resolve=>{window.__releaseResponse=()=>{resolve(Response.json({data:{frame:{id:"00000000-0000-4000-8000-000000000008",version:1,manifestHash:"f".repeat(64)},roomVersion:room.roomVersion+1},receipt:{commandType:"shared_frame.generate",operationId:"00000000-0000-4000-8000-000000000009",targetId:room.caseId,resultingVersion:room.roomVersion+1,idempotencyStatus:"created"}}));window.__released=true;};});
 if(window.__frameMode==="same-401")return Promise.resolve(new Response(null,{status:401}));
 if(window.__frameMode==="body")return Promise.resolve(new Response(new ReadableStream({start(controller){init?.signal?.addEventListener("abort",()=>controller.error(new DOMException("Aborted","AbortError")),{once:true});window.__releaseBody=()=>{controller.enqueue(new TextEncoder().encode(JSON.stringify({data:{},receipt:{}})));controller.close();window.__released=true;};}}),{status:200,headers:{"Content-Type":"application/json"}}));
 const payload={data:{frame:{id:"00000000-0000-4000-8000-000000000008",version:1,manifestHash:"f".repeat(64)},roomVersion:room.roomVersion+1},receipt:{commandType:window.__frameMode==="wrong-command"?"other":"shared_frame.generate",operationId:"00000000-0000-4000-8000-000000000009",targetId:window.__frameMode==="wrong-target"?"00000000-0000-4000-8000-000000000010":room.caseId,resultingVersion:room.roomVersion+1,idempotencyStatus:"created"}};
 return Promise.resolve(Response.json(window.__frameMode==="malformed"?{data:payload.data}:payload));
};
function Harness(){const [mounted,setMounted]=React.useState(true);window.__unmountRoom=()=>setMounted(false);return <ConversationWorkspace roomId={room.roomId}><p>Fictional sibling metadata</p>{mounted?<RepairRoom initialRoom={room} initialSafety={null} initialSharedMemory={null} initialLifecycle={null}/>:<p>Replacement page</p>}</ConversationWorkspace>}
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
    build.onResolve({ filter: /repair-room(?:\.tsx)?$/ }, ({ path: name }) => ({
      path: name,
      namespace: "private-source",
    }));
    build.onLoad({ filter: /.*/, namespace: "private-source" }, () => {
      const source = readFileSync(sourcePath, "utf8");
      const anchor = "  const currentUser = room.participants.find(";
      if (source.split(anchor).length !== 2)
        throw new Error("RepairRoom test hook anchor changed");
      return {
        contents: source.replace(
          anchor,
          `  (globalThis as unknown as { __frameHook: unknown }).__frameHook = { generate: generateSharedFrame, refresh: () => refreshRoom("manual"), room };\n${anchor}`,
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

test("[ACTIVE-067] controlled late Frame 401 after another same-mounted Room denial hides workspace", async ({
  page,
}) => {
  await setup(page);
  await page.evaluate(() => {
    const w = window as unknown as Harness;
    w.__frameMode = "held-401";
    void w.__frameHook.generate();
  });
  await expect
    .poll(() =>
      page.evaluate(
        () => typeof (window as unknown as Harness).__releaseResponse,
      ),
    )
    .toBe("function");
  await expect
    .poll(() =>
      page.evaluate(() =>
        Object.values(sessionStorage).some((value) =>
          value.includes("Fictional human draft"),
        ),
      ),
    )
    .toBe(true);
  await page.evaluate(() => {
    const w = window as unknown as Harness;
    w.__readDenied = true;
    void w.__frameHook.refresh();
  });
  await expect(
    page.getByRole("heading", { name: "Reload this room to continue." }),
  ).toBeVisible();
  await expect(page.getByText("Fictional sibling metadata")).toBeVisible();
  await page.evaluate(() => (window as unknown as Harness).__releaseResponse());
  await expect
    .poll(() => page.evaluate(() => (window as unknown as Harness).__released))
    .toBe(true);
  await page.clock.runFor(100);
  await expect(
    page.getByRole("heading", { name: "Reload this room to continue." }),
  ).toBeVisible();
  await expect(page.getByText("Fictional sibling metadata")).toHaveCount(0);
  expect(
    await page.evaluate(() =>
      Object.values(sessionStorage).some((value) =>
        value.includes("Fictional human draft"),
      ),
    ),
  ).toBe(true);
});

type Harness = {
  __frameMode: string;
  __readDenied: boolean;
  __frameReads: number;
  __frameRequests: Array<{
    url: string;
    method: string;
    actor: string;
    key: string;
    body: string;
  }>;
  __frameHook: { generate(): Promise<void>; refresh(): Promise<void> };
  __releaseResponse(): void;
  __released: boolean;
  __unmountRoom(): void;
};
async function setup(page: import("@playwright/test").Page) {
  const script = await bundle();
  await page.clock.install();
  await page.route("https://frame.fixture.test/", (route) =>
    route.fulfill({
      status: 200,
      contentType: "text/html",
      body: '<!doctype html><html><body><div id="root"></div></body></html>',
    }),
  );
  await page.goto("https://frame.fixture.test/");
  await page.addScriptTag({ content: script });
  await expect
    .poll(() =>
      page.evaluate(() => typeof (window as unknown as Harness).__frameHook),
    )
    .toBe("object");
  await expect(page.getByLabel("Message the room")).toBeVisible();
  await page.getByLabel("Message the room").fill("Fictional human draft");
  await expect(page.getByText(/Connecting to the Room/)).toHaveCount(0);
}
for (const mode of [
  "same-tick",
  "transport",
  "body",
  "malformed",
  "wrong-command",
  "wrong-target",
  "same-401",
  "late-401",
  "late-200",
  "timeout-late-401",
  "timeout-late-200",
] as const) {
  test(`[ACTIVE-067] controlled Frame ${mode}`, async ({ page }) => {
    await setup(page);
    await page.evaluate((mode) => {
      const w = window as unknown as Harness;
      w.__frameMode =
        mode === "same-tick"
          ? "transport"
          : mode === "late-401" ||
              mode === "late-200" ||
              mode === "timeout-late-401" ||
              mode === "timeout-late-200"
            ? mode.endsWith("401")
              ? "held-401"
              : "held-200"
            : mode;
      void w.__frameHook.generate();
      if (mode === "same-tick") void w.__frameHook.generate();
    }, mode);
    await expect
      .poll(() =>
        page.evaluate(
          () => (window as unknown as Harness).__frameRequests.length,
        ),
      )
      .toBeGreaterThan(0);
    const requests = await page.evaluate(
      () => (window as unknown as Harness).__frameRequests,
    );
    expect(requests).toHaveLength(1);
    expect(requests[0]?.actor).toBe(actor);
    expect(requests[0]?.key).toBeTruthy();
    if (mode === "same-tick") return;
    if (mode === "same-401") {
      await expect(
        page.getByRole("heading", { name: "Reload this room to continue." }),
      ).toBeVisible();
      return;
    }
    if (mode === "timeout-late-401" || mode === "timeout-late-200") {
      await page.clock.fastForward(10_001);
      await expect(
        page.getByText(
          "The shared summary could not be confirmed. It may have been added or may still be processing.",
        ),
      ).toBeVisible();
      await expect(page.getByLabel("Message the room")).toHaveValue(
        "Fictional human draft",
      );
      const reads = await page.evaluate(
        () => (window as unknown as Harness).__frameReads,
      );
      await page.evaluate(() =>
        (window as unknown as Harness).__releaseResponse(),
      );
      await expect
        .poll(() =>
          page.evaluate(() => (window as unknown as Harness).__released),
        )
        .toBe(true);
      await page.clock.runFor(100);
      expect(
        await page.evaluate(() => (window as unknown as Harness).__frameReads),
      ).toBe(reads);
      expect(
        await page.evaluate(
          () => (window as unknown as Harness).__frameRequests.length,
        ),
      ).toBe(1);
      if (mode === "timeout-late-401")
        await expect(
          page.getByRole("heading", { name: "Reload this room to continue." }),
        ).toBeVisible();
      else
        await expect(
          page.getByText(
            "The shared summary could not be confirmed. It may have been added or may still be processing.",
          ),
        ).toBeVisible();
      return;
    }
    if (mode === "late-401" || mode === "late-200") {
      await expect
        .poll(() =>
          page.evaluate(
            () => typeof (window as unknown as Harness).__releaseResponse,
          ),
        )
        .toBe("function");
      await page.evaluate(() => (window as unknown as Harness).__unmountRoom());
      await expect(page.getByText("Replacement page")).toBeVisible();
      const reads = await page.evaluate(
        () => (window as unknown as Harness).__frameReads,
      );
      await page.evaluate(() =>
        (window as unknown as Harness).__releaseResponse(),
      );
      await expect
        .poll(() =>
          page.evaluate(() => (window as unknown as Harness).__released),
        )
        .toBe(true);
      await page.clock.runFor(100);
      await expect(page.getByText("Replacement page")).toBeVisible();
      expect(
        await page.evaluate(() => (window as unknown as Harness).__frameReads),
      ).toBe(reads);
      await expect(
        page.getByRole("heading", { name: "Reload this room to continue." }),
      ).toHaveCount(0);
      return;
    }
    if (mode === "transport" || mode === "body")
      await page.clock.fastForward(10_001);
    await expect(
      page.getByText(
        "The shared summary could not be confirmed. It may have been added or may still be processing.",
      ),
    ).toBeVisible();
    await expect(page.getByLabel("Message the room")).toHaveValue(
      "Fictional human draft",
    );
    if (mode === "transport" || mode === "body")
      await page.clock.fastForward(60_000);
    expect(
      await page.evaluate(
        () => (window as unknown as Harness).__frameRequests.length,
      ),
    ).toBe(1);
  });
}
