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
const sourcePath = path.join(
  process.cwd(),
  "src/features/outcome/private-outcome.tsx",
);
const fixture = String.raw`
import React from "react";
import { createRoot } from "react-dom/client";
import { PrivateOutcome } from "@/features/outcome/private-outcome";
const actor="00000000-0000-4000-8000-000000000001",caseId="00000000-0000-4000-8000-000000000002",outcomeId="00000000-0000-4000-8000-000000000003",proposalId="00000000-0000-4000-8000-000000000004";
const answers={feltHeard:"yes",accurateRepresentation:"yes",agreementRealistic:"yes",activityEffect:"helped",communicationBehavior:"yes",privateReflection:"Fictional private A",shareableInsightDraft:"Fictional insight",privateSupportRequested:false};
const outcome={caseId,outcomeId,version:1,status:"submitted",neutralTopic:"Fictional Case",promptSchemaVersion:"private_outcome_v1",source:null,completionReport:null,answers,submittedAt:"2026-01-01T00:00:00.000Z",skippedAt:null,privacyBoundary:"Only you",availableActions:["save_outcome","submit_outcome"]};
const learning={caseId,sourceOutcomeId:outcomeId,sourceOutcomeVersion:1,eligibility:"eligible",proposal:{id:"00000000-0000-4000-8000-000000000006",version:1,status:"draft",exactText:"Fictional learning saved A"},memory:null,latestRun:null,privacyBoundary:"Only you",availableActions:[]};
const proposal={id:proposalId,version:1,status:"draft",decisionExpired:false,target:"case_limited_perspective",exactText:"Fictional saved wording",claimType:"source_perspective",effect:{audience:"case_participants",scope:"current_case",purpose:"repair_conversation",duration:"30_days_or_case_end",expectedEffect:"Fictional effect",reviewAt:null,expiresAt:"2027-01-01T00:00:00.000Z"},sourceOutcomeVersion:1,createdAt:"2026-01-01T00:00:00.000Z"};
const memory={private:{caseId,privacyBoundary:"Only you",source:{privateProposalVersion:1},proposal,availableActions:["edit_proposal","approve_proposal","reject_proposal"]},shared:{caseId,relationshipId:"00000000-0000-4000-8000-000000000005",proposals:[],items:[],boundary:"Fictional shared boundary"}};
window.__requests=[];window.__holdGet=false;window.__holdLearning=false;window.__invalidations=0;window.__outcomeMode="pending";window.__outcomePosts=0;window.__initialStatus="submitted";
window.fetch=(url,init)=>{
 const r={url:String(url),method:init?.method??"GET",actor:new Headers(init?.headers).get("X-Emorapy-Expected-Principal"),key:new Headers(init?.headers).get("Idempotency-Key"),body:init?.body};window.__requests.push(r);
 if(r.method==="GET" && r.url.endsWith("/shared-memory")){
  if(window.__holdGet) return new Promise(resolve=>{window.__releaseGet=(status=200)=>resolve(status===401?new Response(null,{status:401}):Response.json({data:{...memory,private:{...memory.private,source:null,proposal:null,availableActions:[]}}}));});
  if(window.__initialStatus==="draft")return Promise.resolve(Response.json({data:{...memory,private:{...memory.private,source:null,proposal:null,availableActions:[]}}}));
  return Promise.resolve(Response.json({data:memory}));
 }
 if(r.method==="POST" && r.url.includes("/shared-memory/")) return new Promise(resolve=>{window.__releaseChild=(status)=>resolve(Response.json({error:{code:"internal_failure"}},{status}));});
 if(r.method==="GET" && r.url.endsWith("/outcome"))return Promise.resolve(Response.json({data:window.__savedOutcome}));
 if(r.method==="GET" && r.url.endsWith("/learning")){const current={...learning,sourceOutcomeVersion:window.__savedOutcome?.version??1,proposal:null};if(window.__holdLearning)return new Promise(resolve=>{window.__releaseLearning=()=>resolve(Response.json({data:current}));});return Promise.resolve(Response.json({data:current}));}
 if(r.method==="POST" && r.url.endsWith("/outcomes")){
  window.__outcomePosts++;if(window.__outcomeMode==="pending")return new Promise(()=>{});
  if(window.__outcomeMode==="unknown-retry" && window.__outcomePosts===1)return Promise.resolve(Response.json({error:{code:"internal_failure"}},{status:500}));
  const input=JSON.parse(init.body),data={...outcome,version:input.expectedOutcomeVersion+1,status:input.action==="save"?"draft":"submitted",answers:input.answers};window.__savedOutcome=data;
  const receipt={operationId:"00000000-0000-4000-8000-000000000007",commandType:"outcome."+input.action,targetId:outcomeId,resultingVersion:data.version,idempotencyStatus:window.__outcomePosts===2?"replayed":"created",committedAt:"2026-01-01T00:00:00.000Z"};
  return Promise.resolve(Response.json({data,receipt}));
 }
 throw new Error("Unexpected request "+r.method+" "+r.url);
};
const root=createRoot(document.getElementById("root"));
window.__mount=(id=actor)=>{const first=window.__initialStatus==="draft";return root.render(<PrivateOutcome actorUserId={id} initialOutcome={first?{...outcome,status:"draft",submittedAt:null}:outcome} initialLearning={first?{...learning,eligibility:"unavailable",proposal:null}:learning} initialSharedMemoryState={first?{status:"not_loaded"}:{status:"available",memory}} modelProvider="fake"/>);};
window.__unmount=()=>root.render(<p>Replacement page</p>);
`;
const plugin = {
  name: "dependent-race",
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
    build.onResolve(
      { filter: /private-outcome(?:\.tsx)?$/ },
      ({ path: name }) => ({ path: name, namespace: "outcome" }),
    );
    build.onLoad({ filter: /.*/, namespace: "outcome" }, () => {
      const source = readFileSync(sourcePath, "utf8"),
        anchor = "  const canWrite =";
      if (source.split(anchor).length !== 2)
        throw new Error("Outcome hook anchor changed");
      return {
        contents: source.replace(
          anchor,
          "  (globalThis as unknown as { __write: unknown }).__write = write;\n" +
            "  (globalThis as unknown as { __refreshLearning: unknown }).__refreshLearning = () => refreshLearning(captureRequestScope());\n" +
            anchor,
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
      sourcefile: "dependent.fixture.tsx",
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
  __holdGet: boolean;
  __initialStatus: "draft" | "submitted";
  __mount(actor?: string): void;
  __unmount(): void;
  __write(action: "save" | "submit"): void;
  __refreshLearning(): Promise<void>;
  __releaseChild(status: number): void;
  __releaseGet(status?: number): void;
  __invalidations: number;
  __outcomeMode: string;
  __holdLearning: boolean;
  __releaseLearning(): void;
  __requests: Array<{
    url: string;
    method: string;
    actor: string;
    key: string;
    body: string;
  }>;
};
async function setup(
  page: Page,
  holdGet = false,
  initialStatus: "draft" | "submitted" = "submitted",
) {
  const script = await bundle();
  await page.route("https://dependent.fixture.test/", (route) =>
    route.fulfill({
      status: 200,
      contentType: "text/html",
      body: '<!doctype html><html><body><div id="root"></div></body></html>',
    }),
  );
  await page.goto("https://dependent.fixture.test/");
  await page.addScriptTag({ content: script });
  await page.evaluate(
    ({ hold, initialStatus }) => {
      const w = window as unknown as Harness;
      w.__holdGet = hold;
      w.__initialStatus = initialStatus;
      w.__mount();
    },
    { hold: holdGet, initialStatus },
  );
  if (initialStatus === "draft") {
    await expect(
      page.getByLabel("Private reflection · optional"),
    ).toBeVisible();
    await expect(
      page.getByLabel("Exact wording under private review"),
    ).toHaveCount(0);
    return;
  }
  await expect(
    page.getByLabel("Exact wording under private review"),
  ).toHaveValue("Fictional saved wording");
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as unknown as Harness).__requests.filter(
            (r) => r.method === "GET",
          ).length,
      ),
    )
    .toBeGreaterThan(0);
}
async function outcomePosts(page: Page) {
  return (
    await page.evaluate(() => (window as unknown as Harness).__requests)
  ).filter((r) => r.method === "POST" && r.url.endsWith("/outcomes"));
}
test("[ACTIVE-104] a same-tick Outcome hold blocks a child command and removes focus", async ({
  page,
}) => {
  await setup(page);
  const shared = page.getByLabel("Exact wording under private review");
  await shared.fill("Fictional unsaved shared wording B");
  await shared.focus();
  await page.evaluate(() => {
    (window as unknown as Harness).__write("submit");
    const button = Array.from(document.querySelectorAll("button")).find(
      (element) => element.textContent?.trim() === "Save shared wording",
    );
    if (!button) throw new Error("Missing child command button");
    button.click();
  });
  await expect
    .poll(() => outcomePosts(page).then((requests) => requests.length))
    .toBe(1);
  await expect(shared).toBeHidden();
  await expect(shared).not.toBeFocused();
  expect(
    (
      await page.evaluate(() => (window as unknown as Harness).__requests)
    ).filter(
      (request) =>
        request.method === "POST" && request.url.includes("/shared-memory/"),
    ),
  ).toHaveLength(0);
});
for (const stage of ["pending", "unknown"] as const)
  test(`[ACTIVE-104] child edit ${stage} prevents a new Outcome dispatch`, async ({
    page,
  }) => {
    await setup(page);
    await page
      .getByLabel("Exact wording under private review")
      .fill("Fictional changed wording A");
    await page.getByRole("button", { name: "Save shared wording" }).click();
    await expect
      .poll(() =>
        page.evaluate(
          () => typeof (window as unknown as Harness).__releaseChild,
        ),
      )
      .toBe("function");
    if (stage === "unknown") {
      await page.evaluate(() =>
        (window as unknown as Harness).__releaseChild(500),
      );
      await expect(
        page.getByRole("button", { name: "Retry same wording request" }),
      ).toBeVisible();
    }
    await page.evaluate(() => (window as unknown as Harness).__write("submit"));
    expect(await outcomePosts(page)).toHaveLength(0);
  });

test("[ACTIVE-104] Shared Memory GET issued before Outcome hold cannot replace hidden draft", async ({
  page,
}) => {
  await setup(page, true);
  const editor = page.getByLabel("Exact wording under private review");
  await editor.fill("Fictional unsaved shared wording B");
  await page.evaluate(() => (window as unknown as Harness).__write("submit"));
  await expect.poll(() => outcomePosts(page).then((x) => x.length)).toBe(1);
  await page.evaluate(async () => {
    (window as unknown as Harness).__releaseGet();
    await new Promise<void>((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
    );
  });
  await expect(editor).toHaveValue("Fictional unsaved shared wording B");
  await expect(editor).toBeHidden();
});

test("[ACTIVE-104] pre-hold Shared Memory GET 401 retains mounted identity boundary", async ({
  page,
}) => {
  await setup(page, true);
  await page.evaluate(() => (window as unknown as Harness).__write("submit"));
  await expect.poll(() => outcomePosts(page).then((x) => x.length)).toBe(1);
  await page.evaluate(() => (window as unknown as Harness).__releaseGet(401));
  await expect
    .poll(() =>
      page.evaluate(() => (window as unknown as Harness).__invalidations),
    )
    .toBe(1);
});

test("[ACTIVE-104] a pre-hold GET 401 still invalidates the same mount after a confirmed correction hold", async ({
  page,
}) => {
  await setup(page, true);
  await page.evaluate(() => {
    const state = window as unknown as Harness;
    state.__holdGet = false;
    state.__outcomeMode = "success";
    state.__write("submit");
  });
  await expect
    .poll(() => outcomePosts(page).then((requests) => requests.length))
    .toBe(1);
  await expect(
    page.getByRole("link", { name: "Reload private follow-up" }),
  ).toBeVisible();
  await page.evaluate(() => (window as unknown as Harness).__releaseGet(401));
  await expect
    .poll(() =>
      page.evaluate(() => (window as unknown as Harness).__invalidations),
    )
    .toBe(1);
});

test("[ACTIVE-104] a GET replaced before the hold does not regain denial authority", async ({
  page,
}) => {
  await setup(page, true);
  await page.evaluate(async () => {
    const state = window as unknown as Harness;
    state.__holdGet = false;
    await state.__refreshLearning();
  });
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as unknown as Harness).__requests.filter(
            (request) =>
              request.method === "GET" &&
              request.url.endsWith("/shared-memory"),
          ).length,
      ),
    )
    .toBe(2);
  await page.evaluate(() => (window as unknown as Harness).__write("submit"));
  await expect
    .poll(() => outcomePosts(page).then((requests) => requests.length))
    .toBe(1);
  await page.evaluate(() => (window as unknown as Harness).__releaseGet(401));
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  );
  expect(
    await page.evaluate(() => (window as unknown as Harness).__invalidations),
  ).toBe(0);
});

for (const replacement of ["actor", "unmount"] as const)
  test(`[ACTIVE-104] a pre-hold late 401 cannot affect ${replacement} replacement`, async ({
    page,
  }) => {
    await setup(page, true);
    await page
      .getByLabel("Exact wording under private review")
      .fill("Fictional old actor draft B");
    await page.evaluate(() => (window as unknown as Harness).__write("submit"));
    await expect
      .poll(() => outcomePosts(page).then((requests) => requests.length))
      .toBe(1);
    await page.evaluate((kind) => {
      const state = window as unknown as Harness;
      state.__holdGet = false;
      if (kind === "actor")
        state.__mount("00000000-0000-4000-8000-000000000011");
      else state.__unmount();
    }, replacement);
    if (replacement === "actor")
      await expect(
        page.getByLabel("Exact wording under private review"),
      ).toHaveValue("Fictional saved wording");
    else await expect(page.getByText("Replacement page")).toBeVisible();
    await page.evaluate(() => (window as unknown as Harness).__releaseGet(401));
    await page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );
    expect(
      await page.evaluate(() => (window as unknown as Harness).__invalidations),
    ).toBe(0);
  });

test("[ACTIVE-104] pre-hold stale GET data cannot apply after a confirmed correction hold", async ({
  page,
}) => {
  await setup(page, true);
  const shared = page.getByLabel("Exact wording under private review");
  await shared.fill("Fictional unsaved shared wording B");
  await page.evaluate(() => {
    const state = window as unknown as Harness;
    state.__holdGet = false;
    state.__outcomeMode = "success";
    state.__write("submit");
  });
  await expect(
    page.getByRole("link", { name: "Reload private follow-up" }),
  ).toBeVisible();
  await page.evaluate(() => (window as unknown as Harness).__releaseGet(200));
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  );
  await expect(shared).toHaveValue("Fictional unsaved shared wording B");
  await expect(shared).toBeHidden();
});

for (const action of ["save", "submit"] as const)
  test(`[ACTIVE-104] unknown ${action} keeps dependent drafts hidden after exact retry`, async ({
    page,
  }) => {
    await setup(page);
    await page.evaluate(() => {
      (window as unknown as Harness).__outcomeMode = "unknown-retry";
    });
    const shared = page.getByLabel("Exact wording under private review");
    const learning = page.getByLabel("Wording to review");
    await shared.fill("Fictional unsaved shared wording B");
    await learning.fill("Fictional unsaved learning wording B");
    await page.evaluate(
      (value) => (window as unknown as Harness).__write(value),
      action,
    );
    await expect(
      page.getByRole("button", { name: "Retry same private request" }),
    ).toBeVisible();
    await expect.soft(shared).toBeHidden();
    await expect.soft(learning).toBeHidden();
    const reflection = page.getByLabel("Private reflection · optional");
    await reflection.fill("Fictional later Outcome edit B");
    await page
      .getByRole("button", { name: "Retry same private request" })
      .click();
    await expect
      .poll(() => outcomePosts(page).then((requests) => requests.length))
      .toBe(2);
    await expect.soft(shared).toBeHidden();
    await expect.soft(learning).toBeHidden();
    await expect.soft(shared).toHaveValue("Fictional unsaved shared wording B");
    await expect
      .soft(learning)
      .toHaveValue("Fictional unsaved learning wording B");
    await expect
      .soft(page.getByRole("link", { name: "Reload private follow-up" }))
      .toBeVisible();
    const posts = await outcomePosts(page);
    expect(posts[1]?.key).toBe(posts[0]?.key);
    expect(posts[1]?.body).toBe(posts[0]?.body);
    await expect(reflection).toHaveValue("Fictional later Outcome edit B");
    expect(
      (
        await page.evaluate(() => (window as unknown as Harness).__requests)
      ).filter(
        (request) =>
          request.method === "POST" && request.url.includes("/shared-memory/"),
      ),
    ).toHaveLength(0);
    expect(
      (
        await page.evaluate(() => (window as unknown as Harness).__requests)
      ).filter((r) => r.method === "GET" && r.url.endsWith("/learning")),
    ).toHaveLength(0);
  });

test("[ACTIVE-104] a confirmed first Outcome submission does not acquire a correction hold", async ({
  page,
}) => {
  await setup(page, false, "draft");
  await page.evaluate(() => {
    (window as unknown as Harness).__outcomeMode = "success";
    (window as unknown as Harness).__write("submit");
  });
  await expect
    .poll(() => outcomePosts(page).then((requests) => requests.length))
    .toBe(1);
  await expect(
    page.getByText("Submitted privately", { exact: false }).first(),
  ).toBeVisible();
  await expect(
    page.getByRole("link", { name: "Reload private follow-up" }),
  ).toHaveCount(0);
});

test("[ACTIVE-104] after exact retry, a new explicit Outcome write leaves tools held", async ({
  page,
}) => {
  await setup(page);
  await page.evaluate(() => {
    (window as unknown as Harness).__outcomeMode = "unknown-retry";
  });
  const shared = page.getByLabel("Exact wording under private review");
  const learning = page.getByLabel("Wording to review");
  await shared.fill("Fictional unsaved shared wording B");
  await learning.fill("Fictional unsaved learning wording B");
  await page.evaluate(() => (window as unknown as Harness).__write("save"));
  await page
    .getByRole("button", { name: "Retry same private request" })
    .click();
  await expect(
    page.getByRole("link", { name: "Reload private follow-up" }),
  ).toBeVisible();
  await page
    .getByLabel("Private reflection · optional")
    .fill("Fictional later Outcome B");
  await page
    .getByRole("button", { name: "Submit privately", exact: true })
    .click();
  await expect
    .poll(() => outcomePosts(page).then((requests) => requests.length))
    .toBe(3);
  const posts = await outcomePosts(page);
  expect(posts[2]?.key).not.toBe(posts[0]?.key);
  expect(JSON.parse(posts[2]!.body).answers.privateReflection).toBe(
    "Fictional later Outcome B",
  );
  await expect(shared).toBeHidden();
  await expect(learning).toBeHidden();
  await expect(shared).toHaveValue("Fictional unsaved shared wording B");
  await expect(learning).toHaveValue("Fictional unsaved learning wording B");
  expect(
    (
      await page.evaluate(() => (window as unknown as Harness).__requests)
    ).filter(
      (request) =>
        request.method === "GET" && request.url.endsWith("/learning"),
    ),
  ).toHaveLength(0);
});

test("[ACTIVE-104] confirmed first submission starts the skipped dependent read", async ({
  page,
}) => {
  await setup(page, false, "draft");
  await page.evaluate(() => {
    const state = window as unknown as Harness;
    state.__holdLearning = true;
    state.__outcomeMode = "success";
    state.__write("submit");
  });
  await expect
    .poll(() =>
      page.evaluate(
        () => typeof (window as unknown as Harness).__releaseLearning,
      ),
    )
    .toBe("function");
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  );
  await page.evaluate(() => (window as unknown as Harness).__releaseLearning());
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as unknown as Harness).__requests.filter(
            (request) =>
              request.method === "GET" &&
              request.url.endsWith("/shared-memory"),
          ).length,
      ),
    )
    .toBe(1);
  await expect(
    page.getByRole("link", { name: "Reload private follow-up" }),
  ).toHaveCount(0);
});
