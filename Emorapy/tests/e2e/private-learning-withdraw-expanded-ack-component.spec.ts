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
   const confirmed = window.__mode === "valid" || window.__mode === "replayed";
   return Promise.resolve(Response.json({data:confirmed?{...learning,memory:{...memory,status:"withdrawn",version:2}}:learning}));
 }
 if(r.method==="POST"&&r.url.includes("/learning/memories/")){
  if(window.__mode==="delayed401")return new Promise(resolve=>{window.__release=()=>resolve(new Response(null,{status:401}));});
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
for (const mode of [
  "201",
  "202",
  "missing",
  "wrong",
  "wrong-version",
  "wrong-command",
  "read-active",
  "read-missing",
  "read-fail",
] as const) {
  test(`[ACTIVE-116] ${mode} cannot present confirmed stopped authority`, async ({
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
    await page.waitForTimeout(150);
    await expect
      .soft(page.getByText("Future use stopped.", { exact: true }))
      .toHaveCount(0, { timeout: 1000 });
    await expect(page.getByLabel("Private reflection · optional")).toHaveValue(
      "Fictional draft B",
    );
    const requests = await page.evaluate(
      () => (window as unknown as Harness).__requests,
    );
    expect(requests.filter((r) => r.method === "POST")).toHaveLength(1);
  });
}
for (const mode of ["valid", "replayed"] as const)
  test(`[ACTIVE-116] ${mode} exact receipt with withdrawn readback`, async ({
    page,
  }) => {
    await setup(page, mode);
    await page.getByRole("button", { name: "Withdraw future use" }).click();
    await expect(
      page.getByText("Future use stopped.", { exact: true }),
    ).toBeVisible();
    const requests = await page.evaluate(
      () => (window as unknown as Harness).__requests,
    );
    const post = requests.find((r) => r.method === "POST");
    expect(post?.actor).toBe("00000000-0000-4000-8000-000000000001");
    expect(JSON.parse(post!.body)).toEqual({ expectedMemoryVersion: 1 });
    expect(post?.key).toBeTruthy();
    expect(requests.filter((r) => r.method === "POST")).toHaveLength(1);
  });
for (const replacement of ["current", "actor", "unmount"] as const)
  test(`[ACTIVE-116] late 401 respects ${replacement} identity`, async ({
    page,
  }) => {
    await setup(page, "delayed401");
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
    if (replacement === "actor") {
      await page.evaluate(() =>
        (window as unknown as Harness).__mount(
          "00000000-0000-4000-8000-000000000011",
        ),
      );
      await expect(page.getByTestId("actor-identity")).toHaveText(
        "00000000-0000-4000-8000-000000000011",
      );
    }
    if (replacement === "unmount") {
      await page.evaluate(() => (window as unknown as Harness).__unmount());
      await expect(page.getByText("Replacement page")).toBeVisible();
    }
    await page.evaluate(() => (window as unknown as Harness).__release());
    if (replacement === "current")
      await expect
        .poll(() =>
          page.evaluate(() =>
            document.documentElement.hasAttribute(
              "data-authenticated-principal-invalid",
            ),
          ),
        )
        .toBe(true);
    else {
      await page.waitForTimeout(200);
      expect(
        await page.evaluate(() =>
          document.documentElement.hasAttribute(
            "data-authenticated-principal-invalid",
          ),
        ),
      ).toBe(false);
    }
  });
