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
const draftLearning={caseId,sourceOutcomeId:outcomeId,sourceOutcomeVersion:1,eligibility:"eligible",proposal:{id:"00000000-0000-4000-8000-000000000009",version:1,status:"draft",exactText:"Fictional saved learning",claimType:"observation",sourceOutcomeVersion:1,effect,authorType:"private_ai",createdAt:"2026-01-01T00:00:00.000Z"},memory:null,latestRun:null,privacyBoundary:"Only you",availableActions:["edit_proposal","approve_proposal","reject_proposal"]};
const learning={...draftLearning,proposal:null,availableActions:["generate_proposal"]};
const editedLearning={...draftLearning,proposal:{...draftLearning.proposal,version:2,authorType:"owner"}};
const rejectedLearning={...draftLearning,proposal:{...draftLearning.proposal,status:"rejected",version:2},availableActions:[]};
const approvedLearning={...draftLearning,proposal:{...draftLearning.proposal,status:"approved",version:2},memory:{id:"00000000-0000-4000-8000-000000000010",version:1,status:"active",exactText:draftLearning.proposal.exactText,claimType:"observation",sourceOutcomeVersion:1,effect,updatedAt:"2026-01-01T00:00:00.000Z"},availableActions:["withdraw_memory"]};
const proposal={id:proposalId,version:1,status:"draft",decisionExpired:false,target:"case_limited_perspective",exactText:"Fictional saved wording",claimType:"source_perspective",effect:{audience:"case_participants",scope:"current_case",purpose:"repair_conversation",duration:"30_days_or_case_end",expectedEffect:"Fictional effect",reviewAt:null,expiresAt:"2027-01-01T00:00:00.000Z"},sourceOutcomeVersion:1,createdAt:"2026-01-01T00:00:00.000Z"};
const memory={private:{caseId,privacyBoundary:"Only you",source:{privateProposalVersion:1},proposal,availableActions:["edit_proposal","approve_proposal","reject_proposal"]},shared:{caseId,relationshipId:"00000000-0000-4000-8000-000000000005",proposals:[],items:[],boundary:"Fictional shared boundary"}};
window.__savedLearning=learning;window.__requests=[];window.__holdGet=false;window.__invalidations=0;window.__learningMode="pending";window.__withMemory=false;window.__withdrawMode="pending";window.__withdrawApplied=false;window.__readMode="normal";
window.fetch=(url,init)=>{
 const r={url:String(url),method:init?.method??"GET",actor:new Headers(init?.headers).get("X-Emorapy-Expected-Principal"),key:new Headers(init?.headers).get("Idempotency-Key"),body:init?.body};window.__requests.push(r);
 if(r.method==="GET" && r.url.endsWith("/shared-memory")){
  if(window.__holdGet) return new Promise(resolve=>{window.__releaseGet=(status=200)=>resolve(status===401?new Response(null,{status:401}):Response.json({data:{...memory,private:{...memory.private,source:null,proposal:null,availableActions:[]}}}));});
  return Promise.resolve(Response.json({data:memory}));
 }
 if(r.method==="GET" && r.url.endsWith("/learning") && window.__generateCurrent){
  const withheld={...learning,latestRun:{id:"00000000-0000-4000-8000-000000000014",status:"withheld",failureKind:window.__generateCurrent==="safety"?"private_safety_check_requested":"invalid_schema",retryable:true}};
  if(window.__generateCurrent==="draft")return Promise.resolve(Response.json({data:draftLearning}));
  if(window.__generateCurrent==="edit")return Promise.resolve(Response.json({data:editedLearning}));
  if(window.__generateCurrent==="approved")return Promise.resolve(Response.json({data:approvedLearning}));
  if(window.__generateCurrent==="memory-null")return Promise.resolve(Response.json({data:{...approvedLearning,memory:null}}));
  if(window.__generateCurrent==="memory-withdrawn")return Promise.resolve(Response.json({data:{...approvedLearning,memory:{...approvedLearning.memory,status:"withdrawn"}}}));
  if(window.__generateCurrent==="memory-wording")return Promise.resolve(Response.json({data:{...approvedLearning,memory:{...approvedLearning.memory,exactText:"Fictional different memory"}}}));
  if(window.__generateCurrent==="memory-source")return Promise.resolve(Response.json({data:{...approvedLearning,memory:{...approvedLearning.memory,sourceOutcomeVersion:2}}}));
  if(window.__generateCurrent==="memory-version")return Promise.resolve(Response.json({data:{...approvedLearning,memory:{...approvedLearning.memory,version:0}}}));
  if(window.__generateCurrent==="memory-effect")return Promise.resolve(Response.json({data:{...approvedLearning,memory:{...approvedLearning.memory,effect:{...effect,audience:"case_participants"}}}}));
  if(window.__generateCurrent==="rejected")return Promise.resolve(Response.json({data:rejectedLearning}));
  if(window.__generateCurrent==="wrong")return Promise.resolve(Response.json({data:{...draftLearning,sourceOutcomeId:"00000000-0000-4000-8000-000000000099"}}));
  if(window.__generateCurrent==="changed")return Promise.resolve(Response.json({data:{...draftLearning,proposal:{...draftLearning.proposal,version:2}}}));
  return Promise.resolve(Response.json({data:withheld}));
 }
 if(r.method==="GET" && r.url.endsWith("/learning")) {if(window.__readMode==="hung")return new Promise(resolve=>{window.__releaseLearningRead=(status)=>resolve(status===401?new Response(null,{status:401}):Response.json({data:window.__savedLearning}));});if(window.__readMode==="202")return Promise.resolve(Response.json({data:window.__savedLearning},{status:202}));return Promise.resolve(Response.json({data:window.__withdrawApplied?{...learning,proposal:null,memory:{id:"00000000-0000-4000-8000-000000000010",version:2,status:"withdrawn",exactText:"Fictional active memory"}}:window.__savedLearning??{...learning,proposal:{...learning.proposal,exactText:"Fictional stale readback"}}}));}
 if(r.method==="POST" && r.url.endsWith("/learning/runs"))return new Promise((resolve,reject)=>{window.__releaseGenerate=(kind)=>{
  if(kind==="network")return reject(new TypeError("fictional transport loss"));
  if(kind==="401")return resolve(new Response(null,{status:401}));
  if(kind==="body-hung")return resolve({ok:true,status:200,redirected:false,json:()=>new Promise(bodyResolve=>{window.__releaseGenerateBody=()=>bodyResolve({data:draftLearning});})});
  if(["400","403","409","500"].includes(kind))return resolve(Response.json({error:{code:"internal_failure",message:"Fictional untrusted intermediary"}},{status:Number(kind)}));
  const withheld={...learning,latestRun:{id:"00000000-0000-4000-8000-000000000014",status:"withheld",failureKind:kind==="safety"?"private_safety_check_requested":"invalid_schema",retryable:true}};
  const data=kind==="withheld"||kind==="safety"?withheld:kind==="replay-edit"?editedLearning:kind==="replay-decide"?approvedLearning:kind==="replay-rejected"?rejectedLearning:draftLearning;
  const receipt={operationId:kind==="withheld"||kind==="safety"?"00000000-0000-4000-8000-000000000014":"00000000-0000-4000-8000-000000000012",commandType:kind==="replay-edit"?"private_learning.edit":(kind==="replay-decide"||kind==="replay-rejected")?"private_learning.decide":"private_learning.generate",targetId:kind==="withheld"||kind==="safety"?caseId:draftLearning.proposal.id,resultingVersion:kind==="withheld"||kind==="safety"?1:kind.startsWith("replay-")?2:1,idempotencyStatus:kind==="withheld"||kind==="safety"?"not_applicable":kind.startsWith("replay-")?"replayed":"created",committedAt:"2026-01-01T00:00:00.000Z"};
  if(kind==="wrong-target")receipt.targetId="00000000-0000-4000-8000-000000000098";
  if(kind==="wrong-version")receipt.resultingVersion=3;
  resolve(Response.json(kind==="missing"?{data}:{data,receipt},{status:kind==="202"?202:200}));
 };});
 if(r.method==="POST" && r.url.endsWith("/decisions") && String(window.__learningMode).startsWith("approve-")){
  const receipt={operationId:"00000000-0000-4000-8000-000000000012",commandType:"private_learning.decide",targetId:learning.proposal.id,resultingVersion:2,idempotencyStatus:"created",committedAt:"2026-01-01T00:00:00.000Z"};
  if(window.__learningMode==="approve-wrong")receipt.targetId="00000000-0000-4000-8000-000000000099";
  if(window.__learningMode==="approve-valid")window.__savedLearning={...learning,proposal:{...learning.proposal,status:"approved",version:2},memory:{id:"00000000-0000-4000-8000-000000000010",version:1,status:"active",exactText:learning.proposal.exactText,claimType:"observation",sourceOutcomeVersion:1,effect,updatedAt:"2026-01-01T00:00:00.000Z"},availableActions:["withdraw_memory"]};
  return Promise.resolve(Response.json(window.__learningMode==="approve-missing"?{data:learning}:{data:window.__savedLearning,receipt},{status:window.__learningMode==="approve-202"?202:200}));
 }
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
 if(r.method==="POST" && r.url.includes("/learning/memories/")) {if(window.__withdrawMode==="pending")return new Promise(()=>{});if(window.__withdrawMode==="401")return Promise.resolve(new Response(null,{status:401}));window.__withdrawApplied=true;if(window.__withdrawMode==="stale")return Promise.resolve(Response.json({error:{code:"stale_version"}},{status:409}));return Promise.resolve(Response.json({data:{...learning,proposal:null,memory:{id:"00000000-0000-4000-8000-000000000010",version:2,status:"withdrawn",exactText:"Fictional active memory"}}}));}
 if(r.method==="POST" && r.url.includes("/shared-memory/")) return new Promise(resolve=>{window.__releaseChild=(status)=>resolve(Response.json({error:{code:"internal_failure"}},{status}));});
 if(r.method==="POST" && r.url.endsWith("/outcomes")) return new Promise(()=>{});
 throw new Error("Unexpected request "+r.method+" "+r.url);
};
const root=createRoot(document.getElementById("root"));
window.__mount=(id=actor)=>root.render(<PrivateOutcome actorUserId={id} initialOutcome={outcome} initialLearning={window.__withMemory?{...learning,memory:{id:"00000000-0000-4000-8000-000000000010",version:1,status:"active",exactText:"Fictional active memory"}}:learning} initialSharedMemoryState={{status:"available",memory}} modelProvider="fake"/>);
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
            "  (globalThis as unknown as { __generate: unknown }).__generate = generateLearningProposal;\n" +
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
  __withdrawMode: "pending" | "success" | "stale" | "401";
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
async function setup(page: Page, holdGet = false, withMemory = false) {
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
    ({ hold, withMemory }) => {
      const w = window as unknown as Harness;
      w.__holdGet = hold;
      w.__withMemory = withMemory;
      w.__mount();
    },
    { hold: holdGet, withMemory },
  );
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

type GenerateHarness = Harness & {
  __generateCurrent: string;
  __releaseGenerate(kind: string): void;
  __generate(): void;
  __releaseGenerateBody(): void;
};

for (const mode of [
  "memory-null",
  "memory-withdrawn",
  "memory-wording",
  "memory-source",
  "memory-version",
  "memory-effect",
  "edit",
  "approved",
  "rejected",
] as const) {
  test(`[ACTIVE-110] generation replay checks current approved Memory: ${mode}`, async ({
    page,
  }) => {
    await setup(page);
    await expect(page.getByText("Confirmed private memory")).toHaveCount(0);
    await page
      .getByRole("button", { name: "Draft a private memory note" })
      .click();
    await expect
      .poll(() =>
        page.evaluate(
          () => typeof (window as unknown as GenerateHarness).__releaseGenerate,
        ),
      )
      .toBe("function");
    await page
      .getByLabel("Private reflection · optional")
      .fill("Fictional later private B");
    await page.evaluate((value) => {
      const w = window as unknown as GenerateHarness;
      w.__generateCurrent = value;
      w.__releaseGenerate(
        value === "rejected"
          ? "replay-rejected"
          : value === "edit"
            ? "replay-edit"
            : "replay-decide",
      );
    }, mode);
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            (window as unknown as GenerateHarness).__requests.filter(
              (r) => r.method === "GET" && r.url.endsWith("/learning"),
            ).length,
        ),
      )
      .toBe(1);
    await expect(page.getByLabel("Private reflection · optional")).toHaveValue(
      "Fictional later private B",
    );
    const requests = await page.evaluate(
      () => (window as unknown as GenerateHarness).__requests,
    );
    expect(
      requests.filter(
        (r) => r.method === "POST" && r.url.endsWith("/learning/runs"),
      ),
    ).toHaveLength(1);
    if (mode.startsWith("memory-")) {
      await expect
        .soft(page.getByRole("link", { name: "Reload private follow-up" }))
        .toBeVisible();
      await expect
        .soft(
          page.getByText("An existing approved private memory is shown below."),
        )
        .toHaveCount(0);
      await expect
        .soft(page.getByText("Confirmed private memory"))
        .toHaveCount(0);
    } else if (mode === "edit") {
      await expect(
        page.getByText("An existing private proposal is available for review."),
      ).toBeVisible();
      await expect(page.getByLabel("Wording to review")).toHaveValue(
        "Fictional saved learning",
      );
    } else if (mode === "approved") {
      await expect(
        page.getByText("An existing approved private memory is shown below."),
      ).toBeVisible();
      await expect(page.getByText("Confirmed private memory")).toBeVisible();
    } else {
      await expect(
        page.getByText("An earlier private proposal was rejected."),
      ).toBeVisible();
      await expect(
        page.getByText(
          "Rejected privately. This proposal has no future-use effect.",
        ),
      ).toBeVisible();
    }
    await expect(
      page.getByText(
        "A private proposal was drafted for your review. It has no future effect yet.",
      ),
    ).toHaveCount(0);
  });
}
