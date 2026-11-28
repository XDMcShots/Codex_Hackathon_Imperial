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
import { SafetyPanel } from "@/features/safety/safety-panel";
const actor="00000000-0000-4000-8000-000000000001",caseId="00000000-0000-4000-8000-000000000002",checkId="00000000-0000-4000-8000-000000000003",newCheckId="00000000-0000-4000-8000-000000000004",receiptId="00000000-0000-4000-8000-000000000005";
const base={caseId,caseVersion:4,neutralTopic:"Fictional",sharedCopy:null,privacyBoundary:"Only you",limitations:[]};
const initial={...base,state:"private_check",check:{id:checkId,version:1},availableActions:["activate_hold","dismiss"]};
const ordinary={...base,state:"ordinary_flow",check:null,availableActions:["open_private_check"]};
const renewed={...initial,check:{id:newCheckId,version:1}};
const held={...base,caseVersion:5,state:"safety_hold",check:null,sharedCopy:"Shared activity has stopped.",availableActions:["open_private_continuation"]};
const receipt=(commandType,targetId,resultingVersion)=>({operationId:receiptId,commandType,targetId,resultingVersion,idempotencyStatus:"created",committedAt:"2026-10-29T00:00:00.000Z"});
window.__requests=[];window.__changes=[];window.__denials=0;window.__parentMounted=true;window.__dismissMode="pending";window.__stopMode="success";window.__readMode="ordinary";window.__actor=actor;window.__initialDismissOnly=false;window.__stopCount=0;
window.fetch=(url,init)=>{
 const body=init?.body?JSON.parse(init.body):null;
 const item={url:String(url),method:init?.method??"GET",body,actor:new Headers(init?.headers).get("X-Emorapy-Expected-Principal"),key:new Headers(init?.headers).get("Idempotency-Key")};
 window.__requests.push(item);
 if(item.method==="GET") {
   if(window.__readMode==="failure") return Promise.resolve(Response.json({error:{code:"internal_failure"}},{status:500}));
   const data=window.__readMode==="same-check-new-case"?{...initial,caseVersion:5}:window.__readMode==="dismiss-only"?{...initial,caseVersion:5,availableActions:["dismiss"]}:window.__readMode==="wrong-case"?{...ordinary,caseId:newCheckId}:window.__readMode==="old-case"?{...initial,caseVersion:3}:window.__readMode==="old-check"?{...initial,check:{id:checkId,version:1}}:window.__readMode==="null-check"?{...initial,check:null}:ordinary;
   return Promise.resolve(Response.json({data}));
 }
 if(body?.action==="dismiss") {
   if(window.__dismissMode==="unknown") return Promise.resolve(Response.json({error:{code:"internal_failure",message:"Fictional failure."}},{status:500}));
   return new Promise(resolve=>{window.__releaseDismiss=(status)=>resolve(status===401?new Response(null,{status:401}):status===500?Response.json({error:{code:"internal_failure",message:"Fictional delayed failure."}},{status:500}):Response.json({data:ordinary,receipt:receipt("safety_check.dismiss",checkId,2)}));});
 }
 if(body?.action==="activate_hold") {
   window.__stopCount++;
   if(window.__stopMode==="stale" && window.__stopCount===1) return Promise.resolve(Response.json({error:{code:"stale_version",message:"This item changed. Refresh it before continuing."}},{status:409}));
   if(window.__stopMode==="stale-then-unknown") return Promise.resolve(window.__stopCount===1?Response.json({error:{code:"stale_version"}},{status:409}):Response.json({error:{code:"internal_failure"}},{status:500}));
   if(window.__stopMode==="stale-twice") return Promise.resolve(Response.json({error:{code:"stale_version"}},{status:409}));
   if(window.__stopMode==="unknown") return Promise.resolve(Response.json({error:{code:"internal_failure",message:"Fictional failure."}},{status:500}));
   const id=item.url.includes(newCheckId)?newCheckId:checkId;
   if(window.__stopMode==="mismatch") return Promise.resolve(Response.json({data:held,receipt:receipt("safety_check.dismiss",id,2)}));
   if(window.__stopMode==="wrong-target") return Promise.resolve(Response.json({data:held,receipt:receipt("safety_hold.activate",newCheckId,2)}));
   if(window.__stopMode==="wrong-version") return Promise.resolve(Response.json({data:held,receipt:receipt("safety_hold.activate",id,3)}));
   if(window.__stopMode==="wrong-case") return Promise.resolve(Response.json({data:{...held,caseId:newCheckId},receipt:receipt("safety_hold.activate",id,2)}));
   if(window.__stopMode==="accepted") return Promise.resolve(Response.json({data:held,receipt:receipt("safety_hold.activate",id,2)},{status:202}));
   return Promise.resolve(Response.json({data:held,receipt:receipt("safety_hold.activate",id,2)}));
 }
 if(item.method==="POST" && item.url.endsWith("/checks")) return Promise.resolve(Response.json({data:renewed,receipt:receipt("safety_check.open",newCheckId,1)}));
 throw new Error("Unexpected request " + item.method + " " + item.url);
};
const root=createRoot(document.getElementById("root"));
window.__mount=()=>{if(window.__readMode==="old-check")initial.check.version=2;if(window.__initialDismissOnly)initial.availableActions=["dismiss"];root.render(<SafetyPanel initialSafety={initial} actorUserId={window.__actor} onSafetyChange={(next)=>{window.__changes.push(next.state);document.getElementById("state").textContent=next.state;}} onSessionDenied={()=>{if(window.__parentMounted)window.__denials++;}}/>);};
window.__unmountPanel=()=>root.render(<p>Panel closed</p>);
window.__unmount=()=>{window.__parentMounted=false;root.render(<p>Replacement page</p>);};
`;

const plugin = {
  name: "safety-css",
  setup(build: Plugin) {
    build.onResolve({ filter: /\.css$/ }, ({ path: name }) => ({
      path: name,
      namespace: "css",
    }));
    build.onLoad({ filter: /.*/, namespace: "css" }, () => ({
      contents: "export default new Proxy({}, {get: (_, key) => String(key)});",
      loader: "js",
    }));
  },
};
type Request = {
  url: string;
  method: string;
  body: { action?: string } | null;
  actor: string;
  key: string;
};
type Harness = {
  __mount(): void;
  __unmount(): void;
  __unmountPanel(): void;
  __releaseDismiss(status: number): void;
  __dismissMode: string;
  __stopMode: string;
  __readMode: string;
  __actor: string | null;
  __initialDismissOnly: boolean;
  __requests: Request[];
  __changes: string[];
  __denials: number;
};
async function setup(
  page: Page,
  dismissMode = "pending",
  stopMode = "success",
  readMode = "ordinary",
  actorMissing = false,
  initialDismissOnly = false,
) {
  const result = await esbuild.build({
    stdin: {
      contents: fixture,
      resolveDir: process.cwd(),
      sourcefile: "safety-fixture.tsx",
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
  await page.route("https://safety.fixture.test/", (route) =>
    route.fulfill({
      status: 200,
      contentType: "text/html",
      body: '<!doctype html><html><body><p id="state"></p><div id="root"></div></body></html>',
    }),
  );
  await page.goto("https://safety.fixture.test/");
  await page.addScriptTag({ content: result.outputFiles[0]!.text });
  await page.evaluate(
    ({ dismissMode, stopMode, readMode, actorMissing, initialDismissOnly }) => {
      const w = window as unknown as Harness;
      w.__dismissMode = dismissMode;
      w.__stopMode = stopMode;
      w.__readMode = readMode;
      if (actorMissing) w.__actor = null;
      w.__initialDismissOnly = initialDismissOnly;
      w.__mount();
    },
    { dismissMode, stopMode, readMode, actorMissing, initialDismissOnly },
  );
  await page
    .getByText("Private support and shared safety", { exact: true })
    .click();
  if (!initialDismissOnly)
    await expect(
      page.getByRole("button", { name: "Stop shared activity" }),
    ).toBeEnabled();
  return result.outputFiles[0]!.text;
}
async function requests(page: Page) {
  return page.evaluate(() => (window as unknown as Harness).__requests);
}
async function dismiss(page: Page) {
  await page.getByRole("button", { name: "Dismiss private check" }).click();
  await expect
    .poll(() =>
      requests(page).then(
        (items) => items.filter((x) => x.body?.action === "dismiss").length,
      ),
    )
    .toBe(1);
}

for (const action of ["Stop shared activity", "Dismiss private check"] as const)
  test(`[ACTIVE-088] ${action} with no mounted actor denies the session without dispatch`, async ({
    page,
  }) => {
    await setup(page, "pending", "success", "ordinary", true);
    await page.getByRole("button", { name: action }).click();
    await expect
      .poll(() => page.evaluate(() => (window as unknown as Harness).__denials))
      .toBe(1);
    expect(await requests(page)).toEqual([]);
    expect(
      await page.evaluate(() => (window as unknown as Harness).__changes),
    ).toEqual([]);
  });

test("[ACTIVE-088] a pending dismissal does not block an explicit Stop or let its late success undo the hold", async ({
  page,
}) => {
  await setup(page);
  await dismiss(page);
  const stop = page.getByRole("button", { name: "Stop shared activity" });
  await expect(stop).toBeEnabled();
  await stop.click();
  await expect
    .poll(() => page.evaluate(() => (window as unknown as Harness).__changes))
    .toContain("safety_hold");
  const before = await requests(page);
  expect(before.filter((x) => x.body?.action === "activate_hold")).toHaveLength(
    1,
  );
  expect(before[0]!.actor).toBe(before[1]!.actor);
  expect(before[0]!.key).not.toBe(before[1]!.key);
  await page.evaluate(() =>
    (window as unknown as Harness).__releaseDismiss(200),
  );
  await expect
    .poll(() => page.evaluate(() => (window as unknown as Harness).__changes))
    .toEqual(["safety_hold"]);
  expect(await requests(page)).toHaveLength(2);
});

test("[ACTIVE-088] a failed dismissal does not auto-send Stop and an explicit Stop stays separate", async ({
  page,
}) => {
  await setup(page, "unknown");
  await dismiss(page);
  await expect(
    page.getByRole("button", { name: "Stop shared activity" }),
  ).toBeEnabled();
  expect(await requests(page)).toHaveLength(1);
  await page.getByRole("button", { name: "Stop shared activity" }).click();
  await expect
    .poll(() => page.evaluate(() => (window as unknown as Harness).__changes))
    .toContain("safety_hold");
  const sent = await requests(page);
  expect(sent.map((x) => x.body?.action)).toEqual(["dismiss", "activate_hold"]);
  expect(sent[0]!.key).not.toBe(sent[1]!.key);
});

test("[ACTIVE-088] Stop conflict requires explicit current check and another explicit Stop", async ({
  page,
}) => {
  await setup(page, "unknown", "stale");
  await dismiss(page);
  await page.getByRole("button", { name: "Stop shared activity" }).click();
  await expect(
    page.getByText(
      "The stop request could not be confirmed. Shared activity may already have stopped or may still stop.",
      { exact: true },
    ),
  ).toBeVisible();
  expect((await requests(page)).filter((x) => x.method === "GET")).toHaveLength(
    0,
  );
  await page
    .getByRole("button", { name: "Check current safety status" })
    .click();
  await expect(
    page.getByRole("button", { name: "Open private check" }),
  ).toBeVisible();
  expect(
    (await requests(page)).filter((x) => x.body?.action === "activate_hold"),
  ).toHaveLength(1);
  await page.getByRole("button", { name: "Open private check" }).click();
  await page.getByRole("button", { name: "Stop shared activity" }).click();
  await expect
    .poll(() => page.evaluate(() => (window as unknown as Harness).__changes))
    .toContain("safety_hold");
  expect(
    (await requests(page)).filter((x) => x.body?.action === "activate_hold"),
  ).toHaveLength(2);
});

test("[ACTIVE-088] synthetic pre-admission 409 stays unconfirmed through explicit revalidation and a second unknown Stop", async ({
  page,
}) => {
  await setup(page, "unknown", "stale-then-unknown", "same-check-new-case");
  await dismiss(page);
  await page.getByRole("button", { name: "Stop shared activity" }).click();
  const warning = page.getByText(
    "The stop request could not be confirmed. Shared activity may already have stopped or may still stop.",
    { exact: true },
  );
  await expect(warning).toBeVisible();
  expect(
    (await requests(page)).filter((x) => x.body?.action === "activate_hold"),
  ).toHaveLength(1);
  expect((await requests(page)).filter((x) => x.method === "GET")).toHaveLength(
    0,
  );
  await page
    .getByRole("button", { name: "Check current safety status" })
    .click();
  await expect
    .poll(() =>
      requests(page).then(
        (items) => items.filter((x) => x.method === "GET").length,
      ),
    )
    .toBe(1);
  await expect(warning).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Dismiss private check" }),
  ).toBeDisabled();
  const stop = page.getByRole("button", { name: "Stop shared activity" });
  await expect(stop).toBeEnabled();
  expect(
    (await requests(page)).filter((x) => x.body?.action === "activate_hold"),
  ).toHaveLength(1);
  await stop.click();
  await expect
    .poll(() =>
      requests(page).then(
        (items) =>
          items.filter((x) => x.body?.action === "activate_hold").length,
      ),
    )
    .toBe(2);
  await expect(warning).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Dismiss private check" }),
  ).toBeDisabled();
  expect((await requests(page)).filter((x) => x.method === "GET")).toHaveLength(
    1,
  );
  expect(
    await page.evaluate(() => (window as unknown as Harness).__changes),
  ).not.toContain("safety_hold");
});

test("[ACTIVE-088] two unconfirmed Stop conflicts retain both attempts and require reload", async ({
  page,
}) => {
  await setup(page, "unknown", "stale-twice", "same-check-new-case");
  await dismiss(page);
  await page.getByRole("button", { name: "Stop shared activity" }).click();
  await expect(
    page.getByRole("button", { name: "Check current safety status" }),
  ).toBeVisible();
  expect(
    (await requests(page)).filter((x) => x.body?.action === "activate_hold"),
  ).toHaveLength(1);
  expect((await requests(page)).filter((x) => x.method === "GET")).toHaveLength(
    0,
  );
  await page
    .getByRole("button", { name: "Check current safety status" })
    .click();
  await expect(
    page.getByRole("button", { name: "Stop shared activity" }),
  ).toBeEnabled();
  await expect(
    page.getByRole("button", { name: "Dismiss private check" }),
  ).toBeDisabled();
  await page.getByRole("button", { name: "Stop shared activity" }).click();
  await expect(
    page.getByRole("button", { name: "Check current safety status" }),
  ).toBeVisible();
  expect(
    (await requests(page)).filter((x) => x.body?.action === "activate_hold"),
  ).toHaveLength(2);
  await page
    .getByRole("button", { name: "Check current safety status" })
    .click();
  await expect
    .poll(() =>
      requests(page).then(
        (items) => items.filter((x) => x.method === "GET").length,
      ),
    )
    .toBe(2);
  await expect(
    page.getByRole("button", { name: "Stop shared activity" }),
  ).toBeDisabled();
  await expect(
    page.getByRole("button", { name: "Dismiss private check" }),
  ).toBeDisabled();
  await expect(
    page.getByText(/reload.*(?:does not cancel|doesn't cancel)/i),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Reload safety status" }),
  ).toBeVisible();
  const attempts = (await requests(page)).filter(
    (x) => x.body?.action === "activate_hold",
  );
  expect(attempts).toHaveLength(2);
  expect(attempts[0]!.key).not.toBe(attempts[1]!.key);
  expect(attempts[0]!.actor).toBe(attempts[1]!.actor);
  expect(attempts[0]!.body).toMatchObject({
    action: "activate_hold",
    expectedCaseVersion: 4,
    expectedCheckVersion: 1,
  });
  expect(attempts[1]!.body).toMatchObject({
    action: "activate_hold",
    expectedCaseVersion: 5,
    expectedCheckVersion: 1,
  });
});

test("[ACTIVE-088] a dismiss-only revalidation does not offer dismissal while Stop is unconfirmed", async ({
  page,
}) => {
  await setup(page, "unknown", "stale", "dismiss-only");
  await dismiss(page);
  await page.getByRole("button", { name: "Stop shared activity" }).click();
  await page
    .getByRole("button", { name: "Check current safety status" })
    .click();
  await expect
    .poll(() =>
      requests(page).then(
        (items) => items.filter((item) => item.method === "GET").length,
      ),
    )
    .toBe(1);
  await expect(
    page.getByRole("button", { name: "Dismiss private check" }),
  ).toBeDisabled();
  await expect(
    page.getByText(
      "Dismissal is temporarily unavailable while a stop request remains unconfirmed.",
    ),
  ).toBeVisible();
  await expect(
    page.getByText("You can still dismiss this check privately."),
  ).toHaveCount(0);
  expect(
    (await requests(page)).filter((item) => item.method === "POST"),
  ).toHaveLength(2);
});

test("[ACTIVE-088] a normal dismiss-only private check remains dismissible", async ({
  page,
}) => {
  await setup(page, "pending", "success", "ordinary", false, true);
  await expect(
    page.getByText("You can still dismiss this check privately."),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Dismiss private check" }),
  ).toBeEnabled();
  await expect(
    page.getByRole("button", { name: "Stop shared activity" }),
  ).toHaveCount(0);
  expect(await requests(page)).toHaveLength(0);
});

for (const mode of [
  "failure",
  "wrong-case",
  "old-case",
  "old-check",
  "null-check",
] as const)
  test(`[ACTIVE-088] ${mode} revalidation cannot release a Stop conflict`, async ({
    page,
  }) => {
    await setup(page, "unknown", "stale", mode);
    await dismiss(page);
    await page.getByRole("button", { name: "Stop shared activity" }).click();
    const conflict = page.getByText(
      "The stop request could not be confirmed. Shared activity may already have stopped or may still stop.",
      { exact: true },
    );
    await expect(conflict).toBeVisible();
    await page
      .getByRole("button", { name: "Check current safety status" })
      .click();
    await expect(
      page.getByText(
        "The current safety status could not be checked. Try again or reload.",
        { exact: true },
      ),
    ).toBeVisible();
    await expect(conflict).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Stop shared activity" }),
    ).toBeDisabled();
    await expect(
      page.getByRole("button", { name: "Check current safety status" }),
    ).toBeEnabled();
    expect(
      await page.evaluate(() => (window as unknown as Harness).__changes),
    ).toEqual([]);
    expect(
      (await requests(page)).filter((x) => x.method === "GET"),
    ).toHaveLength(1);
    expect(
      (await requests(page)).filter((x) => x.body?.action === "activate_hold"),
    ).toHaveLength(1);
  });

test("[ACTIVE-088] explicit reload after unknown Stop does not automatically resend", async ({
  page,
}) => {
  const script = await setup(page, "unknown", "unknown");
  await dismiss(page);
  await page.getByRole("button", { name: "Stop shared activity" }).click();
  await expect(
    page.getByText(/^The stop request could not be confirmed\./),
  ).toBeVisible();
  const before = await requests(page);
  expect(before.filter((x) => x.body?.action === "activate_hold")).toHaveLength(
    1,
  );
  const reload = page.waitForEvent("load");
  await page.getByRole("button", { name: "Reload safety status" }).click();
  await reload;
  await page.addScriptTag({ content: script });
  await page.evaluate(() => (window as unknown as Harness).__mount());
  await expect.poll(() => requests(page)).toEqual([]);
});

for (const mode of ["mounted", "panel-only", "unmounted"] as const)
  test(`[ACTIVE-088] late dismissal 401 after ${mode} preserves its parent session boundary`, async ({
    page,
  }) => {
    await setup(page);
    await dismiss(page);
    if (mode === "panel-only")
      await page.evaluate(() =>
        (window as unknown as Harness).__unmountPanel(),
      );
    if (mode === "unmounted")
      await page.evaluate(() => (window as unknown as Harness).__unmount());
    await page.evaluate(() =>
      (window as unknown as Harness).__releaseDismiss(401),
    );
    await expect
      .poll(() => page.evaluate(() => (window as unknown as Harness).__denials))
      .toBe(mode === "unmounted" ? 0 : 1);
  });

for (const mode of [
  "unknown",
  "mismatch",
  "wrong-target",
  "wrong-version",
  "wrong-case",
  "accepted",
] as const)
  test(`[ACTIVE-088] ${mode} Stop response does not claim a hold or rejection`, async ({
    page,
  }) => {
    await setup(page, "unknown", mode);
    await dismiss(page);
    await page.getByRole("button", { name: "Stop shared activity" }).click();
    await expect(
      page.getByText(/^The stop request could not be confirmed\./),
    ).toBeVisible();
    await expect(
      page.getByText(
        "Shared activity was not stopped. Check the current status before deciding again.",
        { exact: true },
      ),
    ).toHaveCount(0);
    expect(
      await page.evaluate(() => (window as unknown as Harness).__changes),
    ).not.toContain("safety_hold");
    expect(
      (await requests(page)).filter((x) => x.body?.action === "activate_hold"),
    ).toHaveLength(1);
    expect(
      (await requests(page)).filter((x) => x.method === "GET"),
    ).toHaveLength(0);
  });

test("[ACTIVE-088] a late dismissal 401 after a Stop confirmation still reaches the current parent", async ({
  page,
}) => {
  await setup(page);
  await dismiss(page);
  await page.getByRole("button", { name: "Stop shared activity" }).click();
  await expect
    .poll(() => page.evaluate(() => (window as unknown as Harness).__changes))
    .toContain("safety_hold");
  await page.evaluate(() =>
    (window as unknown as Harness).__releaseDismiss(401),
  );
  await expect
    .poll(() => page.evaluate(() => (window as unknown as Harness).__denials))
    .toBe(1);
});

test("[ACTIVE-088] revalidation keeps an unresolved dismissal guarded when the same check remains", async ({
  page,
}) => {
  await setup(page, "pending", "stale");
  await page.evaluate(() => {
    (window as unknown as Harness).__readMode = "same-check-new-case";
  });
  await dismiss(page);
  await page.getByRole("button", { name: "Stop shared activity" }).click();
  await expect(
    page.getByText(
      "The stop request could not be confirmed. Shared activity may already have stopped or may still stop.",
      { exact: true },
    ),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Check current safety status" })
    .click();
  await expect
    .poll(() => page.evaluate(() => (window as unknown as Harness).__changes))
    .toContain("private_check");
  await page.evaluate(() =>
    (window as unknown as Harness).__releaseDismiss(500),
  );
  await expect(
    page.getByRole("button", { name: "Dismiss private check" }),
  ).toBeDisabled();
  await expect(
    page.getByText(/dismissal.*(unconfirmed|could not be confirmed)/i),
  ).toBeVisible();
  expect(
    (await requests(page)).filter((x) => x.body?.action === "dismiss"),
  ).toHaveLength(1);
  await expect(
    page.getByRole("button", { name: "Stop shared activity" }),
  ).toBeEnabled();
});

test("[ACTIVE-088] two same-tick explicit Stop events dispatch only one command", async ({
  page,
}) => {
  await setup(page);
  await dismiss(page);
  await expect(
    page.getByRole("button", { name: "Stop shared activity" }),
  ).toBeEnabled();
  await page.evaluate(() => {
    const button = [...document.querySelectorAll("button")].find(
      (x) => x.textContent === "Stop shared activity",
    );
    if (!button) throw new Error("Stop button missing");
    button.click();
    button.click();
  });
  await expect
    .poll(() =>
      requests(page).then(
        (items) =>
          items.filter((x) => x.body?.action === "activate_hold").length,
      ),
    )
    .toBe(1);
});
