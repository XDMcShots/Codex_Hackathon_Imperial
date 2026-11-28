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
const actor = "00000000-0000-4000-8000-000000000001";
const roomA = "00000000-0000-4000-8000-000000000002";
const roomB = "00000000-0000-4000-8000-000000000003";
const fixture = String.raw`
import React from "react";
import { createRoot } from "react-dom/client";
import { RoomArchiveButton, useRoomArchiveController } from "@/features/room/room-archive-button";
const actor="${actor}", roomA="${roomA}", roomB="${roomB}";
window.__requests=[];window.__mode="headers";window.__refreshes=0;
window.fetch=(url,init)=>{
 const request={url:String(url),method:init?.method,actor:new Headers(init?.headers).get("X-Emorapy-Expected-Principal"),body:init?.body};
 window.__requests.push(request);
 const roomId=request.url.includes(roomA)?roomA:roomB;
 const result={data:{roomId,version:1,archivedAt:"2026-01-01T00:00:00.000Z"}};
 if(roomId===roomB)return Promise.resolve(Response.json(result));
 if(window.__mode==="429")return Promise.resolve(Response.json({error:{message:"Fictional intermediary response"}},{status:429}));
 if(window.__mode==="403")return Promise.resolve(Response.json({error:{message:"Fictional action denial"}},{status:403}));
 if(window.__mode==="body") return Promise.resolve(new Response(new ReadableStream({start(controller){window.__releaseBody=()=>{controller.enqueue(new TextEncoder().encode(JSON.stringify(result)));controller.close();};}}),{status:200,headers:{"Content-Type":"application/json"}}));
 return new Promise(resolve=>{window.__releaseHeaders=(status)=>resolve(status===401?new Response(null,{status:401}):Response.json(result));});
};
function ArchiveView({deny}){
 const rooms=[{roomId:roomA,archiveVersion:0,archivedAt:null},{roomId:roomB,archiveVersion:0,archivedAt:null}];
 const archive=useRoomArchiveController(actor,rooms,deny);
 return <><label>Draft<input defaultValue="Fictional unsent Room draft"/></label>{rooms.map(room=><section key={room.roomId} aria-label={room.roomId===roomA?"Room A":"Room B"}><RoomArchiveButton archived={false} actorUserId={actor} reloadRisk="room" state={archive.stateFor(room.roomId)} onChange={()=>void archive.changeArchivePreference(room.roomId,false,0)}/></section>)}</>;
}
function Harness(){
 const [denied,setDenied]=React.useState(false),[mounted,setMounted]=React.useState(true);
 if(denied)return <p role="alert">Fictional session denied</p>;
 return <><button onClick={()=>setMounted(false)}>Replace archive view</button>{mounted?<ArchiveView deny={()=>setDenied(true)}/>:<p>Replacement view</p>}</>;
}
createRoot(document.getElementById("root")).render(<Harness/>);
`;
const plugin = {
  name: "room-archive-pending-fixture",
  setup(build: Plugin) {
    build.onResolve({ filter: /\.css$/ }, ({ path: name }) => ({
      path: name,
      namespace: "css",
    }));
    build.onLoad({ filter: /.*/, namespace: "css" }, () => ({
      contents: "export default new Proxy({}, {get: (_, key) => String(key)});",
      loader: "js",
    }));
    build.onResolve({ filter: /^next\/navigation$/ }, ({ path: name }) => ({
      path: name,
      namespace: "navigation",
    }));
    build.onLoad({ filter: /.*/, namespace: "navigation" }, () => ({
      contents:
        "export function useRouter(){return {refresh(){window.__refreshes++}}}",
      loader: "js",
    }));
  },
};
async function bundle() {
  const result = await esbuild.build({
    stdin: {
      contents: fixture,
      resolveDir: process.cwd(),
      sourcefile: "archive-pending.fixture.tsx",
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
  return result.outputFiles[0]!.text;
}
type Harness = {
  __mode: string;
  __requests: Array<{
    url: string;
    method: string;
    actor: string;
    body: string;
  }>;
  __refreshes: number;
  __releaseHeaders(status: number): void;
  __releaseBody(): void;
};
async function setup(page: Page, mode: "headers" | "body" | "429" | "403") {
  const script = await bundle();
  await page.clock.install();
  await page.route("https://archive-pending.fixture.test/", (route) =>
    route.fulfill({
      status: 200,
      contentType: "text/html",
      body: '<!doctype html><html><body><div id="root"></div></body></html>',
    }),
  );
  await page.goto("https://archive-pending.fixture.test/");
  await page.addScriptTag({ content: script });
  await page.evaluate((mode) => {
    (window as unknown as Harness).__mode = mode;
  }, mode);
}

test("[ACTIVE-090] controlled 429 cannot establish that the archive did not commit", async ({
  page,
}) => {
  await setup(page, "429");
  const room = page.getByRole("region", { name: "Room A" });
  await room.getByRole("button", { name: "Archive for me" }).click();
  await expect(room.getByText(/change could not be confirmed/i)).toBeVisible();
  await expect(
    room.getByRole("button", { name: "Reload Room list" }),
  ).toBeVisible();
  await expect(
    room.getByRole("button", { name: "Archive for me" }),
  ).toBeDisabled();
  expect(
    await page.evaluate(() => (window as unknown as Harness).__requests),
  ).toHaveLength(1);
});

test("[ACTIVE-090] a controlled 403 remains a local archive error", async ({
  page,
}) => {
  await setup(page, "403");
  const room = page.getByRole("region", { name: "Room A" });
  await room.getByRole("button", { name: "Archive for me" }).click();
  await expect(
    room.getByText("The Room list changed. Refresh and try again."),
  ).toBeVisible();
  await expect(
    room.getByRole("button", { name: "Archive for me" }),
  ).toBeEnabled();
  await expect(
    room.getByRole("button", { name: "Reload Room list" }),
  ).toHaveCount(0);
});

for (const mode of ["headers", "body"] as const) {
  test(`[ACTIVE-090] controlled archive ${mode} deadline holds one Room and ignores late 200`, async ({
    page,
  }) => {
    await setup(page, mode);
    const a = page.getByRole("region", { name: "Room A" });
    const b = page.getByRole("region", { name: "Room B" });
    await a.getByRole("button", { name: "Archive for me" }).click();
    await expect(a.getByRole("button", { name: "Saving…" })).toBeDisabled();
    await page.clock.fastForward(10_001);
    await expect(a.getByText(/change could not be confirmed/i)).toBeVisible();
    await expect(
      a.getByRole("button", { name: "Reload Room list" }),
    ).toBeVisible();
    await expect(
      a.getByText("The earlier request may still complete after you reload."),
    ).toBeVisible();
    await expect(
      a.getByRole("button", { name: "Archive for me" }),
    ).toBeDisabled();
    await expect(
      a.getByText(/unsaved room tool drafts may be lost/i),
    ).toBeVisible();
    await page.clock.fastForward(120_000);
    expect(
      await page.evaluate(() => (window as unknown as Harness).__requests),
    ).toHaveLength(1);
    await expect(page.getByLabel("Draft")).toHaveValue(
      "Fictional unsent Room draft",
    );
    await expect(
      b.getByRole("button", { name: "Archive for me" }),
    ).toBeEnabled();
    await b.getByRole("button", { name: "Archive for me" }).click();
    await expect(b.getByText(/change was saved.*waiting/i)).toBeVisible();
    const requests = await page.evaluate(
      () => (window as unknown as Harness).__requests,
    );
    expect(requests).toHaveLength(2);
    expect(requests.map((x) => x.actor)).toEqual([actor, actor]);
    expect(requests[0]?.url).toBe(`/api/rooms/${roomA}/preferences`);
    expect(requests[1]?.url).toBe(`/api/rooms/${roomB}/preferences`);
    expect(requests.map((x) => JSON.parse(x.body))).toEqual([
      { archived: true, expectedVersion: 0 },
      { archived: true, expectedVersion: 0 },
    ]);
    expect(
      await page.evaluate(() => (window as unknown as Harness).__refreshes),
    ).toBe(1);
    await page.evaluate(async (mode) => {
      const w = window as unknown as Harness;
      if (mode === "body") w.__releaseBody();
      else w.__releaseHeaders(200);
      await new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      );
    }, mode);
    await expect(a.getByText(/change could not be confirmed/i)).toBeVisible();
    await expect(
      a.getByRole("button", { name: "Archive for me" }),
    ).toBeDisabled();
    expect(
      await page.evaluate(() => (window as unknown as Harness).__requests),
    ).toHaveLength(2);
    expect(
      await page.evaluate(() => (window as unknown as Harness).__refreshes),
    ).toBe(1);
  });
}

test("[ACTIVE-090] a held archive 401 after deadline reaches its still-mounted session boundary", async ({
  page,
}) => {
  await setup(page, "headers");
  await page
    .getByRole("region", { name: "Room A" })
    .getByRole("button", { name: "Archive for me" })
    .click();
  await page.clock.fastForward(10_001);
  await expect(
    page.getByRole("button", { name: "Reload Room list" }),
  ).toBeVisible();
  await page.evaluate(() =>
    (window as unknown as Harness).__releaseHeaders(401),
  );
  await expect(page.getByRole("alert")).toHaveText("Fictional session denied");
  const requests = await page.evaluate(
    () => (window as unknown as Harness).__requests,
  );
  expect(requests).toHaveLength(1);
  expect(requests[0]?.actor).toBe(actor);
});

for (const status of [200, 401] as const)
  test(`[ACTIVE-090] a held archive ${status} cannot affect a replacement view after unmount`, async ({
    page,
  }) => {
    await setup(page, "headers");
    await page
      .getByRole("region", { name: "Room A" })
      .getByRole("button", { name: "Archive for me" })
      .click();
    await page.getByRole("button", { name: "Replace archive view" }).click();
    await expect(page.getByText("Replacement view")).toBeVisible();
    await page.evaluate(async (status) => {
      (window as unknown as Harness).__releaseHeaders(status);
      await new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      );
    }, status);
    await expect(page.getByText("Replacement view")).toBeVisible();
    await expect(page.getByRole("alert")).toHaveCount(0);
    expect(
      await page.evaluate(() => (window as unknown as Harness).__requests),
    ).toHaveLength(1);
    expect(
      await page.evaluate(() => (window as unknown as Harness).__refreshes),
    ).toBe(0);
  });
