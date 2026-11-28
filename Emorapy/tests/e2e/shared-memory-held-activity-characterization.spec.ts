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
    callback: (arg: { path: string }) => { path: string; namespace: string },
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
const source = readFileSync(
  "tests/e2e/shared-memory-expiry-deadline-component.spec.ts",
  "utf8",
);
const found = source.match(
  /const fixture = String\.raw`([\s\S]*?)`;\nconst plugin/,
);
if (!found?.[1]) throw Error("Expiry component fixture unavailable");
function replaceOnce(value: string, needle: string, replacement: string) {
  if (value.split(needle).length !== 2)
    throw Error("Unexpected fixture anchor");
  return value.replace(needle, replacement);
}
let fixture = replaceOnce(
  found[1],
  " const hold=()=>{window.__state.held++;heldRef.current=true;setHeld(true)};",
  ' const [mode,setMode]=React.useState("visible");window.__setActivity=setMode;window.__setExternalHold=(value)=>{heldRef.current=value;setHeld(value)};\n const hold=()=>{window.__state.held++;heldRef.current=true;setHeld(true)};',
);
fixture = replaceOnce(
  fixture,
  " return <SharedMemoryPanel ",
  " return <React.Activity mode={mode}><SharedMemoryPanel ",
);
fixture = replaceOnce(
  fixture,
  "onSessionDenied={()=>{window.__state.denials++}}/>;",
  "onSessionDenied={()=>{window.__state.denials++}}/></React.Activity>;",
);
const plugin = {
  name: "css",
  setup(build: Plugin) {
    build.onResolve({ filter: /\.css$/ }, ({ path: value }) => ({
      path: value,
      namespace: "css",
    }));
    build.onLoad({ filter: /.*/, namespace: "css" }, () => ({
      contents: "export default new Proxy({}, {get: (_, key) => String(key)});",
      loader: "js",
    }));
  },
};
type Harness = {
  __state: { reads: number; held: number; startedAt: number };
  __releaseBody(): void;
  __setActivity(mode: "hidden" | "visible"): void;
  __setExternalHold(value: boolean): void;
};
async function setup(page: Page) {
  const result = await esbuild.build({
    stdin: {
      contents: fixture,
      resolveDir: process.cwd(),
      sourcefile: "activity.fixture.tsx",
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
  if (!result.outputFiles[0]?.text) throw Error("Missing component bundle");
  await page.clock.install({ time: new Date("2026-01-01T00:00:00.000Z") });
  await page.route("https://activity-memory.fixture.test/", (route) =>
    route.fulfill({
      status: 200,
      contentType: "text/html",
      body: '<!doctype html><html><body><div id="root"></div></body></html>',
    }),
  );
  await page.goto("https://activity-memory.fixture.test/");
  await page.addScriptTag({ content: result.outputFiles[0].text });
  await expect
    .poll(() =>
      page.evaluate(() => (window as unknown as Harness).__state.reads),
    )
    .toBe(1);
  await page.evaluate(() => (window as unknown as Harness).__releaseBody());
  await expect(page.getByText("Shared memory", { exact: true })).toBeVisible();
  await page.getByText("Shared memory", { exact: true }).click();
  await expect(page.getByText("FICTIONAL EXPIRY CANARY")).toBeVisible();
}

test("[ACTIVE-071] synthetic external hold released after expiry cannot reveal stale item", async ({
  page,
}) => {
  await setup(page);
  await page.evaluate(() =>
    (window as unknown as Harness).__setExternalHold(true),
  );
  await expect(page.getByText("Shared memory unavailable")).toBeVisible();
  await page.clock.runFor(10_001);
  expect(
    await page.evaluate(
      () =>
        performance.now() - (window as unknown as Harness).__state.startedAt,
    ),
  ).toBeGreaterThanOrEqual(10_001);
  await page.evaluate(() =>
    (window as unknown as Harness).__setExternalHold(false),
  );
  await expect(page.getByText("FICTIONAL EXPIRY CANARY")).not.toBeVisible({
    timeout: 1000,
  });
});

test("[ACTIVE-071] synthetic Activity resumed after expiry does not show the old item while GET pending", async ({
  page,
}) => {
  await setup(page);
  await page.evaluate(() =>
    (window as unknown as Harness).__setActivity("hidden"),
  );
  await expect(page.getByText("FICTIONAL EXPIRY CANARY")).not.toBeVisible();
  await page.clock.runFor(10_001);
  expect(
    await page.evaluate(
      () =>
        performance.now() - (window as unknown as Harness).__state.startedAt,
    ),
  ).toBeGreaterThanOrEqual(10_001);
  await page.evaluate(() =>
    (window as unknown as Harness).__setActivity("visible"),
  );
  await expect
    .poll(() =>
      page.evaluate(() => (window as unknown as Harness).__state.reads),
    )
    .toBe(2);
  await expect(page.getByText("FICTIONAL EXPIRY CANARY")).not.toBeVisible({
    timeout: 1000,
  });
});
