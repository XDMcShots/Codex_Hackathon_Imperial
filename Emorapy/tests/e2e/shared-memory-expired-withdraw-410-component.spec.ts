import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { openDetailsPath } from "./support/details-card";

type Builder = {
  build(
    options: Record<string, unknown>,
  ): Promise<{ outputFiles: Array<{ text: string }> }>;
};
type PluginBuild = {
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
function replaceOnce(source: string, from: string, to: string) {
  if (source.split(from).length !== 2)
    throw new Error(`Fixture anchor changed: ${from}`);
  return source.replace(from, to);
}
const base = readFileSync(
  "tests/e2e/shared-frame-component-boundary.spec.ts",
  "utf8",
);
const match = base.match(
  /const fixture = String\.raw`([\s\S]*?)`;\nconst plugin/,
);
if (!match?.[1]) throw new Error("Cannot load Room fixture");
let fixture = replaceOnce(
  match[1],
  "window.__frameRequests=[];",
  String.raw`
const item={id:"fictional-memory",version:1,status:"active",target:"case_limited_perspective",authority:"shared_perspective",sourceUserId:"00000000-0000-4000-8000-000000000001",sourceDisplayName:"Maya",exactText:"FICTIONAL MEMORY CONTENT",claimType:"source_perspective",effect:{audience:"case_participants",purpose:"repair_conversation",scope:"current_case",duration:"30_days_or_case_end",expectedEffect:"Fictional purpose",expiresAt:"2026-01-01T00:00:10.000Z",reviewAt:null},acknowledgment:"acknowledged",availableActions:["withdraw"],updatedAt:"2026-01-01T00:00:00.000Z"};
const other={...item,id:"fictional-other-memory",exactText:"FICTIONAL OTHER MEMORY",availableActions:["correct"]};
const source={memoryItemId:item.id,sourceId:"fictional-source",sourceVersion:1,sourceUserId:item.sourceUserId,sourceDisplayName:item.sourceDisplayName,claimType:item.claimType,target:item.target,text:item.exactText,authority:item.authority};
room.messages=[{id:"fictional-human",authorType:"human",authorUserId:item.sourceUserId,authorDisplayName:"Maya",createdAt:"2026-01-01T00:00:00.000Z",text:"FICTIONAL HUMAN MESSAGE"},{id:"fictional-guide",authorType:"shared_facilitator",authorUserId:null,createdAt:"2026-01-01T00:00:00.000Z",text:"FICTIONAL GUIDE CONTENT",intervention:{timing:"direct_request",requestedByDisplayName:"Maya",triggerLabel:"Requested with @Emorapy",charterMode:"mention",rationale:"Fictional request",sources:[],contextBoundary:"Fictional boundary",uncertainties:[],proposedSummary:null,moduleOffer:null}}];
room.sharedFrame={id:"00000000-0000-4000-8000-000000000008",version:1,status:"current",generatedAt:"2026-01-01T00:00:00.000Z",manifestHash:"f".repeat(64),sources:[],memorySources:[source],frame:{summary:"FICTIONAL MEMORY DERIVED SUMMARY",facts:[],perspectives:[],disputes:[],unknowns:[],representationQuestions:[],synthesis:null}};
const memory={shared:{caseId:room.caseId,relationshipId:room.relationshipId,boundary:"Fictional boundary",proposals:[],items:[item,other]}};
window.__memoryReads=0;window.__memoryWrites=[];window.__releasePost=null;
window.__frameRequests=[];`,
);
fixture = replaceOnce(
  fixture,
  'const request={url:String(url),method:init?.method??"GET",actor:',
  String.raw`
if(String(url).includes("/shared-memory") && init?.method==="POST"){
 window.__memoryWrites.push({url:String(url),body:init.body,actor:new Headers(init.headers).get("X-Emorapy-Expected-Principal"),key:new Headers(init.headers).get("Idempotency-Key")});
 if(window.__mode==="network")return Promise.reject(new TypeError("fictional network failure"));
 if(window.__mode==="held-401"||window.__mode==="held-expired")return new Promise(resolve=>{window.__releasePost=()=>resolve(window.__mode==="held-401"?new Response(null,{status:401}):Response.json({error:{code:"expired",message:"Fictional expiry"}},{status:410}));});
 if(window.__mode==="expired")return Promise.resolve(Response.json({error:{code:"expired",message:"Fictional expiry"}},{status:410}));
 return Promise.resolve(Response.json({error:{code:"forbidden",message:"Fictional forbidden"}},{status:403}));
}
if(String(url).includes("/shared-memory")){window.__memoryReads++;return Promise.resolve(Response.json({data:memory,meta:{generatedAt:"2026-01-01T00:00:00.000Z"}}));}
const request={url:String(url),method:init?.method??"GET",actor:`,
);
fixture = replaceOnce(
  fixture,
  "initialSharedMemory={null}",
  "initialSharedMemory={memory}",
);
const roomSource = path.join(
  process.cwd(),
  "src/features/room/repair-room.tsx",
);
const panelSource = path.join(
  process.cwd(),
  "src/features/room/shared-memory-panel.tsx",
);
const plugin = {
  name: "active109-room-control",
  setup(build: PluginBuild) {
    build.onResolve({ filter: /\.css$/ }, ({ path: value }) => ({
      path: value,
      namespace: "css",
    }));
    build.onLoad({ filter: /.*/, namespace: "css" }, () => ({
      contents: "export default new Proxy({}, {get: (_, key) => String(key)});",
      loader: "js",
    }));
    build.onResolve({ filter: /^next\/link$/ }, ({ path: value }) => ({
      path: value,
      namespace: "link",
    }));
    build.onLoad({ filter: /.*/, namespace: "link" }, () => ({
      contents:
        'import React from "react"; export default function Link({children,href,...props}){return React.createElement("a",{href,...props},children)}',
      loader: "js",
      resolveDir: process.cwd(),
    }));
    build.onResolve({ filter: /^next\/navigation$/ }, ({ path: value }) => ({
      path: value,
      namespace: "navigation",
    }));
    build.onLoad({ filter: /.*/, namespace: "navigation" }, () => ({
      contents: "export function useRouter(){return {push(){},refresh(){}}}",
      loader: "js",
    }));
    build.onResolve(
      { filter: /repair-room(?:\.tsx)?$/ },
      ({ path: value }) => ({ path: value, namespace: "room" }),
    );
    build.onLoad({ filter: /.*/, namespace: "room" }, () => ({
      contents: replaceOnce(
        readFileSync(roomSource, "utf8"),
        "  const currentUser = room.participants.find(",
        "  (globalThis as unknown as {__memoryUi: unknown}).__memoryUi = { draft: memoryCorrectionDraft, held: memoryNeedsReload, expired: memoryExpiryHold, unknown: memoryCommandUnconfirmed };\n  const currentUser = room.participants.find(",
      ),
      loader: "tsx",
      resolveDir: path.dirname(roomSource),
    }));
    build.onResolve(
      { filter: /shared-memory-panel(?:\.tsx)?$/ },
      ({ path: value }) => ({ path: value, namespace: "memory-panel" }),
    );
    build.onLoad({ filter: /.*/, namespace: "memory-panel" }, () => ({
      contents: replaceOnce(
        readFileSync(panelSource, "utf8"),
        "    } finally {\n      commandActiveRef.current = false;",
        "    } finally {\n      (globalThis as unknown as {__memoryCommandSettled: boolean}).__memoryCommandSettled = true;\n      commandActiveRef.current = false;",
      ),
      loader: "tsx",
      resolveDir: path.dirname(panelSource),
    }));
  },
};
type Harness = {
  __mode: string;
  __memoryReads: number;
  __memoryWrites: Array<{ actor: string; key: string }>;
  __releasePost(): void;
  __memoryCommandSettled: boolean;
  __memoryUi: {
    draft: { itemId: string | null; text: string };
    held: boolean;
    expired: boolean;
    unknown: boolean;
  };
  __unmountRoom(): void;
};
async function setup(page: Page, mode: string) {
  const built = await esbuild.build({
    stdin: {
      contents: fixture,
      resolveDir: process.cwd(),
      sourcefile: "active109-room.fixture.tsx",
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
  if (!built.outputFiles[0]?.text) throw new Error("Missing bundle");
  await page.clock.install({ time: new Date("2026-01-01T00:00:00.000Z") });
  await page.route("https://active109.fixture.test/", (route) =>
    route.fulfill({
      status: 200,
      contentType: "text/html",
      body: '<!doctype html><html><body><div id="root"></div></body></html>',
    }),
  );
  await page.goto("https://active109.fixture.test/");
  await page.evaluate((value) => {
    (window as unknown as Harness).__mode = value;
  }, mode);
  await page.addScriptTag({ content: built.outputFiles[0].text });
  await expect
    .poll(() =>
      page.evaluate(() => (window as unknown as Harness).__memoryReads),
    )
    .toBe(1);
  await expect(page.getByText("A shared summary is ready.")).toBeVisible();
  await expect(page.getByText("FICTIONAL GUIDE CONTENT")).toBeVisible();
  await expect(page.getByText("FICTIONAL HUMAN MESSAGE")).toBeVisible();
  await page.getByLabel("Message the room").fill("Fictional human draft B");
  await openDetailsPath(page, "Context & AI settings");
  const panel = page.getByTestId("shared-memory-panel");
  const outer = panel.locator("xpath=..");
  if ((await outer.getAttribute("open")) === null)
    await outer.locator(":scope > summary").click();
  if ((await panel.getAttribute("open")) === null)
    await panel.locator(":scope > summary").click();
  const other = panel
    .locator("article")
    .filter({ hasText: "FICTIONAL OTHER MEMORY" });
  await other.getByRole("button", { name: "Propose correction" }).click();
  await page
    .getByLabel("Corrected exact wording")
    .fill("Fictional pending correction B");
  return panel;
}
async function withdraw(page: Page) {
  const panel = page.getByTestId("shared-memory-panel");
  const target = panel
    .locator("article")
    .filter({ hasText: "FICTIONAL MEMORY CONTENT" });
  await target.getByRole("button", { name: "Withdraw future use" }).click();
  await expect
    .poll(() =>
      page.evaluate(() => (window as unknown as Harness).__memoryWrites.length),
    )
    .toBe(1);
}
async function draftsRemain(page: Page) {
  await expect(page.getByLabel("Message the room")).toHaveValue(
    "Fictional human draft B",
  );
  expect(
    await page.evaluate(() => (window as unknown as Harness).__memoryUi.draft),
  ).toEqual({
    itemId: "fictional-other-memory",
    text: "Fictional pending correction B",
  });
  expect(
    await page.evaluate(
      () => (window as unknown as Harness).__memoryWrites.length,
    ),
  ).toBe(1);
}
test("[ACTIVE-109] typed 410 before local deadline must hold Memory and dependent content", async ({
  page,
}) => {
  await setup(page, "expired");
  await withdraw(page);
  await expect
    .soft(page.getByText("FICTIONAL MEMORY CONTENT"))
    .not.toBeVisible({ timeout: 1200 });
  await expect
    .soft(page.getByText("FICTIONAL GUIDE CONTENT"))
    .not.toBeVisible({ timeout: 1200 });
  await expect
    .soft(page.getByText("A shared summary is ready."))
    .not.toBeVisible({ timeout: 1200 });
  await expect
    .soft(page.getByRole("link", { name: "Reload Room tools" }))
    .toBeVisible({ timeout: 1200 });
  await expect.soft(page.getByText(/may have been saved/i)).toHaveCount(0);
  await draftsRemain(page);
  await expect(page.getByText("FICTIONAL HUMAN MESSAGE")).toBeVisible();
  const state = await page.evaluate(
    () => (window as unknown as Harness).__memoryUi,
  );
  expect.soft(state.held).toBe(true);
  expect.soft(state.expired).toBe(true);
  expect.soft(state.unknown).toBe(false);
});
test("[ACTIVE-109] ordinary forbidden response does not cause an expiry hold", async ({
  page,
}) => {
  await setup(page, "forbidden");
  await withdraw(page);
  await expect(page.getByText("Fictional forbidden")).toBeVisible();
  await expect(page.getByText("FICTIONAL MEMORY CONTENT")).toBeVisible();
  await expect(page.getByText("FICTIONAL GUIDE CONTENT")).toBeVisible();
  await expect(page.getByText("A shared summary is ready.")).toBeVisible();
  await draftsRemain(page);
  const state = await page.evaluate(
    () => (window as unknown as Harness).__memoryUi,
  );
  expect(state.held).toBe(false);
  expect(state.expired).toBe(false);
});
test("[ACTIVE-109] unknown transport outcome holds and keeps drafts without retry", async ({
  page,
}) => {
  await setup(page, "network");
  await withdraw(page);
  await expect(
    page.getByRole("link", { name: "Reload Room tools" }),
  ).toBeVisible();
  await expect(page.getByText(/may have been saved/i)).toBeVisible();
  await expect(page.getByText("FICTIONAL GUIDE CONTENT")).not.toBeVisible();
  await draftsRemain(page);
});
test("[ACTIVE-109] timer while pending retains conservative unknown after late 410", async ({
  page,
}) => {
  await setup(page, "held-expired");
  await withdraw(page);
  await page.clock.runFor(10001);
  await expect(
    page.getByRole("link", { name: "Reload Room tools" }),
  ).toBeVisible();
  await expect(page.getByText(/may have been saved/i)).toBeVisible();
  await page.evaluate(() => (window as unknown as Harness).__releasePost());
  await expect
    .poll(() =>
      page.evaluate(
        () => (window as unknown as Harness).__memoryCommandSettled,
      ),
    )
    .toBe(true);
  await expect(page.getByText(/may have been saved/i)).toBeVisible();
  await expect(page.getByText("FICTIONAL GUIDE CONTENT")).not.toBeVisible();
  await draftsRemain(page);
  expect(
    (await page.evaluate(() => (window as unknown as Harness).__memoryUi))
      .unknown,
  ).toBe(true);
});
test("[ACTIVE-109] timer while pending keeps same-mount late 401 session denial", async ({
  page,
}) => {
  await setup(page, "held-401");
  await withdraw(page);
  await page.clock.runFor(10001);
  await expect(
    page.getByRole("link", { name: "Reload Room tools" }),
  ).toBeVisible();
  await page.evaluate(() => (window as unknown as Harness).__releasePost());
  await expect(
    page.getByRole("heading", { name: "Reload this room to continue." }),
  ).toBeVisible();
});
