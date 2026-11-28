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
const requireProject = createRequire(path.join(process.cwd(), "package.json"));
const esbuild = createRequire(requireProject.resolve("tsx"))(
  "esbuild",
) as Builder;

const fixture = String.raw`
import React from "react";
import { createRoot } from "react-dom/client";
import { SharedMemoryPanel } from "@/features/room/shared-memory-panel";
const item = {id:"fictional-item",version:1,status:"active",target:"case_limited_perspective",authority:"shared_perspective",sourceUserId:"fictional-owner",sourceDisplayName:"Fictional owner",exactText:"FICTIONAL EXPIRY CANARY",claimType:"source_perspective",effect:{audience:"case_participants",purpose:"repair_conversation",scope:"current_case",duration:"30_days_or_case_end",expectedEffect:"Fictional purpose",expiresAt:"2026-01-01T00:00:10.000Z",reviewAt:null},acknowledgment:"acknowledged",availableActions:["correct","withdraw"],updatedAt:"2026-01-01T00:00:00.000Z"};
const settings=window.__settings??{};
if(settings.expiresAt)item.effect.expiresAt=settings.expiresAt;
if(settings.terminal){item.status="expired";item.availableActions=[];}
const shared={caseId:"fictional-case",relationshipId:"fictional-relationship",boundary:"Fictional boundary",items:[item],proposals:[]};
if(settings.proposal){shared.items=[];shared.proposals=[{id:"fictional-proposal",decisionToken:"sm1."+"A".repeat(43),status:"awaiting_partner",decisionExpired:false,target:"case_limited_perspective",sourceUserId:"fictional-other",sourceDisplayName:"Fictional owner",exactText:"FICTIONAL PROPOSAL CANARY",claimType:"source_perspective",effect:item.effect,requiredDecision:"acknowledge_or_dispute",activeItem:null,availableActions:["acknowledge"]}];}
const response={data:{shared},meta:{generatedAt:settings.generatedAt??"2026-01-01T00:00:00.000Z"}};if(settings.missingMeta)delete response.meta;
window.__state={reads:0,starts:0,badStarts:0,writes:0,held:0,painted:0,snapshots:0,denials:0,refreshFailures:0,rateLimitFailures:0,terminalRateLimit:false,startedAt:performance.now()};window.__authority="fictional-authority";
window.__releaseBody=null;
window.fetch=(url,init)=>{
 if(init?.method && init.method!=="GET"){window.__state.writes++;const saved=structuredClone(shared);saved.items[0].exactText="FICTIONAL COMMAND CANARY";return Promise.resolve(Response.json({data:{shared:saved},receipt:{commandType:"shared_memory.withdraw",operationId:"fictional-operation",targetId:"fictional-item",resultingVersion:2,idempotencyStatus:"created"}}));}
 if(window.__state.starts!==window.__state.reads+1)window.__state.badStarts++;
 window.__state.reads++;
 window.__releaseBody=null;
 const statuses=Array.isArray(settings.getStatuses)?settings.getStatuses:[];
 const status=statuses[window.__state.reads-1]??settings.status??200;
 const get=()=>status===429?{status,ok:false,redirected:false,json:()=>Promise.resolve({error:{code:"rate_limited"}})}:status!==200?{status,ok:status>=200&&status<300,redirected:false,json:()=>Promise.resolve({error:{code:"temporary"}})}:{status,ok:true,redirected:false,json:()=>new Promise(resolve=>{window.__releaseBody=()=>resolve(response)})};
 if(settings.holdReadbackHeaders && window.__state.reads>1)return new Promise(resolve=>{window.__releaseHeaders=(status)=>resolve(status===401?new Response(null,{status:401}):get())});
 return Promise.resolve(get());
};
new MutationObserver(()=>{if(document.querySelector('article[data-status="active"]'))window.__state.painted++}).observe(document.getElementById("root"),{childList:true,subtree:true});
function Harness(){
 const [held,setHeld]=React.useState(false);const heldRef=React.useRef(false);const readRef=React.useRef(0);const commandRef=React.useRef(false);const [draft,setDraft]=React.useState({itemId:null,text:""});
 const [terminalRateLimit,setTerminalRateLimit]=React.useState(false);const verificationHeldRef=React.useRef(false);
 const hold=()=>{window.__state.held++;heldRef.current=true;setHeld(true)};
 if(settings.rateLimitHarness){
  Object.defineProperty(window.__state,"pending",{configurable:true,enumerable:true,get:()=>readRef.current});
  const holdOnce=()=>{if(!heldRef.current){window.__state.held++;heldRef.current=true;setHeld(true)}};
  const refreshFailed=(reason)=>{window.__state.refreshFailures++;if(reason==="rate_limited"){window.__state.rateLimitFailures++;window.__state.terminalRateLimit=true;setTerminalRateLimit(true)}holdOnce()};
  const props={caseId:"fictional-case",actorUserId:"fictional-owner",initialMemory:{shared},getAuthorityToken:()=>document.hidden?null:window.__authority,readPendingRef:readRef,commandActiveRef:commandRef,correctionDraft:draft,onCorrectionDraftChange:setDraft,onMemoryReadStarted:()=>{window.__state.starts++},onMemorySnapshot:()=>{window.__state.snapshots++;return !settings.rejectSnapshot},onRoomChanged:async()=>{},onAccessDenied:()=>{throw Error("unexpected access denial")},onSessionDenied:()=>{window.__state.denials++}};
  return <><SharedMemoryPanel {...props} held={held} heldRef={heldRef} onRefreshFailed={refreshFailed} onExpiryHold={holdOnce} onCommandUnconfirmed={holdOnce}/>{settings.verificationFallback&&held&&!terminalRateLimit?<SharedMemoryPanel {...props} verificationOnly held={false} heldRef={verificationHeldRef} onRefreshFailed={refreshFailed} onExpiryHold={holdOnce} onCommandUnconfirmed={holdOnce}/>:null}</>;
 }
 return <SharedMemoryPanel caseId="fictional-case" actorUserId="fictional-owner" initialMemory={{shared}} held={held} heldRef={heldRef} getAuthorityToken={()=>document.hidden?null:window.__authority} readPendingRef={readRef} commandActiveRef={commandRef} correctionDraft={draft} onCorrectionDraftChange={setDraft} onRefreshFailed={hold} onExpiryHold={hold} onMemoryReadStarted={()=>{window.__state.starts++}} onMemorySnapshot={()=>{window.__state.snapshots++;return !settings.rejectSnapshot}} onCommandUnconfirmed={hold} onRoomChanged={async()=>{}} onAccessDenied={()=>{throw Error("unexpected access denial")}} onSessionDenied={()=>{window.__state.denials++}}/>;
}
createRoot(document.getElementById("root")).render(<Harness/>);
`;
const plugin = {
  name: "memory-expiry-css",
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
  __state: {
    reads: number;
    starts: number;
    badStarts: number;
    writes: number;
    held: number;
    painted: number;
    snapshots: number;
    denials: number;
    refreshFailures: number;
    rateLimitFailures: number;
    terminalRateLimit: boolean;
    pending: number;
    startedAt: number;
  };
  __releaseBody(): void;
  __releaseHeaders(status: number): void;
  __authority: string;
};
async function setup(page: Page, settings: Record<string, unknown> = {}) {
  const bundle = await esbuild.build({
    stdin: {
      contents: fixture,
      resolveDir: process.cwd(),
      sourcefile: "memory-expiry.fixture.tsx",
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
  if (settings.rateLimitHarness)
    await page.clock.pauseAt(new Date("2026-01-01T00:00:01.000Z"));
  await page.route("https://memory-expiry.fixture.test/", (route) =>
    route.fulfill({
      status: 200,
      contentType: "text/html",
      body: '<!doctype html><html><body><div id="root"></div></body></html>',
    }),
  );
  await page.goto("https://memory-expiry.fixture.test/");
  await page.evaluate((options) => {
    (window as unknown as { __settings: Record<string, unknown> }).__settings =
      options;
  }, settings);
  await page.addScriptTag({ content: script });
  const responseStatuses = settings.getStatuses;
  const initialStatus = Array.isArray(responseStatuses)
    ? responseStatuses[0]
    : settings.status;
  const reads = expect.poll(() =>
    page.evaluate(() => (window as unknown as Harness).__state.reads),
  );
  if (initialStatus === 503) await reads.toBeGreaterThanOrEqual(1);
  else await reads.toBe(1);
  if (initialStatus !== 202 && initialStatus !== 503)
    await expect(page.getByText("Checking shared memory")).toBeVisible();
}
async function release(page: Page) {
  await page.evaluate(() => (window as unknown as Harness).__releaseBody());
}

test("[ACTIVE-071] valid future item appears before its deadline (fixture control)", async ({
  page,
}) => {
  await setup(page);
  await release(page);
  await expect(page.getByText("Shared memory", { exact: true })).toBeVisible();
  await page.getByText("Shared memory", { exact: true }).click();
  await expect(page.getByText("FICTIONAL EXPIRY CANARY")).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Withdraw future use" }),
  ).toBeEnabled();
  expect(
    await page.evaluate(() => (window as unknown as Harness).__state.writes),
  ).toBe(0);
});

test("[ACTIVE-071] initial rate limit waits two seconds then accepts one verified retry", async ({
  page,
}) => {
  await setup(page, { getStatuses: [429, 200], rateLimitHarness: true });
  await page.clock.runFor(1_999);
  let state = await page.evaluate(() => (window as unknown as Harness).__state);
  expect(state.reads).toBe(1);
  expect(state.pending).toBe(1);
  expect(state.held).toBe(0);
  expect(state.writes).toBe(0);

  await page.clock.runFor(1);
  await expect
    .poll(() =>
      page.evaluate(() => (window as unknown as Harness).__state.reads),
    )
    .toBe(2);
  await expect
    .poll(() =>
      page.evaluate(() => typeof (window as unknown as Harness).__releaseBody),
    )
    .toBe("function");
  await release(page);
  await expect(page.getByText("Shared memory", { exact: true })).toBeVisible();
  await page.getByText("Shared memory", { exact: true }).click();
  await expect(page.getByText("FICTIONAL EXPIRY CANARY")).toBeVisible();
  state = await page.evaluate(() => (window as unknown as Harness).__state);
  expect(state.reads).toBe(2);
  expect(state.starts).toBe(2);
  expect(state.badStarts).toBe(0);
  expect(state.pending).toBe(0);
  expect(state.held).toBe(0);
  expect(state.snapshots).toBe(1);
  expect(state.writes).toBe(0);
});

test("[ACTIVE-071] repeated initial rate limit holds and does not mount a third read", async ({
  page,
}) => {
  await setup(page, {
    getStatuses: [429, 429],
    rateLimitHarness: true,
    verificationFallback: true,
  });
  await page.clock.runFor(2_000);
  await expect
    .poll(() =>
      page.evaluate(() => (window as unknown as Harness).__state.reads),
    )
    .toBe(2);
  await expect
    .poll(() =>
      page.evaluate(
        () => (window as unknown as Harness).__state.terminalRateLimit,
      ),
    )
    .toBe(true);
  await page.clock.runFor(10_000);
  const state = await page.evaluate(
    () => (window as unknown as Harness).__state,
  );
  expect(state.reads).toBe(2);
  expect(state.starts).toBe(2);
  expect(state.badStarts).toBe(0);
  expect(state.pending).toBe(0);
  expect(state.refreshFailures).toBe(1);
  expect(state.rateLimitFailures).toBe(1);
  expect(state.held).toBe(1);
  expect(state.snapshots).toBe(0);
  expect(state.painted).toBe(0);
  expect(state.writes).toBe(0);
  await expect(page.getByText("Shared memory unavailable")).toBeVisible();
});

test("[ACTIVE-071] changed authority cancels an initial rate-limit retry", async ({
  page,
}) => {
  await setup(page, { getStatuses: [429, 200], rateLimitHarness: true });
  await page.clock.runFor(1_000);
  await page.evaluate(() => {
    (window as unknown as Harness).__authority = "different-authority";
  });
  await page.clock.runFor(1_000);
  const state = await page.evaluate(
    () => (window as unknown as Harness).__state,
  );
  expect(state.reads).toBe(1);
  expect(state.starts).toBe(1);
  expect(state.pending).toBe(0);
  expect(state.snapshots).toBe(0);
  expect(state.painted).toBe(0);
  expect(state.held).toBe(0);
  expect(state.writes).toBe(0);
  await expect(page.getByText("Checking shared memory")).toBeVisible();
});

test("[ACTIVE-071] non-rate-limit initial failure keeps the verification readback", async ({
  page,
}) => {
  await setup(page, {
    getStatuses: [503, 200],
    rateLimitHarness: true,
    verificationFallback: true,
  });
  await expect
    .poll(() =>
      page.evaluate(() => (window as unknown as Harness).__state.reads),
    )
    .toBe(2);
  await expect
    .poll(() =>
      page.evaluate(() => typeof (window as unknown as Harness).__releaseBody),
    )
    .toBe("function");
  await release(page);
  await expect
    .poll(() =>
      page.evaluate(() => (window as unknown as Harness).__state.snapshots),
    )
    .toBe(1);
  const state = await page.evaluate(
    () => (window as unknown as Harness).__state,
  );
  expect(state.reads).toBe(2);
  expect(state.rateLimitFailures).toBe(0);
  expect(state.writes).toBe(0);
});

test("[ACTIVE-071] mounted active item is held when its deadline elapses", async ({
  page,
}) => {
  await setup(page);
  await release(page);
  await expect(page.getByText("Shared memory", { exact: true })).toBeVisible();
  await page.getByText("Shared memory", { exact: true }).click();
  await expect(page.getByText("FICTIONAL EXPIRY CANARY")).toBeVisible();
  await page.clock.runFor(10_001);
  expect(
    await page.evaluate(
      () =>
        performance.now() - (window as unknown as Harness).__state.startedAt,
    ),
  ).toBeGreaterThanOrEqual(10_001);
  await expect(page.getByText("FICTIONAL EXPIRY CANARY")).not.toBeVisible({
    timeout: 1000,
  });
  await expect(
    page.getByRole("button", { name: "Withdraw future use" }),
  ).not.toBeVisible();
  expect(
    await page.evaluate(() => (window as unknown as Harness).__state.writes),
  ).toBe(0);
});

test("[ACTIVE-071] delayed body beyond deadline never paints the stale item", async ({
  page,
}) => {
  await setup(page);
  await page.clock.runFor(10_001);
  expect(
    await page.evaluate(
      () =>
        performance.now() - (window as unknown as Harness).__state.startedAt,
    ),
  ).toBeGreaterThanOrEqual(10_001);
  await release(page);
  await page.clock.runFor(50);
  expect(
    await page.evaluate(() => (window as unknown as Harness).__state.painted),
  ).toBe(0);
  expect(
    await page.evaluate(() => (window as unknown as Harness).__state.held),
  ).toBeGreaterThan(0);
  expect(
    await page.evaluate(() => (window as unknown as Harness).__state.writes),
  ).toBe(0);
});

test("[ACTIVE-071] awaiting proposal deadline holds without an item", async ({
  page,
}) => {
  await setup(page, { proposal: true });
  await release(page);
  await expect(page.getByText("Shared memory", { exact: true })).toBeVisible();
  await page.getByText("Shared memory", { exact: true }).click();
  await expect(page.getByText("FICTIONAL PROPOSAL CANARY")).toBeVisible();
  await page.clock.runFor(10_001);
  await expect(page.getByText("FICTIONAL PROPOSAL CANARY")).not.toBeVisible();
  expect(
    await page.evaluate(() => (window as unknown as Harness).__state.held),
  ).toBe(1);
});

test("[ACTIVE-071] terminal item does not trigger recurring expiry hold", async ({
  page,
}) => {
  await setup(page, { terminal: true });
  await release(page);
  await expect(page.getByText("Shared memory", { exact: true })).toBeVisible();
  await page.clock.runFor(20_000);
  const state = await page.evaluate(
    () => (window as unknown as Harness).__state,
  );
  expect(state.held).toBe(0);
  expect(state.snapshots).toBe(1);
  expect(state.reads).toBe(1);
});

for (const settings of [
  { missingMeta: true },
  { generatedAt: "not-a-date" },
  { expiresAt: "2025-12-31T23:59:59.000Z" },
  { rejectSnapshot: true },
]) {
  test(`[ACTIVE-071] unusable or rejected projection is held ${JSON.stringify(settings)}`, async ({
    page,
  }) => {
    await setup(page, settings);
    await release(page);
    await expect
      .poll(() =>
        page.evaluate(() => (window as unknown as Harness).__state.held),
      )
      .toBe(1);
    const state = await page.evaluate(
      () => (window as unknown as Harness).__state,
    );
    expect(state.painted).toBe(0);
    expect(state.snapshots).toBe(settings.rejectSnapshot ? 1 : 0);
    expect(state.writes).toBe(0);
  });
}

test("[ACTIVE-071] distant deadline remains active across timer limit and holds at expiry", async ({
  page,
}) => {
  await setup(page, { expiresAt: "2026-02-01T00:00:00.000Z" });
  await release(page);
  await expect(page.getByText("Shared memory", { exact: true })).toBeVisible();
  await page.clock.fastForward(2_147_483_647);
  expect(
    await page.evaluate(() => (window as unknown as Harness).__state.held),
  ).toBe(0);
  await page.clock.fastForward(531_000_000);
  await expect
    .poll(() =>
      page.evaluate(() => (window as unknown as Harness).__state.held),
    )
    .toBe(1);
});

test("[ACTIVE-071] command body is never rendered while anchored readback is pending", async ({
  page,
}) => {
  await setup(page, { holdReadbackHeaders: true });
  await release(page);
  await expect(page.getByText("Shared memory", { exact: true })).toBeVisible();
  await page.getByText("Shared memory", { exact: true }).click();
  await page.getByRole("button", { name: "Withdraw future use" }).click();
  await expect
    .poll(() =>
      page.evaluate(() => (window as unknown as Harness).__state.reads),
    )
    .toBe(2);
  expect(
    await page.evaluate(() => (window as unknown as Harness).__state.starts),
  ).toBe(2);
  expect(
    await page.evaluate(() => (window as unknown as Harness).__state.badStarts),
  ).toBe(0);
  await expect(page.getByText("Checking shared memory")).toBeVisible();
  await expect(page.getByText("FICTIONAL COMMAND CANARY")).toHaveCount(0);
  expect(
    await page.evaluate(() => (window as unknown as Harness).__state.writes),
  ).toBe(1);
  await page.evaluate(() =>
    (window as unknown as Harness).__releaseHeaders(200),
  );
  await expect
    .poll(() =>
      page.evaluate(() => typeof (window as unknown as Harness).__releaseBody),
    )
    .toBe("function");
  await release(page);
  await expect(page.getByText("Shared memory", { exact: true })).toBeVisible();
  expect(
    await page.evaluate(() => (window as unknown as Harness).__state.snapshots),
  ).toBe(2);
});

test("[ACTIVE-071] late readback 401 still reports session denial after expiry hold", async ({
  page,
}) => {
  await setup(page, { holdReadbackHeaders: true });
  await release(page);
  await expect(page.getByText("Shared memory", { exact: true })).toBeVisible();
  await page.getByText("Shared memory", { exact: true }).click();
  await page.getByRole("button", { name: "Withdraw future use" }).click();
  await expect
    .poll(() =>
      page.evaluate(() => (window as unknown as Harness).__state.reads),
    )
    .toBe(2);
  await page.clock.runFor(10_001);
  await expect
    .poll(() =>
      page.evaluate(() => (window as unknown as Harness).__state.held),
    )
    .toBe(1);
  await page.evaluate(() =>
    (window as unknown as Harness).__releaseHeaders(401),
  );
  await expect
    .poll(() =>
      page.evaluate(() => (window as unknown as Harness).__state.denials),
    )
    .toBe(1);
  expect(
    await page.evaluate(() => (window as unknown as Harness).__state.writes),
  ).toBe(1);
});

test("[ACTIVE-071] synthetic 202 cannot release a Memory projection", async ({
  page,
}) => {
  await setup(page, { status: 202 });
  await expect
    .poll(() =>
      page.evaluate(() => (window as unknown as Harness).__state.held),
    )
    .toBe(1);
  const state = await page.evaluate(
    () => (window as unknown as Harness).__state,
  );
  expect(state.snapshots).toBe(0);
  expect(state.painted).toBe(0);
});

test("[ACTIVE-071] hidden and resumed timer keeps the earlier expiry without holding early", async ({
  page,
}) => {
  await setup(page);
  await release(page);
  await expect(page.getByText("Shared memory", { exact: true })).toBeVisible();
  await page.evaluate(() => {
    Object.defineProperty(document, "hidden", {
      configurable: true,
      value: true,
    });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await page.clock.runFor(5_000);
  expect(
    await page.evaluate(() => (window as unknown as Harness).__state.held),
  ).toBe(0);
  await page.evaluate(() => {
    (window as unknown as Harness).__authority = "new-generation";
    Object.defineProperty(document, "hidden", {
      configurable: true,
      value: false,
    });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  expect(
    await page.evaluate(() => (window as unknown as Harness).__state.held),
  ).toBe(0);
  await page.clock.runFor(5_001);
  await expect
    .poll(() =>
      page.evaluate(() => (window as unknown as Harness).__state.held),
    )
    .toBe(1);
});

test("[ACTIVE-071] elapsed timer holds while hidden without restoring content", async ({
  page,
}) => {
  await setup(page);
  await release(page);
  await expect(page.getByText("Shared memory", { exact: true })).toBeVisible();
  await page.evaluate(() => {
    Object.defineProperty(document, "hidden", {
      configurable: true,
      value: true,
    });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await page.clock.runFor(10_001);
  await expect
    .poll(() =>
      page.evaluate(() => (window as unknown as Harness).__state.held),
    )
    .toBe(1);
  await page.evaluate(() => {
    Object.defineProperty(document, "hidden", {
      configurable: true,
      value: false,
    });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  expect(
    await page.evaluate(() => (window as unknown as Harness).__state.held),
  ).toBe(1);
});

test("[ACTIVE-071] changed authority cannot accept delayed read or invoke snapshot callback", async ({
  page,
}) => {
  await setup(page);
  await page.evaluate(() => {
    (window as unknown as Harness).__authority = "different-authority";
  });
  await release(page);
  await page.clock.runFor(50);
  const state = await page.evaluate(
    () => (window as unknown as Harness).__state,
  );
  expect(state.snapshots).toBe(0);
  expect(state.painted).toBe(0);
  expect(state.held).toBe(0);
});
