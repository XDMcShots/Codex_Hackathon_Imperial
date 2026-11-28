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
const actor = "fictional-actor-a", caseId = "00000000-0000-4000-8000-000000000002";
const sourceId = "00000000-0000-4000-8000-000000000003", proposalId = "00000000-0000-4000-8000-000000000004";
const source = { privateProposalId: sourceId, privateProposalVersion: 1, sourceOutcomeVersion: 1, exactText: "Fictional wording" };
const memory = { private: { caseId, privacyBoundary: "Only this fictional owner", source, proposal: null, availableActions: ["create_proposal"] }, shared: { caseId } };
window.__pending = []; window.__delivered = []; window.__invalidations = 0;
window.fetch = (url, init) => new Promise(resolve => {
 const id = window.__pending.length;
 window.__pending.push({url:String(url), method:init?.method ?? "GET", actor:new Headers(init?.headers).get("X-Emorapy-Expected-Principal"), resolve: (status) => { window.__delivered.push({id,status}); const body = init?.method === "POST" ? {data:{...memory,private:{...memory.private,proposal:{id:proposalId,version:1,status:"draft",decisionExpired:false,target:JSON.parse(init.body).target,exactText:source.exactText,sourceOutcomeVersion:1,effect:{audience:"participants",scope:"case",duration:"case",expectedEffect:"fictional"}}}},receipt:{operationId:"00000000-0000-4000-8000-000000000005",commandType:"shared_memory.create_proposal",targetId:proposalId,resultingVersion:1,idempotencyStatus:"created",committedAt:"2026-01-01T00:00:00.000Z"}} : {data:memory}; resolve(status === 200 ? Response.json(body) : Response.json({error:{code:"unauthenticated"}},{status})); }});
});
function Harness(){ const [mounted,setMounted] = React.useState(true); const [key,setKey] = React.useState("one");
 window.__unmount = () => setMounted(false); window.__refresh = () => setKey("two");
 return mounted ? <SharedMemoryPrivatePanel actorUserId={actor} caseId={caseId} initialState={{status:"available",memory}} refreshKey={key}/> : <p>Replacement view</p>;
}
window.__release = (index,status) => window.__pending[index].resolve(status);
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
  __pending: Array<{ method: string; actor: string; url: string }>;
  __delivered: Array<{ id: number; status: number }>;
  __invalidations: number;
  __release(index: number, status: number): void;
  __unmount(): void;
  __refresh(): void;
};
async function setup(page: import("@playwright/test").Page) {
  const script = await bundle();
  await page.route("https://shared-scope.fixture.test/", (route) =>
    route.fulfill({
      status: 200,
      contentType: "text/html",
      body: '<!doctype html><html><body><div id="root"></div></body></html>',
    }),
  );
  await page.goto("https://shared-scope.fixture.test/");
  await page.addScriptTag({ content: script });
  await expect
    .poll(() =>
      page.evaluate(() => (window as unknown as Harness).__pending.length),
    )
    .toBe(1);
}
async function release(
  page: import("@playwright/test").Page,
  index: number,
  status: number,
) {
  await page.evaluate(
    ({ index, status }) =>
      (window as unknown as Harness).__release(index, status),
    { index, status },
  );
  await expect
    .poll(() =>
      page.evaluate(
        ({ index, status }) =>
          (window as unknown as Harness).__delivered.some(
            (x) => x.id === index && x.status === status,
          ),
        { index, status },
      ),
    )
    .toBe(true);
  // Let the request promise and its component continuations observe the response.
  await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 0)));
}
test("[ACTIVE-072] unmounted effect GET 401 cannot invalidate replacement view", async ({
  page,
}) => {
  await setup(page);
  await page.evaluate(() => (window as unknown as Harness).__unmount());
  await expect(page.getByText("Replacement view")).toBeVisible();
  await release(page, 0, 401);
  await expect
    .poll(() =>
      page.evaluate(() => (window as unknown as Harness).__invalidations),
    )
    .toBe(0);
  await expect(page.getByText("Replacement view")).toBeVisible();
  expect(
    await page.evaluate(() => (window as unknown as Harness).__pending[0]),
  ).toMatchObject({ method: "GET", actor: "fictional-actor-a" });
});
test("[ACTIVE-072] replaced refresh effect GET 401 cannot invalidate current panel", async ({
  page,
}) => {
  await setup(page);
  await page.evaluate(() => (window as unknown as Harness).__refresh());
  await expect
    .poll(() =>
      page.evaluate(() => (window as unknown as Harness).__pending.length),
    )
    .toBe(2);
  await release(page, 0, 401);
  await release(page, 1, 200);
  await expect(
    page.getByRole("button", { name: "Review exact shared effect" }),
  ).toBeVisible();
  expect(
    await page.evaluate(() => (window as unknown as Harness).__invalidations),
  ).toBe(0);
});
test("[ACTIVE-072] unmounted command nested refresh 401 cannot invalidate replacement view", async ({
  page,
}) => {
  await setup(page);
  await release(page, 0, 200);
  await page
    .getByRole("button", { name: "Review exact shared effect" })
    .click();
  await expect
    .poll(() =>
      page.evaluate(() => (window as unknown as Harness).__pending.length),
    )
    .toBe(2);
  await release(page, 1, 200);
  await expect
    .poll(() =>
      page.evaluate(() => (window as unknown as Harness).__pending.length),
    )
    .toBe(3);
  expect(
    await page.evaluate(() =>
      (window as unknown as Harness).__pending.map(({ method, actor }) => ({
        method,
        actor,
      })),
    ),
  ).toEqual([
    { method: "GET", actor: "fictional-actor-a" },
    { method: "POST", actor: "fictional-actor-a" },
    { method: "GET", actor: "fictional-actor-a" },
  ]);
  await page.evaluate(() => (window as unknown as Harness).__unmount());
  await expect(page.getByText("Replacement view")).toBeVisible();
  await release(page, 2, 401);
  await expect
    .poll(() =>
      page.evaluate(() => (window as unknown as Harness).__invalidations),
    )
    .toBe(0);
  await expect(page.getByText("Replacement view")).toBeVisible();
});
test("[ACTIVE-072] mounted effect GET 401 still invalidates", async ({
  page,
}) => {
  await setup(page);
  await release(page, 0, 401);
  await expect
    .poll(() =>
      page.evaluate(() => (window as unknown as Harness).__invalidations),
    )
    .toBe(1);
  expect(
    await page.evaluate(() =>
      document.documentElement.getAttribute(
        "data-authenticated-principal-invalid",
      ),
    ),
  ).toBe("true");
});
