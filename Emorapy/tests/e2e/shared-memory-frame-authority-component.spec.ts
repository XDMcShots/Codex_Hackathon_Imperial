import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";

type PluginBuild = {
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
type Builder = {
  build(
    options: Record<string, unknown>,
  ): Promise<{ outputFiles: Array<{ text: string }> }>;
};
const projectRequire = createRequire(path.join(process.cwd(), "package.json"));
const esbuild = createRequire(projectRequire.resolve("tsx"))(
  "esbuild",
) as Builder;
const roomSource = path.join(
  process.cwd(),
  "src/features/room/repair-room.tsx",
);
function replaceOnce(source: string, from: string, to: string) {
  if (source.split(from).length !== 2)
    throw new Error(`Fixture anchor changed: ${from}`);
  return source.replace(from, to);
}
const base = readFileSync(
  "tests/e2e/shared-frame-component-boundary.spec.ts",
  "utf8",
);
const match = base.match(
  /const fixture = String\.raw`([\s\S]*?)`;\nconst plugin/,
);
if (!match?.[1]) throw new Error("Cannot load controlled Room fixture");
let fixture = replaceOnce(
  match[1],
  "window.__frameRequests=[];",
  String.raw`
const item={id:"fictional-memory",version:1,status:"active",target:"case_limited_perspective",authority:"shared_perspective",sourceUserId:"00000000-0000-4000-8000-000000000001",sourceDisplayName:"Maya",exactText:"Fictional memory",claimType:"source_perspective",effect:{audience:"case_participants",purpose:"repair_conversation",scope:"current_case",duration:"30_days_or_case_end",expectedEffect:"Fictional purpose",expiresAt:window.__mode==="expired"?"2026-01-01T00:00:00.000Z":"2026-01-01T00:00:10.000Z",reviewAt:null},acknowledgment:"acknowledged",availableActions:[],updatedAt:"2026-01-01T00:00:00.000Z"};
const source={memoryItemId:item.id,sourceId:"fictional-source",sourceVersion:1,sourceUserId:item.sourceUserId,sourceDisplayName:item.sourceDisplayName,claimType:item.claimType,target:item.target,text:item.exactText,authority:item.authority};
if(["command","memory-query-rejected","no-memory-guide"].includes(window.__mode)) {item.effect.expiresAt="2026-01-01T01:00:00.000Z";item.availableActions=["withdraw"];room.messages=[{id:"fictional-human",authorType:"human",authorUserId:item.sourceUserId,authorDisplayName:"Maya",createdAt:"2026-01-01T00:00:00.000Z",text:"FICTIONAL HUMAN MESSAGE"},{id:"fictional-guide",authorType:"shared_facilitator",authorUserId:null,createdAt:"2026-01-01T00:00:00.000Z",text:"FICTIONAL GUIDE CONTENT",intervention:{timing:"direct_request",requestedByDisplayName:"Maya",triggerLabel:"Requested with @Emorapy",charterMode:"mention",rationale:"Fictional request",sources:[],contextBoundary:"Fictional boundary",uncertainties:[],proposedSummary:null,moduleOffer:null}}];}
room.sharedFrame={id:"00000000-0000-4000-8000-000000000008",version:1,status:"current",generatedAt:"2026-01-01T00:00:00.000Z",manifestHash:"f".repeat(64),sources:[],memorySources:["no-dependency","memory-query-rejected","no-memory-guide","memory-rejected-no-guide","memory-pending-no-guide"].includes(window.__mode)?[]:[source],frame:{summary:"FICTIONAL MEMORY DERIVED SUMMARY",facts:[],perspectives:[],disputes:[],unknowns:[],representationQuestions:[],synthesis:null}};
if(window.__mode==="mismatch") item.version=2;
const memory={shared:{caseId:room.caseId,relationshipId:room.relationshipId,boundary:"Fictional boundary",proposals:[],items:window.__mode==="missing"?[]:[item]}};
window.__memoryReads=0;window.__memoryRelease=null;window.__memoryWrites=[];
window.__setHeadVersion=(version)=>{window.__head=structuredClone(room);window.__head.roomVersion++;window.__head.sharedFrame.memorySources[0].sourceVersion=version};
window.__frameRequests=[];`,
);
fixture = replaceOnce(
  fixture,
  'const request={url:String(url),method:init?.method??"GET",actor:',
  String.raw`if(String(url).includes("/shared-memory") && init?.method==="POST"){window.__memoryWrites.push({url:String(url),body:init.body,key:new Headers(init.headers).get("Idempotency-Key")});const saved=structuredClone(memory);saved.shared.items[0].exactText="FICTIONAL COMMAND RESPONSE CANARY";return Promise.resolve(Response.json({data:saved,receipt:{commandType:"shared_memory.withdraw",operationId:"fictional-operation",targetId:item.id,resultingVersion:2,idempotencyStatus:"created"}}));}
 if(String(url).includes("/shared-memory")){window.__memoryReads++;return new Promise(resolve=>{window.__memoryRelease=()=>resolve(Response.json({data:memory,meta:{generatedAt:"2026-01-01T00:00:00.000Z"}}))});}
 const request={url:String(url),method:init?.method??"GET",actor:`,
);
fixture = replaceOnce(
  fixture,
  "initialSharedMemory={null}",
  'initialSharedMemory={["no-dependency","no-memory","memory-query-rejected","no-memory-guide","memory-rejected-no-guide"].includes(window.__mode)?null:memory}',
);
fixture = replaceOnce(
  fixture,
  "initialLifecycle={null}",
  'initialLifecycle={null} unavailableSupport={["memory-query-rejected","memory-rejected-no-guide"].includes(window.__mode)?["shared_memory"]:[]}',
);
fixture = replaceOnce(
  fixture,
  "Response.json({data:room})",
  "Response.json({data:window.__head??room})",
);
const plugin = {
  name: "controlled-room-frame-authority",
  setup(build: PluginBuild) {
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
    build.onResolve(
      { filter: /repair-room(?:\.tsx)?$/ },
      ({ path: value }) => ({ path: value, namespace: "room" }),
    );
    build.onLoad({ filter: /.*/, namespace: "room" }, () => ({
      contents: replaceOnce(
        readFileSync(roomSource, "utf8"),
        "  const currentUser = room.participants.find(",
        '  (globalThis as unknown as { __roomHook: unknown }).__roomHook = { refresh: () => refreshRoom("manual"), automatic: () => refreshRoom("automatic"), room };\n  const currentUser = room.participants.find(',
      ),
      loader: "tsx",
      resolveDir: path.dirname(roomSource),
    }));
  },
};
type Harness = {
  __mode: string;
  __memoryReads: number;
  __memoryWrites: Array<{ url: string; body: string; key: string }>;
  __memoryRelease(): void;
  __frameReads: number;
  __frameRequests: Array<{ url: string; method: string; body: string }>;
  __roomHook: {
    refresh(): Promise<void>;
    automatic(): Promise<void>;
    room: {
      roomVersion: number;
      sharedFrame: { memorySources: Array<{ sourceVersion: number }> };
    };
  };
  __setHeadVersion(version: number): void;
};
async function setup(page: Page, mode: string) {
  const result = await esbuild.build({
    stdin: {
      contents: fixture,
      resolveDir: process.cwd(),
      sourcefile: "room-memory-authority.fixture.tsx",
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
  if (!result.outputFiles[0]?.text) throw Error("No fixture bundle");
  await page.clock.install({ time: new Date("2026-01-01T00:00:00.000Z") });
  await page.route("https://memory-authority.fixture.test/", (route) =>
    route.fulfill({
      status: 200,
      contentType: "text/html",
      body: '<!doctype html><html><body><div id="root"></div></body></html>',
    }),
  );
  await page.goto("https://memory-authority.fixture.test/");
  await page.evaluate((mode) => {
    (window as unknown as Harness).__mode = mode;
  }, mode);
  await page.addScriptTag({ content: result.outputFiles[0].text });
  await expect(page.getByLabel("Message the room")).toBeVisible();
  await page
    .getByLabel("Message the room")
    .fill("Fictional retained human draft");
  await expect(page.getByText(/Connecting to the Room/)).toHaveCount(0);
}
async function refreshHead(page: Page) {
  const before = await page.evaluate(
    () => (window as unknown as Harness).__frameReads,
  );
  await page.evaluate(() => {
    void (window as unknown as Harness).__roomHook.refresh();
  });
  await expect
    .poll(() =>
      page.evaluate(() => (window as unknown as Harness).__frameReads),
    )
    .toBeGreaterThan(before);
}
async function assertDraft(page: Page) {
  await expect(page.getByLabel("Message the room")).toBeEnabled();
  await expect(page.getByLabel("Message the room")).toHaveValue(
    "Fictional retained human draft",
  );
}
async function releaseMemory(page: Page) {
  await expect
    .poll(() =>
      page.evaluate(
        () => typeof (window as unknown as Harness).__memoryRelease,
      ),
    )
    .toBe("function");
  await page.evaluate(() => (window as unknown as Harness).__memoryRelease());
}
async function assertHeld(page: Page) {
  await expect(page.getByText("A shared summary is ready.")).toHaveCount(0);
  await expect(
    page.getByText("FICTIONAL MEMORY DERIVED SUMMARY"),
  ).not.toBeVisible();
  await expect(
    page.getByRole("link", { name: "Reload Room tools" }),
  ).toBeVisible();
  await assertDraft(page);
}

test("[ACTIVE-071] matching anchored Memory allows Frame until observed expiry, then later Room read stays held", async ({
  page,
}) => {
  await setup(page, "matching");
  await expect(page.getByText("A shared summary is ready.")).toHaveCount(0);
  await releaseMemory(page);
  await expect(page.getByText("A shared summary is ready.")).toBeVisible();
  await page.getByRole("button", { name: "Open shared summary" }).click();
  await expect(
    page.getByText("FICTIONAL MEMORY DERIVED SUMMARY"),
  ).toBeVisible();
  await assertDraft(page);
  await page.clock.fastForward(10_001);
  await assertHeld(page);
  await refreshHead(page);
  await assertHeld(page);
  expect(
    await page.evaluate(() => (window as unknown as Harness).__memoryReads),
  ).toBe(1);
});
for (const mode of ["expired", "missing", "mismatch"] as const) {
  test(`[ACTIVE-071] ${mode} Memory enters sticky Frame hold despite later Room read`, async ({
    page,
  }) => {
    await setup(page, mode);
    await releaseMemory(page);
    await assertHeld(page);
    await refreshHead(page);
    await assertHeld(page);
    expect(
      await page.evaluate(() => (window as unknown as Harness).__memoryReads),
    ).toBe(1);
  });
}
test("[ACTIVE-071] missing initial Memory holds a dependent Frame through later Room read", async ({
  page,
}) => {
  await setup(page, "no-memory");
  await assertHeld(page);
  await refreshHead(page);
  await assertHeld(page);
  expect(
    await page.evaluate(() => (window as unknown as Harness).__memoryReads),
  ).toBe(0);
});
test("[ACTIVE-071] Frame without Memory dependency remains visible without Memory panel", async ({
  page,
}) => {
  await setup(page, "no-dependency");
  await expect(page.getByText("A shared summary is ready.")).toBeVisible();
  await page.getByRole("button", { name: "Open shared summary" }).click();
  await expect(
    page.getByText("FICTIONAL MEMORY DERIVED SUMMARY"),
  ).toBeVisible();
  await assertDraft(page);
});

test("[ACTIVE-071] unavailable initial Memory masks Guide even when Frame has no Memory sources", async ({
  page,
}) => {
  await setup(page, "memory-query-rejected");
  await expect(page.getByText("FICTIONAL GUIDE CONTENT")).not.toBeVisible();
  await expect(page.getByText("FICTIONAL HUMAN MESSAGE")).toBeVisible();
  await expect(
    page.getByRole("link", { name: "Reload Room tools" }),
  ).toBeVisible();
  await expect(page.getByText("A shared summary is ready.")).toBeVisible();
  await page.getByRole("button", { name: "Open shared summary" }).click();
  await expect(
    page.getByText("FICTIONAL MEMORY DERIVED SUMMARY"),
  ).toBeVisible();
  await assertDraft(page);
  expect(
    await page.evaluate(() => (window as unknown as Harness).__memoryReads),
  ).toBe(0);
});

test("[ACTIVE-071] absent Memory without an unavailable result retains independent Guide and Frame", async ({
  page,
}) => {
  await setup(page, "no-memory-guide");
  await expect(page.getByText("FICTIONAL GUIDE CONTENT")).toBeVisible();
  await expect(page.getByText("FICTIONAL HUMAN MESSAGE")).toBeVisible();
  await expect(page.getByText("A shared summary is ready.")).toBeVisible();
  await page.getByRole("button", { name: "Open shared summary" }).click();
  await expect(
    page.getByText("FICTIONAL MEMORY DERIVED SUMMARY"),
  ).toBeVisible();
  await assertDraft(page);
});

test("[ACTIVE-071] unavailable initial Memory blocks a new explicit AI request without existing Guide", async ({
  page,
}) => {
  await setup(page, "memory-rejected-no-guide");
  const select = page.getByRole("button", { name: "@ Emorapy" });
  if (await select.isEnabled()) {
    await select.click();
    await page.getByRole("button", { name: "Send message" }).click();
    await expect
      .poll(() =>
        page.evaluate(
          () => (window as unknown as Harness).__frameRequests.length,
        ),
      )
      .toBeGreaterThan(0);
  }
  expect(
    await page.evaluate(() => (window as unknown as Harness).__frameRequests),
  ).toHaveLength(0);
  await expect(select).toBeDisabled();
  await assertDraft(page);
});

test("[ACTIVE-071] unavailable initial Memory still permits an ordinary human send", async ({
  page,
}) => {
  await setup(page, "memory-rejected-no-guide");
  await page.getByRole("button", { name: "Send message" }).click();
  await expect
    .poll(() =>
      page.evaluate(
        () => (window as unknown as Harness).__frameRequests.length,
      ),
    )
    .toBe(1);
  const requests = await page.evaluate(
    () => (window as unknown as Harness).__frameRequests,
  );
  expect(requests[0]?.url).toMatch(/\/messages/);
  expect(JSON.parse(requests[0]!.body)).toMatchObject({
    facilitatorRequested: false,
    requestKind: null,
  });
});

test("[ACTIVE-071] pending initial Memory GET blocks a new explicit AI request without existing Guide", async ({
  page,
}) => {
  await setup(page, "memory-pending-no-guide");
  await expect
    .poll(() =>
      page.evaluate(() => (window as unknown as Harness).__memoryReads),
    )
    .toBe(1);
  const select = page.getByRole("button", { name: "@ Emorapy" });
  if (await select.isEnabled()) {
    await select.click();
    await page.getByRole("button", { name: "Send message" }).click();
    await expect
      .poll(() =>
        page.evaluate(
          () => (window as unknown as Harness).__frameRequests.length,
        ),
      )
      .toBeGreaterThan(0);
  }
  expect(
    await page.evaluate(() => (window as unknown as Harness).__frameRequests),
  ).toHaveLength(0);
  await expect(select).toBeDisabled();
  await assertDraft(page);
});

test("[ACTIVE-071] pending initial Memory GET still permits an ordinary human send", async ({
  page,
}) => {
  await setup(page, "memory-pending-no-guide");
  await expect
    .poll(() =>
      page.evaluate(() => (window as unknown as Harness).__memoryReads),
    )
    .toBe(1);
  await page.getByRole("button", { name: "Send message" }).click();
  await expect
    .poll(() =>
      page.evaluate(
        () => (window as unknown as Harness).__frameRequests.length,
      ),
    )
    .toBe(1);
  const requests = await page.evaluate(
    () => (window as unknown as Harness).__frameRequests,
  );
  expect(requests[0]?.url).toMatch(/\/messages/);
  expect(JSON.parse(requests[0]!.body)).toMatchObject({
    facilitatorRequested: false,
    requestKind: null,
  });
});

for (const version of [1, 2] as const) {
  test(`[ACTIVE-071] pending anchored GET with Room head source version ${version}`, async ({
    page,
  }) => {
    await setup(page, "matching");
    await expect
      .poll(() =>
        page.evaluate(
          () => typeof (window as unknown as Harness).__memoryRelease,
        ),
      )
      .toBe("function");
    await page.evaluate(
      (version) => (window as unknown as Harness).__setHeadVersion(version),
      version,
    );
    await page.evaluate(() =>
      (window as unknown as Harness).__roomHook.automatic(),
    );
    await expect
      .poll(() =>
        page.evaluate(
          () => (window as unknown as Harness).__roomHook.room.roomVersion,
        ),
      )
      .toBe(9);
    expect(
      await page.evaluate(
        () =>
          (window as unknown as Harness).__roomHook.room.sharedFrame
            .memorySources[0]?.sourceVersion,
      ),
    ).toBe(version);
    await expect(page.getByText("A shared summary is ready.")).toHaveCount(0);
    await releaseMemory(page);
    if (version === 1) {
      await expect(page.getByText("A shared summary is ready.")).toBeVisible();
      await assertDraft(page);
    } else {
      await assertHeld(page);
      await refreshHead(page);
      await assertHeld(page);
    }
  });
}

test("[ACTIVE-071] confirmed Memory command waits for anchored readback with Frame and Guide held", async ({
  page,
}) => {
  await setup(page, "command");
  await releaseMemory(page);
  await expect(page.getByText("A shared summary is ready.")).toBeVisible();
  await expect(page.getByText("FICTIONAL GUIDE CONTENT")).toBeVisible();
  await page.getByRole("button", { name: "Open shared summary" }).click();
  await expect(
    page.getByText("FICTIONAL MEMORY DERIVED SUMMARY"),
  ).toBeVisible();
  await page.getByRole("button", { name: "Open Room tools" }).click();
  await page.getByRole("tab", { name: "Context" }).click();
  await page
    .locator("summary")
    .filter({ hasText: /^Shared memory$/ })
    .click();
  await page.getByTestId("shared-memory-panel").locator("summary").click();
  await page.getByRole("button", { name: "Withdraw future use" }).click();
  await expect
    .poll(() =>
      page.evaluate(() => (window as unknown as Harness).__memoryReads),
    )
    .toBe(2);
  const writes = await page.evaluate(
    () => (window as unknown as Harness).__memoryWrites,
  );
  expect(writes).toHaveLength(1);
  expect(writes[0]?.key).toBeTruthy();
  expect(JSON.parse(writes[0]!.body)).toEqual({ expectedItemVersion: 1 });
  await expect(page.getByText("A shared summary is ready.")).toHaveCount(0);
  await expect(
    page.getByText("FICTIONAL MEMORY DERIVED SUMMARY"),
  ).not.toBeVisible();
  await expect(page.getByText("FICTIONAL GUIDE CONTENT")).not.toBeVisible();
  await expect(
    page.getByText("FICTIONAL COMMAND RESPONSE CANARY"),
  ).not.toBeVisible();
  await expect(
    page.getByText(
      "Future shared use stopped. Prior human exposure and historical receipts are not represented as erased.",
    ),
  ).toHaveCount(0);
  await assertDraft(page);
});
