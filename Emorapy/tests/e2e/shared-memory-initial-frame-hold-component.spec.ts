import { readFileSync } from "node:fs";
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
    callback: () => { contents: string; loader: "js"; resolveDir?: string },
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
const existing = readFileSync(
  "tests/e2e/shared-frame-component-boundary.spec.ts",
  "utf8",
);
const match = existing.match(
  /const fixture = String\.raw`([\s\S]*?)`;\nconst plugin/,
);
if (!match?.[1])
  throw new Error("Cannot load existing controlled Room fixture.");
let fixture = match[1];
fixture = replaceOnce(
  fixture,
  "window.__frameRequests=[];",
  String.raw`
const source={memoryItemId:"fictional-memory",sourceId:"fictional-source",sourceVersion:1,sourceUserId:"00000000-0000-4000-8000-000000000001",sourceDisplayName:"Maya",claimType:"source_perspective",target:"case_limited_perspective",text:"Fictional memory evidence",authority:"shared_perspective"};
room.sharedFrame={id:"00000000-0000-4000-8000-000000000008",version:1,status:"current",generatedAt:"2026-01-01T00:00:00.000Z",manifestHash:"f".repeat(64),sources:[],memorySources:window.__enableMemory?[source]:[],frame:{summary:"FICTIONAL MEMORY DERIVED SUMMARY",facts:[],perspectives:[],disputes:[],unknowns:[],representationQuestions:[],synthesis:null}};
const memory={shared:{caseId:room.caseId,relationshipId:room.relationshipId,boundary:"fictional boundary",proposals:[],items:[]}};
window.__memoryReads=0;window.__memoryRelease=null;
window.__frameRequests=[];`,
);
fixture = replaceOnce(
  fixture,
  'const request={url:String(url),method:init?.method??"GET",actor:',
  'if(String(url).includes("/shared-memory")){window.__memoryReads++;return new Promise(resolve=>{window.__memoryRelease=()=>resolve(Response.json({data:memory,meta:{generatedAt:"2026-01-01T00:00:00.000Z"}}))});}\n const request={url:String(url),method:init?.method??"GET",actor:',
);
fixture = replaceOnce(
  fixture,
  "initialSharedMemory={null}",
  "initialSharedMemory={window.__enableMemory ? memory : null}",
);
fixture = replaceOnce(
  fixture,
  'import { createRoot } from "react-dom/client";',
  'import { createRoot } from "react-dom/client";\nimport { renderToString } from "react-dom/server";',
);
fixture = replaceOnce(
  fixture,
  'createRoot(document.getElementById("root")).render(<Harness />);',
  'window.__ssrHTML=renderToString(<Harness />);\ncreateRoot(document.getElementById("root")).render(<Harness />);',
);
const plugin = {
  name: "room-fixture-plugins",
  setup(build: Plugin) {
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
        'import React from "react"; export default function Link({children,href,...props}) {return React.createElement("a",{href,...props},children)}',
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
  },
};
type Harness = {
  __enableMemory: boolean;
  __memoryReads: number;
  __memoryRelease(): void;
  __frameRequests: unknown[];
  __ssrHTML: string;
};
async function setup(page: Page, enableMemory: boolean) {
  const output = await esbuild.build({
    stdin: {
      contents: fixture,
      resolveDir: process.cwd(),
      sourcefile: "memory-frame.fixture.tsx",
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
  if (!output.outputFiles[0]?.text) throw Error("No Room fixture bundle.");
  await page.route("https://memory-frame.fixture.test/", (route) =>
    route.fulfill({
      status: 200,
      contentType: "text/html",
      body: '<!doctype html><html><body><div id="root"></div></body></html>',
    }),
  );
  await page.goto("https://memory-frame.fixture.test/");
  await page.evaluate((enabled) => {
    (window as unknown as Harness).__enableMemory = enabled;
  }, enableMemory);
  await page.addScriptTag({ content: output.outputFiles[0].text });
  await expect(page.getByLabel("Message the room")).toBeVisible();
  await page
    .getByLabel("Message the room")
    .fill("Fictional retained human draft");
}

test("[ACTIVE-071] Room frame and human composer fixture control", async ({
  page,
}) => {
  await setup(page, false);
  await expect(page.getByText("A shared summary is ready.")).toBeVisible();
  await page.getByRole("button", { name: "Open shared summary" }).click();
  await expect(
    page.getByText("FICTIONAL MEMORY DERIVED SUMMARY"),
  ).toBeVisible();
  await expect(page.getByLabel("Message the room")).toHaveValue(
    "Fictional retained human draft",
  );
});

test("[ACTIVE-071] initial pending Memory read holds its dependent Room Frame", async ({
  page,
}) => {
  await setup(page, true);
  await expect
    .poll(() =>
      page.evaluate(() => (window as unknown as Harness).__memoryReads),
    )
    .toBe(1);
  expect(
    await page.evaluate(
      () => typeof (window as unknown as Harness).__memoryRelease,
    ),
  ).toBe("function");
  if (
    await page.getByRole("button", { name: "Open shared summary" }).isVisible()
  ) {
    await page.getByRole("button", { name: "Open shared summary" }).click();
    await expect
      .soft(page.getByText("FICTIONAL MEMORY DERIVED SUMMARY"))
      .not.toBeVisible({ timeout: 1000 });
  }
  await expect
    .soft(page.getByText("A shared summary is ready."))
    .not.toBeVisible({
      timeout: 1000,
    });
  await expect(page.getByLabel("Message the room")).toHaveValue(
    "Fictional retained human draft",
  );
  expect(
    await page.evaluate(
      () => (window as unknown as Harness).__frameRequests.length,
    ),
  ).toBe(0);
});

test("[ACTIVE-071] pre-hydration Room markup holds memory-derived Frame", async ({
  page,
}) => {
  await setup(page, true);
  const html = await page.evaluate(
    () => (window as unknown as Harness).__ssrHTML,
  );
  expect(html).toContain("Message the room");
  expect(html).not.toContain("A shared summary is ready.");
  expect(html).not.toContain("FICTIONAL MEMORY DERIVED SUMMARY");
});
