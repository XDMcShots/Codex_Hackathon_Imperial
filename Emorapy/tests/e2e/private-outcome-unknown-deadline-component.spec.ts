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
const actor = "00000000-0000-4000-8000-000000000001";
const fixture = String.raw`
import React from "react";
import { createRoot } from "react-dom/client";
import { PrivateOutcome } from "@/features/outcome/private-outcome";
const actor="${actor}",caseId="00000000-0000-4000-8000-000000000002",outcomeId="00000000-0000-4000-8000-000000000003";
const answers={feltHeard:"yes",accurateRepresentation:"yes",agreementRealistic:"yes",activityEffect:"helped",communicationBehavior:"yes",privateReflection:"Fictional private A",shareableInsightDraft:null,privateSupportRequested:false};
const outcome={caseId,outcomeId,version:1,status:"draft",neutralTopic:"Fictional Case",promptSchemaVersion:"private_outcome_v1",source:null,completionReport:null,answers,submittedAt:null,skippedAt:null,privacyBoundary:"Only you",availableActions:["save_outcome","submit_outcome","skip_outcome"]};
const learning={caseId,sourceOutcomeId:outcomeId,sourceOutcomeVersion:1,eligibility:"unavailable",proposal:null,memory:null,latestRun:null,privacyBoundary:"Only you",availableActions:[]};
window.__mode="headers";window.__requests=[];window.__invalidations=0;window.__released=false;
window.fetch=(url,init)=>{
 const request={url:String(url),method:init?.method??"GET",actor:new Headers(init?.headers).get("X-Emorapy-Expected-Principal"),key:new Headers(init?.headers).get("Idempotency-Key"),body:init?.body};window.__requests.push(request);
 if(request.method!=="POST") {
  const endpoint=request.url.endsWith("/outcome")?"outcome":request.url.endsWith("/learning")?"learning":"other";
  const data=endpoint==="learning"?learning:window.__savedOutcome;
  if(window.__mode==="partial-projection") return Promise.resolve(Response.json({error:{code:"internal_failure"}},{status:503}));
  if(window.__mode==="incomplete-readback" && endpoint==="outcome") {const partial={...data};delete partial.availableActions;return Promise.resolve(Response.json({data:partial}));}
  if(window.__mode==="get-"+endpoint+"-headers") return new Promise(resolve=>{window.__releaseRead=(status)=>resolve(status===401?new Response(null,{status:401}):Response.json({data}));});
  if(window.__mode==="get-"+endpoint+"-body") return Promise.resolve(new Response(new ReadableStream({start(controller){window.__releaseRead=()=>{controller.enqueue(new TextEncoder().encode(JSON.stringify({data})));controller.close();};}}),{status:200,headers:{"Content-Type":"application/json"}}));
  return Promise.resolve(Response.json({data}));
 }
 const input=JSON.parse(init.body),version=input.expectedOutcomeVersion+1,data={...outcome,version,status:input.action==="save"?"draft":"submitted",answers:input.answers};
 const receipt={operationId:"00000000-0000-4000-8000-000000000004",commandType:"outcome."+input.action,targetId:outcomeId,resultingVersion:version,idempotencyStatus:"replayed",committedAt:"2026-01-01T00:00:00.000Z"};
 window.__savedOutcome=data;
 if(window.__mode==="success" || window.__mode.startsWith("get-")) return Promise.resolve(Response.json({data,receipt}));
 if(window.__mode==="conflict") return Promise.resolve(Response.json({error:{code:"stale_version"}},{status:409}));
 if(window.__mode==="server-conflict-code") return Promise.resolve(Response.json({error:{code:"stale_version"}},{status:500}));
 if(window.__mode==="malformed") return Promise.resolve(Response.json({data,receipt:{...receipt,targetId:caseId}}));
 if(window.__mode==="partial-projection") return new Promise(resolve=>{window.__releasePartial=()=>{const partial={...data};delete partial.availableActions;resolve(Response.json({data:partial,receipt}));};});
 if(window.__mode==="partial-skip") {const partial={...outcome};delete partial.availableActions;return Promise.resolve(Response.json({data:partial,receipt}));}
 if(window.__mode==="incomplete-readback") return new Promise(resolve=>{window.__releasePartial=()=>resolve(Response.json({data,receipt}));});
 if(window.__mode==="body") return Promise.resolve(new Response(new ReadableStream({start(controller){window.__releaseBody=()=>{controller.enqueue(new TextEncoder().encode(JSON.stringify({data,receipt})));controller.close();window.__released=true;};}}),{status:200,headers:{"Content-Type":"application/json"}}));
 return new Promise(resolve=>{window.__releaseResponse=(status)=>{resolve(status===401?new Response(null,{status:401}):Response.json({data,receipt}));window.__released=true;};});
};
function Harness(){const [mounted,setMounted]=React.useState(true);window.__unmount=()=>setMounted(false);return mounted?<PrivateOutcome actorUserId={actor} initialOutcome={outcome} initialLearning={learning} initialSharedMemoryState={{status:"not_loaded"}} modelProvider="fake"/>:<p>Replacement page</p>;}
createRoot(document.getElementById("root")).render(<Harness/>);
`;
const plugin = {
  name: "controlled-outcome-unknown",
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
      sourcefile: "outcome-unknown.fixture.tsx",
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
  __invalidations: number;
  __released: boolean;
  __releaseResponse(status: number): void;
  __releaseBody(): void;
  __releasePartial(): void;
  __releaseRead(status: number): void;
  __unmount(): void;
};
async function setup(
  page: Page,
  mode: string,
  action: "save" | "submit" | "skip" = "save",
) {
  const script = await bundle();
  await page.clock.install();
  await page.route("https://outcome-unknown.fixture.test/", (route) =>
    route.fulfill({
      status: 200,
      contentType: "text/html",
      body: '<!doctype html><html><body><div id="root"></div></body></html>',
    }),
  );
  await page.goto("https://outcome-unknown.fixture.test/");
  await page.addScriptTag({ content: script });
  await expect(page.getByLabel("Private reflection · optional")).toHaveValue(
    "Fictional private A",
  );
  await page.evaluate((mode) => {
    (window as unknown as Harness).__mode = mode;
  }, mode);
  await page
    .getByRole("button", {
      name:
        action === "save"
          ? "Save private draft"
          : action === "submit"
            ? "Submit privately"
            : "Skip this follow-up",
      exact: true,
    })
    .click();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as unknown as Harness).__requests.filter(
            (x) => x.method === "POST",
          ).length,
      ),
    )
    .toBe(1);
  await page
    .getByLabel("Private reflection · optional")
    .fill("Fictional private B");
}

test("[ACTIVE-104] incomplete skip response holds changes and retains its explicit retry key", async ({
  page,
}) => {
  await setup(page, "partial-skip", "skip");
  await expect(
    page.getByText(
      "The skip could not be confirmed. It may already have happened or may still finish.",
    ),
  ).toBeVisible();
  await expect(page.getByLabel("Private reflection · optional")).toHaveValue(
    "Fictional private B",
  );
  await expect(
    page.getByRole("button", { name: "Skip this follow-up" }),
  ).toBeDisabled();
  await expect(
    page.getByRole("button", { name: "Save private draft" }),
  ).toBeDisabled();
  await page.getByRole("button", { name: "Retry same skip" }).click();
  const requests = (
    await page.evaluate(() => (window as unknown as Harness).__requests)
  ).filter((request) => request.method === "POST");
  expect(requests).toHaveLength(2);
  expect(requests[0]).toEqual(requests[1]);
});

test("[ACTIVE-104] incomplete receipt projection cannot replace the visible private view", async ({
  page,
}) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await setup(page, "partial-projection");
  await page.evaluate(() => (window as unknown as Harness).__releasePartial());
  await page.clock.runFor(100);
  expect(pageErrors).toEqual([]);
  await expect(page.getByLabel("Private reflection · optional")).toHaveValue(
    "Fictional private B",
  );
  await expect(
    page.getByRole("button", { name: "Retry same private request" }),
  ).toBeVisible();
  await page.evaluate(() => {
    (window as unknown as Harness).__mode = "success";
  });
  await page
    .getByRole("button", { name: "Retry same private request" })
    .click();
  await expect(
    page.getByText(
      "Earlier private draft was saved. Your later changes are not saved.",
    ),
  ).toBeVisible();
  const requests = (
    await page.evaluate(() => (window as unknown as Harness).__requests)
  ).filter((request) => request.method === "POST");
  expect(requests).toHaveLength(2);
  expect(requests[0]).toEqual(requests[1]);
});

test("[ACTIVE-104] incomplete readback preserves the confirmed projection and later edit", async ({
  page,
}) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await setup(page, "incomplete-readback");
  await page.evaluate(() => (window as unknown as Harness).__releasePartial());
  await page.clock.runFor(100);
  expect(pageErrors).toEqual([]);
  await expect(page.getByLabel("Private reflection · optional")).toHaveValue(
    "Fictional private B",
  );
  await expect(
    page.getByText(
      "Earlier private changes were saved, but the current view could not refresh. Your later changes are not saved.",
    ),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Retry same private request" }),
  ).toHaveCount(0);
});
for (const mode of ["headers", "body"] as const) {
  test(`[ACTIVE-104] controlled ${mode} deadline retains B and requires explicit identical retry`, async ({
    page,
  }) => {
    await setup(page, mode);
    await page.clock.fastForward(10_001);
    const retry = page.getByRole("button", {
      name: "Retry same private request",
    });
    await expect(retry).toBeVisible();
    await expect(
      page.getByText(
        "Retrying may save the earlier answers for the first time. Your later changes are not included.",
      ),
    ).toBeVisible();
    await expect(page.getByLabel("Private reflection · optional")).toHaveValue(
      "Fictional private B",
    );
    await expect(
      page.getByRole("button", { name: "Save private draft" }),
    ).toBeDisabled();
    await expect(
      page.getByRole("button", { name: "Submit privately" }),
    ).toBeDisabled();
    await expect(
      page.getByRole("button", { name: "Skip this follow-up" }),
    ).toBeDisabled();
    await page.clock.fastForward(60_000);
    expect(
      (
        await page.evaluate(() => (window as unknown as Harness).__requests)
      ).filter((x) => x.method === "POST"),
    ).toHaveLength(1);
    await page.evaluate(() => {
      (window as unknown as Harness).__mode = "success";
    });
    await retry.click();
    await expect(
      page.getByText(
        "Earlier private draft was saved. Your later changes are not saved.",
      ),
    ).toBeVisible();
    await expect(page.getByLabel("Private reflection · optional")).toHaveValue(
      "Fictional private B",
    );
    const requests = (
      await page.evaluate(() => (window as unknown as Harness).__requests)
    ).filter((x) => x.method === "POST");
    expect(requests).toHaveLength(2);
    expect(requests[0]).toEqual(requests[1]);
    expect(requests[0]?.actor).toBe(actor);
    expect(JSON.parse(requests[0]!.body).answers.privateReflection).toBe(
      "Fictional private A",
    );
  });
}
for (const after of ["timeout", "unmount"] as const)
  for (const status of [200, 401] as const) {
    test(`[ACTIVE-104] controlled late ${status} after ${after}`, async ({
      page,
    }) => {
      await setup(page, "headers");
      if (after === "timeout") {
        await page.clock.fastForward(10_001);
        await expect(
          page.getByRole("button", { name: "Retry same private request" }),
        ).toBeVisible();
      } else {
        await page.evaluate(() => (window as unknown as Harness).__unmount());
        await expect(page.getByText("Replacement page")).toBeVisible();
      }
      await page.evaluate(
        (status) => (window as unknown as Harness).__releaseResponse(status),
        status,
      );
      await expect
        .poll(() =>
          page.evaluate(() => (window as unknown as Harness).__released),
        )
        .toBe(true);
      await page.clock.runFor(100);
      expect(
        (
          await page.evaluate(() => (window as unknown as Harness).__requests)
        ).filter((x) => x.method === "POST"),
      ).toHaveLength(1);
      expect(
        await page.evaluate(
          () => (window as unknown as Harness).__invalidations,
        ),
      ).toBe(after === "timeout" && status === 401 ? 1 : 0);
      if (after === "unmount")
        await expect(page.getByText("Replacement page")).toBeVisible();
      else if (status === 200) {
        await expect(
          page.getByRole("button", { name: "Retry same private request" }),
        ).toBeVisible();
        await expect(
          page.getByLabel("Private reflection · optional"),
        ).toHaveValue("Fictional private B");
      }
    });
  }
test("[ACTIVE-104] malformed acknowledgment remains unknown and retries the identical private operation", async ({
  page,
}) => {
  await setup(page, "malformed");
  const retry = page.getByRole("button", {
    name: "Retry same private request",
  });
  await expect(retry).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Save private draft" }),
  ).toBeDisabled();
  await page.evaluate(() => {
    (window as unknown as Harness).__mode = "success";
  });
  await retry.click();
  await expect(
    page.getByText(
      "Earlier private draft was saved. Your later changes are not saved.",
    ),
  ).toBeVisible();
  await expect(page.getByLabel("Private reflection · optional")).toHaveValue(
    "Fictional private B",
  );
  const requests = (
    await page.evaluate(() => (window as unknown as Harness).__requests)
  ).filter((x) => x.method === "POST");
  expect(requests).toHaveLength(2);
  expect(requests[0]).toEqual(requests[1]);
});

test("[ACTIVE-104] stale retry cannot settle an earlier unknown operation", async ({
  page,
}) => {
  await setup(page, "headers");
  await page.clock.fastForward(10_001);
  const retry = page.getByRole("button", {
    name: "Retry same private request",
  });
  await expect(retry).toBeVisible();
  await page.evaluate(() => {
    (window as unknown as Harness).__mode = "conflict";
  });
  await retry.click();
  await expect(retry).toBeHidden();
  await expect(
    page.getByRole("button", { name: "Save private draft" }),
  ).toBeDisabled();
  await expect(
    page.getByRole("button", { name: "Submit privately" }),
  ).toBeDisabled();
  await expect(page.getByLabel("Private reflection · optional")).toHaveValue(
    "Fictional private B",
  );
  await page.clock.fastForward(60_000);
  const requests = (
    await page.evaluate(() => (window as unknown as Harness).__requests)
  ).filter((x) => x.method === "POST");
  expect(requests).toHaveLength(2);
  expect(requests[0]).toEqual(requests[1]);
});

test("[ACTIVE-104] 500 with a stale-version code leaves the original request unknown", async ({
  page,
}) => {
  await setup(page, "server-conflict-code");
  const retry = page.getByRole("button", {
    name: "Retry same private request",
  });
  await expect(retry).toBeVisible();
  await expect(page.getByLabel("Private reflection · optional")).toHaveValue(
    "Fictional private B",
  );
  await expect(
    page.getByRole("button", { name: "Save private draft" }),
  ).toBeDisabled();
  await page.evaluate(() => {
    (window as unknown as Harness).__mode = "success";
  });
  await retry.click();
  await expect(
    page.getByText(
      "Earlier private draft was saved. Your later changes are not saved.",
    ),
  ).toBeVisible();
  const requests = (
    await page.evaluate(() => (window as unknown as Harness).__requests)
  ).filter((x) => x.method === "POST");
  expect(requests).toHaveLength(2);
  expect(requests[0]).toEqual(requests[1]);
});

test("[ACTIVE-104] first 409 stale-version response requires review", async ({
  page,
}) => {
  await setup(page, "conflict");
  await expect(
    page.getByText(
      "The private follow-up changed. Your visible edits may not be saved. Copy them before reloading to review the current version.",
    ),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Retry same private request" }),
  ).toHaveCount(0);
  await expect(page.getByLabel("Private reflection · optional")).toHaveValue(
    "Fictional private B",
  );
  await expect(
    page.getByRole("button", { name: "Save private draft" }),
  ).toBeDisabled();
  const requests = (
    await page.evaluate(() => (window as unknown as Harness).__requests)
  ).filter((x) => x.method === "POST");
  expect(requests).toHaveLength(1);
});

for (const phase of ["headers", "body"] as const) {
  test(`[ACTIVE-104] confirmed Outcome readback ${phase} deadline retains B and ignores late projection`, async ({
    page,
  }) => {
    await setup(page, `get-outcome-${phase}`);
    await expect
      .poll(() =>
        page.evaluate(() =>
          (window as unknown as Harness).__requests.some(
            (request) =>
              request.method === "GET" && request.url.endsWith("/outcome"),
          ),
        ),
      )
      .toBe(true);
    await page.clock.fastForward(10_001);
    await expect(page.getByLabel("Private reflection · optional")).toHaveValue(
      "Fictional private B",
    );
    await expect(
      page.getByText(
        "Earlier private changes were saved, but the current view could not refresh. Your later changes are not saved.",
      ),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Save private draft" }),
    ).toBeEnabled();
    await expect(
      page.getByRole("button", { name: "Retry same private request" }),
    ).toHaveCount(0);
    await page.evaluate(() => {
      (window as unknown as Harness).__mode = "success";
    });
    await page.getByRole("button", { name: "Save private draft" }).click();
    await expect(
      page.getByText(
        "Your private draft was saved. Nothing was added to the shared room.",
      ),
    ).toBeVisible();
    await page.evaluate(() =>
      (window as unknown as Harness).__releaseRead(200),
    );
    await page.clock.runFor(100);
    await expect(page.getByLabel("Private reflection · optional")).toHaveValue(
      "Fictional private B",
    );
    const requests = await page.evaluate(
      () => (window as unknown as Harness).__requests,
    );
    expect(
      requests.filter((request) => request.method === "POST"),
    ).toHaveLength(2);
  });
}
for (const after of ["timeout", "unmount"] as const) {
  test(`[ACTIVE-104] late readback 401 after ${after} respects originating scope`, async ({
    page,
  }) => {
    await setup(page, "get-outcome-headers");
    await expect
      .poll(() =>
        page.evaluate(
          () => typeof (window as unknown as Harness).__releaseRead,
        ),
      )
      .toBe("function");
    await page.clock.fastForward(10_001);
    await expect(
      page.getByText(
        "Earlier private changes were saved, but the current view could not refresh. Your later changes are not saved.",
      ),
    ).toBeVisible();
    if (after === "unmount") {
      await page.evaluate(() => (window as unknown as Harness).__unmount());
      await expect(page.getByText("Replacement page")).toBeVisible();
    }
    await page.evaluate(() =>
      (window as unknown as Harness).__releaseRead(401),
    );
    await page.clock.runFor(100);
    expect(
      await page.evaluate(() => (window as unknown as Harness).__invalidations),
    ).toBe(after === "timeout" ? 1 : 0);
  });
}
for (const phase of ["headers", "body"] as const) {
  test(`[ACTIVE-104 observation] confirmed receipt with learning GET ${phase} stalled`, async ({
    page,
  }) => {
    await setup(page, `get-learning-${phase}`, "submit");
    await expect
      .poll(() =>
        page.evaluate(() =>
          (window as unknown as Harness).__requests.some(
            (request) =>
              request.method === "GET" && request.url.endsWith("/learning"),
          ),
        ),
      )
      .toBe(true);
    await page.clock.fastForward(60_000);
    await expect(page.getByLabel("Private reflection · optional")).toHaveValue(
      "Fictional private B",
    );
    await expect(
      page.getByRole("button", {
        name: "Submitting privately...",
        exact: true,
      }),
    ).toBeDisabled();
    await expect(
      page.getByRole("button", { name: "Retry same private request" }),
    ).toHaveCount(0);
    const requests = await page.evaluate(
      () => (window as unknown as Harness).__requests,
    );
    expect(
      requests.filter((request) => request.method === "POST"),
    ).toHaveLength(1);
  });
}
