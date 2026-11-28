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
const learning={caseId,sourceOutcomeId:outcomeId,sourceOutcomeVersion:1,eligibility:"eligible",proposal:{id:"00000000-0000-4000-8000-000000000006",version:1,status:"draft",exactText:"Fictional learning saved A"},memory:null,latestRun:null,privacyBoundary:"Only you",availableActions:[]};
const proposal={id:proposalId,version:1,status:"draft",decisionExpired:false,target:"case_limited_perspective",exactText:"Fictional saved wording",claimType:"source_perspective",effect:{audience:"case_participants",scope:"current_case",purpose:"repair_conversation",duration:"30_days_or_case_end",expectedEffect:"Fictional effect",reviewAt:null,expiresAt:"2027-01-01T00:00:00.000Z"},sourceOutcomeVersion:1,createdAt:"2026-01-01T00:00:00.000Z"};
const memory={private:{caseId,privacyBoundary:"Only you",source:{privateProposalVersion:1},proposal,availableActions:["edit_proposal","approve_proposal","reject_proposal"]},shared:{caseId,relationshipId:"00000000-0000-4000-8000-000000000005",proposals:[],items:[],boundary:"Fictional shared boundary"}};
window.__initialStatus="submitted";window.__requests=[];window.__holdGet=false;window.__holdLearning=false;window.__invalidations=0;window.__outcomeMode="pending";window.__outcomePosts=0;
window.fetch=(url,init)=>{
 const r={url:String(url),method:init?.method??"GET",actor:new Headers(init?.headers).get("X-Emorapy-Expected-Principal"),key:new Headers(init?.headers).get("Idempotency-Key"),body:init?.body};window.__requests.push(r);
 if(r.method==="GET" && r.url.endsWith("/shared-memory")){
  if(window.__holdGet) return new Promise(resolve=>{window.__releaseGet=(status=200)=>resolve(status===401?new Response(null,{status:401}):Response.json({data:{...memory,private:{...memory.private,source:null,proposal:null,availableActions:[]}}}));});
  return Promise.resolve(Response.json({data:memory}));
 }
 if(r.method==="POST" && r.url.includes("/shared-memory/")) return new Promise(resolve=>{window.__releaseChild=(status)=>resolve(Response.json({error:{code:"internal_failure"}},{status}));});
 if(r.method==="GET" && r.url.endsWith("/outcome"))return Promise.resolve(Response.json({data:window.__savedOutcome}));
 if(r.method==="GET" && r.url.endsWith("/learning")){if(window.__holdLearning)return new Promise(resolve=>{window.__releaseLearning=()=>resolve(Response.json({data:learning}));});return Promise.resolve(Response.json({data:{...learning,proposal:null}}));}
 if(r.method==="POST" && r.url.endsWith("/outcomes")){
  window.__outcomePosts++;if(window.__outcomeMode==="pending")return new Promise(()=>{});
  if(window.__outcomeMode==="unknown-retry" && window.__outcomePosts===1)return Promise.resolve(Response.json({error:{code:"internal_failure"}},{status:500}));
  const input=JSON.parse(init.body),data={...outcome,version:input.expectedOutcomeVersion+1,status:input.action==="save"?"draft":"submitted",answers:input.answers};window.__savedOutcome=data;
  const receipt={operationId:"00000000-0000-4000-8000-000000000007",commandType:"outcome."+input.action,targetId:outcomeId,resultingVersion:data.version,idempotencyStatus:window.__outcomePosts===2?"replayed":"created",committedAt:"2026-01-01T00:00:00.000Z"};
  return Promise.resolve(Response.json({data,receipt}));
 }
 throw new Error("Unexpected request "+r.method+" "+r.url);
};
const root=createRoot(document.getElementById("root"));
window.__mount=(id=actor)=>root.render(<PrivateOutcome actorUserId={id} initialOutcome={{...outcome,status:window.__initialStatus}} initialLearning={learning} initialSharedMemoryState={{status:"available",memory}} modelProvider="fake"/>);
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
            "  (globalThis as unknown as { __refreshLearning: unknown }).__refreshLearning = () => refreshLearning(captureRequestScope());\n" +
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
  __initialStatus: "submitted" | "draft";
  __mount(actor?: string): void;
  __unmount(): void;
  __write(action: "save" | "submit"): void;
  __refreshLearning(): Promise<void>;
  __releaseChild(status: number): void;
  __releaseGet(status?: number): void;
  __invalidations: number;
  __outcomeMode: string;
  __holdLearning: boolean;
  __releaseLearning(): void;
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
  initialStatus: "submitted" | "draft" = "submitted",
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
    ({ hold, initialStatus }) => {
      const w = window as unknown as Harness;
      w.__holdGet = hold;
      w.__initialStatus = initialStatus;
      w.__mount();
    },
    { hold: holdGet, initialStatus },
  );
  if (initialStatus === "submitted")
    await expect(
      page.getByLabel("Exact wording under private review"),
    ).toHaveValue("Fictional saved wording");
  if (initialStatus === "submitted")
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
async function outcomePosts(page: Page) {
  return (
    await page.evaluate(() => (window as unknown as Harness).__requests)
  ).filter((r) => r.method === "POST" && r.url.endsWith("/outcomes"));
}

test("[ACTIVE-104] warns before changing a submitted Outcome", async ({
  page,
}) => {
  await setup(page);
  await expect(
    page.getByText("Copy any unsaved tool wording before continuing", {
      exact: false,
    }),
  ).toBeVisible();
  for (const name of [
    "Save private draft",
    "Submit corrected private version",
  ]) {
    await expect(
      page.getByRole("button", { name }),
    ).toHaveAccessibleDescription(
      /Copy any unsaved tool wording before continuing/,
    );
  }
  expect(await outcomePosts(page)).toHaveLength(0);
});

for (const action of ["save", "submit"] as const) {
  test(`[ACTIVE-104] confirmed ${action} retains dependent drafts behind reload hold`, async ({
    page,
  }) => {
    await setup(page);
    const shared = page.getByLabel("Exact wording under private review");
    const learning = page.getByLabel("Wording to review");
    await shared.fill("Fictional unsaved shared wording B");
    await learning.fill("Fictional unsaved learning wording B");
    const baseline = await page.evaluate(() =>
      (window as unknown as Harness).__requests.slice(),
    );
    await page.evaluate(() => {
      (window as unknown as Harness).__outcomeMode = "success";
    });
    await page
      .getByRole("button", {
        name:
          action === "save"
            ? "Save private draft"
            : "Submit corrected private version",
      })
      .click();
    await expect.poll(() => outcomePosts(page).then((r) => r.length)).toBe(1);
    await expect(
      page.getByRole("link", { name: "Reload private follow-up" }),
    ).toBeVisible();
    await expect(shared).toBeHidden();
    await expect(learning).toBeHidden();
    await expect(shared).toHaveValue("Fictional unsaved shared wording B");
    await expect(learning).toHaveValue("Fictional unsaved learning wording B");
    const requests = await page.evaluate(
      () => (window as unknown as Harness).__requests,
    );
    expect(requests.filter((r) => r.method === "POST")).toHaveLength(1);
    expect(
      requests.filter((r) => r.method === "GET" && r.url.endsWith("/learning")),
    ).toHaveLength(0);
    expect(
      requests.filter(
        (r) => r.method === "GET" && r.url.endsWith("/shared-memory"),
      ),
    ).toHaveLength(
      baseline.filter(
        (r) => r.method === "GET" && r.url.endsWith("/shared-memory"),
      ).length,
    );
  });
}

test("[ACTIVE-104] first normal submission does not gain a dependent reload hold", async ({
  page,
}) => {
  await setup(page, false, "draft");
  await expect(
    page.getByText("Copy any unsaved tool wording before continuing", {
      exact: false,
    }),
  ).toHaveCount(0);
  await page.evaluate(() => {
    (window as unknown as Harness).__outcomeMode = "success";
  });
  await page
    .getByRole("button", { name: "Submit privately", exact: true })
    .click();
  await expect.poll(() => outcomePosts(page).then((r) => r.length)).toBe(1);
  await expect(
    page.getByText("Submitted privately", { exact: false }).first(),
  ).toBeVisible();
  await expect(
    page.getByRole("link", { name: "Reload private follow-up" }),
  ).toHaveCount(0);
});
