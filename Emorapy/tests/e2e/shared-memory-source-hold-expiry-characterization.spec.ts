import { readFileSync } from "node:fs";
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
  'if(String(url).includes("/shared-memory")){window.__memoryReads++;return Promise.resolve(Response.json({data:memory,meta:{generatedAt:new Date().toISOString()}}));}\n const request={url:String(url),method:init?.method??"GET",actor:',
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
          '  (globalThis as unknown as {__race: unknown}).__race = { begin: beginSourceChange, reject: () => rejectSourceChange(true, false), refresh: () => refreshRoom("automatic"), state: () => ({ source: sourceHoldRef.current, support: supportNeedsReloadRef.current, memory: memorySnapshotRef.current, roomVersion: roomRef.current.roomVersion, frameSources: roomRef.current.sharedFrame?.memorySources.map((entry) => entry.memoryItemId) }) };\n  const currentUser = room.participants.find(',
        ),
        loader: "tsx",
        resolveDir: path.dirname(pathname),
      };
    });
  },
};
type Harness = {
  __memoryReads: number;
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
    };
  };
};
test("[ACTIVE-071] source rejection spanning expiry cannot reshow memory-dependent Frame after readback", async ({
  page,
}) => {
  const output = await esbuild.build({
    stdin: {
      contents: fixture,
      resolveDir: process.cwd(),
      sourcefile: "source-hold.fixture.tsx",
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
  await page.route("https://source-expiry.fixture.test/", (route) =>
    route.fulfill({
      status: 200,
      contentType: "text/html",
      body: '<!doctype html><html><body><div id="root"></div></body></html>',
    }),
  );
  await page.goto("https://source-expiry.fixture.test/");
  await page.addScriptTag({ content: output.outputFiles[0].text });
  await expect
    .poll(() =>
      page.evaluate(() => (window as unknown as Harness).__memoryReads),
    )
    .toBe(1);
  await expect(page.getByText("A shared summary is ready.")).toBeVisible();
  expect(
    await page.evaluate(() => (window as unknown as Harness).__race.begin()),
  ).toBe(true);
  await expect(page.getByText("A shared summary is ready.")).not.toBeVisible();
  await page.evaluate(() => (window as unknown as Harness).__race.reject());
  await expect
    .poll(() =>
      page.evaluate(
        () => (window as unknown as Harness).__race.state().source?.phase,
      ),
    )
    .toBe("rejected");
  await page.clock.runFor(10_001);
  await page.evaluate(() => {
    void (window as unknown as Harness).__race.refresh();
  });
  await expect
    .poll(() =>
      page.evaluate(() => (window as unknown as Harness).__race.state()),
    )
    .toMatchObject({
      source: null,
      support: true,
      memory: null,
      roomVersion: 8,
      frameSources: ["fictional-item"],
    });
  expect(
    await page.evaluate(() => (window as unknown as Harness).__memoryReads),
  ).toBe(2);
  await expect(page.getByText("A shared summary is ready.")).not.toBeVisible({
    timeout: 1000,
  });
  expect(
    await page.evaluate(() => (window as unknown as Harness).__frameRequests),
  ).toHaveLength(0);
});

test("[ACTIVE-071] rejected source hold permits Frame without Memory dependencies", async ({
  page,
}) => {
  const withoutMemorySource = replaceOnce(
    fixture,
    "memorySources:[source]",
    "memorySources:[]",
  );
  const output = await esbuild.build({
    stdin: {
      contents: withoutMemorySource,
      resolveDir: process.cwd(),
      sourcefile: "source-hold-control.fixture.tsx",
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
  await page.route("https://source-control.fixture.test/", (route) =>
    route.fulfill({
      status: 200,
      contentType: "text/html",
      body: '<!doctype html><html><body><div id="root"></div></body></html>',
    }),
  );
  await page.goto("https://source-control.fixture.test/");
  await page.addScriptTag({ content: output.outputFiles[0].text });
  await expect
    .poll(() =>
      page.evaluate(() => (window as unknown as Harness).__memoryReads),
    )
    .toBe(1);
  await expect(page.getByText("A shared summary is ready.")).toBeVisible();
  expect(
    await page.evaluate(() => (window as unknown as Harness).__race.begin()),
  ).toBe(true);
  await expect(page.getByText("A shared summary is ready.")).not.toBeVisible();
  await page.evaluate(() => (window as unknown as Harness).__race.reject());
  await expect
    .poll(() =>
      page.evaluate(
        () => (window as unknown as Harness).__race.state().source?.phase,
      ),
    )
    .toBe("rejected");
  await page.clock.runFor(10_001);
  await page.evaluate(() => {
    void (window as unknown as Harness).__race.refresh();
  });
  await expect
    .poll(() =>
      page.evaluate(() => (window as unknown as Harness).__race.state()),
    )
    .toMatchObject({
      source: null,
      support: true,
      memory: null,
      roomVersion: 8,
      frameSources: [],
    });
  await expect(page.getByText("A shared summary is ready.")).toBeVisible();
});

test("[ACTIVE-071] independent Frame survives source hold while unverified facilitator remains hidden", async ({
  page,
}) => {
  let independent = replaceOnce(
    fixture,
    "memorySources:[source]",
    "memorySources:[]",
  );
  independent = replaceOnce(
    independent,
    "const memory={shared:",
    String.raw`room.messages=[{id:"fictional-guide",authorType:"shared_facilitator",authorUserId:null,createdAt:"2026-01-01T00:00:00.000Z",text:"FICTIONAL GUIDE CONTENT",intervention:{timing:"direct_request",requestedByDisplayName:"Maya",triggerLabel:"Requested with @Emorapy",charterMode:"mention",rationale:"Fictional request",sources:[],contextBoundary:"Fictional boundary",uncertainties:[],proposedSummary:null,moduleOffer:null}}];
const memory={shared:`,
  );
  const output = await esbuild.build({
    stdin: {
      contents: independent,
      resolveDir: process.cwd(),
      sourcefile: "source-hold-independent-guide.fixture.tsx",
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
  await page.route("https://source-guide.fixture.test/", (route) =>
    route.fulfill({
      status: 200,
      contentType: "text/html",
      body: '<!doctype html><html><body><div id="root"></div></body></html>',
    }),
  );
  await page.goto("https://source-guide.fixture.test/");
  await page.addScriptTag({ content: output.outputFiles[0].text });
  await expect
    .poll(() =>
      page.evaluate(() => (window as unknown as Harness).__memoryReads),
    )
    .toBe(1);
  await expect(page.getByText("A shared summary is ready.")).toBeVisible();
  await expect(page.getByText("FICTIONAL GUIDE CONTENT")).toBeVisible();
  expect(
    await page.evaluate(() => (window as unknown as Harness).__race.begin()),
  ).toBe(true);
  await expect(page.getByText("A shared summary is ready.")).not.toBeVisible();
  await page.evaluate(() => (window as unknown as Harness).__race.reject());
  await expect
    .poll(() =>
      page.evaluate(
        () => (window as unknown as Harness).__race.state().source?.phase,
      ),
    )
    .toBe("rejected");
  await page.clock.runFor(10_001);
  await page.evaluate(() => {
    void (window as unknown as Harness).__race.refresh();
  });
  await expect
    .poll(() =>
      page.evaluate(() => (window as unknown as Harness).__race.state()),
    )
    .toMatchObject({
      source: null,
      support: true,
      memory: null,
      roomVersion: 8,
      frameSources: [],
    });
  await expect(page.getByText("A shared summary is ready.")).toBeVisible();
  await expect(page.getByText("FICTIONAL GUIDE CONTENT")).not.toBeVisible();
});
