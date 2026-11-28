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
window.__requests=[];window.__mode="missing-receipt";window.__saved=memory;window.fetch=(url,init)=>{
 const record={url:String(url),method:init?.method??"GET",actor:new Headers(init?.headers).get("X-Emorapy-Expected-Principal"),key:new Headers(init?.headers).get("Idempotency-Key"),body:init?.body};window.__requests.push(record);
 if(record.method==="GET")return Promise.resolve(Response.json({data:window.__saved}));
 const input=JSON.parse(init.body);const changed={...memory,private:{...memory.private,proposal:{...proposal,version:2,exactText:window.__mode==="wrong-text"?"Fictional unexpected wording C":input.exactText}}};
 const receipt={operationId:"00000000-0000-4000-8000-000000000005",commandType:window.__mode==="wrong-command"?"shared_memory.decide_proposal":"shared_memory.edit_proposal",targetId:window.__mode==="wrong-target"?"00000000-0000-4000-8000-000000000006":proposalId,resultingVersion:window.__mode==="wrong-version"?3:2,idempotencyStatus:"created",committedAt:"2026-01-01T00:00:00.000Z"};
 return new Promise(resolve=>{window.__releaseEdit=()=>{if(window.__mode==="valid")window.__saved=changed;resolve(Response.json(window.__mode==="missing-receipt"?{data:changed}:{data:changed,receipt}));window.__released=true;};});
};
createRoot(document.getElementById("root")).render(<SharedMemoryPrivatePanel actorUserId={actor} caseId={caseId} initialState={{status:"available",memory}} refreshKey="fixture"/>);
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
  __releaseEdit(): void;
  __released: boolean;
};
async function setup(page: import("@playwright/test").Page) {
  const script = await bundle();
  await page.route("https://shared-edit.fixture.test/", (route) =>
    route.fulfill({
      status: 200,
      contentType: "text/html",
      body: '<!doctype html><html><body><div id="root"></div></body></html>',
    }),
  );
  await page.goto("https://shared-edit.fixture.test/");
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
for (const mode of [
  "missing-receipt",
  "wrong-command",
  "wrong-target",
  "wrong-version",
  "wrong-text",
  "valid",
] as const) {
  test(`[ACTIVE-105] controlled private proposal edit ${mode}`, async ({
    page,
  }) => {
    await setup(page);
    await page.evaluate((mode) => {
      (window as unknown as Harness).__mode = mode;
    }, mode);
    const editor = page.getByLabel("Exact wording under private review");
    await editor.fill("Fictional submitted wording A");
    await page.getByRole("button", { name: "Save shared wording" }).click();
    await expect
      .poll(() =>
        page.evaluate(
          () => typeof (window as unknown as Harness).__releaseEdit,
        ),
      )
      .toBe("function");
    await editor.fill("Fictional later wording B");
    await page.evaluate(() => (window as unknown as Harness).__releaseEdit());
    await expect
      .poll(() =>
        page.evaluate(() => (window as unknown as Harness).__released),
      )
      .toBe(true);
    await expect(editor).toHaveValue("Fictional later wording B");
    const requests = await page.evaluate(
      () => (window as unknown as Harness).__requests,
    );
    const posts = requests.filter((x) => x.method === "POST");
    expect(posts).toHaveLength(1);
    expect(posts[0]?.actor).toBe("00000000-0000-4000-8000-000000000001");
    expect(posts[0]?.key).toBeTruthy();
    expect(JSON.parse(posts[0]!.body)).toEqual({
      expectedProposalVersion: 1,
      exactText: "Fictional submitted wording A",
    });
    if (mode === "valid")
      await expect(
        page.getByText(
          "Earlier private wording was saved. Your later changes are not saved.",
        ),
      ).toBeVisible();
    else {
      await expect(
        page.getByText(
          "The private wording change could not be confirmed. It may have been saved or may still be processing.",
        ),
      ).toBeVisible();
      await expect(
        page.getByText(/Earlier private wording was saved/),
      ).toHaveCount(0);
    }
    await expect(
      page.getByRole("button", { name: "Approve exact shared effect" }),
    ).toBeDisabled();
  });
}
