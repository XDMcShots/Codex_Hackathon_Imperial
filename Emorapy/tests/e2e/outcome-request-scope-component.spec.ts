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
    callback: (args: { path: string }) => {
      contents: string;
      loader: "js" | "tsx";
      resolveDir?: string;
    },
  ): void;
};
const requireProject = createRequire(path.join(process.cwd(), "package.json"));
const esbuild = createRequire(requireProject.resolve("tsx"))(
  "esbuild",
) as Builder;
const fixture = String.raw`
import React from "react";
import { createRoot } from "react-dom/client";
import { useOutcomeRequestScope } from "@/features/outcome/outcome-request-scope";
import { outcomeRequest } from "@/features/outcome/outcome-request";
window.__scopeRecords=[];window.__pending=[];window.__results=[];window.__invalidations=0;
window.fetch=(url,init)=>new Promise(resolve=>{window.__pending.push({url:String(url),actor:new Headers(init?.headers).get("X-Emorapy-Expected-Principal"),resolve});});
function Widget({actor,caseId}){
 const capture=useOutcomeRequestScope(actor,caseId);
 React.useEffect(()=>{const isCurrent=capture();window.__scopeRecords.push({actor,caseId,isCurrent});if(window.__startBeforeReconnect && window.__scopeRecords.length===1)void outcomeRequest(actor,"/api/fictional",{},isCurrent).then(()=>window.__results.push("accepted"),()=>window.__results.push("rejected"));},[capture,actor,caseId]);
 return <p>Mounted {actor} {caseId}</p>;
}
function Harness(){const [actor,setActor]=React.useState("actor-a"),[caseId,setCase]=React.useState("case-a"),[mounted,setMounted]=React.useState(true);
 window.__switchActor=()=>setActor("actor-b");window.__switchCase=()=>setCase("case-b");window.__unmount=()=>setMounted(false);window.__remount=()=>setMounted(true);
 return mounted?<Widget actor={actor} caseId={caseId}/>:<p>Replacement view</p>;
}
window.__start=(index)=>{const record=window.__scopeRecords[index];void outcomeRequest(record.actor,"/api/fictional",{},record.isCurrent).then(()=>window.__results.push("accepted"),()=>window.__results.push("rejected"));};
window.__release=(index,kind)=>{let response=new Response(null,{status:kind==="401"?401:200});if(kind==="redirect")Object.defineProperty(response,"redirected",{value:true});window.__pending[index].resolve(response);};
createRoot(document.getElementById("root")).render(<React.StrictMode><Harness /></React.StrictMode>);
`;
const plugin = {
  name: "outcome-test-invalidation",
  setup(build: Plugin) {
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
      sourcefile: "reset-race.fixture.tsx",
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

type TestWindow = {
  __scopeRecords: Array<{
    actor: string;
    caseId: string;
    isCurrent(): boolean;
  }>;
  __pending: Array<{ actor: string }>;
  __results: string[];
  __invalidations: number;
  __start(index: number): void;
  __release(index: number, kind: string): void;
  __switchActor(): void;
  __switchCase(): void;
  __unmount(): void;
  __remount(): void;
};
async function setup(
  page: import("@playwright/test").Page,
  startBeforeReconnect = false,
) {
  const script = await bundle();
  await page.route("https://outcome-scope.fixture.test/", (route) =>
    route.fulfill({
      status: 200,
      contentType: "text/html",
      body: '<!doctype html><html><body><div id="root"></div></body></html>',
    }),
  );
  await page.goto("https://outcome-scope.fixture.test/");
  await page.evaluate((enabled) => {
    (
      window as unknown as { __startBeforeReconnect: boolean }
    ).__startBeforeReconnect = enabled;
  }, startBeforeReconnect);
  await page.addScriptTag({ content: script });
  await expect
    .poll(() =>
      page.evaluate(
        () => (window as unknown as TestWindow).__scopeRecords.length,
      ),
    )
    .toBe(2);
}
for (const kind of ["401", "redirect"] as const) {
  test(`[ACTIVE-104] Strict Mode stale pre-reconnect ${kind} cannot invalidate`, async ({
    page,
  }) => {
    await setup(page, true);
    const scopes = await page.evaluate(() =>
      (window as unknown as TestWindow).__scopeRecords.map((x) =>
        x.isCurrent(),
      ),
    );
    expect(scopes).toEqual([false, true]);
    await page.evaluate(
      (value) => (window as unknown as TestWindow).__release(0, value),
      kind,
    );
    await expect
      .poll(() =>
        page.evaluate(() => (window as unknown as TestWindow).__results.length),
      )
      .toBe(1);
    expect(
      await page.evaluate(
        () => (window as unknown as TestWindow).__pending.length,
      ),
    ).toBe(1);
    expect(
      await page.evaluate(
        () => (window as unknown as TestWindow).__invalidations,
      ),
    ).toBe(0);
  });
  test(`[ACTIVE-104] current mounted ${kind} invalidates`, async ({ page }) => {
    await setup(page);
    await page.evaluate((kind) => {
      const w = window as unknown as TestWindow;
      w.__start(1);
      w.__release(0, kind);
    }, kind);
    await expect
      .poll(() =>
        page.evaluate(() => (window as unknown as TestWindow).__invalidations),
      )
      .toBe(1);
    expect(
      await page.evaluate(
        () => (window as unknown as TestWindow).__pending[0]?.actor,
      ),
    ).toBe("actor-a");
    await expect
      .poll(() =>
        page.evaluate(() => (window as unknown as TestWindow).__results),
      )
      .toEqual(["rejected"]);
  });
}
for (const change of ["actor", "case", "unmount"] as const)
  for (const kind of ["401", "redirect", "200"] as const) {
    test(`[ACTIVE-104] stale pending ${kind} after ${change} cannot invalidate or accept`, async ({
      page,
    }) => {
      await setup(page);
      await page.evaluate(() => {
        const w = window as unknown as TestWindow;
        w.__start(1);
      });
      await expect
        .poll(() =>
          page.evaluate(
            () => (window as unknown as TestWindow).__pending.length,
          ),
        )
        .toBe(1);
      await page.evaluate((change) => {
        const w = window as unknown as TestWindow;
        if (change === "actor") w.__switchActor();
        else if (change === "case") w.__switchCase();
        else w.__unmount();
      }, change);
      if (change === "unmount") {
        await expect(page.getByText("Replacement view")).toBeVisible();
        await page.evaluate(() =>
          (window as unknown as TestWindow).__remount(),
        );
        await expect
          .poll(() =>
            page.evaluate(
              () => (window as unknown as TestWindow).__scopeRecords.length,
            ),
          )
          .toBe(4);
      } else
        await expect
          .poll(() =>
            page.evaluate(
              () => (window as unknown as TestWindow).__scopeRecords.length,
            ),
          )
          .toBe(3);
      await page.evaluate(
        (kind) => (window as unknown as TestWindow).__release(0, kind),
        kind,
      );
      await expect
        .poll(() =>
          page.evaluate(() => (window as unknown as TestWindow).__results),
        )
        .toEqual(["rejected"]);
      expect(
        await page.evaluate(
          () => (window as unknown as TestWindow).__invalidations,
        ),
      ).toBe(0);
      expect(
        await page.evaluate(() =>
          document.documentElement.hasAttribute(
            "data-authenticated-principal-invalid",
          ),
        ),
      ).toBe(false);
      const scopes = await page.evaluate(() =>
        (window as unknown as TestWindow).__scopeRecords.map((x) =>
          x.isCurrent(),
        ),
      );
      expect(scopes[1]).toBe(false);
      expect(scopes.at(-1)).toBe(true);
    });
  }
