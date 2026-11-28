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
import { SharedMemoryPrivatePanel } from "@/features/outcome/shared-memory-private-panel";
const actor="00000000-0000-4000-8000-000000000001",caseId="00000000-0000-4000-8000-000000000002",proposalId="00000000-0000-4000-8000-000000000003",sourceId="00000000-0000-4000-8000-000000000004";
const source={privateProposalId:sourceId,privateProposalVersion:1,sourceOutcomeVersion:1,exactText:"Fictional private source",claimType:"source_perspective"};
const proposal={id:proposalId,version:1,status:"draft",decisionExpired:false,target:"case_limited_perspective",exactText:source.exactText,claimType:"source_perspective",effect:{audience:"case_participants",scope:"current_case",purpose:"repair_conversation",duration:"30_days_or_case_end",expectedEffect:"Fictional current-case effect",reviewAt:null,expiresAt:"2027-01-01T00:00:00.000Z"},sourceOutcomeVersion:1,createdAt:"2026-01-01T00:00:00.000Z"};
const memory={private:{caseId,privacyBoundary:"Fictional owner only",source,proposal:null,availableActions:["create_proposal"]},shared:{caseId,relationshipId:"00000000-0000-4000-8000-000000000005",proposals:[],items:[],boundary:"Fictional shared boundary"}};
window.__requests=[];window.__mode="headers";window.__invalidations=0;window.__released=false;window.__current=memory;
window.fetch=(url,init)=>{
 const req={url:String(url),method:init?.method??"GET",actor:new Headers(init?.headers).get("X-Emorapy-Expected-Principal"),key:new Headers(init?.headers).get("Idempotency-Key"),body:init?.body};window.__requests.push(req);
 if(req.method==="GET"){
  if(window.__mode==="read-denied")return Promise.resolve(Response.json({error:{code:"safety_hold"}},{status:403}));
  if(window.__mode==="bad-readback" && window.__current!==memory)return new Promise(resolve=>{window.__releaseRead=()=>resolve(Response.json({data:{...window.__current,private:{...window.__current.private,proposal:{...proposal,effect:undefined}}}}));});
  return Promise.resolve(Response.json({data:window.__current}));
 }
 const data={...memory,private:{...memory.private,proposal,availableActions:["edit_proposal","approve_proposal","reject_proposal"]}};
 const receipt={operationId:"00000000-0000-4000-8000-000000000006",commandType:"shared_memory.create_proposal",targetId:proposalId,resultingVersion:1,idempotencyStatus:"replayed",committedAt:"2026-01-01T00:00:00.000Z"};
 if(window.__mode==="success" || window.__mode==="bad-readback"){window.__current=data;return Promise.resolve(Response.json({data,receipt}));}
 if(window.__mode==="bad-effect")return Promise.resolve(Response.json({data:{...data,private:{...data.private,proposal:{...proposal,effect:undefined}}},receipt}));
 if(window.__mode==="missing-source" || window.__mode==="missing-proposal")return Promise.resolve(Response.json({data:{...data,private:{...data.private,source:window.__mode==="missing-source"?null:source,proposal:window.__mode==="missing-proposal"?null:proposal}},receipt}));
 if(window.__mode==="action-denied")return Promise.resolve(Response.json({error:{code:"safety_hold"}},{status:403}));
 if(window.__mode==="conflict")return Promise.resolve(Response.json({error:{code:"invalid_transition"}},{status:409}));
 if(window.__mode==="bad-receipt")return Promise.resolve(Response.json({data,receipt:{...receipt,targetId:caseId}}));
 if(window.__mode==="bad-command")return Promise.resolve(Response.json({data,receipt:{...receipt,commandType:"shared_memory.edit_proposal"}}));
 if(window.__mode==="advanced" || window.__mode==="active" || window.__mode==="expired" || window.__mode==="changed-source") {
  const p={...proposal,version:window.__mode==="advanced"?2:1,status:window.__mode==="active"?"active":"draft",decisionExpired:window.__mode==="expired"};
  return Promise.resolve(Response.json({data:{...data,private:{...data.private,proposal:p,source:window.__mode==="changed-source"?{...source,privateProposalVersion:2}:source}},receipt}));
 }
 if(window.__mode==="body")return Promise.resolve(new Response(new ReadableStream({start(controller){window.__releaseBody=()=>{controller.enqueue(new TextEncoder().encode(JSON.stringify({data,receipt})));controller.close();window.__released=true;};}}),{status:200,headers:{"Content-Type":"application/json"}}));
 return new Promise(resolve=>{window.__releaseResponse=(status)=>{resolve(status===401?new Response(null,{status:401}):Response.json({data,receipt}));window.__released=true;};});
};
function Harness(){const [mounted,setMounted]=React.useState(true);const [key,setKey]=React.useState("fixture");window.__unmount=()=>setMounted(false);window.__refresh=()=>setKey("second");return mounted?<SharedMemoryPrivatePanel actorUserId={actor} caseId={caseId} initialState={{status:"available",memory}} refreshKey={key}/>:<p>Replacement page</p>;}
createRoot(document.getElementById("root")).render(<Harness/>);
`;
const plugin = {
  name: "create-unknown-controlled",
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
      sourcefile: "create-unknown.fixture.tsx",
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
  __releaseRead(): void;
  __refresh(): void;
  __unmount(): void;
};
async function setup(page: Page, mode: string) {
  const script = await bundle();
  await page.clock.install();
  await page.route("https://create-unknown.fixture.test/", (route) =>
    route.fulfill({
      status: 200,
      contentType: "text/html",
      body: '<!doctype html><html><body><div id="root"></div></body></html>',
    }),
  );
  await page.goto("https://create-unknown.fixture.test/");
  await page.addScriptTag({ content: script });
  await expect(
    page.getByRole("button", { name: "Review exact shared effect" }),
  ).toBeEnabled();
  await expect
    .poll(() =>
      page.evaluate(() => (window as unknown as Harness).__requests.length),
    )
    .toBe(1);
  await page.evaluate((mode) => {
    (window as unknown as Harness).__mode = mode;
  }, mode);
  await page
    .getByRole("button", { name: "Review exact shared effect" })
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
}
for (const mode of ["headers", "body"] as const) {
  test(`[ACTIVE-105] controlled create ${mode} deadline keeps exact operation for explicit retry`, async ({
    page,
  }) => {
    await setup(page, mode);
    await page.clock.fastForward(10_001);
    const retry = page.getByRole("button", {
      name: "Retry same draft request",
    });
    await expect(retry).toBeVisible();
    await expect(
      page.getByText(
        "Retrying may create this private draft for the first time. Creating a draft does not share it with your partner.",
      ),
    ).toBeVisible();
    await expect(
      page.getByRole("radio", { name: /Shared fact/ }),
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
        "A private shared-memory draft was created. Your partner still cannot see it.",
      ),
    ).toBeVisible();
    const requests = (
      await page.evaluate(() => (window as unknown as Harness).__requests)
    ).filter((x) => x.method === "POST");
    expect(requests).toHaveLength(2);
    expect(requests[0]).toEqual(requests[1]);
  });
}
for (const after of ["timeout", "unmount"] as const)
  for (const status of [200, 401] as const) {
    test(`[ACTIVE-105] controlled create late ${status} after ${after}`, async ({
      page,
    }) => {
      await setup(page, "headers");
      if (after === "timeout") {
        await page.clock.fastForward(10_001);
        await expect(
          page.getByRole("button", { name: "Retry same draft request" }),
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
      else if (status === 200)
        await expect(
          page.getByRole("button", { name: "Retry same draft request" }),
        ).toBeVisible();
    });
  }
test("[ACTIVE-105] malformed create receipt cannot settle unknown", async ({
  page,
}) => {
  await setup(page, "bad-command");
  await expect(
    page.getByRole("button", { name: "Retry same draft request" }),
  ).toBeVisible();
  await expect(page.getByRole("radio", { name: /Shared fact/ })).toBeDisabled();
});
for (const mode of [
  "advanced",
  "active",
  "expired",
  "changed-source",
  "missing-source",
  "missing-proposal",
  "bad-receipt",
  "bad-effect",
] as const) {
  test(`[ACTIVE-105] create receipt with ${mode} current projection requires review`, async ({
    page,
  }) => {
    await setup(page, mode);
    await expect(
      page.getByText(
        "A private shared-memory draft was created. Your partner still cannot see it.",
      ),
    ).toHaveCount(0);
    await expect(
      page.getByText(
        "The current private proposal could not be verified. Reload to review it; unsaved changes may be lost.",
      ),
    ).toBeVisible();
  });
}
test("[ACTIVE-105] retry 409 does not settle earlier unknown create", async ({
  page,
}) => {
  await setup(page, "headers");
  await page.clock.fastForward(10_001);
  const retry = page.getByRole("button", { name: "Retry same draft request" });
  await expect(retry).toBeVisible();
  await page.evaluate(() => {
    (window as unknown as Harness).__mode = "conflict";
  });
  await retry.click();
  await expect(retry).toBeHidden();
  await expect(page.getByRole("radio", { name: /Shared fact/ })).toBeDisabled();
  await expect(
    page.getByText("Your private draft request could not be confirmed."),
  ).toBeVisible();
  const requests = (
    await page.evaluate(() => (window as unknown as Harness).__requests)
  ).filter((x) => x.method === "POST");
  expect(requests).toHaveLength(2);
  expect(requests[0]).toEqual(requests[1]);
});

test("[ACTIVE-105] malformed create proposal cannot render without effect", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await setup(page, "bad-effect");
  await expect(
    page.getByText(
      "The current private proposal could not be verified. Reload to review it; unsaved changes may be lost.",
    ),
  ).toBeVisible();
  await expect(page.getByRole("radio", { name: /Shared fact/ })).toBeDisabled();
  expect(errors).toEqual([]);
});
test("[ACTIVE-105] malformed delayed create readback holds review without rendering it", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await setup(page, "bad-readback");
  await expect
    .poll(() =>
      page.evaluate(() => typeof (window as unknown as Harness).__releaseRead),
    )
    .toBe("function");
  await expect(
    page.getByLabel("Exact wording under private review"),
  ).toHaveValue("Fictional private source");
  await page.evaluate(() => (window as unknown as Harness).__releaseRead());
  await expect(
    page.getByText(
      "The current private proposal could not be verified. Reload to review it; unsaved changes may be lost.",
    ),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Approve exact shared effect" }),
  ).toBeDisabled();
  expect(errors).toEqual([]);
});

for (const mode of ["action-denied", "read-denied"] as const) {
  test(`[ACTIVE-105] create ${mode} hides content while retaining an unconfirmed retry warning`, async ({
    page,
  }) => {
    await setup(page, mode === "action-denied" ? mode : "headers");
    if (mode === "read-denied") {
      await page.clock.fastForward(10_001);
      await expect(
        page.getByRole("button", { name: "Retry same draft request" }),
      ).toBeVisible();
      await page.evaluate(() => {
        const w = window as unknown as Harness;
        w.__mode = "read-denied";
        w.__refresh();
      });
    }
    await expect(
      page.getByRole("heading", { name: "Shared memory is unavailable." }),
    ).toBeVisible();
    await expect(
      page.getByText(
        "A previous private draft request may still be processing. Reloading loses its retry and may lose unsaved changes.",
      ),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Retry same draft request" }),
    ).toHaveCount(0);
    await expect(page.getByText("Fictional private source")).toHaveCount(0);
    const requests = (
      await page.evaluate(() => (window as unknown as Harness).__requests)
    ).filter((x) => x.method === "POST");
    expect(requests).toHaveLength(1);
  });
}
