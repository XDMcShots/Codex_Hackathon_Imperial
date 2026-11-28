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

const fixture = String.raw`
import React from "react";
import { createRoot } from "react-dom/client";
import { RepairRoom } from "@/features/room/repair-room";
import { ConversationWorkspace } from "@/features/chats/conversation-workspace";
const room = {"roomId":"00000000-0000-4000-8000-000000000002","caseId":"00000000-0000-4000-8000-000000000003","relationshipId":"00000000-0000-4000-8000-000000000004","neutralTopic":"Fictional Room","roomVersion":8,"status":"room_active","interaction":"active","readOnlyReason":null,"participants":[{"id":"00000000-0000-4000-8000-000000000005","displayName":"Daniel","avatarKey":"daniel","isCurrentUser":false},{"id":"00000000-0000-4000-8000-000000000001","displayName":"Maya","avatarKey":"maya","isCurrentUser":true}],"aiOperations":{"directConversation":{"state":"available","reason":null},"agreementDraft":{"state":"not_available","recoveryDisposition":"none"}},"charter":{"version":2,"policyVersion":1,"mode":"mention","triggers":[],"status":"effective","resolutionKind":"bilateral_approval","proposerUserId":"00000000-0000-4000-8000-000000000001","proposerDisplayName":"Maya","decisions":[{"participantUserId":"00000000-0000-4000-8000-000000000005","participantDisplayName":"Daniel","decision":"approve","decidedAt":"2026-10-28T21:56:14.709Z"},{"participantUserId":"00000000-0000-4000-8000-000000000001","participantDisplayName":"Maya","decision":"approve","decidedAt":"2026-10-28T21:56:14.685Z"}],"ordinaryAiOutputEnabled":false,"outputAvailability":"shared_frame_only","boundary":"Emorapy on request: Emorapy replies only when one of you writes @Emorapy. A shared summary is optional and needs its own request.","createdAt":"2026-10-28T21:56:14.685Z"},"pendingCharter":null,"sharedFrame":null,"latestSourceChange":null,"perspectiveExchange":null,"agreement":null,"activity":null,"unavailableSupport":[],"trustLedger":{"schemaVersion":1,"aiAuthority":{"mode":"mention","status":"effective","sourceLabel":"Room setting both of you agreed","ordinaryAiOutputEnabled":false,"boundary":"Emorapy on request: Emorapy replies only when one of you writes @Emorapy. A shared summary is optional and needs its own request."},"context":{"status":"not_assembled","eligibleSharedSources":[{"key":"shared_human_conversation","label":"This Room's messages","ownership":"Each message shows who wrote it; Emorapy's earlier replies are context only","scope":"This Room only","currentUse":"When one of you writes @Emorapy and Emorapy is available, it may read the Room's recent messages. Its own earlier replies are context, not evidence. Ordinary messages never trigger Emorapy."},{"key":"effective_room_charter","label":"Rules for this Room","ownership":"Shared by both of you","scope":"This Room only","currentUse":"Sets what Emorapy may do here. Each request is still checked before Emorapy replies."}]},"privateBoundary":{"categories":["Each person's private conversations with their companion","Private notes and drafts","Words not approved for sharing","Private follow-ups and safety details"],"explanation":"These are kinds of private information, not a report that either person has any."},"decisionCore":{"status":"not_assembled","explanation":"No shared summary has been prepared. This does not describe separate requests to Emorapy."},"consent":{"scope":"case_limited","privateSourceStatus":"no_private_source_in_use","explanation":"No private words are currently shared with Emorapy."}},"messages":[],"olderCursor":null,"nextCursor":null,"eventCursor":"fictional-cursor","availableActions":["send_message","propose_charter","generate_shared_frame","request_direct_mention","propose_perspective_exchange"]};
const sourceId="00000000-0000-4000-8000-000000000007";
const source={id:sourceId,authorType:"human",authorUserId:"00000000-0000-4000-8000-000000000001",authorDisplayName:"Maya",authorAvatarKey:"maya",isCurrentUser:true,messageType:"human",facilitatorRequested:true,facilitatorRequestRecoverable:true,facilitatorRequestStatus:"not_started",facilitatorRequestKind:"direct_conversation",text:"@Emorapy fictional source A",status:"saved",version:1,createdAt:"2026-01-01T00:00:00.000Z",exactContextLinks:[]};
room.messages=[source]; window.__requests=[];window.__reads=0;window.__mode="500";window.__holdRead=false;window.__status="not_started";
class Stream extends EventTarget {static OPEN=1;readyState=0;onopen=null;onerror=null;constructor(){super();queueMicrotask(()=>{if(this.readyState===2)return;this.readyState=1;this.onopen?.(new Event("open"));});}close(){this.readyState=2;}}
window.EventSource=Stream;
window.fetch=(url,init)=>{const req={url:String(url),method:init?.method??"GET",body:init?.body,key:new Headers(init?.headers).get("Idempotency-Key"),actor:new Headers(init?.headers).get("X-Emorapy-Expected-Principal")};window.__requests.push(req);if(req.method==="GET"&&req.url.startsWith("/api/rooms/")){window.__reads++;if(window.__holdRead)return new Promise(resolve=>{window.__releaseRead=()=>{window.__holdRead=false;resolve(Response.json({data:{...room,messages:room.messages.map(m=>({...m,facilitatorRequestStatus:window.__status}))}}));};});return Promise.resolve(Response.json({data:{...room,messages:room.messages.map(m=>({...m,facilitatorRequestStatus:window.__status}))}}));} if(req.method==="POST"&&req.url.includes("/interventions")){if(window.__mode==="body-403"||window.__mode==="body-404"){const status=Number(window.__mode.slice(5));return Promise.resolve({status,ok:false,redirected:false,json:()=>new Promise(resolve=>{window.__releaseBody=()=>resolve({error:{code:status===403?"forbidden":"not_found"}});})});}if(window.__mode==="late-403")return new Promise(resolve=>{window.__releaseDenial=()=>resolve(Response.json({error:{code:"forbidden"}},{status:403}));});if(window.__mode.startsWith("deny-")){const code=window.__mode.slice(5);const status=code==="forbidden"?403:code==="not_found"?404:code==="safety_hold"?423:410;return Promise.resolve(Response.json({error:{code,message:"Fictional access boundary"}},{status}));}if(window.__mode==="held-denial")return new Promise(resolve=>{window.__releaseDenial=()=>resolve(Response.json({error:{code:"forbidden"}},{status:403}));});if(window.__mode==="network")return Promise.reject(new TypeError("Fictional transport loss"));if(window.__mode==="202")return Promise.resolve(Response.json({data:{}},{status:202}));if(window.__mode==="malformed")return Promise.resolve(new Response("not json",{status:200}));return Promise.resolve(Response.json({error:{message:"Fictional intermediary failure"}},{status:500}));}throw new Error("Unexpected "+req.method+" "+req.url);};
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
          `  (globalThis as unknown as { __directHook: unknown }).__directHook = { request: requestDirectMention, refresh: () => refreshRoom("manual"), room };\n${anchor}`,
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
  __mode: string;
  __reads: number;
  __requests: Array<{
    url: string;
    method: string;
    body: string;
    actor: string;
    key: string;
  }>;
  __directHook: {
    request(
      id: string,
      roomVersion: number,
      charterVersion: number,
    ): Promise<void>;
    refresh(): Promise<void>;
  };
  __status: string;
  __holdRead: boolean;
  __releaseRead(): void;
  __releaseDenial(): void;
  __unmountRoom(): void;
};
async function setup(page: import("@playwright/test").Page, mode: string) {
  const script = await bundle();
  await page.route("https://mention-fixture.test/", (route) =>
    route.fulfill({
      status: 200,
      contentType: "text/html",
      body: '<!doctype html><html><body><div id="root"></div></body></html>',
    }),
  );
  await page.goto("https://mention-fixture.test/");
  await page.addScriptTag({ content: script });
  await page.evaluate(
    (value) => ((window as unknown as Harness).__mode = value),
    mode,
  );
  await expect(
    page.getByText("@Emorapy fictional source A", { exact: true }),
  ).toBeVisible();
}

for (const status of [403, 404] as const) {
  test(`[ACTIVE-067] ${status} headers immediately require Room revalidation even when body hangs`, async ({
    page,
  }) => {
    await setup(page, `body-${status}`);
    await page
      .getByLabel("Message the room")
      .fill("Fictional unsent human draft B");
    await page.getByRole("button", { name: "Resume AI response" }).click();
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            (window as unknown as Harness).__requests.filter(
              (r) => r.method === "POST" && r.url.includes("/interventions"),
            ).length,
        ),
      )
      .toBe(1);
    await expect(
      page.getByRole("heading", { name: "Reload this room to continue." }),
    ).toBeVisible();
    await expect(page.getByLabel("Message the room")).toHaveCount(0);
  });
}
test("[ACTIVE-067] late non-401 denial after timeout does not revalidate the Room", async ({
  page,
}) => {
  await page.clock.install();
  await setup(page, "late-403");
  await page
    .getByLabel("Message the room")
    .fill("Fictional unsent human draft B");
  await page.getByRole("button", { name: "Resume AI response" }).click();
  await expect
    .poll(() =>
      page.evaluate(
        () => typeof (window as unknown as Harness).__releaseDenial,
      ),
    )
    .toBe("function");
  await page.clock.fastForward(10001);
  await expect(
    page.locator('[data-ai-request-status="unconfirmed"]'),
  ).toBeVisible();
  await page.evaluate(() => (window as unknown as Harness).__releaseDenial());
  await page.clock.runFor(100);
  await expect(
    page.getByRole("heading", { name: "Reload this room to continue." }),
  ).toHaveCount(0);
  await expect(page.getByLabel("Message the room")).toHaveValue(
    "Fictional unsent human draft B",
  );
  await expect(
    page.locator('[data-ai-request-status="unconfirmed"]'),
  ).toBeVisible();
});
