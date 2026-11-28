import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { openDetailsPath } from "./support/details-card";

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
const base = readFileSync(
  "tests/e2e/shared-frame-component-boundary.spec.ts",
  "utf8",
);
const match = base.match(
  /const fixture = String\.raw`([\s\S]*?)`;\nconst plugin/,
);
if (!match?.[1]) throw Error("Missing base Room fixture");
function replaceOnce(value: string, needle: string, replacement: string) {
  if (value.split(needle).length !== 2)
    throw Error("Unexpected fixture anchor");
  return value.replace(needle, replacement);
}
let fixture = replaceOnce(
  match[1],
  "window.__frameRequests=[];",
  String.raw`
const item={id:"fictional-item",version:1,status:"active",target:"case_limited_perspective",authority:"shared_perspective",sourceUserId:"00000000-0000-4000-8000-000000000001",sourceDisplayName:"Maya",exactText:"Fictional shared memory",claimType:"source_perspective",effect:{audience:"case_participants",purpose:"repair_conversation",scope:"current_case",duration:"30_days_or_case_end",expectedEffect:"Fictional purpose",expiresAt:"2026-01-01T00:00:10.000Z",reviewAt:null},acknowledgment:"acknowledged",availableActions:["correct","withdraw"],updatedAt:"2026-01-01T00:00:00.000Z"};
const source={memoryItemId:item.id,sourceId:"fictional-source",sourceVersion:1,sourceUserId:item.sourceUserId,sourceDisplayName:"Maya",claimType:"source_perspective",target:"case_limited_perspective",text:item.exactText,authority:"shared_perspective"};
room.sharedFrame={id:"00000000-0000-4000-8000-000000000008",version:1,status:"current",generatedAt:"2026-01-01T00:00:00.000Z",manifestHash:"f".repeat(64),sources:[],memorySources:[source],frame:{summary:"FICTIONAL MEMORY DERIVED SUMMARY",facts:[],perspectives:[],disputes:[],unknowns:[],representationQuestions:[],synthesis:null}};
const memory={shared:{caseId:room.caseId,relationshipId:room.relationshipId,boundary:"fictional boundary",proposals:[],items:[item]}};
window.__memoryReads=0;
window.__frameRequests=[];`,
);
fixture = replaceOnce(
  fixture,
  'const request={url:String(url),method:init?.method??"GET",actor:',
  'if(String(url).includes("/shared-memory")){if(init?.method==="POST"){window.__memoryPosts=(window.__memoryPosts??0)+1;return new Promise(resolve=>{window.__releaseMemoryPost=()=>resolve(Response.json({data:memory}))})}window.__memoryReads++;return Promise.resolve(Response.json({data:memory,meta:{generatedAt:"2026-01-01T00:00:00.000Z"}}));}\n const request={url:String(url),method:init?.method??"GET",actor:',
);
fixture = replaceOnce(
  fixture,
  "initialSharedMemory={null}",
  "initialSharedMemory={memory}",
);
const plugin = {
  name: "room-test-hooks",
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
    build.onLoad({ filter: /.*/, namespace: "room" }, () => {
      const pathname = path.join(
        process.cwd(),
        "src/features/room/repair-room.tsx",
      );
      const body = readFileSync(pathname, "utf8");
      return {
        contents: replaceOnce(
          body,
          "  const currentUser = room.participants.find(",
          '  (globalThis as unknown as {__race: unknown}).__race = { begin: beginSourceChange, reject: () => rejectSourceChange(true, false), refresh: () => refreshRoom("automatic"), state: () => ({ source: sourceHoldRef.current, support: supportNeedsReloadRef.current, memory: memorySnapshotRef.current, roomVersion: roomRef.current.roomVersion, frameSources: roomRef.current.sharedFrame?.memorySources.map((entry) => entry.memoryItemId), memoryHeld: memoryNeedsReloadRef.current, commandActive: memoryCommandActiveRef.current }) };\n  const currentUser = room.participants.find(',
        ),
        loader: "tsx",
        resolveDir: path.dirname(pathname),
      };
    });
  },
};
type Harness = {
  __memoryReads: number;
  __memoryPosts: number;
  __frameRequests: unknown[];
  __race: {
    begin(): boolean;
    reject(): void;
    refresh(): Promise<boolean>;
    state(): {
      source: { phase: string } | null;
      support: boolean;
      memory: unknown;
      roomVersion: number;
      frameSources: string[];
      memoryHeld: boolean;
      commandActive: boolean;
    };
  };
};

test("[ACTIVE-071] hidden pending Memory command cannot retain expired dependent Frame", async ({
  page,
}) => {
  const output = await esbuild.build({
    stdin: {
      contents: fixture,
      resolveDir: process.cwd(),
      sourcefile: "memory-post-hidden.fixture.tsx",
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
  if (!output.outputFiles[0]?.text) throw Error("No Room fixture bundle");
  await page.clock.install({ time: new Date("2026-01-01T00:00:00.000Z") });
  await page.route("https://memory-post-hidden.fixture.test/", (route) =>
    route.fulfill({
      status: 200,
      contentType: "text/html",
      body: '<!doctype html><html><body><div id="root"></div></body></html>',
    }),
  );
  await page.goto("https://memory-post-hidden.fixture.test/");
  await page.addScriptTag({ content: output.outputFiles[0].text });
  await expect
    .poll(() =>
      page.evaluate(() => (window as unknown as Harness).__memoryReads),
    )
    .toBe(1);
  await expect(page.getByText("A shared summary is ready.")).toBeVisible();
  await page
    .getByLabel("Message the room")
    .fill("Fictional human draft survives");
  await openDetailsPath(page, "Context & AI settings");
  const panel = page.getByTestId("shared-memory-panel");
  const outer = panel.locator("xpath=..");
  if ((await outer.getAttribute("open")) === null)
    await outer.locator(":scope > summary").click();
  if ((await panel.getAttribute("open")) === null)
    await panel.locator(":scope > summary").click();
  await panel.getByRole("button", { name: "Withdraw future use" }).click();
  await expect
    .poll(() =>
      page.evaluate(() => (window as unknown as Harness).__memoryPosts),
    )
    .toBe(1);
  expect(
    await page.evaluate(
      () => (window as unknown as Harness).__race.state().commandActive,
    ),
  ).toBe(true);
  await page.getByRole("button", { name: "Close Room tools" }).click();
  await page.evaluate(() => {
    Object.defineProperty(document, "hidden", {
      configurable: true,
      value: true,
    });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await expect
    .poll(() =>
      page.evaluate(
        () => (window as unknown as Harness).__race.state().memoryHeld,
      ),
    )
    .toBe(true);
  await page.clock.runFor(10_001);
  await page.evaluate(() => {
    Object.defineProperty(document, "hidden", {
      configurable: true,
      value: false,
    });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await expect(page.getByLabel("Message the room")).toHaveValue(
    "Fictional human draft survives",
  );
  await expect(page.getByText("A shared summary is ready.")).not.toBeVisible({
    timeout: 1000,
  });
});
