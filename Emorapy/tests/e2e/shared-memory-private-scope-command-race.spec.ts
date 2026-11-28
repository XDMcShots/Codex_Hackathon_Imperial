import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import path from "node:path";
import { expect, test } from "@playwright/test";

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
const fixture = String.raw`
import React from "react";
import { createRoot } from "react-dom/client";
import { SharedMemoryPrivatePanel } from "@/features/outcome/shared-memory-private-panel";
const actor="00000000-0000-4000-8000-000000000001",caseId="00000000-0000-4000-8000-000000000002",proposalId="00000000-0000-4000-8000-000000000003";
const proposal={id:proposalId,version:1,status:"draft",decisionExpired:false,target:"case_limited_perspective",exactText:"Fictional initial wording",claimType:"source_perspective",effect:{audience:"case_participants",scope:"current_case",purpose:"repair_conversation",duration:"30_days_or_case_end",expectedEffect:"Fictional current-case effect",reviewAt:null,expiresAt:"2027-01-01T00:00:00.000Z"},sourceOutcomeVersion:1,createdAt:"2026-01-01T00:00:00.000Z"};
const memory={private:{caseId,privacyBoundary:"Fictional owner only",source:{privateProposalVersion:1},proposal,availableActions:["edit_proposal","approve_proposal","reject_proposal"]},shared:{caseId,relationshipId:"00000000-0000-4000-8000-000000000004",proposals:[],items:[],boundary:"Fictional shared boundary"}};
window.__requests=[];window.__posts=[];window.__released=[];
window.fetch=(url,init)=>{const record={url:String(url),method:init?.method??"GET",actor:new Headers(init?.headers).get("X-Emorapy-Expected-Principal"),body:init?.body};window.__requests.push(record);
 if(record.method==="GET")return Promise.resolve(Response.json({data:{...memory,private:{...memory.private,caseId:record.url.split("/")[3]},shared:{...memory.shared,caseId:record.url.split("/")[3]}}}));
 return new Promise(resolve=>{let id=window.__posts.length;window.__posts.push({actor:record.actor,body:record.body,release:()=>{const input=JSON.parse(record.body);const data={...memory,private:{...memory.private,proposal:{...proposal,version:2,exactText:input.exactText}}};resolve(Response.json({data,receipt:{operationId:"00000000-0000-4000-8000-000000000005",commandType:"shared_memory.edit_proposal",targetId:proposalId,resultingVersion:2,idempotencyStatus:"created",committedAt:"2026-01-01T00:00:00.000Z"}}));window.__released.push(id);}});});
};
function Harness(){const [a,setA]=React.useState(actor),[c,setC]=React.useState(caseId);window.__switchActor=()=>setA("00000000-0000-4000-8000-000000000011");window.__switchCase=()=>setC("00000000-0000-4000-8000-000000000012");return <SharedMemoryPrivatePanel actorUserId={a} caseId={c} initialState={{status:"available",memory}} refreshKey="fixture"/>;}
window.__release=(i)=>window.__posts[i].release();
createRoot(document.getElementById("root")).render(<Harness/>);
`;
const plugin = {
  name: "controlled-outcome-scope",
  setup(build: Plugin) {
    build.onResolve(
      { filter: /shared-memory-private-panel(?:\.tsx)?$/ },
      ({ path: name }) => ({ path: name, namespace: "panel-source" }),
    );
    build.onLoad({ filter: /.*/, namespace: "panel-source" }, () => {
      const sourcePath = path.join(
        process.cwd(),
        "src/features/outcome/shared-memory-private-panel.tsx",
      );
      const source = readFileSync(sourcePath, "utf8");
      const anchor = '  if (memoryState.status === "not_loaded") {';
      if (source.split(anchor).length !== 2)
        throw new Error("Panel hook anchor changed");
      return {
        contents: source.replace(
          anchor,
          `  (globalThis as unknown as { __panelHook: unknown }).__panelHook = { command };\n${anchor}`,
        ),
        loader: "tsx" as const,
        resolveDir: path.dirname(sourcePath),
      };
    });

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
      sourcefile: "shared-scope.fixture.tsx",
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
  __requests: Array<{ url: string; method: string; actor: string }>;
  __posts: Array<{ actor: string; body: string }>;
  __released: number[];
  __switchActor(): void;
  __switchCase(): void;
  __release(i: number): void;
  __panelHook: {
    command(
      action: string,
      path: string,
      body: object,
      success: string,
    ): Promise<void>;
  };
};
async function setup(page: import("@playwright/test").Page) {
  const script = await bundle();
  await page.route("https://shared-scope-race.fixture.test/", (route) =>
    route.fulfill({
      status: 200,
      contentType: "text/html",
      body: '<!doctype html><html><body><div id="root"></div></body></html>',
    }),
  );
  await page.goto("https://shared-scope-race.fixture.test/");
  await page.addScriptTag({ content: script });
  await expect(
    page.getByLabel("Exact wording under private review"),
  ).toHaveValue("Fictional initial wording");
  await expect
    .poll(() =>
      page.evaluate(() => (window as unknown as Harness).__requests.length),
    )
    .toBe(1);
}
for (const change of ["actor", "case"] as const) {
  test(`[ACTIVE-105] controlled same-instance ${change} switch while edit pending`, async ({
    page,
  }) => {
    await setup(page);
    await page
      .getByLabel("Exact wording under private review")
      .fill("Fictional saved A");
    await page.getByRole("button", { name: "Save shared wording" }).click();
    await expect
      .poll(() =>
        page.evaluate(() => (window as unknown as Harness).__posts.length),
      )
      .toBe(1);
    await page.evaluate((change) => {
      const w = window as unknown as Harness;
      if (change === "actor") w.__switchActor();
      else w.__switchCase();
    }, change);
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            (window as unknown as Harness).__requests.filter(
              (r) => r.method === "GET",
            ).length,
        ),
      )
      .toBe(2);
    await page.evaluate(() => {
      const w = window as unknown as Harness;
      void w.__panelHook.command(
        "edit",
        "/api/fictional/edits",
        { expectedProposalVersion: 1, exactText: "Fictional new scope" },
        "Saved",
      );
    });
    expect(
      await page.evaluate(() => (window as unknown as Harness).__posts.length),
    ).toBe(1);
    await page.evaluate(() => (window as unknown as Harness).__release(0));
    await expect
      .poll(() =>
        page.evaluate(() => (window as unknown as Harness).__released),
      )
      .toEqual([0]);
    await page.evaluate(
      () => new Promise<void>((resolve) => setTimeout(resolve, 0)),
    );
    await expect(
      page.getByRole("button", { name: "Saving..." }),
    ).toBeDisabled();
    await page.evaluate(() => {
      const w = window as unknown as Harness;
      void w.__panelHook.command(
        "edit",
        "/api/fictional/edits",
        { expectedProposalVersion: 1, exactText: "Fictional new scope" },
        "Saved",
      );
    });
    expect(
      await page.evaluate(() => (window as unknown as Harness).__posts.length),
    ).toBe(1);
  });
}
