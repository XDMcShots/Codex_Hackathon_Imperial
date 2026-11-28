import { readFileSync } from "node:fs";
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
    callback: () => {
      contents: string;
      loader: "js" | "tsx";
      resolveDir?: string;
    },
  ): void;
};
const projectRequire = createRequire(path.join(process.cwd(), "package.json"));
const esbuild = createRequire(projectRequire.resolve("tsx"))(
  "esbuild",
) as Builder;
const sourcePath = path.join(
  process.cwd(),
  "src/features/outcome/private-outcome.tsx",
);
const fixture = String.raw`
import React from "react";
import { createRoot } from "react-dom/client";
import { PrivateOutcome } from "@/features/outcome/private-outcome";
const actor="00000000-0000-4000-8000-000000000001",caseId="00000000-0000-4000-8000-000000000002",outcomeId="00000000-0000-4000-8000-000000000003",proposalId="00000000-0000-4000-8000-000000000004";
const answers={feltHeard:"yes",accurateRepresentation:"yes",agreementRealistic:"yes",activityEffect:"helped",communicationBehavior:"yes",privateReflection:"Fictional private A",shareableInsightDraft:"Fictional insight",privateSupportRequested:false};
const outcome={caseId,outcomeId,version:1,status:"submitted",neutralTopic:"Fictional Case",promptSchemaVersion:"private_outcome_v1",source:null,completionReport:null,answers,submittedAt:"2026-01-01T00:00:00.000Z",skippedAt:null,privacyBoundary:"Only you",availableActions:["save_outcome","submit_outcome"]};
const effect={proposedTarget:"private_profile",audience:"self",purpose:"future_private_support",scope:"private_profile",duration:"until_owner_withdraws",expectedEffect:"May inform future owner-private reflections after approval."};
const learning={caseId,sourceOutcomeId:outcomeId,sourceOutcomeVersion:1,eligibility:"eligible",proposal:{id:"00000000-0000-4000-8000-000000000009",version:1,status:"draft",exactText:"Fictional saved learning",claimType:"observation",sourceOutcomeVersion:1,effect,authorType:"owner",createdAt:"2026-01-01T00:00:00.000Z"},memory:null,latestRun:null,privacyBoundary:"Only you",availableActions:["edit_proposal","approve_proposal","reject_proposal"]};
const proposal={id:proposalId,version:1,status:"draft",decisionExpired:false,target:"case_limited_perspective",exactText:"Fictional saved wording",claimType:"source_perspective",effect:{audience:"case_participants",scope:"current_case",purpose:"repair_conversation",duration:"30_days_or_case_end",expectedEffect:"Fictional effect",reviewAt:null,expiresAt:"2027-01-01T00:00:00.000Z"},sourceOutcomeVersion:1,createdAt:"2026-01-01T00:00:00.000Z"};
const memory={private:{caseId,privacyBoundary:"Only you",source:{privateProposalId:"00000000-0000-4000-8000-000000000009",privateProposalVersion:1,sourceOutcomeVersion:1,exactText:"Fictional saved learning"},proposal,availableActions:["edit_proposal","approve_proposal","reject_proposal"]},shared:{caseId,relationshipId:"00000000-0000-4000-8000-000000000005",proposals:[],items:[],boundary:"Fictional shared boundary"}};
window.__requests=[];window.__holdGet=false;window.__invalidations=0;window.__learningMode="pending";window.__withMemory=false;window.__withdrawMode="pending";window.__withdrawApplied=false;window.__readMode="normal";
window.fetch=(url,init)=>{
 const r={url:String(url),method:init?.method??"GET",actor:new Headers(init?.headers).get("X-Emorapy-Expected-Principal"),key:new Headers(init?.headers).get("Idempotency-Key"),body:init?.body};window.__requests.push(r);
 if(r.method==="GET" && r.url.endsWith("/shared-memory")){
  if(window.__holdGet) return new Promise(resolve=>{window.__releaseGet=(status=200)=>resolve(status===401?new Response(null,{status:401}):Response.json({data:{...memory,private:{...memory.private,source:null,proposal:null,availableActions:[]}}}));});
  return Promise.resolve(Response.json({data:window.__sharedSaved??window.__sharedState??memory}));
 }
 if(r.method==="GET" && r.url.endsWith("/learning")) {if(window.__readMode==="hung")return new Promise(resolve=>{window.__releaseLearningRead=(status)=>resolve(status===401?new Response(null,{status:401}):Response.json({data:window.__savedLearning}));});if(window.__readMode==="202")return Promise.resolve(Response.json({data:window.__savedLearning},{status:202}));return Promise.resolve(Response.json({data:window.__withdrawApplied?{...learning,proposal:null,memory:{id:"00000000-0000-4000-8000-000000000010",version:2,status:"withdrawn",exactText:"Fictional active memory"}}:window.__savedLearning??{...learning,proposal:{...learning.proposal,exactText:"Fictional stale readback"}}}));}
 if(r.method==="POST" && r.url.includes("/learning/proposals/")) {
  if(window.__learningMode==="headers-hung" || window.__learningMode==="slow-headers-body") return new Promise(resolve=>{window.__releaseEditHeaders=(status)=>resolve(status===200 && window.__learningMode==="slow-headers-body"?{ok:true,status:200,redirected:false,json:()=>new Promise(bodyResolve=>{window.__releaseEditBody=()=>bodyResolve({data:learning});})}:status===200?Response.json({data:learning}):Response.json({error:{code:status===409?"stale_version":"unauthenticated"}},{status}));});
  if(window.__learningMode==="body-hung") return Promise.resolve({ok:true,status:200,redirected:false,json:()=>new Promise(resolve=>{window.__releaseEditBody=()=>resolve({data:learning});})});
  if(window.__learningMode==="network") return Promise.reject(new TypeError("fictional transport loss"));
  if(window.__learningMode==="500") return Promise.resolve(Response.json({error:{code:"internal_failure",message:"Fictional learning failure"}},{status:500}));
  if(window.__learningMode==="500-empty") return Promise.resolve(new Response(null,{status:500}));
  if(window.__learningMode==="500-misleading") return Promise.resolve(Response.json({error:{code:"internal_failure",message:"Fictional definitely not saved"}},{status:500}));
  if(["502","408","429"].includes(window.__learningMode)) return Promise.resolve(Response.json({error:{code:"internal_failure",message:"Fictional definitely not saved"}},{status:Number(window.__learningMode)}));
  if(window.__learningMode==="200-malformed") return Promise.resolve(new Response("not json",{status:200}));
  if(window.__learningMode==="202") return Promise.resolve(Response.json({data:learning},{status:202}));
  if(window.__learningMode.startsWith("receipt-")){const body=JSON.parse(init.body);const data={...learning,proposal:{...learning.proposal,version:2,exactText:body.exactText}};window.__savedLearning=data;const receipt={operationId:"00000000-0000-4000-8000-000000000012",commandType:"private_learning.edit",targetId:learning.proposal.id,resultingVersion:2,idempotencyStatus:"created",committedAt:"2026-01-01T00:00:00.000Z"};if(window.__learningMode==="receipt-wrong-target")receipt.targetId="00000000-0000-4000-8000-000000000013";if(window.__learningMode==="receipt-wrong-version")receipt.resultingVersion=3;if(window.__learningMode==="receipt-wrong-case")data.caseId="00000000-0000-4000-8000-000000000013";if(window.__learningMode==="receipt-wrong-text")data.proposal.exactText="Fictional contradictory text";if(window.__learningMode==="receipt-wrong-source")data.proposal.sourceOutcomeVersion=2;const payload=window.__learningMode==="receipt-missing"?{data}:{data,receipt};if(window.__learningMode==="receipt-delayed")return new Promise(resolve=>{window.__releaseEdit200=()=>resolve(Response.json(payload));});return Promise.resolve(Response.json(payload));}
  if(window.__learningMode==="500-stale") return Promise.resolve(Response.json({error:{code:"stale_version",message:"Fictional stale code"}},{status:500}));
  if(window.__learningMode==="400") return Promise.resolve(Response.json({error:{code:"invalid_request",message:"Fictional rejected edit"}},{status:400}));
  if(window.__learningMode==="401") return Promise.resolve(new Response(null,{status:401}));
  if(window.__learningMode==="deferred401") return new Promise(resolve=>{window.__releaseLearning401=()=>resolve(new Response(null,{status:401}));});
  if(window.__learningMode==="deferred409") return new Promise(resolve=>{window.__releaseLearning409=()=>resolve(Response.json({error:{code:"stale_version",message:"Fictional conflict"}},{status:409}));});
  return new Promise(()=>{});
 }
 if(r.method==="POST" && r.url.includes("/learning/memories/")) {if(window.__withdrawMode==="unknown" && window.__requests.filter(x=>x.method==="POST"&&x.url.includes("/learning/memories/")).length===1)return Promise.resolve(Response.json({error:{code:"internal_failure"}},{status:500}));if(window.__withdrawMode==="recorded")return Promise.resolve(Response.json({data:learning,receipt:{operationId:"00000000-0000-4000-8000-000000000012",commandType:"private_memory.withdraw",targetId:"00000000-0000-4000-8000-000000000010",resultingVersion:2,idempotencyStatus:"created",committedAt:"2026-01-01T00:00:00.000Z"}}));if(window.__withdrawMode==="unknown"){window.__withdrawApplied=true;return Promise.resolve(Response.json({data:{...learning,proposal:null,memory:{id:"00000000-0000-4000-8000-000000000010",version:2,status:"withdrawn",exactText:"Fictional active memory"}},receipt:{operationId:"00000000-0000-4000-8000-000000000012",commandType:"private_memory.withdraw",targetId:"00000000-0000-4000-8000-000000000010",resultingVersion:2,idempotencyStatus:"created",committedAt:"2026-01-01T00:00:00.000Z"}}));}if(window.__withdrawMode==="pending")return new Promise(()=>{});if(window.__withdrawMode==="401")return Promise.resolve(new Response(null,{status:401}));window.__withdrawApplied=true;if(window.__withdrawMode==="stale")return Promise.resolve(Response.json({error:{code:"stale_version"}},{status:409}));return Promise.resolve(Response.json({data:{...learning,proposal:null,memory:{id:"00000000-0000-4000-8000-000000000010",version:2,status:"withdrawn",exactText:"Fictional active memory"}}}));}
 if(r.method==="POST" && r.url.includes("/shared-memory/")) return new Promise(resolve=>{window.__releaseChild=(status)=>{if(status!==200){resolve(Response.json({error:{code:"internal_failure"}},{status}));return;}const input=JSON.parse(r.body);const isDecision=Boolean(input.decision);window.__sharedSaved={...memory,private:{...memory.private,proposal:isDecision?{...proposal,status:"rejected"}:{...proposal,version:2,exactText:input.exactText}}};resolve(Response.json({data:window.__sharedSaved,receipt:{operationId:"00000000-0000-4000-8000-000000000015",commandType:isDecision?"shared_memory.decide_proposal":"shared_memory.edit_proposal",targetId:proposalId,resultingVersion:isDecision?1:2,idempotencyStatus:"created",committedAt:"2026-01-01T00:00:00.000Z"}}));};});
 if(r.method==="POST" && r.url.endsWith("/outcomes")) return new Promise(()=>{});
 throw new Error("Unexpected request "+r.method+" "+r.url);
};
const root=createRoot(document.getElementById("root"));
window.__mount=(id=actor)=>{window.__sharedState=window.__sharedMode==="create"?{...memory,private:{...memory.private,proposal:null,availableActions:["create_proposal"]}}:memory;root.render(<PrivateOutcome actorUserId={id} initialOutcome={outcome} initialLearning={window.__withMemory?{...learning,memory:{id:"00000000-0000-4000-8000-000000000010",version:1,status:"active",exactText:"Fictional active memory"}}:learning} initialSharedMemoryState={{status:"available",memory:window.__sharedState}} modelProvider="fake"/>);};
window.__unmount=()=>root.render(<p>Replacement page</p>);
`;
const plugin = {
  name: "dependent-race",
  setup(build: Plugin) {
    build.onResolve({ filter: /\.css$/ }, ({ path: name }) => ({
      path: name,
      namespace: "css",
    }));
    build.onLoad({ filter: /.*/, namespace: "css" }, () => ({
      contents: "export default new Proxy({}, {get: (_, key) => String(key)});",
      loader: "js",
    }));
    build.onResolve(
      { filter: /invalidate-authenticated-page$/ },
      ({ path: name }) => ({ path: name, namespace: "invalidation" }),
    );
    build.onLoad({ filter: /.*/, namespace: "invalidation" }, () => ({
      contents:
        'export function invalidateAuthenticatedPage() { window.__invalidations++; document.documentElement.setAttribute("data-authenticated-principal-invalid", "true"); }',
      loader: "js",
    }));
    build.onResolve(
      { filter: /shared-memory-private-panel(?:\.tsx)?$/ },
      () => ({ path: "shared-child", namespace: "shared-child" }),
    );
    build.onLoad({ filter: /.*/, namespace: "shared-child" }, () => {
      const target = path.join(
        process.cwd(),
        "src/features/outcome/shared-memory-private-panel.tsx",
      );
      const source = readFileSync(target, "utf8"),
        anchor = "  async function command(";
      if (source.split(anchor).length !== 2)
        throw new Error("Shared child anchor changed");
      return {
        contents: source.replace(
          anchor,
          '  (globalThis as unknown as {__forceShared: (mode: string) => void}).__forceShared = (mode) => { const base = "/api/cases/" + caseId + "/shared-memory"; const pid = "00000000-0000-4000-8000-000000000004"; if (mode === "create") void command("create",base,{expectedPrivateProposalVersion:1,target:"case_limited_perspective"},"fixture"); else if (mode === "edit") void command("edit",base+"/proposals/"+pid+"/edits",{expectedProposalVersion:1,exactText:"Fictional forced B"},"fixture"); else if (mode === "approve") void command("approve",base+"/proposals/"+pid+"/decisions",{expectedProposalVersion:1,decision:"source_approve"},"fixture"); else void command("reject",base+"/proposals/"+pid+"/decisions",{expectedProposalVersion:1,decision:"source_reject"},"fixture"); };\n' +
            anchor,
        ),
        loader: "tsx",
        resolveDir: path.dirname(target),
      };
    });
    build.onResolve(
      { filter: /private-outcome(?:\.tsx)?$/ },
      ({ path: name }) => ({ path: name, namespace: "outcome" }),
    );
    build.onLoad({ filter: /.*/, namespace: "outcome" }, () => {
      const source = readFileSync(sourcePath, "utf8"),
        anchor = "  const canWrite =";
      if (source.split(anchor).length !== 2)
        throw new Error("Outcome hook anchor changed");
      return {
        contents: source.replace(
          anchor,
          "  (globalThis as unknown as { __write: unknown }).__write = write;\n" +
            "  (globalThis as unknown as { __retryWithdrawal: unknown }).__retryWithdrawal = () => withdrawPrivateMemory(true);\n" +
            "  (globalThis as unknown as { __learningEdit: unknown }).__learningEdit = editLearningProposal;\n" +
            "  (globalThis as unknown as { __learningDecide: unknown }).__learningDecide = decideLearningProposal;\n" +
            anchor,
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
      sourcefile: "dependent.fixture.tsx",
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
  return result.outputFiles[0]!.text;
}
type Harness = {
  __holdGet: boolean;
  __learningMode:
    | "pending"
    | "500"
    | "500-empty"
    | "500-misleading"
    | "502"
    | "408"
    | "429"
    | "200-malformed"
    | "202"
    | "headers-hung"
    | "slow-headers-body"
    | "body-hung"
    | "receipt-missing"
    | "receipt-wrong-target"
    | "receipt-wrong-version"
    | "receipt-wrong-case"
    | "receipt-wrong-text"
    | "receipt-wrong-source"
    | "receipt-valid"
    | "receipt-delayed"
    | "500-stale"
    | "network"
    | "400"
    | "401"
    | "deferred401"
    | "deferred409";
  __withMemory: boolean;
  __withdrawMode:
    "pending" | "success" | "stale" | "401" | "unknown" | "recorded";
  __sharedMode: string;
  __forceShared(mode: string): void;
  __retryWithdrawal(): void;
  __readMode: "normal" | "hung" | "202";
  __mount(actor?: string): void;
  __unmount(): void;
  __releaseLearning401(): void;
  __releaseLearning409(): void;
  __releaseEditHeaders(status: number): void;
  __releaseEditBody(): void;
  __releaseEdit200(): void;
  __releaseLearningRead(status: number): void;
  __write(action: "save" | "submit"): void;
  __learningEdit(): void;
  __learningDecide(action: "approve" | "reject"): void;
  __releaseChild(status: number): void;
  __releaseGet(status?: number): void;
  __invalidations: number;
  __requests: Array<{
    url: string;
    method: string;
    actor: string;
    key: string;
    body: string;
  }>;
};
async function setup(
  page: Page,
  holdGet = false,
  withMemory = false,
  sharedMode = "edit",
) {
  const script = await bundle();
  await page.route("https://dependent.fixture.test/", (route) =>
    route.fulfill({
      status: 200,
      contentType: "text/html",
      body: '<!doctype html><html><body><div id="root"></div></body></html>',
    }),
  );
  await page.goto("https://dependent.fixture.test/");
  await page.addScriptTag({ content: script });
  await page.evaluate(
    ({ hold, withMemory, sharedMode }) => {
      const w = window as unknown as Harness;
      w.__holdGet = hold;
      w.__withMemory = withMemory;
      w.__sharedMode = sharedMode;
      w.__mount();
    },
    { hold: holdGet, withMemory, sharedMode },
  );
  if (sharedMode !== "create")
    await expect(
      page.getByLabel("Exact wording under private review"),
    ).toHaveValue("Fictional saved wording");
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as unknown as Harness).__requests.filter(
            (r) => r.method === "GET",
          ).length,
      ),
    )
    .toBeGreaterThan(0);
}

for (const hold of ["unknown", "recorded"] as const)
  for (const action of ["create", "edit", "approve"] as const)
    for (const trigger of ["natural", "forced"] as const)
      test(`[ACTIVE-116] ${hold} fences Shared ${action} ${trigger}`, async ({
        page,
      }) => {
        await setup(page, false, true, action === "create" ? "create" : "edit");
        await page.evaluate((value) => {
          (window as unknown as Harness).__withdrawMode = value;
        }, hold);
        await page.getByRole("button", { name: "Withdraw future use" }).click();
        if (hold === "unknown")
          await expect(
            page.getByRole("button", { name: "Retry withdrawal" }),
          ).toBeVisible();
        else
          await expect(
            page.getByText("The withdrawal was recorded."),
          ).toBeVisible();
        const section = page.locator("section").filter({
          has: page.getByRole("heading", {
            name: "Sharing requires a new exact decision.",
          }),
        });
        if (action === "edit")
          await section
            .getByLabel("Exact wording under private review")
            .fill("Fictional shared draft B");
        const btn = section.getByRole("button", {
          name:
            action === "create"
              ? "Review exact shared effect"
              : action === "edit"
                ? "Save shared wording"
                : "Approve exact shared effect",
          exact: true,
        });
        if (trigger === "natural") {
          if (await btn.isEnabled()) await btn.click();
        } else
          await page.evaluate(
            (mode) => (window as unknown as Harness).__forceShared(mode),
            action,
          );
        await page.waitForTimeout(100);
        const writes = (
          await page.evaluate(() => (window as unknown as Harness).__requests)
        ).filter(
          (r) => r.method === "POST" && r.url.includes("/shared-memory"),
        );
        console.log(
          JSON.stringify({ hold, action, trigger, sharedPosts: writes.length }),
        );
        expect.soft(writes).toHaveLength(0);
        if (action === "edit")
          await expect(
            section.getByLabel("Exact wording under private review"),
          ).toHaveValue("Fictional shared draft B");
      });
for (const hold of ["unknown", "recorded"] as const)
  test(`[ACTIVE-116] ${hold} permits explicit Shared source rejection`, async ({
    page,
  }) => {
    await setup(page, false, true);
    await page.evaluate((value) => {
      (window as unknown as Harness).__withdrawMode = value;
    }, hold);
    await page.getByRole("button", { name: "Withdraw future use" }).click();
    if (hold === "unknown")
      await expect(
        page.getByRole("button", { name: "Retry withdrawal" }),
      ).toBeVisible();
    else
      await expect(
        page.getByText("The withdrawal was recorded."),
      ).toBeVisible();
    const sharedSection = page.locator("section").filter({
      has: page.getByRole("heading", {
        name: "Sharing requires a new exact decision.",
      }),
    });
    await sharedSection
      .getByRole("button", { name: "Reject", exact: true })
      .click();
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            (window as unknown as Harness).__requests.filter(
              (r) => r.method === "POST" && r.url.includes("/shared-memory"),
            ).length,
        ),
      )
      .toBe(1);
    const post = (
      await page.evaluate(() => (window as unknown as Harness).__requests)
    ).find((r) => r.method === "POST" && r.url.includes("/shared-memory"));
    expect(JSON.parse(post!.body)).toEqual({
      expectedProposalVersion: 1,
      decision: "source_reject",
    });
    await page.evaluate(() =>
      (window as unknown as Harness).__releaseChild(200),
    );
    await expect(
      page.getByText("Current proposal status:", { exact: false }),
    ).toContainText("rejected");
    await expect(page.getByLabel("Private reflection · optional")).toHaveValue(
      "Fictional private A",
    );
  });
