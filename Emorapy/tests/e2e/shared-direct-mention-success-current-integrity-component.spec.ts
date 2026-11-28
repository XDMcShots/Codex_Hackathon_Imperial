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
window.fetch=(url,init)=>{const req={url:String(url),method:init?.method??"GET",body:init?.body,key:new Headers(init?.headers).get("Idempotency-Key"),actor:new Headers(init?.headers).get("X-Emorapy-Expected-Principal")};window.__requests.push(req);if(req.method==="GET"&&req.url.startsWith("/api/rooms/")){window.__reads++;if(window.__reply&&window.__mode.startsWith("readback-")){const mode=window.__mode;const candidate={...window.__reply,text:mode==="readback-wording"?"Fictional contradictory reply":window.__reply.text,intervention:{...window.__reply.intervention,sources:mode==="readback-source"?[{...window.__reply.intervention.sources[0],sourceId:"message:00000000-0000-4000-8000-000000000008:v1"}]:window.__reply.intervention.sources}};return Promise.resolve(Response.json({data:{...room,roomVersion:11,messages:mode==="readback-absent"?[candidate]:mode==="readback-missing"?[source]:[{...source,facilitatorRequestStatus:mode==="readback-not-started"?"not_started":"published",facilitatorRequestRecoverable:false},candidate]}}));}if(window.__holdRead)return new Promise(resolve=>{window.__releaseRead=()=>{window.__holdRead=false;resolve(Response.json({data:{...room,messages:room.messages.map(m=>({...m,facilitatorRequestStatus:window.__status}))}}));};});return Promise.resolve(Response.json({data:{...room,messages:room.messages.map(m=>({...m,facilitatorRequestStatus:window.__status}))}}));} if(req.method==="POST"&&req.url.includes("/interventions")){const mode=window.__mode,operationId="00000000-0000-4000-8000-000000000009";const provenance={sourceId:"message:"+(mode==="wrong-source"?"00000000-0000-4000-8000-000000000008":source.id)+":v1",sourceVersion:mode==="wrong-source-version"?2:1,sourceUserId:mode==="wrong-actor"?"00000000-0000-4000-8000-000000000005":source.authorUserId,sourceDisplayName:"Maya",authority:"shared_human_message",label:"Fictional source",text:source.text,usedInResponse:false};const message={id:"00000000-0000-4000-8000-000000000010",authorType:"shared_facilitator",authorUserId:null,authorDisplayName:"Shared Facilitator",authorAvatarKey:"emorapy",isCurrentUser:false,messageType:"facilitator_intervention",text:"Fictional facilitator reply",status:"saved",version:1,createdAt:"2026-01-01T00:00:00.000Z",intervention:{id:operationId,triggerId:"explicit_mention",triggerLabel:"Requested with @Emorapy",charterRuleId:"direct_mention_v1",charterVersion:2,charterMode:"mention",timing:"direct_request",requestedByDisplayName:"Maya",outputType:"reflection",rationale:"Fictional rationale",sources:[provenance],contextBoundary:"Fictional boundary",uncertainties:[],proposedSummary:null,moduleOffer:null}};const receipt={operationId:mode==="wrong-operation"?"00000000-0000-4000-8000-000000000011":operationId,commandType:mode==="wrong-command"?"other":"shared_intervention.request",targetId:mode==="wrong-case"?"00000000-0000-4000-8000-000000000012":room.caseId,resultingVersion:mode.startsWith("readback-")||mode==="wrong-version"?10:9,idempotencyStatus:mode==="readback-replay"?"replayed":"created",committedAt:"2026-01-01T00:00:00.000Z"};window.__reply=message;return Promise.resolve(Response.json(mode==="missing-receipt"?{data:{message,roomVersion:mode.startsWith("readback-")?10:9}}:{data:{message,roomVersion:mode.startsWith("readback-")?10:9},receipt}));}throw new Error("Unexpected "+req.method+" "+req.url);};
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
    room: {
      messages: Array<{ id: string; facilitatorRequestStatus?: string }>;
    };
  };
  __status: string;
  __holdRead: boolean;
  __releaseRead(): void;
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

for (const mode of [
  "readback-source",
  "readback-wording",
  "readback-absent",
  "readback-missing",
  "readback-not-started",
  "readback-match",
  "readback-replay",
] as const) {
  test(`[ACTIVE-067] recorded Direct Mention current readback ${mode}`, async ({
    page,
  }) => {
    await setup(page, mode);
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
    await page.waitForTimeout(300);
    await expect(page.getByLabel("Message the room")).toHaveValue(
      "Fictional unsent human draft B",
    );
    if (mode === "readback-match" || mode === "readback-replay") {
      await expect(
        page.getByText("Fictional facilitator reply", { exact: true }),
      ).toBeVisible();
      await expect(
        page.getByText("Emorapy replied in the Room."),
      ).toBeVisible();
    } else {
      if (mode !== "readback-absent") {
        const state = await page.evaluate(
          () =>
            (window as unknown as Harness).__directHook.room.messages.find(
              (m) => m.id === "00000000-0000-4000-8000-000000000007",
            )?.facilitatorRequestStatus,
        );
        expect.soft(state).not.toBe("published");
        await expect
          .soft(page.locator('[data-ai-request-status="recorded_unverified"]'))
          .toBeVisible();
      }
      await expect
        .soft(page.getByText("Emorapy replied in the Room."))
        .toHaveCount(0);
      await expect
        .soft(page.getByText("Fictional contradictory reply", { exact: true }))
        .toHaveCount(0);
      await expect
        .soft(page.getByText("Fictional facilitator reply", { exact: true }))
        .toHaveCount(0);
      await expect
        .soft(page.getByRole("button", { name: "Resume AI response" }))
        .toHaveCount(0);
    }
  });
}
