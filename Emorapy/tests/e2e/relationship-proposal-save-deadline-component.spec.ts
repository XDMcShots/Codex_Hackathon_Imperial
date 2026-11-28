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
const fromProject = createRequire(path.join(process.cwd(), "package.json"));
const esbuild = createRequire(fromProject.resolve("tsx"))("esbuild") as Builder;
const actor = "00000000-0000-4000-8000-000000000001";
const partner = "00000000-0000-4000-8000-000000000002";
const proposalId = "00000000-0000-4000-8000-000000000003";
const fixture = String.raw`
import React from "react";
import { createRoot } from "react-dom/client";
import { ConversationWorkspace } from "@/features/chats/conversation-workspace";
import { RelationshipPanel } from "@/features/relationship/relationship-panel";
const actor="${actor}", partner="${partner}", proposalId="${proposalId}";
const person={id:actor,displayName:"Fictional Maya",avatarKey:"m"},other={id:partner,displayName:"Fictional Daniel",avatarKey:"d"};
const proposal={id:proposalId,version:1,status:"proposed",neutralLabel:"Fictional saved terms",expiresAt:"2099-08-01T12:34:56.789Z",initiator:person,invitee:other,currentActorDecision:null,acceptanceCount:0,relationshipId:null,availableActions:["accept","decline","edit"]};
window.__requests=[];window.__mode="headers";window.__kind="edit";
window.fetch=(url,init)=>{
 const headers=new Headers(init?.headers);
 const request={url:String(url),method:init?.method??"GET",actor:headers.get("X-Emorapy-Expected-Principal"),key:headers.get("Idempotency-Key"),body:init?.body};window.__requests.push(request);
 const input=JSON.parse(init.body), edit=request.method==="PATCH";
 const data={...proposal,version:edit?2:1,neutralLabel:input.neutralLabel,expiresAt:input.expiresAt};
 const receipt={operationId:"00000000-0000-4000-8000-000000000004",commandType:edit?"relationship.proposal.edit":"relationship.proposal.create",targetId:proposalId,resultingVersion:data.version,idempotencyStatus:"created",committedAt:"2026-01-01T00:00:00.000Z"};
 if(window.__mode==="202")return Promise.resolve(Response.json({data,receipt},{status:202}));
 if(["403","408","429"].includes(window.__mode))return Promise.resolve(Response.json({error:{message:"Fictional action response"}},{status:Number(window.__mode)}));
 if(window.__mode==="errorbody")return Promise.resolve(new Response(new ReadableStream({start(){}}),{status:403,headers:{"Content-Type":"application/json"}}));
 if(window.__mode==="body")return Promise.resolve(new Response(new ReadableStream({start(controller){window.__releaseBody=()=>{controller.enqueue(new TextEncoder().encode(JSON.stringify({data,receipt})));controller.close();};}}),{status:200,headers:{"Content-Type":"application/json"}}));
 return new Promise(resolve=>{window.__releaseHeaders=status=>resolve(status===401?new Response(null,{status:401}):Response.json({data,receipt}));});
};
function Harness(){const [mounted,setMounted]=React.useState(true);window.__unmount=()=>setMounted(false);return <ConversationWorkspace><label>Draft<input defaultValue="Fictional local draft"/></label>{mounted?<RelationshipPanel currentUserId={actor} initialProposal={window.__kind==="edit"?proposal:null} initialLifecycle={null} candidate={other} connectionCode={null} minimumExpiresOn="2026-01-01" defaultExpiresOn="2099-08-01"/>:<p>Replacement view</p>}</ConversationWorkspace>;}
window.__mount=()=>createRoot(document.getElementById("root")).render(<Harness/>);
`;
const plugin = {
  name: "relationship-save-fixture",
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
      sourcefile: "relationship-save.fixture.tsx",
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
  __kind: string;
  __requests: Array<{
    url: string;
    method: string;
    actor: string;
    key: string;
    body: string;
  }>;
  __mount(): void;
  __releaseHeaders(status: number): void;
  __releaseBody(): void;
  __unmount(): void;
};
type Mode = "headers" | "body" | "errorbody" | "403" | "408" | "429" | "202";
async function setup(page: Page, kind: "create" | "edit", mode: Mode) {
  const script = await bundle();
  await page.clock.install();
  await page.route("https://relationship-save.fixture.test/", (route) =>
    route.fulfill({
      status: 200,
      contentType: "text/html",
      body: '<!doctype html><html><body><div id="root"></div></body></html>',
    }),
  );
  await page.goto("https://relationship-save.fixture.test/");
  await page.addScriptTag({ content: script });
  await page.evaluate(
    ({ kind, mode }) => {
      const w = window as unknown as Harness;
      w.__kind = kind;
      w.__mode = mode;
      w.__mount();
    },
    { kind, mode },
  );
  await page
    .getByLabel("Neutral relationship label")
    .fill("Fictional changed terms");
  await page
    .getByRole("button", {
      name: kind === "create" ? "Create proposal" : "Save changes",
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
  expect(request.key).toBeTruthy();
  expect(request.method).toBe(kind === "create" ? "POST" : "PATCH");
  expect(request.url).toBe(
    kind === "create"
      ? "/api/relationships"
      : `/api/relationships/${proposalId}`,
  );
  expect(JSON.parse(request.body)).toMatchObject(
    kind === "create"
      ? { inviteeUserId: partner, neutralLabel: "Fictional changed terms" }
      : {
          expectedVersion: 1,
          neutralLabel: "Fictional changed terms",
          expiresAt: "2099-08-01T12:34:56.789Z",
        },
  );
}
for (const kind of ["create", "edit"] as const) {
  for (const mode of ["headers", "body"] as const)
    test(`[ACTIVE-085] ${kind} held ${mode} enters save unknown and ignores late success`, async ({
      page,
    }) => {
      await setup(page, kind, mode);
      await page.clock.fastForward(10_001);
      await expect(page.getByText(/save is unconfirmed/i)).toBeVisible();
      await expect(
        page.getByText(
          "The earlier request may still complete after you reload.",
        ),
      ).toBeVisible();
      await expect(
        page.getByRole("link", { name: "Reload relationship" }),
      ).toBeVisible();
      await expect(page.getByLabel("Neutral relationship label")).toHaveValue(
        "Fictional changed terms",
      );
      await expect(
        page.getByLabel("Neutral relationship label"),
      ).toBeDisabled();
      if (kind === "edit")
        await expect(
          page.getByRole("button", { name: "Confirm request" }),
        ).toBeDisabled();
      await page.clock.fastForward(60_000);
      expect(
        await page.evaluate(() => (window as unknown as Harness).__requests),
      ).toHaveLength(1);
      await page.evaluate(async (mode) => {
        const w = window as unknown as Harness;
        if (mode === "headers") w.__releaseHeaders(200);
        else w.__releaseBody();
        await new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        );
      }, mode);
      await expect(page.getByText(/save is unconfirmed/i)).toBeVisible();
      await expect(page.getByLabel("Neutral relationship label")).toHaveValue(
        "Fictional changed terms",
      );
      expect(
        await page.evaluate(() => (window as unknown as Harness).__requests),
      ).toHaveLength(1);
      await expect(page.getByLabel("Draft")).toHaveValue(
        "Fictional local draft",
      );
    });
  for (const mode of ["408", "429"] as const)
    test(`[ACTIVE-085] ${kind} controlled ${mode} keeps the outcome unknown`, async ({
      page,
    }) => {
      await setup(page, kind, mode);
      await expect(page.getByText(/save is unconfirmed/i)).toBeVisible();
      await expect(
        page.getByRole("link", { name: "Reload relationship" }),
      ).toBeVisible();
      await expect(
        page.getByLabel("Neutral relationship label"),
      ).toBeDisabled();
      expect(
        await page.evaluate(() => (window as unknown as Harness).__requests),
      ).toHaveLength(1);
    });
  test(`[ACTIVE-085] ${kind} controlled 202 with a valid-looking receipt remains unconfirmed`, async ({
    page,
  }) => {
    await setup(page, kind, "202");
    await expect(page.getByText(/save is unconfirmed/i)).toBeVisible();
    await expect(
      page.getByRole("link", { name: "Reload relationship" }),
    ).toBeVisible();
    await expect(page.getByLabel("Neutral relationship label")).toBeDisabled();
    expect(
      await page.evaluate(() => (window as unknown as Harness).__requests),
    ).toHaveLength(1);
  });
  test(`[ACTIVE-085] ${kind} controlled 403 remains an action-specific error`, async ({
    page,
  }) => {
    await setup(page, kind, "403");
    await expect(page.getByText("Fictional action response")).toBeVisible();
    await expect(page.getByLabel("Neutral relationship label")).toBeEnabled();
    await expect(
      page.getByRole("link", { name: "Reload relationship" }),
    ).toHaveCount(0);
  });
  test(`[ACTIVE-085] ${kind} stalled 403 body enters the unconfirmed hold`, async ({
    page,
  }) => {
    await setup(page, kind, "errorbody");
    await page.clock.fastForward(10_001);
    await expect(page.getByText(/save is unconfirmed/i)).toBeVisible();
    await expect(
      page.getByRole("link", { name: "Reload relationship" }),
    ).toBeVisible();
    expect(
      await page.evaluate(() => (window as unknown as Harness).__requests),
    ).toHaveLength(1);
  });
}
test("[ACTIVE-085] save late 401 after deadline reaches the mounted session boundary", async ({
  page,
}) => {
  await setup(page, "edit", "headers");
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
for (const status of [200, 401] as const)
  test(`[ACTIVE-085] save late ${status} after unmount cannot affect replacement view`, async ({
    page,
  }) => {
    await setup(page, "edit", "headers");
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
  });
