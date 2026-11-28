import { createRequire } from "node:module";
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
    callback: () => { contents: string; loader: "js" },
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
window.__requests=[];window.__mode="transport";window.__invalidations=0;window.__released=false;window.fetch=(url,init)=>{
 const record={url:String(url),method:init?.method??"GET",actor:new Headers(init?.headers).get("X-Emorapy-Expected-Principal"),body:init?.body};window.__requests.push(record);if(record.method==="GET")return Promise.resolve(Response.json({data:memory}));
 const input=JSON.parse(init.body);const data={...memory,private:{...memory.private,proposal:{...proposal,version:2,exactText:input.exactText}}};const receipt={operationId:"00000000-0000-4000-8000-000000000005",commandType:"shared_memory.edit_proposal",targetId:proposalId,resultingVersion:2,idempotencyStatus:"created",committedAt:"2026-01-01T00:00:00.000Z"};
 if(window.__mode==="body")return Promise.resolve(new Response(new ReadableStream({start(controller){window.__releaseBody=()=>{controller.enqueue(new TextEncoder().encode(JSON.stringify({data,receipt})));controller.close();window.__released=true;};}}),{status:200,headers:{"Content-Type":"application/json"}}));
 return new Promise(resolve=>{window.__releaseResponse=(status)=>{resolve(status===401?new Response(null,{status:401}):Response.json({data,receipt}));window.__released=true;};});
};
function Harness(){const [mounted,setMounted]=React.useState(true);window.__unmount=()=>setMounted(false);return mounted?<SharedMemoryPrivatePanel actorUserId={actor} caseId={caseId} initialState={{status:"available",memory}} refreshKey="fixture"/>:<p>Replacement page</p>;}
createRoot(document.getElementById("root")).render(<Harness/>);
`;
const plugin = {
  name: "controlled-outcome-scope",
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
  __mode: string;
  __requests: Array<{
    url: string;
    method: string;
    actor: string;
    body: string;
  }>;
  __invalidations: number;
  __released: boolean;
  __releaseResponse(status: number): void;
  __unmount(): void;
};
async function setup(page: import("@playwright/test").Page, mode: string) {
  const script = await bundle();
  await page.clock.install();
  await page.route("https://shared-edit-deadline.fixture.test/", (route) =>
    route.fulfill({
      status: 200,
      contentType: "text/html",
      body: '<!doctype html><html><body><div id="root"></div></body></html>',
    }),
  );
  await page.goto("https://shared-edit-deadline.fixture.test/");
  await page.addScriptTag({ content: script });
  const editor = page.getByLabel("Exact wording under private review");
  await expect(editor).toHaveValue("Fictional initial wording");
  await expect
    .poll(() =>
      page.evaluate(() => (window as unknown as Harness).__requests.length),
    )
    .toBe(1);
  await page.evaluate((mode) => {
    (window as unknown as Harness).__mode = mode;
  }, mode);
  await editor.fill("Fictional submitted wording A");
  await page.getByRole("button", { name: "Save shared wording" }).click();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as unknown as Harness).__requests.filter(
            (x) => x.method === "POST",
          ).length,
      ),
    )
    .toBe(1);
  await editor.fill("Fictional later wording B");
}
for (const mode of ["transport", "body"] as const) {
  test(`[ACTIVE-105] controlled ${mode} deadline preserves B and never auto retries`, async ({
    page,
  }) => {
    await setup(page, mode);
    await page.clock.fastForward(10_001);
    await expect(
      page.getByText(
        "The private wording change could not be confirmed. It may have been saved or may still be processing.",
      ),
    ).toBeVisible();
    await expect(
      page.getByLabel("Exact wording under private review"),
    ).toHaveValue("Fictional later wording B");
    await expect(
      page.getByRole("button", { name: "Retry same wording request" }),
    ).toBeVisible();
    await page.clock.fastForward(60_000);
    const requests = await page.evaluate(
      () => (window as unknown as Harness).__requests,
    );
    expect(requests.filter((x) => x.method === "POST")).toHaveLength(1);
    expect(requests.filter((x) => x.method === "POST")[0]?.actor).toBe(
      "00000000-0000-4000-8000-000000000001",
    );
  });
}
for (const after of ["timeout", "unmount"] as const)
  for (const status of [200, 401] as const) {
    test(`[ACTIVE-105] controlled late ${status} after ${after}`, async ({
      page,
    }) => {
      await setup(page, "transport");
      await expect
        .poll(() =>
          page.evaluate(
            () => typeof (window as unknown as Harness).__releaseResponse,
          ),
        )
        .toBe("function");
      if (after === "timeout") {
        await page.clock.fastForward(10_001);
        await expect(
          page.getByText(
            "The private wording change could not be confirmed. It may have been saved or may still be processing.",
          ),
        ).toBeVisible();
      } else {
        await page.evaluate(() => (window as unknown as Harness).__unmount());
        await expect(page.getByText("Replacement page")).toBeVisible();
      }
      const before = await page.evaluate(
        () => (window as unknown as Harness).__requests.length,
      );
      await page.evaluate(
        (status) => (window as unknown as Harness).__releaseResponse(status),
        status,
      );
      await expect
        .poll(() =>
          page.evaluate(() => (window as unknown as Harness).__released),
        )
        .toBe(true);
      await page.clock.runFor(100);
      expect(
        await page.evaluate(
          () => (window as unknown as Harness).__requests.length,
        ),
      ).toBe(before);
      if (after === "unmount") {
        await expect(page.getByText("Replacement page")).toBeVisible();
        expect(
          await page.evaluate(
            () => (window as unknown as Harness).__invalidations,
          ),
        ).toBe(0);
      } else if (status === 401)
        expect(
          await page.evaluate(
            () => (window as unknown as Harness).__invalidations,
          ),
        ).toBe(1);
      else {
        await expect(
          page.getByText(
            "The private wording change could not be confirmed. It may have been saved or may still be processing.",
          ),
        ).toBeVisible();
        await expect(
          page.getByLabel("Exact wording under private review"),
        ).toHaveValue("Fictional later wording B");
      }
    });
  }
