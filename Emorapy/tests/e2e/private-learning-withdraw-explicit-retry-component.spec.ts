import { createRequire } from "node:module";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";

const req = createRequire(path.join(process.cwd(), "package.json"));
const esbuild = createRequire(req.resolve("tsx"))("esbuild") as {
  build(
    options: Record<string, unknown>,
  ): Promise<{ outputFiles: Array<{ text: string }> }>;
};
const fixture = String.raw`
import React from "react";
import { createRoot } from "react-dom/client";
import { PrivateOutcome } from "@/features/outcome/private-outcome";
const actor="00000000-0000-4000-8000-000000000001", other="00000000-0000-4000-8000-000000000011", caseId="00000000-0000-4000-8000-000000000002", outcomeId="00000000-0000-4000-8000-000000000003", memoryId="00000000-0000-4000-8000-000000000010";
const effect={proposedTarget:"private_profile",audience:"self",purpose:"future_private_support",scope:"private_profile",duration:"until_owner_withdraws",expectedEffect:"May inform future owner-private reflections after approval."};
const answers={feltHeard:"yes",accurateRepresentation:"yes",agreementRealistic:"yes",activityEffect:"helped",communicationBehavior:"yes",privateReflection:"Fictional draft B",shareableInsightDraft:"Fictional insight",privateSupportRequested:false};
const outcome={caseId,outcomeId,version:3,status:"submitted",neutralTopic:"Fictional Case",promptSchemaVersion:"private_outcome_v1",source:null,completionReport:null,answers,submittedAt:"2026-01-01T00:00:00.000Z",skippedAt:null,privacyBoundary:"Only you",availableActions:["save_outcome","submit_outcome"]};
const memory={id:memoryId,version:1,status:"active",exactText:"Fictional owner memory",claimType:"observation",sourceOutcomeVersion:3,effect,updatedAt:"2026-01-01T00:00:00.000Z"};
const learning={caseId,sourceOutcomeId:outcomeId,sourceOutcomeVersion:3,eligibility:"eligible",proposal:null,memory,latestRun:null,privacyBoundary:"Only you",availableActions:["withdraw_memory"]};
const receipt={operationId:"00000000-0000-4000-8000-000000000012",commandType:"private_memory.withdraw",targetId:memoryId,resultingVersion:2,idempotencyStatus:"created",committedAt:"2026-01-01T00:00:00.000Z"};
window.__requests=[];window.__mode="";window.__invalidateCount=0;
window.fetch=(url,init)=>{
 const r={url:String(url),method:init?.method??"GET",actor:new Headers(init?.headers).get("X-Emorapy-Expected-Principal"),key:new Headers(init?.headers).get("Idempotency-Key"),body:init?.body};window.__requests.push(r);
 if(r.method==="GET"&&r.url.endsWith("/shared-memory"))return Promise.resolve(Response.json({error:{code:"internal_failure"}},{status:500}));
 if(r.method==="GET"&&r.url.endsWith("/learning")){
   if(window.__mode==="read-fail") return Promise.resolve(Response.json({error:{code:"internal_failure"}},{status:500}));
   if(window.__mode==="read-missing") return Promise.resolve(Response.json({data:{...learning,memory:null}}));
   const confirmed = window.__mode === "valid" || window.__mode === "replayed" || window.__retryOk;
   return Promise.resolve(Response.json({data:confirmed?{...learning,memory:{...memory,status:"withdrawn",version:2}}:learning}));
 }
 if(r.method==="POST"&&r.url.includes("/learning/memories/")){
  if(window.__mode==="delayed401")return new Promise(resolve=>{window.__release=()=>resolve(new Response(null,{status:401}));});
  if(window.__mode==="retry-network" || window.__mode==="retry-500" || window.__mode==="retry-delayed") {
   if(window.__requests.filter(x=>x.method==="POST").length===1 && window.__mode==="retry-delayed") return new Promise(resolve=>{window.__release=()=>resolve(Response.json({error:{code:"internal_failure"}},{status:500}));});
   if(window.__requests.filter(x=>x.method==="POST").length===1) return window.__mode==="retry-network" ? Promise.reject(new TypeError("fictional transport loss")) : Promise.resolve(Response.json({error:{code:"internal_failure"}},{status:500}));
   window.__retryOk=true; return Promise.resolve(Response.json({data:{...learning,memory:{...memory,status:"withdrawn",version:2}},receipt}));
  }
  if(window.__mode==="202"||window.__mode==="201")return Promise.resolve(Response.json({data:learning,receipt},{status:Number(window.__mode)}));
  if(window.__mode==="missing")return Promise.resolve(Response.json({data:learning}));
  if(window.__mode==="wrong")return Promise.resolve(Response.json({data:learning,receipt:{...receipt,targetId:other}}));
  if(window.__mode==="wrong-version")return Promise.resolve(Response.json({data:learning,receipt:{...receipt,resultingVersion:3}}));
  if(window.__mode==="wrong-command")return Promise.resolve(Response.json({data:learning,receipt:{...receipt,commandType:"private_learning.edit"}}));
  if(window.__mode==="replayed")return Promise.resolve(Response.json({data:{...learning,memory:{...memory,status:"withdrawn",version:2}},receipt:{...receipt,idempotencyStatus:"replayed"}}));
  return Promise.resolve(Response.json({data:{...learning,memory:{...memory,status:"withdrawn",version:2}},receipt}));
 }
 throw new Error("Unexpected fictional fetch");
};
const root=createRoot(document.getElementById("root"));
window.__mount=(id=actor)=>root.render(<><span data-testid="actor-identity">{id}</span><PrivateOutcome actorUserId={id} initialOutcome={outcome} initialLearning={learning} initialSharedMemoryState={{status:"not_loaded"}} modelProvider="fake"/></>);
window.__unmount=()=>root.render(<p>Replacement page</p>);
`;
async function setup(page: Page, mode: string) {
  const result = await esbuild.build({
    stdin: {
      contents: fixture,
      resolveDir: process.cwd(),
      sourcefile: "withdraw-ack.fixture.tsx",
      loader: "tsx",
    },
    alias: { "@": path.join(process.cwd(), "src") },
    bundle: true,
    define: { "process.env.NODE_ENV": '"development"' },
    format: "iife",
    jsx: "automatic",
    platform: "browser",
    plugins: [
      {
        name: "session-spy",
        setup(build: {
          onResolve(o: object, c: (a: { path: string }) => object): void;
          onLoad(o: object, c: () => object): void;
        }) {
          build.onResolve({ filter: /invalidate-authenticated-page$/ }, () => ({
            path: "session",
            namespace: "session",
          }));
          build.onLoad({ filter: /.*/, namespace: "session" }, () => ({
            contents:
              'export function invalidateAuthenticatedPage(){document.documentElement.setAttribute("data-authenticated-principal-invalid","true");}',
            loader: "js",
          }));
        },
      },
      {
        name: "css",
        setup(build: {
          onResolve(o: object, c: (a: { path: string }) => object): void;
          onLoad(o: object, c: () => object): void;
        }) {
          build.onResolve({ filter: /\.css$/ }, ({ path: name }) => ({
            path: name,
            namespace: "css",
          }));
          build.onLoad({ filter: /.*/, namespace: "css" }, () => ({
            contents:
              "export default new Proxy({}, {get: (_, key) => String(key)});",
            loader: "js",
          }));
        },
      },
    ],
    target: "es2022",
    write: false,
  });
  await page.route("https://withdraw-ack.fixture.test/", (route) =>
    route.fulfill({
      status: 200,
      contentType: "text/html",
      body: '<!doctype html><html><body><div id="root"></div></body></html>',
    }),
  );
  await page.goto("https://withdraw-ack.fixture.test/");
  await page.addScriptTag({ content: result.outputFiles[0]!.text });
  await page.evaluate((value) => {
    const state = window as unknown as Harness;
    state.__mode = value;
    state.__mount();
  }, mode);
  await expect(
    page.getByRole("button", { name: "Withdraw future use" }),
  ).toBeVisible();
}
type Harness = {
  __mode: string;
  __mount(id?: string): void;
  __unmount(): void;
  __release(): void;
  __requests: Array<{
    url: string;
    method: string;
    actor: string | null;
    key: string | null;
    body: string;
  }>;
};
for (const mode of ["retry-network", "retry-500"] as const)
  test(`[ACTIVE-116] ${mode} requires explicit exact retry`, async ({
    page,
  }) => {
    await setup(page, mode);
    await page.getByRole("button", { name: "Withdraw future use" }).click();
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            (window as unknown as Harness).__requests.filter(
              (r) => r.method === "POST",
            ).length,
        ),
      )
      .toBe(1);
    await expect(page.getByLabel("Private reflection · optional")).toHaveValue(
      "Fictional draft B",
    );
    await expect(page.getByText(/may be the first.*withdraw/i)).toBeVisible({
      timeout: 1000,
    });
    const retry = page.getByRole("button", { name: /retry withdrawal/i });
    await expect(retry).toBeVisible({ timeout: 1000 });
    await page.waitForTimeout(200);
    expect(
      (
        await page.evaluate(() => (window as unknown as Harness).__requests)
      ).filter((r) => r.method === "POST"),
    ).toHaveLength(1);
    await retry.click();
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            (window as unknown as Harness).__requests.filter(
              (r) => r.method === "POST",
            ).length,
        ),
      )
      .toBe(2);
    const posts = (
      await page.evaluate(() => (window as unknown as Harness).__requests)
    ).filter((r) => r.method === "POST");
    expect(posts[1]).toEqual(posts[0]);
    await expect(page.getByLabel("Private reflection · optional")).toHaveValue(
      "Fictional draft B",
    );
  });
test("[ACTIVE-116] confirmed receipt and failed readback does not assert present authority", async ({
  page,
}) => {
  await setup(page, "read-fail");
  await page.getByRole("button", { name: "Withdraw future use" }).click();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as unknown as Harness).__requests.filter(
            (r) => r.method === "GET" && r.url.endsWith("/learning"),
          ).length,
      ),
    )
    .toBe(1);
  await expect
    .soft(page.getByText(/Future use stopped/i))
    .toHaveCount(0, { timeout: 1000 });
  await expect(page.getByText(/withdrawal.*(confirmed|recorded)/i)).toBeVisible(
    { timeout: 1000 },
  );
  await expect(
    page.getByText(
      /current memory status.*(could not be|cannot be|unavailable|unverified)/i,
    ),
  ).toBeVisible({ timeout: 1000 });
  await expect(page.getByLabel("Private reflection · optional")).toHaveValue(
    "Fictional draft B",
  );
  expect(
    (
      await page.evaluate(() => (window as unknown as Harness).__requests)
    ).filter((r) => r.method === "POST"),
  ).toHaveLength(1);
});

test("[ACTIVE-116] later private draft survives an unconfirmed withdrawal and explicit retry", async ({
  page,
}) => {
  await setup(page, "retry-delayed");
  await page.getByRole("button", { name: "Withdraw future use" }).click();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as unknown as Harness).__requests.filter(
            (r) => r.method === "POST",
          ).length,
      ),
    )
    .toBe(1);
  await page
    .getByLabel("Private reflection · optional")
    .fill("Fictional later private draft C");
  await page.evaluate(() => (window as unknown as Harness).__release());
  await expect(page.getByText(/may be the first.*withdraw/i)).toBeVisible({
    timeout: 1000,
  });
  await expect(page.getByLabel("Private reflection · optional")).toHaveValue(
    "Fictional later private draft C",
  );
  await page.getByRole("button", { name: /retry withdrawal/i }).click();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as unknown as Harness).__requests.filter(
            (r) => r.method === "POST",
          ).length,
      ),
    )
    .toBe(2);
  const posts = (
    await page.evaluate(() => (window as unknown as Harness).__requests)
  ).filter((r) => r.method === "POST");
  expect(posts[1]).toEqual(posts[0]);
  await expect(page.getByLabel("Private reflection · optional")).toHaveValue(
    "Fictional later private draft C",
  );
});
