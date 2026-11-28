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
const fixture = String.raw`
import React from "react";
import { createRoot } from "react-dom/client";
import { SharedMemoryPanel } from "@/features/room/shared-memory-panel";
const actor="00000000-0000-4000-8000-000000000001",source="00000000-0000-4000-8000-000000000002",caseId="00000000-0000-4000-8000-000000000003",proposalId="00000000-0000-4000-8000-000000000004",itemId="00000000-0000-4000-8000-000000000005";
const token="sm1."+"A".repeat(43);
const effect={audience:"relationship_participants",purpose:"future_relationship_support",scope:"current_relationship",duration:"90_days",expectedEffect:"Fictional effect",expiresAt:"2027-01-01T00:00:00.000Z",reviewAt:null};
const proposal={id:proposalId,decisionToken:token,status:"awaiting_partner",decisionExpired:false,target:"durable_shared_fact",sourceUserId:source,sourceDisplayName:"Fictional source",exactText:"Fictional proposal",claimType:"fact",effect,requiredDecision:"accept_or_decline",activeItem:null,availableActions:["accept","decline"]};
const item={id:itemId,version:1,status:"active",target:"durable_shared_fact",authority:"shared_fact",sourceUserId:source,sourceDisplayName:"Fictional source",exactText:"Fictional unrelated item",claimType:"fact",effect,acknowledgment:"accepted",availableActions:["correct","withdraw"],updatedAt:"2026-01-01T00:00:00.000Z"};
const shared={caseId,relationshipId:"00000000-0000-4000-8000-000000000006",boundary:"Fictional boundary",proposals:[proposal],items:[item]};
const envelope={data:{shared},meta:{generatedAt:"2026-01-01T00:00:00.000Z"}};
window.__state={reads:0,posts:[],held:0,changed:0,draft:null,accessDenied:0,sessionDenied:0};
window.fetch=(url,init)=>{
 if(!init?.method || init.method==="GET"){window.__state.reads++;const value=structuredClone(envelope);if(window.__mode==="read-missing-token")delete value.data.shared.proposals[0].decisionToken;if(window.__mode==="read-malformed-token")value.data.shared.proposals[0].decisionToken="sm1.invalid";return Promise.resolve(Response.json(value));}
 const body=JSON.parse(init.body);window.__state.posts.push({url:String(url),body,actor:new Headers(init.headers).get("X-Emorapy-Expected-Principal"),key:new Headers(init.headers).get("Idempotency-Key")});
 const mode=window.__mode;const receipt={operationId:"00000000-0000-4000-8000-000000000007",commandType:"shared_memory.decide_proposal",targetId:proposalId,decisionToken:token,decision:"accept",idempotencyStatus:mode.endsWith("-replayed")?"replayed":"created",committedAt:"2026-01-01T00:00:00.000Z"};
 if(mode.startsWith("missing-token"))delete receipt.decisionToken;
 if(mode.startsWith("wrong-token"))receipt.decisionToken="sm1."+"B".repeat(43);
 if(mode==="missing-decision")delete receipt.decision;
 if(mode==="wrong-decision")receipt.decision="decline";
 if(mode==="wrong-target")receipt.targetId=itemId;
 if(mode==="wrong-command")receipt.commandType="shared_memory.withdraw_item";
 if(mode==="legacy-numeric"){delete receipt.decisionToken;delete receipt.decision;receipt.resultingVersion=1;}
 return new Promise(resolve=>{window.__release=()=>resolve(Response.json({data:{shared},receipt}));});
};
function Harness(){
 const [held,setHeld]=React.useState(false),heldRef=React.useRef(false),readRef=React.useRef(0),commandRef=React.useRef(false);
 const [draft,setDraft]=React.useState(window.__mode.startsWith("read-")?{itemId,text:"Fictional retained draft B"}:{itemId:null,text:""});window.__state.draft=draft;
 const hold=()=>{window.__state.held++;heldRef.current=true;setHeld(true)};
 return <SharedMemoryPanel caseId={caseId} actorUserId={actor} initialMemory={{shared}} held={held} heldRef={heldRef} getAuthorityToken={()=>"authority"} readPendingRef={readRef} commandActiveRef={commandRef} correctionDraft={draft} onCorrectionDraftChange={setDraft} onRefreshFailed={hold} onExpiryHold={hold} onMemoryReadStarted={()=>{}} onMemorySnapshot={()=>true} onCommandUnconfirmed={hold} onRoomChanged={async()=>{window.__state.changed++}} onAccessDenied={()=>{window.__state.accessDenied++}} onSessionDenied={()=>{window.__state.sessionDenied++}} />;
}
createRoot(document.getElementById("root")).render(<Harness/>);
`;
const plugin = {
  name: "memory-receipt-css",
  setup(build: Plugin) {
    build.onResolve({ filter: /\.css$/ }, ({ path: value }) => ({
      path: value,
      namespace: "css",
    }));
    build.onLoad({ filter: /.*/, namespace: "css" }, () => ({
      contents: "export default new Proxy({}, {get: (_, key) => String(key)});",
      loader: "js",
    }));
  },
};
type Harness = {
  __mode: string;
  __release(): void;
  __state: {
    reads: number;
    posts: Array<{
      url: string;
      body: { decisionToken?: string; decision?: string };
      actor: string;
      key: string;
    }>;
    held: number;
    changed: number;
    accessDenied: number;
    sessionDenied: number;
    draft: { itemId: string | null; text: string };
  };
};
async function setup(page: Page, mode: string) {
  const bundle = await esbuild.build({
    stdin: {
      contents: fixture,
      resolveDir: process.cwd(),
      sourcefile: "memory-receipt.fixture.tsx",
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
  if (!script) throw new Error("No component bundle.");
  await page.clock.install({ time: new Date("2026-01-01T00:00:00.000Z") });
  await page.route("https://memory-receipt.fixture.test/", (route) =>
    route.fulfill({
      status: 200,
      contentType: "text/html",
      body: '<!doctype html><html><body><div id="root"></div></body></html>',
    }),
  );
  await page.goto("https://memory-receipt.fixture.test/");
  await page.evaluate((value) => {
    (window as unknown as Harness).__mode = value;
  }, mode);
  await page.addScriptTag({ content: script });
  if (mode.startsWith("read-")) return;
  await expect(page.getByText("Shared memory", { exact: true })).toBeVisible();
  await page.getByText("Shared memory", { exact: true }).click();
  const item = page
    .locator('article[data-status="active"]')
    .filter({ hasText: "Fictional unrelated item" });
  await item.getByRole("button", { name: "Propose correction" }).click();
  await page
    .getByLabel("Corrected exact wording")
    .fill("Fictional retained draft B");
}
for (const mode of ["read-missing-token", "read-malformed-token"] as const) {
  test(`[ACTIVE-086] ${mode} holds shared UI without dispatch`, async ({
    page,
  }) => {
    await setup(page, mode);
    await expect(page.getByText("Shared memory unavailable")).toBeVisible();
    await expect(page.getByText("Fictional proposal")).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "Accept exact version" }),
    ).toHaveCount(0);
    const state = await page.evaluate(
      () => (window as unknown as Harness).__state,
    );
    expect(state.posts).toHaveLength(0);
    expect(state.draft.text).toBe("Fictional retained draft B");
    expect(state.accessDenied).toBe(0);
    expect(state.sessionDenied).toBe(0);
  });
}
for (const mode of [
  "valid-created",
  "valid-replayed",
  "missing-token",
  "missing-token-replayed",
  "wrong-token",
  "wrong-token-replayed",
  "missing-decision",
  "wrong-decision",
  "wrong-target",
  "wrong-command",
  "legacy-numeric",
] as const) {
  test(`[ACTIVE-086] partner decision receipt ${mode}`, async ({ page }) => {
    await setup(page, mode);
    await page.getByRole("button", { name: "Accept exact version" }).click();
    await expect
      .poll(() =>
        page.evaluate(
          () => (window as unknown as Harness).__state.posts.length,
        ),
      )
      .toBe(1);
    const request = await page.evaluate(
      () => (window as unknown as Harness).__state.posts[0]!,
    );
    expect(request.body).toEqual({
      decisionToken: `sm1.${"A".repeat(43)}`,
      decision: "accept",
    });
    expect(request.actor).toBe("00000000-0000-4000-8000-000000000001");
    expect(request.key).toBeTruthy();
    await page.evaluate(() => (window as unknown as Harness).__release());
    if (mode.startsWith("valid-")) {
      await expect
        .poll(() =>
          page.evaluate(() => (window as unknown as Harness).__state.changed),
        )
        .toBe(1);
      expect(
        await page.evaluate(() => (window as unknown as Harness).__state.held),
      ).toBe(0);
    } else {
      await expect
        .poll(() =>
          page.evaluate(() => (window as unknown as Harness).__state.held),
        )
        .toBe(1);
      expect(
        await page.evaluate(
          () => (window as unknown as Harness).__state.changed,
        ),
      ).toBe(0);
      expect(
        await page.evaluate(
          () => (window as unknown as Harness).__state.draft.text,
        ),
      ).toBe("Fictional retained draft B");
      expect(
        await page.evaluate(() => (window as unknown as Harness).__state.reads),
      ).toBe(1);
    }
    expect(
      await page.evaluate(
        () => (window as unknown as Harness).__state.posts.length,
      ),
    ).toBe(1);
  });
}
