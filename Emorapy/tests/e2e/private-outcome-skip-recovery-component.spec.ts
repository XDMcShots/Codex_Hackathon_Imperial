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
import {createRoot} from "react-dom/client";
import {PrivateOutcome} from "@/features/outcome/private-outcome";
const actor="00000000-0000-4000-8000-000000000001",caseId="00000000-0000-4000-8000-000000000002",outcomeId="00000000-0000-4000-8000-000000000003";
const answers={feltHeard:"yes",accurateRepresentation:"yes",agreementRealistic:"yes",activityEffect:"helped",communicationBehavior:"yes",privateReflection:"Fictional private A",shareableInsightDraft:null,privateSupportRequested:false};
const outcome={caseId,outcomeId,version:1,status:"draft",neutralTopic:"Fictional Case",promptSchemaVersion:"private_outcome_v1",source:null,completionReport:null,answers,submittedAt:null,skippedAt:null,privacyBoundary:"Only you",availableActions:["save_outcome","submit_outcome","skip_outcome","request_private_support"]};
const learning={caseId,sourceOutcomeId:outcomeId,sourceOutcomeVersion:1,eligibility:"unavailable",proposal:null,memory:null,latestRun:null,privacyBoundary:"Only you",availableActions:[]};
window.__mode="headers";window.__requests=[];window.__invalidations=0;window.__savedOutcome=outcome;
window.fetch=(url,init)=>{
 const req={url:String(url),method:init?.method??"GET",actor:new Headers(init?.headers).get("X-Emorapy-Expected-Principal"),key:new Headers(init?.headers).get("Idempotency-Key"),body:init?.body};window.__requests.push(req);
 if(req.method!=="POST"){if(req.url.endsWith("/learning"))return Promise.resolve(Response.json({data:learning}));if(window.__mode==="readback-mismatch")return Promise.resolve(Response.json({data:{...window.__savedOutcome,outcomeId:"00000000-0000-4000-8000-000000000099"}}));return Promise.resolve(Response.json({data:window.__savedOutcome}));}
 const input=JSON.parse(req.body),version=input.expectedOutcomeVersion+1;
 const saved={...outcome,version,status:"skipped",answers:null,skippedAt:"2026-01-01T00:00:00.000Z",availableActions:["request_private_support"]};
 const receipt={operationId:"00000000-0000-4000-8000-000000000004",commandType:"outcome.skip",targetId:outcomeId,resultingVersion:version,idempotencyStatus:window.__mode==="replayed"?"replayed":"created",committedAt:"2026-01-01T00:00:00.000Z"};
 const result=()=>{window.__savedOutcome=saved;return window.__mode==="missing"?{data:saved}:window.__mode==="wrong-target"?{data:saved,receipt:{...receipt,targetId:caseId}}:{data:saved,receipt};};
 if(window.__mode==="500")return Promise.resolve(Response.json({error:{message:"Fictional intermediary failure"}},{status:500}));
 if(window.__mode==="network")return Promise.reject(new TypeError("Fictional network failure"));
 if(window.__mode==="202")return Promise.resolve(Response.json(result(),{status:202}));
 if(["created","replayed","missing","wrong-target","readback-mismatch"].includes(window.__mode))return Promise.resolve(Response.json(result()));
 if(window.__mode==="body")return Promise.resolve(new Response(new ReadableStream({start(controller){window.__releaseBody=()=>{controller.enqueue(new TextEncoder().encode(JSON.stringify(result())));controller.close();};}}),{status:200,headers:{"Content-Type":"application/json"}}));
 return new Promise(resolve=>{window.__releaseResponse=(status)=>resolve(status===401?new Response(null,{status:401}):Response.json(result()));});
};
function Harness(){const [mounted,setMounted]=React.useState(true);const [currentActor,setActor]=React.useState(actor);window.__unmount=()=>setMounted(false);window.__changeActor=()=>setActor("00000000-0000-4000-8000-000000000099");return mounted?<PrivateOutcome key={currentActor} actorUserId={currentActor} initialOutcome={outcome} initialLearning={learning} initialSharedMemoryState={{status:"not_loaded"}} modelProvider="fake"/>:<p>Replacement page</p>;}
createRoot(document.getElementById("root")).render(<Harness/>);
`;
const plugin = {
  name: "controlled-outcome-unknown",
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
  },
};
async function bundle() {
  const result = await esbuild.build({
    stdin: {
      contents: fixture,
      resolveDir: process.cwd(),
      sourcefile: "outcome-unknown.fixture.tsx",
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
  __invalidations: number;
  __requests: Array<{
    url: string;
    method: string;
    actor: string;
    key: string;
    body: string;
  }>;
  __releaseResponse(status: number): void;
  __unmount(): void;
  __changeActor(): void;
};
async function setup(page: Page, mode: string) {
  const script = await bundle();
  await page.clock.install();
  await page.route("https://skip.fixture.test/", (route) =>
    route.fulfill({
      status: 200,
      contentType: "text/html",
      body: '<!doctype html><html><body><div id="root"></div></body></html>',
    }),
  );
  await page.goto("https://skip.fixture.test/");
  await page.addScriptTag({ content: script });
  await page.evaluate((value) => {
    (window as unknown as Harness).__mode = value;
  }, mode);
  await expect(page.getByLabel("Private reflection · optional")).toHaveValue(
    "Fictional private A",
  );
}

test("[ACTIVE-104] late 401 from a replaced actor cannot invalidate the new mount", async ({
  page,
}) => {
  await setup(page, "headers");
  await page.getByRole("button", { name: "Skip this follow-up" }).click();
  await expect.poll(async () => (await posts(page)).length).toBe(1);
  await page
    .getByLabel("Private reflection · optional")
    .fill("Fictional private B");
  await page.clock.fastForward(10001);
  await expect(
    page.getByText(
      "The skip could not be confirmed. It may already have happened or may still finish.",
    ),
  ).toBeVisible();
  await page.evaluate(() => (window as unknown as Harness).__changeActor());
  await expect(page.getByLabel("Private reflection · optional")).toHaveValue(
    "Fictional private A",
  );
  await page.evaluate(() =>
    (window as unknown as Harness).__releaseResponse(401),
  );
  await expect
    .poll(() =>
      page.evaluate(() => (window as unknown as Harness).__invalidations),
    )
    .toBe(0);
  expect(await posts(page)).toHaveLength(1);
});
async function posts(page: Page) {
  return page.evaluate(() =>
    (window as unknown as Harness).__requests.filter(
      (r) => r.method === "POST",
    ),
  );
}
for (const mode of [
  "500",
  "network",
  "202",
  "missing",
  "wrong-target",
  "headers",
  "body",
] as const) {
  test(`[ACTIVE-104] skip ${mode} preserves B and needs explicit same-request recovery`, async ({
    page,
  }) => {
    await setup(page, mode);
    await page.getByRole("button", { name: "Skip this follow-up" }).click();
    await expect.poll(async () => (await posts(page)).length).toBe(1);
    await page
      .getByLabel("Private reflection · optional")
      .fill("Fictional private B");
    if (mode === "headers" || mode === "body")
      await page.clock.fastForward(10001);
    await expect(
      page.getByText(
        "The skip could not be confirmed. It may already have happened or may still finish.",
      ),
    ).toBeVisible();
    await expect(
      page.getByText(
        "Retrying may skip this follow-up for the first time. Your answers will not be submitted.",
      ),
    ).toBeVisible();
    await expect(page.getByLabel("Private reflection · optional")).toHaveValue(
      "Fictional private B",
    );
    await expect(
      page.getByRole("button", { name: "Save private draft" }),
    ).toBeDisabled();
    await expect(
      page.getByRole("button", { name: "Submit privately" }),
    ).toBeDisabled();
    expect(await posts(page)).toHaveLength(1);
    await page.evaluate(() => {
      (window as unknown as Harness).__mode = "replayed";
    });
    await page.getByRole("button", { name: "Retry same skip" }).click();
    await expect(
      page.getByText(
        "Skipped privately. No reason, timing, or partner progress was shared.",
      ),
    ).toBeVisible();
    await expect(page.getByLabel("Private reflection · optional")).toHaveValue(
      "Fictional private B",
    );
    const sent = await posts(page);
    expect(sent).toHaveLength(2);
    expect(sent[1]).toEqual(sent[0]);
  });
}
test("[ACTIVE-104] skip receipt with different current Outcome stays recorded unverified", async ({
  page,
}) => {
  await setup(page, "readback-mismatch");
  await page.getByRole("button", { name: "Skip this follow-up" }).click();
  await expect(
    page.getByText(
      "The skip was recorded, but the current follow-up could not be verified.",
    ),
  ).toBeVisible();
  await expect(page.getByLabel("Private reflection · optional")).toHaveValue(
    "Fictional private A",
  );
  await expect(
    page.getByRole("button", { name: "Save private draft" }),
  ).toBeDisabled();
  expect(await posts(page)).toHaveLength(1);
});

test("[ACTIVE-104] confirmed skip leaves the earlier answers copy-only and never resends", async ({
  page,
}) => {
  await setup(page, "created");
  await page.getByRole("button", { name: "Skip this follow-up" }).click();
  await expect(
    page.getByText(
      "Skipped privately. No reason, timing, or partner progress was shared.",
    ),
  ).toBeVisible();
  await expect(page.getByLabel("Private reflection · optional")).toHaveValue(
    "Fictional private A",
  );
  await expect(
    page.getByLabel("Private reflection · optional"),
  ).toHaveAttribute("readonly", "");
  await expect(
    page.getByRole("button", { name: "Save private draft" }),
  ).toBeDisabled();
  await expect(
    page.getByRole("button", { name: "Submit privately" }),
  ).toBeDisabled();
  expect(await posts(page)).toHaveLength(1);
});

for (const unmount of [false, true]) {
  test(`[ACTIVE-104] late skip 401 ${unmount ? "cannot invalidate a replacement page" : "invalidates the current mount"}`, async ({
    page,
  }) => {
    await setup(page, "headers");
    await page.getByRole("button", { name: "Skip this follow-up" }).click();
    await expect.poll(async () => (await posts(page)).length).toBe(1);
    await page
      .getByLabel("Private reflection · optional")
      .fill("Fictional private B");
    await page.clock.fastForward(10001);
    await expect(
      page.getByText(
        "The skip could not be confirmed. It may already have happened or may still finish.",
      ),
    ).toBeVisible();
    if (unmount) {
      await page.evaluate(() => (window as unknown as Harness).__unmount());
      await expect(page.getByText("Replacement page")).toBeVisible();
    }
    await page.evaluate(() =>
      (window as unknown as Harness).__releaseResponse(401),
    );
    await expect
      .poll(() =>
        page.evaluate(() => (window as unknown as Harness).__invalidations),
      )
      .toBe(unmount ? 0 : 1);
    expect(await posts(page)).toHaveLength(1);
  });
}
