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
window.__requests=[];window.__mode="valid";window.__invalidations=0;window.__released=false;window.__saved=memory;
window.fetch=(url,init)=>{const req={url:String(url),method:init?.method??"GET",actor:new Headers(init?.headers).get("X-Emorapy-Expected-Principal"),key:new Headers(init?.headers).get("Idempotency-Key"),body:init?.body};window.__requests.push(req);
 if(req.method==="GET")return Promise.resolve(Response.json({data:window.__saved}));
 const input=JSON.parse(init.body);const next={...proposal,status:input.decision==="source_approve"?"active":"rejected",decisionExpired:window.__mode==="expired",exactText:window.__mode==="wrong-text"?"Fictional different wording":proposal.exactText};const data={...memory,private:{...memory.private,proposal:next,availableActions:[]}};
 const receipt={operationId:"00000000-0000-4000-8000-000000000005",commandType:window.__mode==="wrong-command"?"shared_memory.edit_proposal":"shared_memory.decide_proposal",targetId:window.__mode==="wrong-target"?"00000000-0000-4000-8000-000000000006":proposalId,resultingVersion:window.__mode==="wrong-version"?2:1,idempotencyStatus:"created",committedAt:"2026-01-01T00:00:00.000Z"};
 if(window.__mode==="body")return Promise.resolve(new Response(new ReadableStream({start(controller){window.__releaseBody=()=>{controller.enqueue(new TextEncoder().encode(JSON.stringify({data,receipt})));controller.close();window.__released=true;};}}),{status:200,headers:{"Content-Type":"application/json"}}));
 if(window.__mode==="transport")return new Promise(resolve=>{window.__releaseResponse=(status)=>{resolve(status===401?new Response(null,{status:401}):Response.json({data,receipt}));window.__released=true;};});
 if(window.__mode==="valid")window.__saved=data;
 return Promise.resolve(Response.json(window.__mode==="missing-receipt"?{data}:{data,receipt}));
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
    key: string;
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
  await page.route("https://shared-decision.fixture.test/", (route) =>
    route.fulfill({
      status: 200,
      contentType: "text/html",
      body: '<!doctype html><html><body><div id="root"></div></body></html>',
    }),
  );
  await page.goto("https://shared-decision.fixture.test/");
  await page.addScriptTag({ content: script });
  await expect(
    page.getByLabel("Exact wording under private review"),
  ).toHaveValue("Fictional initial wording");
  await expect
    .poll(() =>
      page.evaluate(() => (window as unknown as Harness).__requests.length),
    )
    .toBe(1);
  await page.evaluate((mode) => {
    (window as unknown as Harness).__mode = mode;
  }, mode);
}
for (const mode of [
  "missing-receipt",
  "wrong-command",
  "wrong-target",
  "wrong-version",
  "wrong-text",
  "expired",
  "valid",
] as const) {
  test(`[ACTIVE-105] controlled decision ${mode}`, async ({ page }) => {
    await setup(page, mode);
    await page
      .getByRole("button", { name: "Approve exact shared effect" })
      .click();
    if (mode === "valid")
      await expect(
        page.getByText(
          "This exact perspective is now active only in this case.",
        ),
      ).toBeVisible();
    else if (mode === "expired")
      await expect(
        page.getByText(/The private proposal changed/),
      ).toBeVisible();
    else
      await expect(
        page.getByText("Your decision could not be confirmed"),
      ).toBeVisible();
    if (mode !== "valid")
      await expect(
        page.getByText(
          "This exact perspective is now active only in this case.",
        ),
      ).toHaveCount(0);
    const req = await page.evaluate(
      () => (window as unknown as Harness).__requests,
    );
    const posts = req.filter((r) => r.method === "POST");
    expect(posts).toHaveLength(1);
    expect(posts[0]?.actor).toBe("00000000-0000-4000-8000-000000000001");
    expect(posts[0]?.key).toBeTruthy();
    expect(JSON.parse(posts[0]!.body)).toEqual({
      expectedProposalVersion: 1,
      decision: "source_approve",
    });
  });
}
for (const mode of ["transport", "body"] as const) {
  test(`[ACTIVE-105] controlled decision ${mode} deadline stays unknown`, async ({
    page,
  }) => {
    await setup(page, mode);
    await page
      .getByRole("button", { name: "Approve exact shared effect" })
      .click();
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
    await page.clock.fastForward(10_001);
    await expect(
      page.getByText("Your decision could not be confirmed"),
    ).toBeVisible();
    await expect(
      page.getByLabel("Exact wording under private review"),
    ).toHaveJSProperty("readOnly", true);
    await page.clock.fastForward(60_000);
    expect(
      await page.evaluate(
        () =>
          (window as unknown as Harness).__requests.filter(
            (x) => x.method === "POST",
          ).length,
      ),
    ).toBe(1);
  });
}

test("[ACTIVE-105] controlled same-actor valid reject 200", async ({
  page,
}) => {
  await setup(page, "valid");
  await page.getByRole("button", { name: "Reject", exact: true }).click();
  await expect(
    page.getByText(
      "The proposal was rejected. It has no shared or future-use effect.",
    ),
  ).toBeVisible();
  const requests = await page.evaluate(
    () => (window as unknown as Harness).__requests,
  );
  const posts = requests.filter((request) => request.method === "POST");
  expect(posts).toHaveLength(1);
  expect(posts[0]?.actor).toBe("00000000-0000-4000-8000-000000000001");
  expect(JSON.parse(posts[0]!.body)).toEqual({
    expectedProposalVersion: 1,
    decision: "source_reject",
  });
});
for (const after of ["timeout", "unmount"] as const)
  for (const status of [200, 401] as const) {
    test(`[ACTIVE-105] controlled decision late ${status} after ${after}`, async ({
      page,
    }) => {
      await setup(page, "transport");
      await page
        .getByRole("button", { name: "Approve exact shared effect" })
        .click();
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
          page.getByText("Your decision could not be confirmed"),
        ).toBeVisible();
      } else {
        await page.evaluate(() => (window as unknown as Harness).__unmount());
        await expect(page.getByText("Replacement page")).toBeVisible();
      }
      const n = await page.evaluate(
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
      ).toBe(n);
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
      else
        await expect(
          page.getByText("Your decision could not be confirmed"),
        ).toBeVisible();
    });
  }
