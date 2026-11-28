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
const effect={proposedTarget:"private_profile",audience:"self",purpose:"future_private_support",scope:"private_profile",duration:"until_owner_withdraws",expectedEffect:"May inform future owner-private reflections after approval."};
const learning={caseId,sourceOutcomeId:outcomeId,sourceOutcomeVersion:1,eligibility:"eligible",proposal:{id:"00000000-0000-4000-8000-000000000009",version:1,status:"draft",exactText:"Fictional saved learning",claimType:"observation",sourceOutcomeVersion:1,effect,authorType:"owner",createdAt:"2026-01-01T00:00:00.000Z"},memory:null,latestRun:null,privacyBoundary:"Only you",availableActions:["edit_proposal","approve_proposal","reject_proposal"]};
const activeMemory = {
  id: "00000000-0000-4000-8000-000000000010", version: 1, status: "active",
  exactText: "Fictional active memory", claimType: "observation",
  sourceOutcomeVersion: 1, effect, updatedAt: "2026-01-01T00:00:00.000Z"
};
const withdrawnLearning = {
  ...learning, proposal: null, memory: { ...activeMemory, version: 2, status: "withdrawn" },
  availableActions: []
};
const proposal={id:proposalId,version:1,status:"draft",decisionExpired:false,target:"case_limited_perspective",exactText:"Fictional saved wording",claimType:"source_perspective",effect:{audience:"case_participants",scope:"current_case",purpose:"repair_conversation",duration:"30_days_or_case_end",expectedEffect:"Fictional effect",reviewAt:null,expiresAt:"2027-01-01T00:00:00.000Z"},sourceOutcomeVersion:1,createdAt:"2026-01-01T00:00:00.000Z"};
const memory={private:{caseId,privacyBoundary:"Only you",source:{privateProposalVersion:1},proposal,availableActions:["edit_proposal","approve_proposal","reject_proposal"]},shared:{caseId,relationshipId:"00000000-0000-4000-8000-000000000005",proposals:[],items:[],boundary:"Fictional shared boundary"}};
window.__requests=[];window.__holdGet=false;window.__invalidations=0;window.__learningMode="pending";window.__withMemory=false;window.__withdrawMode="pending";window.__withdrawApplied=false;window.__readMode="normal";
window.fetch=(url,init)=>{
 const r={url:String(url),method:init?.method??"GET",actor:new Headers(init?.headers).get("X-Emorapy-Expected-Principal"),key:new Headers(init?.headers).get("Idempotency-Key"),body:init?.body};window.__requests.push(r);
 if(r.method==="GET" && r.url.endsWith("/shared-memory")){
  if(window.__holdGet) return new Promise(resolve=>{window.__releaseGet=(status=200)=>resolve(status===401?new Response(null,{status:401}):Response.json({data:{...memory,private:{...memory.private,source:null,proposal:null,availableActions:[]}}}));});
  return Promise.resolve(Response.json({data:memory}));
 }
 if(r.method==="GET" && r.url.endsWith("/learning")) {if(window.__readMode==="hung")return new Promise(resolve=>{window.__releaseLearningRead=(status)=>resolve(status===401?new Response(null,{status:401}):Response.json({data:window.__savedLearning}));});if(window.__readMode==="202")return Promise.resolve(Response.json({data:window.__savedLearning},{status:202}));return Promise.resolve(Response.json({data:window.__withdrawApplied?withdrawnLearning:window.__savedLearning??{...learning,proposal:{...learning.proposal,exactText:"Fictional stale readback"}}}));}
 if(r.method==="POST" && r.url.includes("/learning/proposals/")) {
  if(window.__learningMode==="headers-hung" || window.__learningMode==="slow-headers-body") return new Promise(resolve=>{window.__releaseEditHeaders=(status)=>resolve(status===200 && window.__learningMode==="slow-headers-body"?{ok:true,status:200,redirected:false,json:()=>new Promise(bodyResolve=>{window.__releaseEditBody=()=>bodyResolve({data:learning});})}:status===200?Response.json({data:learning}):Response.json({error:{code:status===409?"stale_version":"unauthenticated"}},{status}));});
  if(window.__learningMode==="body-hung") return Promise.resolve({ok:true,status:200,redirected:false,json:()=>new Promise(resolve=>{window.__releaseEditBody=()=>resolve({data:learning});})});
  if(window.__learningMode==="network") return Promise.reject(new TypeError("fictional transport loss"));
  if(window.__learningMode==="500") return Promise.resolve(Response.json({error:{code:"internal_failure",message:"Fictional learning failure"}},{status:500}));
  if(window.__learningMode==="500-empty") return Promise.resolve(new Response(null,{status:500}));
  if(window.__learningMode==="500-misleading") return Promise.resolve(Response.json({error:{code:"internal_failure",message:"Fictional definitely not saved"}},{status:500}));
  if(["502","408","429"].includes(window.__learningMode)) return Promise.resolve(Response.json({error:{code:"internal_failure",message:"Fictional definitely not saved"}},{status:Number(window.__learningMode)}));
  if(window.__learningMode==="200-malformed") return Promise.resolve(new Response("not json",{status:200}));
  if(window.__learningMode==="202") return Promise.resolve(Response.json({data:learning},{status:202}));
  if(window.__learningMode.startsWith("receipt-")){const body=JSON.parse(init.body);const data={...learning,proposal:{...learning.proposal,version:2,exactText:body.exactText}};window.__savedLearning=data;const receipt={operationId:"00000000-0000-4000-8000-000000000012",commandType:"private_learning.edit",targetId:learning.proposal.id,resultingVersion:2,idempotencyStatus:"created",committedAt:"2026-01-01T00:00:00.000Z"};if(window.__learningMode==="receipt-wrong-target")receipt.targetId="00000000-0000-4000-8000-000000000013";if(window.__learningMode==="receipt-wrong-version")receipt.resultingVersion=3;if(window.__learningMode==="receipt-wrong-case")data.caseId="00000000-0000-4000-8000-000000000013";if(window.__learningMode==="receipt-wrong-text")data.proposal.exactText="Fictional contradictory text";if(window.__learningMode==="receipt-wrong-source")data.proposal.sourceOutcomeVersion=2;const payload=window.__learningMode==="receipt-missing"?{data}:{data,receipt};if(window.__learningMode==="receipt-delayed")return new Promise(resolve=>{window.__releaseEdit200=()=>resolve(Response.json(payload));});return Promise.resolve(Response.json(payload));}
  if(window.__learningMode==="500-stale") return Promise.resolve(Response.json({error:{code:"stale_version",message:"Fictional stale code"}},{status:500}));
  if(window.__learningMode==="400") return Promise.resolve(Response.json({error:{code:"invalid_request",message:"Fictional rejected edit"}},{status:400}));
  if(window.__learningMode==="401") return Promise.resolve(new Response(null,{status:401}));
  if(window.__learningMode==="deferred401") return new Promise(resolve=>{window.__releaseLearning401=()=>resolve(new Response(null,{status:401}));});
  if(window.__learningMode==="deferred409") return new Promise(resolve=>{window.__releaseLearning409=()=>resolve(Response.json({error:{code:"stale_version",message:"Fictional conflict"}},{status:409}));});
  return new Promise(()=>{});
 }
 if (r.method === "POST" && r.url.includes("/learning/memories/")) {
  if (window.__withdrawMode === "pending") return new Promise(() => {});
  if (window.__withdrawMode === "401") return Promise.resolve(new Response(null, { status: 401 }));
  if (window.__withdrawMode === "stale") return Promise.resolve(Response.json({ error: { code: "stale_version" } }, { status: 409 }));
  window.__withdrawApplied = true;
  return Promise.resolve(Response.json({
    data: withdrawnLearning,
    receipt: {
      operationId: "00000000-0000-4000-8000-000000000014",
      commandType: "private_memory.withdraw",
      targetId: activeMemory.id,
      resultingVersion: 2,
      idempotencyStatus: "created",
      committedAt: "2026-01-01T00:00:00.000Z"
    }
  }));
 }
 if(r.method==="POST" && r.url.includes("/shared-memory/")) return new Promise(resolve=>{window.__releaseChild=(status)=>resolve(Response.json({error:{code:"internal_failure"}},{status}));});
 if(r.method==="POST" && r.url.endsWith("/outcomes")) return new Promise(()=>{});
 throw new Error("Unexpected request "+r.method+" "+r.url);
};
const root=createRoot(document.getElementById("root"));
window.__mount=(id=actor)=>root.render(<PrivateOutcome actorUserId={id} initialOutcome={outcome} initialLearning={window.__withMemory?{...learning,memory:activeMemory}:learning} initialSharedMemoryState={{status:"available",memory}} modelProvider="fake"/>);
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
            "  (globalThis as unknown as { __learningEdit: unknown }).__learningEdit = editLearningProposal;\n" +
            "  (globalThis as unknown as { __learningDecide: unknown }).__learningDecide = decideLearningProposal;\n" +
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
  __learningMode:
    | "pending"
    | "500"
    | "500-empty"
    | "500-misleading"
    | "502"
    | "408"
    | "429"
    | "200-malformed"
    | "202"
    | "headers-hung"
    | "slow-headers-body"
    | "body-hung"
    | "receipt-missing"
    | "receipt-wrong-target"
    | "receipt-wrong-version"
    | "receipt-wrong-case"
    | "receipt-wrong-text"
    | "receipt-wrong-source"
    | "receipt-valid"
    | "receipt-delayed"
    | "500-stale"
    | "network"
    | "400"
    | "401"
    | "deferred401"
    | "deferred409";
  __withMemory: boolean;
  __withdrawMode: "pending" | "success" | "stale" | "401";
  __readMode: "normal" | "hung" | "202";
  __mount(actor?: string): void;
  __unmount(): void;
  __releaseLearning401(): void;
  __releaseLearning409(): void;
  __releaseEditHeaders(status: number): void;
  __releaseEditBody(): void;
  __releaseEdit200(): void;
  __releaseLearningRead(status: number): void;
  __write(action: "save" | "submit"): void;
  __learningEdit(): void;
  __learningDecide(action: "approve" | "reject"): void;
  __releaseChild(status: number): void;
  __releaseGet(status?: number): void;
  __invalidations: number;
  __requests: Array<{
    url: string;
    method: string;
    actor: string;
    key: string;
    body: string;
  }>;
};
async function setup(page: Page, holdGet = false, withMemory = false) {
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
    ({ hold, withMemory }) => {
      const w = window as unknown as Harness;
      w.__holdGet = hold;
      w.__withMemory = withMemory;
      w.__mount();
    },
    { hold: holdGet, withMemory },
  );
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
test("[ACTIVE-104] pending Learning blocks Outcome synchronously", async ({
  page,
}) => {
  await setup(page);
  await page.getByLabel("Wording to review").fill("Fictional learning draft B");
  await page.getByRole("button", { name: "Save wording", exact: true }).click();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as unknown as Harness).__requests.filter(
            (r) => r.method === "POST" && r.url.includes("/learning/"),
          ).length,
      ),
    )
    .toBe(1);
  await expect(
    page.getByRole("button", { name: "Submit corrected private version" }),
  ).toBeDisabled();
  await page.evaluate(() => (window as unknown as Harness).__write("submit"));
  expect(await outcomePosts(page)).toHaveLength(0);
});
for (const mode of ["500", "network"] as const) {
  test(`[ACTIVE-104] ${mode} Learning unknown blocks a new Outcome`, async ({
    page,
  }) => {
    await setup(page);
    await page.evaluate((value) => {
      (window as unknown as Harness).__learningMode = value;
    }, mode);
    await page
      .getByLabel("Wording to review")
      .fill("Fictional learning draft B");
    await page
      .getByLabel("Exact wording under private review")
      .fill("Fictional shared draft B");
    await page
      .getByRole("button", { name: "Save wording", exact: true })
      .click();
    await expect(
      page.getByText("The private wording change could not be confirmed."),
    ).toBeVisible();
    await expect(page.getByLabel("Wording to review")).toHaveValue(
      "Fictional learning draft B",
    );
    await expect(
      page.getByLabel("Exact wording under private review"),
    ).toHaveValue("Fictional shared draft B");
    // Natural click characterizes whether the current UI admits the parent write.
    const button = page.getByRole("button", {
      name: "Submit corrected private version",
    });
    if (await button.isEnabled()) await button.click();
    await page.evaluate(() => (window as unknown as Harness).__write("submit"));
    await expect.poll(() => outcomePosts(page).then((x) => x.length)).toBe(0);
    await expect(
      page.getByText(
        "The earlier private wording change may already have been saved or may still be processing.",
      ),
    ).toBeVisible();
    await expect(
      page.getByText(
        "Reloading may lose unsaved tool drafts and does not cancel the earlier request.",
      ),
    ).toBeVisible();
    await expect(
      page.getByRole("link", { name: "Reload private follow-up" }),
    ).toBeVisible();
    const learningSection = page.locator("section").filter({
      has: page.getByRole("heading", {
        name: "Nothing is remembered by default.",
      }),
    });
    for (const name of ["Save wording", "Approve for private use", "Reject"])
      await expect(
        learningSection.getByRole("button", { name, exact: true }),
      ).toBeDisabled();
    await page.evaluate(() => {
      const state = window as unknown as Harness;
      state.__learningEdit();
      state.__learningDecide("approve");
      state.__learningDecide("reject");
    });
    expect(
      (
        await page.evaluate(() => (window as unknown as Harness).__requests)
      ).filter((r) => r.method === "POST" && r.url.includes("/learning/"))
        .length,
    ).toBe(1);
  });
}

test("[ACTIVE-110] a definite 400 edit rejection permits a later explicit Outcome", async ({
  page,
}) => {
  await setup(page);
  await page.evaluate(() => {
    (window as unknown as Harness).__learningMode = "400";
  });
  await page.getByLabel("Wording to review").fill("Fictional rejected edit");
  await page.getByRole("button", { name: "Save wording", exact: true }).click();
  await expect(
    page.getByRole("status").filter({ hasText: "Fictional rejected edit" }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Submit corrected private version" })
    .click();
  await expect.poll(() => outcomePosts(page).then((x) => x.length)).toBe(1);
  await expect(
    page.getByText(
      "The earlier private wording change may already have been saved or may still be processing.",
    ),
  ).toHaveCount(0);
});

test("[ACTIVE-110] 500 with stale code does not refresh over either draft", async ({
  page,
}) => {
  await setup(page);
  await page.evaluate(() => {
    (window as unknown as Harness).__learningMode = "500-stale";
  });
  await page.getByLabel("Wording to review").fill("Fictional learning draft B");
  await page
    .getByLabel("Exact wording under private review")
    .fill("Fictional shared draft B");
  await page.getByRole("button", { name: "Save wording", exact: true }).click();
  await expect(
    page.getByText(
      "The earlier private wording change may already have been saved or may still be processing.",
    ),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Saving..." })).toHaveCount(0);
  await expect(page.getByLabel("Wording to review")).toHaveValue(
    "Fictional learning draft B",
  );
  await expect(
    page.getByLabel("Exact wording under private review"),
  ).toHaveValue("Fictional shared draft B");
  expect(
    (
      await page.evaluate(() => (window as unknown as Harness).__requests)
    ).filter(
      (request) =>
        request.method === "GET" && request.url.endsWith("/learning"),
    ),
  ).toHaveLength(0);
  await page.evaluate(() => (window as unknown as Harness).__write("submit"));
  expect(await outcomePosts(page)).toHaveLength(0);
});

for (const mode of ["500-empty", "500-misleading"] as const)
  test(`[ACTIVE-110] ${mode} is described as unconfirmed`, async ({ page }) => {
    await setup(page);
    await page.evaluate((value) => {
      (window as unknown as Harness).__learningMode = value;
    }, mode);
    await page
      .getByRole("button", { name: "Save wording", exact: true })
      .click();
    await expect(
      page.getByText(
        "The earlier private wording change may already have been saved or may still be processing.",
      ),
    ).toBeVisible();
    await expect(page.getByRole("button", { name: "Saving..." })).toHaveCount(
      0,
    );
    await expect(
      page.getByText("The private wording change could not be confirmed."),
    ).toBeVisible();
    await expect(page.getByText("Fictional definitely not saved")).toHaveCount(
      0,
    );
    await expect(
      page.getByText("The private memory change was not saved."),
    ).toHaveCount(0);
  });

for (const mode of ["502", "408", "429", "200-malformed", "202"] as const)
  test(`[ACTIVE-110] ${mode} Learning edit remains unconfirmed`, async ({
    page,
  }) => {
    await setup(page);
    await page.evaluate((value) => {
      (window as unknown as Harness).__learningMode = value;
    }, mode);
    await page.getByLabel("Wording to review").fill("Fictional learning B");
    await page
      .getByLabel("Exact wording under private review")
      .fill("Fictional shared B");
    await page
      .getByRole("button", { name: "Save wording", exact: true })
      .click();
    await expect(
      page.getByText(
        "The earlier private wording change may already have been saved or may still be processing.",
      ),
    ).toBeVisible();
    await expect(
      page.getByText("The private wording change could not be confirmed."),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Submit corrected private version" }),
    ).toBeDisabled();
    await expect(page.getByLabel("Wording to review")).toHaveValue(
      "Fictional learning B",
    );
    await expect(
      page.getByLabel("Exact wording under private review"),
    ).toHaveValue("Fictional shared B");
    await page.evaluate(() => (window as unknown as Harness).__write("submit"));
    expect(await outcomePosts(page)).toHaveLength(0);
  });

test("[ACTIVE-110] confirmed stale 409 preserves wording entered during edit", async ({
  page,
}) => {
  // Synthetic coexistence checks withdrawal admission, not natural reachability.
  await setup(page, false, true);
  await page.evaluate(() => {
    (window as unknown as Harness).__learningMode = "deferred409";
  });
  const editor = page.getByLabel("Wording to review");
  await editor.fill("Fictional edit A");
  await page.getByRole("button", { name: "Save wording", exact: true }).click();
  await expect
    .poll(() =>
      page.evaluate(
        () => typeof (window as unknown as Harness).__releaseLearning409,
      ),
    )
    .toBe("function");
  await editor.fill("Fictional later wording B");
  await page.evaluate(() =>
    (window as unknown as Harness).__releaseLearning409(),
  );
  await expect(
    page.getByText(
      "Your private wording may not be saved. Copy it before reloading to review the current version.",
    ),
  ).toBeVisible();
  await expect(editor).toHaveValue("Fictional later wording B");
  await expect(
    page.getByRole("button", { name: "Save wording", exact: true }),
  ).toBeDisabled();
  await expect(
    page.getByRole("button", { name: "Approve for private use" }),
  ).toBeDisabled();
  await expect(
    page.getByRole("button", { name: "Withdraw future use" }),
  ).toBeEnabled();
  await expect(
    page.getByRole("link", { name: "Reload private follow-up" }),
  ).toBeVisible();
  expect(
    (
      await page.evaluate(() => (window as unknown as Harness).__requests)
    ).filter(
      (request) =>
        request.method === "GET" && request.url.endsWith("/learning"),
    ),
  ).toHaveLength(0);
  await page.evaluate(() => (window as unknown as Harness).__write("submit"));
  expect(await outcomePosts(page)).toHaveLength(0);
});

test("[ACTIVE-110] a mounted Learning 401 invalidates the current identity", async ({
  page,
}) => {
  await setup(page);
  await page.evaluate(() => {
    (window as unknown as Harness).__learningMode = "401";
  });
  await page.getByRole("button", { name: "Save wording", exact: true }).click();
  await expect
    .poll(() =>
      page.evaluate(() => (window as unknown as Harness).__invalidations),
    )
    .toBe(1);
});

for (const replacement of ["actor", "unmount"] as const)
  test(`[ACTIVE-110] old Learning 401 cannot affect ${replacement} replacement`, async ({
    page,
  }) => {
    await setup(page);
    await page.evaluate(() => {
      (window as unknown as Harness).__learningMode = "deferred401";
    });
    await page
      .getByRole("button", { name: "Save wording", exact: true })
      .click();
    await expect
      .poll(() =>
        page.evaluate(
          () => typeof (window as unknown as Harness).__releaseLearning401,
        ),
      )
      .toBe("function");
    await page.evaluate((kind) => {
      const state = window as unknown as Harness;
      if (kind === "actor")
        state.__mount("00000000-0000-4000-8000-000000000011");
      else state.__unmount();
    }, replacement);
    if (replacement === "actor") {
      await expect
        .poll(() =>
          page.evaluate(() =>
            (window as unknown as Harness).__requests.some(
              (request) =>
                request.method === "GET" &&
                request.actor === "00000000-0000-4000-8000-000000000011",
            ),
          ),
        )
        .toBe(true);
      await expect(page.getByLabel("Wording to review")).toBeVisible();
    } else await expect(page.getByText("Replacement page")).toBeVisible();
    await page.evaluate(() =>
      (window as unknown as Harness).__releaseLearning401(),
    );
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

for (const mode of [
  "receipt-missing",
  "receipt-wrong-target",
  "receipt-wrong-version",
  "receipt-wrong-case",
  "receipt-wrong-text",
] as const)
  test(`[ACTIVE-110] ${mode} does not confirm Learning edit`, async ({
    page,
  }) => {
    await setup(page);
    await page.evaluate((value) => {
      (window as unknown as Harness).__learningMode = value;
    }, mode);
    await page.getByLabel("Wording to review").fill("Fictional learning B");
    await page
      .getByRole("button", { name: "Save wording", exact: true })
      .click();
    await expect(
      page.getByText(
        "The earlier private wording change may already have been saved or may still be processing.",
      ),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Submit corrected private version" }),
    ).toBeDisabled();
    await expect(page.getByLabel("Wording to review")).toHaveValue(
      "Fictional learning B",
    );
    expect(
      (
        await page.evaluate(() => (window as unknown as Harness).__requests)
      ).filter((r) => r.method === "GET" && r.url.endsWith("/learning")),
    ).toHaveLength(0);
  });

test("[ACTIVE-110] matching edit receipt and readback preserve later B", async ({
  page,
}) => {
  await setup(page);
  await page.evaluate(() => {
    (window as unknown as Harness).__learningMode = "receipt-delayed";
  });
  const editor = page.getByLabel("Wording to review");
  await editor.fill("Fictional sent A");
  await page.getByRole("button", { name: "Save wording", exact: true }).click();
  await expect
    .poll(() =>
      page.evaluate(
        () => typeof (window as unknown as Harness).__releaseEdit200,
      ),
    )
    .toBe("function");
  await editor.fill("Fictional later B");
  await page.evaluate(() => (window as unknown as Harness).__releaseEdit200());
  await expect(
    page.getByText(
      "Your later private wording changes were not included in the earlier save.",
    ),
  ).toBeVisible();
  await expect(editor).toHaveValue("Fictional later B");
  await expect(
    page.getByRole("button", { name: "Approve for private use" }),
  ).toBeDisabled();
});

test("[ACTIVE-110] mismatched proposal source requires current authority review", async ({
  page,
}) => {
  await setup(page);
  await page.evaluate(() => {
    (window as unknown as Harness).__learningMode = "receipt-wrong-source";
  });
  await page.getByLabel("Wording to review").fill("Fictional sent A");
  await page.getByRole("button", { name: "Save wording", exact: true }).click();
  await expect(
    page.getByText(
      "The earlier private wording was saved, but the current memory could not be verified. Copy unsaved wording before reloading.",
    ),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Approve for private use" }),
  ).toBeDisabled();
  await expect(
    page.getByRole("button", { name: "Submit corrected private version" }),
  ).toBeDisabled();
});

test("[ACTIVE-110] matching edit receipt and current projection allow ordinary continuation", async ({
  page,
}) => {
  await setup(page);
  await page.evaluate(() => {
    (window as unknown as Harness).__learningMode = "receipt-valid";
  });
  await page.getByLabel("Wording to review").fill("Fictional saved A");
  await page.getByRole("button", { name: "Save wording", exact: true }).click();
  await expect(
    page.getByText(
      "Your private proposal wording was saved as a new unapproved version.",
    ),
  ).toBeVisible();
  await expect(page.getByLabel("Wording to review")).toHaveValue(
    "Fictional saved A",
  );
  await expect(
    page.getByRole("button", { name: "Approve for private use" }),
  ).toBeEnabled();
  await expect(
    page.getByRole("button", { name: "Submit corrected private version" }),
  ).toBeEnabled();
});

test("[ACTIVE-110] late readback 200 cannot replace B after confirmed receipt timeout", async ({
  page,
}) => {
  await page.clock.install();
  await setup(page);
  await page.evaluate(() => {
    const state = window as unknown as Harness;
    state.__learningMode = "receipt-valid";
    state.__readMode = "hung";
  });
  await page.getByLabel("Wording to review").fill("Fictional saved A");
  await page.getByRole("button", { name: "Save wording", exact: true }).click();
  await expect
    .poll(() =>
      page.evaluate(
        () => typeof (window as unknown as Harness).__releaseLearningRead,
      ),
    )
    .toBe("function");
  await page.getByLabel("Wording to review").fill("Fictional later B");
  await page.clock.fastForward(10001);
  await expect(
    page.getByText(
      "The earlier private wording was saved, but the current memory could not be verified. Copy unsaved wording before reloading.",
    ),
  ).toBeVisible();
  await page.evaluate(() =>
    (window as unknown as Harness).__releaseLearningRead(200),
  );
  await page.clock.runFor(100);
  await expect(page.getByLabel("Wording to review")).toHaveValue(
    "Fictional later B",
  );
  await expect(
    page.getByRole("button", { name: "Approve for private use" }),
  ).toBeDisabled();
});

test("[ACTIVE-110] readback 202 cannot establish current authority", async ({
  page,
}) => {
  await setup(page);
  await page.evaluate(() => {
    const state = window as unknown as Harness;
    state.__learningMode = "receipt-valid";
    state.__readMode = "202";
  });
  await page.getByRole("button", { name: "Save wording", exact: true }).click();
  await expect(
    page.getByText(
      "The earlier private wording was saved, but the current memory could not be verified. Copy unsaved wording before reloading.",
    ),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Approve for private use" }),
  ).toBeDisabled();
});

for (const replacement of ["actor", "unmount"] as const)
  test(`[ACTIVE-110] timed-out readback 401 cannot affect ${replacement}`, async ({
    page,
  }) => {
    await page.clock.install();
    await setup(page);
    await page.evaluate(() => {
      const state = window as unknown as Harness;
      state.__learningMode = "receipt-valid";
      state.__readMode = "hung";
    });
    await page
      .getByRole("button", { name: "Save wording", exact: true })
      .click();
    await expect
      .poll(() =>
        page.evaluate(
          () => typeof (window as unknown as Harness).__releaseLearningRead,
        ),
      )
      .toBe("function");
    await page.clock.fastForward(10001);
    await expect(
      page.getByText(
        "The earlier private wording was saved, but the current memory could not be verified. Copy unsaved wording before reloading.",
      ),
    ).toBeVisible();
    await page.evaluate((value) => {
      const state = window as unknown as Harness;
      if (value === "actor")
        state.__mount("00000000-0000-4000-8000-000000000011");
      else state.__unmount();
    }, replacement);
    if (replacement === "actor")
      await expect
        .poll(() =>
          page.evaluate(() =>
            (window as unknown as Harness).__requests.some(
              (r) =>
                r.method === "GET" &&
                r.actor === "00000000-0000-4000-8000-000000000011",
            ),
          ),
        )
        .toBe(true);
    else await expect(page.getByText("Replacement page")).toBeVisible();
    await page.evaluate(() =>
      (window as unknown as Harness).__releaseLearningRead(401),
    );
    await page.clock.runFor(100);
    expect(
      await page.evaluate(() => (window as unknown as Harness).__invalidations),
    ).toBe(0);
  });

test("[ACTIVE-110] matching edit receipt with hung readback releases withdrawal and holds authority", async ({
  page,
}) => {
  await page.clock.install();
  await setup(page, false, true);
  await page.evaluate(() => {
    const state = window as unknown as Harness;
    state.__learningMode = "receipt-valid";
    state.__readMode = "hung";
  });
  await page.getByRole("button", { name: "Save wording", exact: true }).click();
  await expect
    .poll(() =>
      page.evaluate(
        () => typeof (window as unknown as Harness).__releaseLearningRead,
      ),
    )
    .toBe("function");
  await page.clock.fastForward(10001);
  await expect(
    page.getByText(
      "The earlier private wording was saved, but the current memory could not be verified. Copy unsaved wording before reloading.",
    ),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Withdraw future use" }),
  ).toBeEnabled();
  await expect(
    page.getByRole("button", { name: "Submit corrected private version" }),
  ).toBeDisabled();
  await page.evaluate(() =>
    (window as unknown as Harness).__releaseLearningRead(401),
  );
  await expect
    .poll(() =>
      page.evaluate(() => (window as unknown as Harness).__invalidations),
    )
    .toBe(1);
});

test("[ACTIVE-110] unknown edit does not block an explicitly available withdrawal", async ({
  page,
}) => {
  // Synthetic coexistence tests UI admission only; it is not a claim that this projection naturally occurs.
  await setup(page, false, true);
  await page.evaluate(() => {
    (window as unknown as Harness).__learningMode = "500";
  });
  await page.getByRole("button", { name: "Save wording", exact: true }).click();
  await expect(
    page.getByText("The private wording change could not be confirmed."),
  ).toBeVisible();
  await page.getByRole("button", { name: "Withdraw future use" }).click();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as unknown as Harness).__requests.filter(
            (r) => r.method === "POST" && r.url.includes("/learning/memories/"),
          ).length,
      ),
    )
    .toBe(1);
});

for (const mode of ["success", "stale"] as const)
  test(`[ACTIVE-110] ${mode} withdrawal preserves held Learning wording`, async ({
    page,
  }) => {
    // Synthetic coexistence and projections exercise the UI boundary only.
    await setup(page, false, true);
    await page.evaluate((value) => {
      const state = window as unknown as Harness;
      state.__learningMode = "500";
      state.__withdrawMode = value;
    }, mode);
    await page
      .getByLabel("Wording to review")
      .fill("Fictional unsaved Learning B");
    await page
      .getByLabel("Exact wording under private review")
      .fill("Fictional unsaved shared B");
    await page
      .getByRole("button", { name: "Save wording", exact: true })
      .click();
    await expect(
      page.getByText("The private wording change could not be confirmed."),
    ).toBeVisible();
    await page.getByRole("button", { name: "Withdraw future use" }).click();
    if (mode === "success") {
      await expect(
        page.getByText("Your companion no longer uses this.", { exact: false }),
      ).toBeVisible();
    } else {
      await expect(
        page.getByText("The withdrawal could not be confirmed.", {
          exact: false,
        }),
      ).toBeVisible();
      await expect(
        page.getByText("Your companion no longer uses this.", { exact: false }),
      ).toHaveCount(0);
    }
    await expect(
      page.getByLabel(
        mode === "success" ? "Unsaved private wording" : "Wording to review",
      ),
    ).toHaveValue("Fictional unsaved Learning B");
    await expect(
      page.getByLabel("Exact wording under private review"),
    ).toHaveValue("Fictional unsaved shared B");
    await expect(
      page.getByRole("button", { name: "Submit corrected private version" }),
    ).toBeDisabled();
  });

test("[ACTIVE-110] actor replacement does not inherit a held Learning draft", async ({
  page,
}) => {
  await setup(page);
  await page.evaluate(() => {
    (window as unknown as Harness).__learningMode = "500";
  });
  await page.getByLabel("Wording to review").fill("Fictional old actor B");
  await page.getByRole("button", { name: "Save wording", exact: true }).click();
  await expect(
    page.getByText("The private wording change could not be confirmed."),
  ).toBeVisible();
  await page.evaluate(() =>
    (window as unknown as Harness).__mount(
      "00000000-0000-4000-8000-000000000011",
    ),
  );
  await expect
    .poll(() =>
      page.evaluate(() =>
        (window as unknown as Harness).__requests.some(
          (request) =>
            request.method === "GET" &&
            request.actor === "00000000-0000-4000-8000-000000000011",
        ),
      ),
    )
    .toBe(true);
  await expect(page.getByLabel("Wording to review")).toHaveValue(
    "Fictional saved learning",
  );
  await expect(
    page.getByText(
      "The earlier private wording change may already have been saved or may still be processing.",
    ),
  ).toHaveCount(0);
});

test("[ACTIVE-110] withdrawal 401 invalidates the mounted held identity", async ({
  page,
}) => {
  await setup(page, false, true);
  await page.evaluate(() => {
    const state = window as unknown as Harness;
    state.__learningMode = "500";
    state.__withdrawMode = "401";
  });
  await page.getByRole("button", { name: "Save wording", exact: true }).click();
  await expect(
    page.getByText("The private wording change could not be confirmed."),
  ).toBeVisible();
  await page.getByRole("button", { name: "Withdraw future use" }).click();
  await expect
    .poll(() =>
      page.evaluate(() => (window as unknown as Harness).__invalidations),
    )
    .toBe(1);
  expect(
    await page.evaluate(() =>
      document.documentElement.getAttribute(
        "data-authenticated-principal-invalid",
      ),
    ),
  ).toBe("true");
});

test("[ACTIVE-110] ordinary withdrawal does not expose a held draft", async ({
  page,
}) => {
  await setup(page, false, true);
  await page.evaluate(() => {
    (window as unknown as Harness).__withdrawMode = "success";
  });
  await page.getByRole("button", { name: "Withdraw future use" }).click();
  await expect(
    page.getByText("Your companion no longer uses this.", { exact: false }),
  ).toBeVisible();
  await expect(page.getByLabel("Unsaved private wording")).toHaveCount(0);
});

for (const mode of ["headers-hung", "body-hung"] as const)
  test(`[ACTIVE-110] ${mode} deadline allows explicit withdrawal while preserving B`, async ({
    page,
  }) => {
    await page.clock.install();
    await setup(page, false, true);
    await page.evaluate((value) => {
      (window as unknown as Harness).__learningMode = value;
    }, mode);
    await page
      .getByLabel("Wording to review")
      .fill("Fictional held Learning B");
    await page
      .getByLabel("Exact wording under private review")
      .fill("Fictional held shared B");
    await page
      .getByRole("button", { name: "Save wording", exact: true })
      .click();
    await expect(
      page.getByRole("button", { name: "Withdraw future use" }),
    ).toBeDisabled();
    await page.clock.fastForward(10001);
    await expect(
      page.getByText(
        "The earlier private wording change may already have been saved or may still be processing.",
      ),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Withdraw future use" }),
    ).toBeEnabled();
    await expect(
      page.getByRole("button", { name: "Submit corrected private version" }),
    ).toBeDisabled();
    await expect(page.getByLabel("Wording to review")).toHaveValue(
      "Fictional held Learning B",
    );
    await expect(
      page.getByLabel("Exact wording under private review"),
    ).toHaveValue("Fictional held shared B");
    await page.getByRole("button", { name: "Withdraw future use" }).click();
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            (window as unknown as Harness).__requests.filter(
              (r) =>
                r.method === "POST" && r.url.includes("/learning/memories/"),
            ).length,
        ),
      )
      .toBe(1);
  });

test("[ACTIVE-110] slow headers and body share one deadline", async ({
  page,
}) => {
  await page.clock.install();
  await setup(page, false, true);
  await page.evaluate(() => {
    (window as unknown as Harness).__learningMode = "slow-headers-body";
  });
  await page.getByRole("button", { name: "Save wording", exact: true }).click();
  await page.clock.fastForward(9000);
  await page.evaluate(() =>
    (window as unknown as Harness).__releaseEditHeaders(200),
  );
  await expect
    .poll(() =>
      page.evaluate(
        () => typeof (window as unknown as Harness).__releaseEditBody,
      ),
    )
    .toBe("function");
  await page.clock.fastForward(1001);
  await expect(
    page.getByText(
      "The earlier private wording change may already have been saved or may still be processing.",
    ),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Withdraw future use" }),
  ).toBeEnabled();
});

for (const status of [200, 409, 401] as const)
  test(`[ACTIVE-110] timeout then late ${status} respects held identity and drafts`, async ({
    page,
  }) => {
    await page.clock.install();
    await setup(page);
    await page.evaluate(() => {
      (window as unknown as Harness).__learningMode = "headers-hung";
    });
    await page
      .getByLabel("Wording to review")
      .fill("Fictional held Learning B");
    await page
      .getByRole("button", { name: "Save wording", exact: true })
      .click();
    await page.clock.fastForward(10001);
    await expect(
      page.getByText(
        "The earlier private wording change may already have been saved or may still be processing.",
      ),
    ).toBeVisible();
    await page.evaluate(
      (value) => (window as unknown as Harness).__releaseEditHeaders(value),
      status,
    );
    if (status === 401)
      await expect
        .poll(() =>
          page.evaluate(() => (window as unknown as Harness).__invalidations),
        )
        .toBe(1);
    else {
      await page.clock.runFor(100);
      await expect(page.getByLabel("Wording to review")).toHaveValue(
        "Fictional held Learning B",
      );
      await expect(
        page.getByRole("button", { name: "Submit corrected private version" }),
      ).toBeDisabled();
      expect(
        (
          await page.evaluate(() => (window as unknown as Harness).__requests)
        ).filter((r) => r.method === "GET" && r.url.endsWith("/learning")),
      ).toHaveLength(0);
    }
  });

for (const replacement of ["actor", "unmount"] as const)
  test(`[ACTIVE-110] timeout late 401 cannot affect ${replacement}`, async ({
    page,
  }) => {
    await page.clock.install();
    await setup(page);
    await page.evaluate(() => {
      (window as unknown as Harness).__learningMode = "headers-hung";
    });
    await page
      .getByRole("button", { name: "Save wording", exact: true })
      .click();
    await page.clock.fastForward(10001);
    await expect(
      page.getByText(
        "The earlier private wording change may already have been saved or may still be processing.",
      ),
    ).toBeVisible();
    await page.evaluate((value) => {
      const state = window as unknown as Harness;
      if (value === "actor")
        state.__mount("00000000-0000-4000-8000-000000000011");
      else state.__unmount();
    }, replacement);
    if (replacement === "actor")
      await expect
        .poll(() =>
          page.evaluate(() =>
            (window as unknown as Harness).__requests.some(
              (r) =>
                r.method === "GET" &&
                r.actor === "00000000-0000-4000-8000-000000000011",
            ),
          ),
        )
        .toBe(true);
    else await expect(page.getByText("Replacement page")).toBeVisible();
    await page.evaluate(() =>
      (window as unknown as Harness).__releaseEditHeaders(401),
    );
    await page.clock.runFor(100);
    expect(
      await page.evaluate(() => (window as unknown as Harness).__invalidations),
    ).toBe(0);
  });
