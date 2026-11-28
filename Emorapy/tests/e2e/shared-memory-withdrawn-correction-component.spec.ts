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
    callback: () => { contents: string; loader: "js" },
  ): void;
};
const projectRequire = createRequire(path.join(process.cwd(), "package.json"));
const esbuild = createRequire(projectRequire.resolve("tsx"))(
  "esbuild",
) as Builder;
const sourceFixture = String.raw`
import React from "react";
import { createRoot } from "react-dom/client";
import { SharedMemoryPrivatePanel } from "@/features/outcome/shared-memory-private-panel";
const actor="00000000-0000-4000-8000-000000000001",caseId="00000000-0000-4000-8000-000000000002",proposalId="00000000-0000-4000-8000-000000000003";
const effect={audience:"case_participants",scope:"current_case",purpose:"repair_conversation",duration:"30_days_or_case_end",expectedEffect:"Fictional effect",reviewAt:null,expiresAt:"2027-12-01T00:00:00.000Z"};
const proposal={id:proposalId,version:window.__mode==="fresh"?1:2,status:window.__mode==="fresh"||window.__mode==="draft-unavailable"?"draft":window.__mode==="awaiting-withdrawn"?"awaiting_partner":"correction_pending",decisionExpired:false,target:"case_limited_perspective",exactText:"Saved fictional correction A",claimType:"source_perspective",effect,sourceOutcomeVersion:1,createdAt:"2026-01-01T00:00:00.000Z"};
if(window.__mode==="draft-unavailable")proposal.correctionBlock="unavailable";
if(window.__mode==="awaiting-withdrawn")proposal.correctionBlock="withdrawn";
const memory={private:{caseId,privacyBoundary:"Fictional owner only",source:{privateProposalVersion:1},proposal,availableActions:["edit_proposal","approve_proposal","reject_proposal"]},shared:{caseId,relationshipId:"00000000-0000-4000-8000-000000000004",proposals:[],items:[],boundary:"Fictional shared boundary"}};
window.__calls=[];window.__invalidations=0;window.__nextRead=null;
window.fetch=(url,init)=>{ const method=init?.method??"GET";window.__calls.push({method,actor:new Headers(init?.headers).get("X-Emorapy-Expected-Principal")});if(method!=="GET")return Promise.resolve(Response.json({error:{code:"invalid_transition"}},{status:409}));if(window.__nextRead==="401")return Promise.resolve(Response.json({error:{code:"unauthenticated"}},{status:401}));const current=structuredClone(memory);if(window.__nextRead && window.__nextRead!=="normal"){current.private.proposal.correctionBlock=window.__nextRead;current.private.availableActions=["edit_proposal","reject_proposal"];}return Promise.resolve(Response.json({data:current}));};
function Harness(){const [key,setKey]=React.useState(0); return <><button onClick={()=>{window.__nextRead=window.__mode;setKey(key+1)}}>Deliver changed read</button><SharedMemoryPrivatePanel actorUserId={actor} caseId={caseId} initialState={{status:"available",memory}} refreshKey={String(key)}/></>;}
createRoot(document.getElementById("root")).render(<Harness/>);
`;
const roomFixture = String.raw`
import React from "react";
import { createRoot } from "react-dom/client";
import { SharedMemoryPanel } from "@/features/room/shared-memory-panel";
const actor="00000000-0000-4000-8000-000000000001",source="00000000-0000-4000-8000-000000000002",caseId="00000000-0000-4000-8000-000000000003",proposalId="00000000-0000-4000-8000-000000000004",itemId="00000000-0000-4000-8000-000000000005";
const effect={audience:"relationship_participants",purpose:"future_relationship_support",scope:"current_relationship",duration:"90_days",expectedEffect:"Fictional effect",expiresAt:"2027-12-01T00:00:00.000Z",reviewAt:null};
const proposal={id:proposalId,decisionToken:"sm1."+"A".repeat(43),status:"awaiting_partner",decisionExpired:false,target:"durable_shared_fact",sourceUserId:source,sourceDisplayName:"Fictional source",exactText:"Fictional actionable wording",claimType:"fact",effect,requiredDecision:"accept_or_decline",activeItem:null,availableActions:["accept","decline"]};
const item={id:itemId,version:3,status:window.__mode==="invalidated"?"invalidated":"withdrawn",target:"durable_shared_fact",authority:"shared_fact",sourceUserId:source,sourceDisplayName:"Fictional source",exactText:"Fictional prior approved wording",claimType:"fact",effect,acknowledgment:"accepted",availableActions:[],updatedAt:"2026-01-01T00:00:00.000Z"};
const shared={caseId,relationshipId:"00000000-0000-4000-8000-000000000006",boundary:"Fictional shared boundary",proposals:window.__mode==="normal"?[proposal]:[],items:window.__mode==="normal"?[]:[item]};
window.__state={reads:0,posts:0,held:0,denials:0,requestActor:null,draft:{itemId,text:"Fictional retained draft B"}};
window.fetch=(url,init)=>{if(!init?.method||init.method==="GET"){window.__state.reads++;window.__state.requestActor=new Headers(init?.headers).get("X-Emorapy-Expected-Principal");if(window.__mode==="401")return Promise.resolve(Response.json({error:{code:"unauthenticated"}},{status:401}));return Promise.resolve(Response.json({data:{shared},meta:{generatedAt:"2026-01-01T00:00:00.000Z"}}));}window.__state.posts++;return Promise.resolve(Response.json({error:{code:"invalid_transition"}},{status:409}));};
function Harness(){const [held,setHeld]=React.useState(false),heldRef=React.useRef(false),readRef=React.useRef(0),commandRef=React.useRef(false);const [draft,setDraft]=React.useState(window.__state.draft);window.__state.draft=draft;const hold=()=>{window.__state.held++;heldRef.current=true;setHeld(true)};return <SharedMemoryPanel caseId={caseId} actorUserId={actor} initialMemory={{shared}} held={held} heldRef={heldRef} getAuthorityToken={()=>"authority"} readPendingRef={readRef} commandActiveRef={commandRef} correctionDraft={draft} onCorrectionDraftChange={setDraft} onRefreshFailed={hold} onExpiryHold={hold} onMemoryReadStarted={()=>{}} onMemorySnapshot={()=>true} onCommandUnconfirmed={hold} onRoomChanged={async()=>{}} onAccessDenied={hold} onSessionDenied={()=>{window.__state.denials++;hold()}}/>;}
createRoot(document.getElementById("root")).render(<Harness/>);
`;
const plugin = {
  name: "active108-controlled-css",
  setup(build: Plugin) {
    build.onResolve({ filter: /\.css$/ }, ({ path: value }) => ({
      path: value,
      namespace: "css",
    }));
    build.onLoad({ filter: /.*/, namespace: "css" }, () => ({
      contents: "export default new Proxy({}, {get: (_, key) => String(key)});",
      loader: "js",
    }));
    build.onResolve(
      { filter: /invalidate-authenticated-page$/ },
      ({ path: value }) => ({ path: value, namespace: "invalidation" }),
    );
    build.onLoad({ filter: /.*/, namespace: "invalidation" }, () => ({
      contents:
        'export function invalidateAuthenticatedPage() { window.__invalidations++; document.documentElement.setAttribute("data-authenticated-principal-invalid", "true"); }',
      loader: "js",
    }));
  },
};
type Harness = {
  __mode: string;
  __calls: Array<{ method: string; actor: string }>;
  __invalidations: number;
  __state: {
    reads: number;
    posts: number;
    held: number;
    denials: number;
    requestActor: string | null;
    draft: { text: string };
  };
};
async function setup(page: Page, fixture: string, mode: string) {
  const bundle = await esbuild.build({
    stdin: {
      contents: fixture,
      resolveDir: process.cwd(),
      sourcefile: "active108.fixture.tsx",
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
  if (!script) throw new Error("Missing component bundle");
  await page.clock.install({ time: new Date("2026-01-01T00:00:00.000Z") });
  await page.route("https://active108.fixture.test/", (route) =>
    route.fulfill({
      status: 200,
      contentType: "text/html",
      body: '<!doctype html><html><body><div id="root"></div></body></html>',
    }),
  );
  await page.goto("https://active108.fixture.test/");
  await page.evaluate((value) => {
    (window as unknown as Harness).__mode = value;
  }, mode);
  await page.addScriptTag({ content: script });
}
for (const reason of ["withdrawn", "invalidated", "unavailable"] as const) {
  test(`[ACTIVE-108] source ${reason} holds correction approval and draft`, async ({
    page,
  }) => {
    await setup(page, sourceFixture, reason);
    const editor = page.getByLabel("Exact wording under private review");
    await expect(editor).toHaveValue("Saved fictional correction A");
    await editor.fill("Fictional unsaved draft B");
    await page.getByRole("button", { name: "Deliver changed read" }).click();
    await expect(
      page.getByText(/this correction cannot restart future use/i),
    ).toBeVisible();
    if (reason === "withdrawn")
      await expect(
        page.getByText(/shared memory was withdrawn/i),
      ).toBeVisible();
    if (reason === "invalidated")
      await expect(page.getByText(/shared memory.*invalid/i)).toBeVisible();
    if (reason === "unavailable")
      await expect(
        page.getByText(/current shared memory state could not be verified/i),
      ).toBeVisible();
    await expect(editor).toHaveValue("Fictional unsaved draft B");
    await expect(
      page.getByRole("button", { name: "Approve exact shared effect" }),
    ).toHaveCount(0);
    const calls = await page.evaluate(
      () => (window as unknown as Harness).__calls,
    );
    expect(calls.filter((call) => call.method === "POST")).toHaveLength(0);
    expect(
      calls.every(
        (call) => call.actor === "00000000-0000-4000-8000-000000000001",
      ),
    ).toBe(true);
  });
}
test("[ACTIVE-108] normal correction retains its approval", async ({
  page,
}) => {
  await setup(page, sourceFixture, "normal");
  await expect(
    page.getByRole("button", { name: "Approve exact shared effect" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Deliver changed read" }).click();
  await expect(
    page.getByRole("button", { name: "Approve exact shared effect" }),
  ).toBeVisible();
});
test("[ACTIVE-108] initial draft without an item remains eligible", async ({
  page,
}) => {
  await setup(page, sourceFixture, "fresh");
  await expect(
    page.getByRole("button", { name: "Approve exact shared effect" }),
  ).toBeVisible();
  await expect(
    page.getByText(/this correction cannot restart future use/i),
  ).toHaveCount(0);
});
test("[ACTIVE-108] inconsistent draft never offers approval", async ({
  page,
}) => {
  await setup(page, sourceFixture, "draft-unavailable");
  await expect(
    page.getByText(/current shared memory state could not be verified/i),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Approve exact shared effect" }),
  ).toHaveCount(0);
  expect(
    (await page.evaluate(() => (window as unknown as Harness).__calls)).filter(
      (call) => call.method === "POST",
    ),
  ).toHaveLength(0);
});
test("[ACTIVE-108] withdrawn awaiting source is not presented as awaiting approval", async ({
  page,
}) => {
  await setup(page, sourceFixture, "awaiting-withdrawn");
  await expect(
    page.getByText(/this correction cannot restart future use/i),
  ).toBeVisible();
  await expect(
    page.getByText(/no durable item exists unless your partner/i),
  ).toHaveCount(0);
  await expect(page.getByText("unavailable", { exact: true })).toBeVisible();
});
test("[ACTIVE-108] source 401 invalidates identity without a new command", async ({
  page,
}) => {
  await setup(page, sourceFixture, "401");
  await page.getByRole("button", { name: "Deliver changed read" }).click();
  await expect
    .poll(() =>
      page.evaluate(() => (window as unknown as Harness).__invalidations),
    )
    .toBe(1);
  const calls = await page.evaluate(
    () => (window as unknown as Harness).__calls,
  );
  expect(calls.filter((call) => call.method === "POST")).toHaveLength(0);
});
for (const status of ["withdrawn", "invalidated"] as const) {
  test(`[ACTIVE-108] Room ${status} retains historical item without decision`, async ({
    page,
  }) => {
    await setup(page, roomFixture, status);
    await page.getByText("Shared memory", { exact: true }).click();
    await expect(
      page.getByText("Fictional prior approved wording"),
    ).toBeVisible();
    await expect(page.getByText(/future use stopped/i)).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Accept exact version" }),
    ).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "Withdraw future use" }),
    ).toHaveCount(0);
    expect(
      (await page.evaluate(() => (window as unknown as Harness).__state)).posts,
    ).toBe(0);
  });
}
test("[ACTIVE-108] normal awaiting proposal still offers decision", async ({
  page,
}) => {
  await setup(page, roomFixture, "normal");
  await page.getByText("Shared memory", { exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Accept exact version" }),
  ).toBeVisible();
});
test("[ACTIVE-108] Room session denial retains draft and holds content", async ({
  page,
}) => {
  await setup(page, roomFixture, "401");
  await expect(page.getByText("Shared memory unavailable")).toBeVisible();
  await expect(page.getByText("Fictional prior approved wording")).toHaveCount(
    0,
  );
  const state = await page.evaluate(
    () => (window as unknown as Harness).__state,
  );
  expect(state.denials).toBe(1);
  expect(state.requestActor).toBe("00000000-0000-4000-8000-000000000001");
  expect(state.posts).toBe(0);
  expect(state.draft.text).toBe("Fictional retained draft B");
});
