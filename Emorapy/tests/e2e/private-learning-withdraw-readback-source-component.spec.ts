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
 if(r.method==="GET"&&r.url.endsWith("/learning"))return Promise.resolve(Response.json({data:{...learning,sourceOutcomeId:window.__mode==="other-id"?other:outcomeId,sourceOutcomeVersion:window.__mode==="other-version"?4:3,memory:{...memory,status:"withdrawn",version:2}}}));
 if(r.method==="POST"&&r.url.includes("/learning/memories/")){
  if(window.__mode==="delayed401")return new Promise(resolve=>{window.__release=()=>resolve(new Response(null,{status:401}));});
  if(window.__mode==="202")return Promise.resolve(Response.json({data:learning,receipt},{status:202}));
  if(window.__mode==="missing")return Promise.resolve(Response.json({data:learning}));
  if(window.__mode==="wrong")return Promise.resolve(Response.json({data:learning,receipt:{...receipt,targetId:other}}));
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

for (const mode of ["other-id", "other-version"] as const) {
  test(`[ACTIVE-116] ${mode} readback keeps recorded unverified and draft`, async ({
    page,
  }) => {
    await setup(page, mode);
    await page
      .getByLabel("Private reflection · optional")
      .fill("Fictional later draft B");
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
      .soft(page.getByText("The withdrawal was recorded."))
      .toBeVisible();
    await expect
      .soft(page.getByText("The current memory status could not be verified."))
      .toBeVisible();
    await expect
      .soft(page.getByText("Future use stopped.", { exact: true }))
      .toHaveCount(0);
    await expect(page.getByLabel("Private reflection · optional")).toHaveValue(
      "Fictional later draft B",
    );
  });
}
test("[ACTIVE-116] matching source same item confirmed readback", async ({
  page,
}) => {
  await setup(page, "valid");
  await page
    .getByLabel("Private reflection · optional")
    .fill("Fictional later draft B");
  await page.getByRole("button", { name: "Withdraw future use" }).click();
  await expect(
    page.getByText("Future use stopped.", { exact: true }),
  ).toBeVisible();
  await expect(page.getByLabel("Private reflection · optional")).toHaveValue(
    "Fictional later draft B",
  );
});
