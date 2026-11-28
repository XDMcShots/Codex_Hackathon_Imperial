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
const actor = "00000000-0000-4000-8000-000000000001";
const proposalId = "00000000-0000-4000-8000-000000000003";
const fixture = String.raw`
import React from "react";
import { createRoot } from "react-dom/client";
import { ConversationWorkspace } from "@/features/chats/conversation-workspace";
import { RelationshipPanel } from "@/features/relationship/relationship-panel";
const actor="${actor}", proposalId="${proposalId}";
const proposal={id:proposalId,version:1,status:"proposed",neutralLabel:"Fictional saved terms",expiresAt:"2099-08-01T12:34:56.789Z",initiator:{id:actor,displayName:"Fictional Maya",avatarKey:"m"},invitee:{id:"00000000-0000-4000-8000-000000000002",displayName:"Fictional Daniel",avatarKey:"d"},currentActorDecision:null,acceptanceCount:0,relationshipId:null,availableActions:["accept","decline","edit"]};
window.__requests=[];window.__mode="headers";window.__released=false;
window.fetch=(url,init)=>{
 const request={url:String(url),method:init?.method??"GET",actor:new Headers(init?.headers).get("X-Emorapy-Expected-Principal"),body:init?.body};window.__requests.push(request);
 const body=JSON.parse(init.body),decision=body.decision;
 const data={...proposal,status:decision==="accept"?"accepted_by_one":"rejected",currentActorDecision:decision,acceptanceCount:decision==="accept"?1:0,availableActions:[]};
 const receipt={operationId:"00000000-0000-4000-8000-000000000004",commandType:"relationship.proposal.decide",targetId:proposalId,resultingVersion:1,idempotencyStatus:"not_applicable",committedAt:"2026-01-01T00:00:00.000Z"};
 if(window.__mode==="202")return Promise.resolve(Response.json({data,receipt},{status:202}));
 if(window.__mode==="403")return Promise.resolve(Response.json({error:{message:"Fictional action denial"}},{status:403}));
 if(window.__mode==="408"||window.__mode==="429")return Promise.resolve(Response.json({error:{message:"Fictional intermediary response"}},{status:Number(window.__mode)}));
 if(window.__mode==="errorbody")return Promise.resolve(new Response(new ReadableStream({start(){}}),{status:403,headers:{"Content-Type":"application/json"}}));
 if(window.__mode==="body") return Promise.resolve(new Response(new ReadableStream({start(controller){window.__releaseBody=()=>{controller.enqueue(new TextEncoder().encode(JSON.stringify({data,receipt})));controller.close();window.__released=true;};}}),{status:200,headers:{"Content-Type":"application/json"}}));
 return new Promise(resolve=>{window.__releaseHeaders=status=>{resolve(status===401?new Response(null,{status:401}):Response.json({data,receipt}));window.__released=true;};});
};
function Harness(){const [mounted,setMounted]=React.useState(true);window.__unmount=()=>setMounted(false);return <ConversationWorkspace><label>Draft<input defaultValue="Fictional local draft"/></label>{mounted?<RelationshipPanel currentUserId={actor} initialProposal={proposal} initialLifecycle={null} candidate={null} connectionCode={null} minimumExpiresOn="2026-01-01" defaultExpiresOn="2026-12-01"/>:<p>Replacement view</p>}</ConversationWorkspace>;}
createRoot(document.getElementById("root")).render(<Harness/>);
`;
const plugin = {
  name: "relationship-decision-fixture",
  setup(build: Plugin) {
    build.onResolve({ filter: /\.css$/ }, ({ path: name }) => ({
      path: name,
      namespace: "css",
    }));
    build.onLoad({ filter: /.*/, namespace: "css" }, () => ({
      contents: "export default new Proxy({}, {get: (_, key) => String(key)});",
      loader: "js",
    }));
  },
};
async function bundle() {
  const result = await esbuild.build({
    stdin: {
      contents: fixture,
      resolveDir: process.cwd(),
      sourcefile: "relationship-decision.fixture.tsx",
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
  __mode: string;
  __requests: Array<{
    url: string;
    method: string;
    actor: string;
    body: string;
  }>;
  __releaseHeaders(status: number): void;
  __releaseBody(): void;
  __unmount(): void;
  __released: boolean;
};
async function setup(
  page: Page,
  mode: "headers" | "body" | "errorbody" | "403" | "408" | "429" | "202",
  decision: "accept" | "decline" = "accept",
) {
  const script = await bundle();
  await page.clock.install();
  await page.route("https://relationship-decision.fixture.test/", (route) =>
    route.fulfill({
      status: 200,
      contentType: "text/html",
      body: '<!doctype html><html><body><div id="root"></div></body></html>',
    }),
  );
  await page.goto("https://relationship-decision.fixture.test/");
  await page.addScriptTag({ content: script });
  await page.evaluate((mode) => {
    (window as unknown as Harness).__mode = mode;
  }, mode);
  await page
    .getByRole("button", {
      name:
        decision === "accept" ? "Confirm request" : "Decline without a reason",
    })
    .click();
  await expect
    .poll(() =>
      page.evaluate(() => (window as unknown as Harness).__requests.length),
    )
    .toBe(1);
  const request = (
    await page.evaluate(() => (window as unknown as Harness).__requests)
  )[0]!;
  expect(request.actor).toBe(actor);
  expect(request.url).toBe(`/api/relationships/${proposalId}/decisions`);
  expect(JSON.parse(request.body)).toEqual({
    proposalVersion: 1,
    expectedVersion: 1,
    decision,
  });
}
for (const mode of ["headers", "body"] as const)
  for (const decision of ["accept", "decline"] as const)
    test(`[ACTIVE-085] ${decision} with stalled ${mode} remains unknown after deadline and ignores late 200`, async ({
      page,
    }) => {
      await setup(page, mode, decision);
      await page.clock.fastForward(10_001);
      await expect(
        page.getByText(/decision may already have been recorded/i),
      ).toBeVisible();
      await expect(
        page.getByRole("link", { name: "Reload relationship" }),
      ).toBeVisible();
      await expect(
        page.getByText(
          "The earlier request may still complete after you reload.",
        ),
      ).toBeVisible();
      await expect(
        page.getByRole("button", { name: "Confirm request" }),
      ).toBeDisabled();
      await expect(
        page.getByRole("button", { name: "Decline without a reason" }),
      ).toBeDisabled();
      await page.clock.fastForward(60_000);
      expect(
        await page.evaluate(() => (window as unknown as Harness).__requests),
      ).toHaveLength(1);
      await page.evaluate(async (mode) => {
        const w = window as unknown as Harness;
        if (mode === "body") w.__releaseBody();
        else w.__releaseHeaders(200);
        await new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        );
      }, mode);
      await expect(
        page.getByText(/decision may already have been recorded/i),
      ).toBeVisible();
      await expect(
        page.getByText(/Your confirmation is recorded/i),
      ).toHaveCount(0);
      await expect(
        page.getByText("The proposal was declined. No reason was shared."),
      ).toHaveCount(0);
      expect(
        await page.evaluate(() => (window as unknown as Harness).__requests),
      ).toHaveLength(1);
      await expect(page.getByLabel("Draft")).toHaveValue(
        "Fictional local draft",
      );
    });
test("[ACTIVE-085] late 401 after decision deadline reaches the mounted session boundary", async ({
  page,
}) => {
  await setup(page, "headers");
  await page.clock.fastForward(10_001);
  await expect(
    page.getByRole("link", { name: "Reload relationship" }),
  ).toBeVisible();
  await page.evaluate(() =>
    (window as unknown as Harness).__releaseHeaders(401),
  );
  await expect(
    page.getByRole("heading", { name: "Sign in to continue" }),
  ).toBeVisible();
});
test("[ACTIVE-085] a stalled action-denial body reaches the unknown hold", async ({
  page,
}) => {
  await setup(page, "errorbody");
  await page.clock.fastForward(10_001);
  await expect(
    page.getByText(/decision may already have been recorded/i),
  ).toBeVisible();
  await expect(
    page.getByRole("link", { name: "Reload relationship" }),
  ).toBeVisible();
  expect(
    await page.evaluate(() => (window as unknown as Harness).__requests),
  ).toHaveLength(1);
});
test("[ACTIVE-085] a completed action denial remains local", async ({
  page,
}) => {
  await setup(page, "403");
  await expect(page.getByText("Fictional action denial")).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Confirm request" }),
  ).toBeEnabled();
  await expect(
    page.getByRole("link", { name: "Reload relationship" }),
  ).toHaveCount(0);
});
for (const mode of ["408", "429"] as const)
  test(`[ACTIVE-085] controlled ${mode} cannot establish that the decision did not commit`, async ({
    page,
  }) => {
    await setup(page, mode);
    await expect(
      page.getByText(/decision may already have been recorded/i),
    ).toBeVisible();
    await expect(
      page.getByRole("link", { name: "Reload relationship" }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Confirm request" }),
    ).toBeDisabled();
    expect(
      await page.evaluate(() => (window as unknown as Harness).__requests),
    ).toHaveLength(1);
  });
test("[ACTIVE-085] controlled decision 202 with a valid-looking receipt remains unconfirmed", async ({
  page,
}) => {
  await setup(page, "202");
  await expect(
    page.getByText(/decision may already have been recorded/i),
  ).toBeVisible();
  await expect(
    page.getByRole("link", { name: "Reload relationship" }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Confirm request" }),
  ).toBeDisabled();
  expect(
    await page.evaluate(() => (window as unknown as Harness).__requests),
  ).toHaveLength(1);
});
for (const status of [200, 401] as const)
  test(`[ACTIVE-085] late decision ${status} after unmount leaves the replacement view`, async ({
    page,
  }) => {
    await setup(page, "headers");
    await page.clock.fastForward(10_001);
    await expect(
      page.getByRole("link", { name: "Reload relationship" }),
    ).toBeVisible();
    await page.evaluate(() => (window as unknown as Harness).__unmount());
    await expect(page.getByText("Replacement view")).toBeVisible();
    await page.evaluate(async (status) => {
      (window as unknown as Harness).__releaseHeaders(status);
      await new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      );
    }, status);
    await expect(page.getByText("Replacement view")).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "Sign in to continue" }),
    ).toHaveCount(0);
    expect(
      await page.evaluate(() => (window as unknown as Harness).__requests),
    ).toHaveLength(1);
  });
