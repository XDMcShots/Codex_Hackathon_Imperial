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
const sourcePath = path.join(
  process.cwd(),
  "src/features/outcome/private-outcome.tsx",
);
const actor = "00000000-0000-4000-8000-000000000001";
const fixture = String.raw`
import React from "react";
import { createRoot } from "react-dom/client";
import { PrivateOutcome } from "@/features/outcome/private-outcome";
const actor="${actor}";const caseId="00000000-0000-4000-8000-000000000002";const outcomeId="00000000-0000-4000-8000-000000000003";
const answers={feltHeard:"yes",accurateRepresentation:"yes",agreementRealistic:"yes",activityEffect:"helped",communicationBehavior:"yes",privateReflection:"Fictional private draft",shareableInsightDraft:null,privateSupportRequested:false};
const outcome={caseId,outcomeId,version:1,status:"draft",neutralTopic:"Fictional Case",promptSchemaVersion:"private_outcome_v1",source:null,completionReport:null,answers,submittedAt:null,skippedAt:null,privacyBoundary:"Only you",availableActions:["save_outcome","submit_outcome"]};
const learning={caseId,sourceOutcomeId:outcomeId,sourceOutcomeVersion:1,eligibility:"unavailable",proposal:null,memory:null,latestRun:null,privacyBoundary:"Only you",availableActions:[]};
window.__outcomeRequests=[];window.__mode="pending";window.__savedOutcome=outcome;window.fetch=(url,init)=>{
 const request={url:String(url),method:init?.method??"GET",actor:new Headers(init?.headers).get("X-Emorapy-Expected-Principal"),key:new Headers(init?.headers).get("Idempotency-Key"),body:init?.body};window.__outcomeRequests.push(request);
 if(request.method!=="POST") { if(window.__mode==="readback-mismatch" && request.url.endsWith("/outcome"))return new Promise(resolve=>{window.__releaseRead=()=>resolve(Response.json({data:{...window.__savedOutcome,answers:{...window.__savedOutcome.answers,privateReflection:"Fictional contradictory readback C"}}}));});if((window.__mode==="success" || window.__mode==="mismatch") && request.url.endsWith("/outcome"))return Promise.resolve(Response.json({data:window.__savedOutcome}));throw new Error("Unexpected read "+request.url); }
 if(window.__mode==="pending")return new Promise(()=>{});
 const body=JSON.parse(init.body);const version=body.expectedOutcomeVersion+1;const data={...outcome,version,status:body.action==="save"?"draft":"submitted",answers:window.__mode==="mismatch"?{...body.answers,privateReflection:"Fictional different answer"}:body.answers};
 const receipt={operationId:"00000000-0000-4000-8000-000000000004",commandType:"outcome."+body.action,targetId:outcomeId,resultingVersion:version,idempotencyStatus:"created",committedAt:"2026-01-01T00:00:00.000Z"};
 if(window.__mode==="success" || window.__mode==="mismatch" || window.__mode==="readback-mismatch")window.__savedOutcome=data;
 return Promise.resolve(Response.json({data,receipt},{status:window.__mode==="success" || window.__mode==="mismatch" || window.__mode==="readback-mismatch"?200:202}));
};
createRoot(document.getElementById("root")).render(<PrivateOutcome actorUserId={actor} initialOutcome={outcome} initialLearning={learning} initialSharedMemoryState={{status:"not_loaded"}} modelProvider="fake" />);
`;
const plugin = {
  name: "controlled-private-race-hooks",
  setup(build: Plugin) {
    build.onResolve({ filter: /\.css$/ }, ({ path: cssPath }) => ({
      path: cssPath,
      namespace: "test-css",
    }));
    build.onLoad({ filter: /.*/, namespace: "test-css" }, () => ({
      contents: "export default new Proxy({}, {get: (_, key) => String(key)});",
      loader: "js",
    }));
    build.onResolve({ filter: /^next\/link$/ }, ({ path: name }) => ({
      path: name,
      namespace: "test-link",
    }));
    build.onLoad({ filter: /.*/, namespace: "test-link" }, () => ({
      contents:
        'import React from "react"; export default function Link({children, href, ...props}) { return React.createElement("a", {href, ...props}, children) }',
      loader: "js",
      resolveDir: process.cwd(),
    }));
    build.onResolve({ filter: /^next\/navigation$/ }, ({ path: name }) => ({
      path: name,
      namespace: "test-navigation",
    }));
    build.onLoad({ filter: /.*/, namespace: "test-navigation" }, () => ({
      contents:
        "export function useRouter() { return { push() {}, refresh() {} }; }",
      loader: "js",
    }));
    build.onResolve(
      { filter: /private-outcome(?:\.tsx)?$/ },
      ({ path: name }) => ({
        path: name,
        namespace: "private-source",
      }),
    );
    build.onLoad({ filter: /.*/, namespace: "private-source" }, () => {
      const source = readFileSync(sourcePath, "utf8");
      const anchor = "  const canWrite =";
      if (source.split(anchor).length !== 2)
        throw new Error("PrivateOutcome test hook anchor changed");
      return {
        contents: source.replace(
          anchor,
          `  (globalThis as unknown as { __outcomeHook: unknown }).__outcomeHook = { write };\n${anchor}`,
        ),
        loader: "tsx",
        resolveDir: path.dirname(sourcePath),
      };
    });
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

type Harness = {
  __mode: string;
  __releaseRead(): void;
  __outcomeHook: { write(action: "save" | "submit"): void };
  __outcomeRequests: Array<{
    url: string;
    method: string;
    actor: string;
    key: string;
    body: string;
  }>;
};
async function setup(page: import("@playwright/test").Page) {
  const script = await bundle();
  await page.route("https://outcome.fixture.test/", (route) =>
    route.fulfill({
      status: 200,
      contentType: "text/html",
      body: '<!doctype html><html><body><div id="root"></div></body></html>',
    }),
  );
  await page.goto("https://outcome.fixture.test/");
  await page.addScriptTag({ content: script });
  await expect(page.getByLabel("Private reflection · optional")).toHaveValue(
    "Fictional private draft",
  );
}

for (const laterEdit of [false, true]) {
  test(`[ACTIVE-104] controlled same-version contradictory GET preserves ${laterEdit ? "later edit B" : "confirmed answer A"}`, async ({
    page,
  }) => {
    await setup(page);
    await page.evaluate(() => {
      const w = window as unknown as Harness;
      w.__mode = "readback-mismatch";
      w.__outcomeHook.write("save");
    });
    await expect
      .poll(() =>
        page.evaluate(
          () => typeof (window as unknown as Harness).__releaseRead,
        ),
      )
      .toBe("function");
    if (laterEdit)
      await page
        .getByLabel("Private reflection · optional")
        .fill("Fictional later edit B");
    await page.evaluate(() => (window as unknown as Harness).__releaseRead());
    await expect(page.getByLabel("Private reflection · optional")).toHaveValue(
      laterEdit ? "Fictional later edit B" : "Fictional private draft",
    );
    await expect(
      page.getByText(
        laterEdit
          ? "Earlier private changes were saved, but the current view could not refresh. Your later changes are not saved."
          : "Saved privately, but this view couldn't refresh. Your saved answers are shown.",
      ),
    ).toBeVisible();
    const requests = await page.evaluate(
      () => (window as unknown as Harness).__outcomeRequests,
    );
    expect(requests.map((request) => request.method)).toEqual(["POST", "GET"]);
    expect(requests.every((request) => request.actor === actor)).toBe(true);
    expect(JSON.parse(requests[0]!.body).answers.privateReflection).toBe(
      "Fictional private draft",
    );
  });
}
for (const first of ["save", "submit"] as const)
  for (const second of ["save", "submit"] as const) {
    test(`[ACTIVE-104] controlled same-tick ${first} then ${second} permits only one POST`, async ({
      page,
    }) => {
      await setup(page);
      await page.evaluate(
        ({ first, second }) => {
          const w = window as unknown as Harness;
          w.__outcomeHook.write(first);
          w.__outcomeHook.write(second);
        },
        { first, second },
      );
      await expect
        .poll(() =>
          page.evaluate(
            () => (window as unknown as Harness).__outcomeRequests.length,
          ),
        )
        .toBeGreaterThan(0);
      const requests = await page.evaluate(
        () => (window as unknown as Harness).__outcomeRequests,
      );
      expect(requests).toHaveLength(1);
      expect(requests[0]?.actor).toBe(actor);
      expect(JSON.parse(requests[0]!.body).action).toBe(first);
      await expect(
        page.getByLabel("Private reflection · optional"),
      ).toHaveValue("Fictional private draft");
    });
  }
for (const action of ["save", "submit"] as const) {
  test(`[ACTIVE-104] controlled 202 ${action} with valid-looking receipt stays unconfirmed`, async ({
    page,
  }) => {
    await setup(page);
    await page.evaluate((action) => {
      const w = window as unknown as Harness;
      w.__mode = "202";
      w.__outcomeHook.write(action);
    }, action);
    await expect(
      page.getByText("The private follow-up could not be confirmed."),
    ).toBeVisible();
    await expect(page.getByLabel("Private reflection · optional")).toHaveValue(
      "Fictional private draft",
    );
    const requests = await page.evaluate(
      () => (window as unknown as Harness).__outcomeRequests,
    );
    expect(requests).toHaveLength(1);
    expect(requests[0]?.actor).toBe(actor);
    expect(JSON.parse(requests[0]!.body).action).toBe(action);
  });
}

test("[ACTIVE-104] controlled successful save releases guard for another explicit save", async ({
  page,
}) => {
  await setup(page);
  await page.evaluate(() => {
    (window as unknown as Harness).__mode = "success";
  });
  const save = page.getByRole("button", { name: "Save private draft" });
  await save.click();
  await expect(
    page.getByText(
      "Your private draft was saved. Nothing was added to the shared room.",
    ),
  ).toBeVisible();
  await expect(save).toBeEnabled();
  await page
    .getByLabel("Private reflection · optional")
    .fill("Fictional later explicit edit");
  await save.click();
  await expect
    .poll(
      async () =>
        (
          await page.evaluate(
            () => (window as unknown as Harness).__outcomeRequests,
          )
        ).filter((request) => request.method === "POST").length,
    )
    .toBe(2);
  const requests = (
    await page.evaluate(() => (window as unknown as Harness).__outcomeRequests)
  ).filter((request) => request.method === "POST");
  expect(requests.every((request) => request.actor === actor)).toBe(true);
  expect(JSON.parse(requests[0]!.body).expectedOutcomeVersion).toBe(1);
  expect(JSON.parse(requests[1]!.body).expectedOutcomeVersion).toBe(2);
  expect(requests[1]?.key).not.toBe(requests[0]?.key);
  await expect(page.getByLabel("Private reflection · optional")).toHaveValue(
    "Fictional later explicit edit",
  );
});

for (const action of ["save", "submit"] as const) {
  test(`[ACTIVE-104] controlled ${action} receipt with mismatched same-version answers remains unconfirmed`, async ({
    page,
  }) => {
    await setup(page);
    await page.evaluate((selected) => {
      const w = window as unknown as Harness;
      w.__mode = "mismatch";
      w.__outcomeHook.write(selected);
    }, action);
    await expect(
      page.getByText("The private follow-up could not be confirmed."),
    ).toBeVisible();
    await expect(page.getByLabel("Private reflection · optional")).toHaveValue(
      "Fictional private draft",
    );
    const requests = await page.evaluate(
      () => (window as unknown as Harness).__outcomeRequests,
    );
    expect(requests).toHaveLength(1);
    expect(requests[0]?.actor).toBe(actor);
    expect(JSON.parse(requests[0]!.body).answers.privateReflection).toBe(
      "Fictional private draft",
    );
  });
}
