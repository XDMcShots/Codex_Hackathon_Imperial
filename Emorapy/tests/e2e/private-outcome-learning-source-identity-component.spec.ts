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
const actor="00000000-0000-4000-8000-000000000001", caseId="00000000-0000-4000-8000-000000000002", outcomeId="00000000-0000-4000-8000-000000000003", otherId="00000000-0000-4000-8000-000000000004";
const answers={feltHeard:"yes",accurateRepresentation:"yes",agreementRealistic:"yes",activityEffect:"helped",communicationBehavior:"yes",privateReflection:"Fictional visible outcome draft",shareableInsightDraft:"Fictional insight",privateSupportRequested:false};
const outcome={caseId,outcomeId,version:3,status:"submitted",neutralTopic:"Fictional Case",promptSchemaVersion:"private_outcome_v1",source:null,completionReport:null,answers,submittedAt:"2026-01-01T00:00:00.000Z",skippedAt:null,privacyBoundary:"Only you",availableActions:["save_outcome","submit_outcome"]};
const learning={caseId,sourceOutcomeId:outcomeId,sourceOutcomeVersion:3,eligibility:"eligible",proposal:null,memory:null,latestRun:null,privacyBoundary:"Only you",availableActions:["generate_proposal"]};
window.__requests=[];
window.fetch=(url,init)=>{
 const request={url:String(url),method:init?.method??"GET",body:init?.body,actor:new Headers(init?.headers).get("X-Emorapy-Expected-Principal")};window.__requests.push(request);
 if(request.method==="GET"&&request.url.endsWith("/shared-memory")) return Promise.resolve(Response.json({error:{code:"internal_failure"}},{status:500}));
 if(request.method==="POST"&&request.url.endsWith("/learning/runs"))return new Promise(()=>{});
 throw new Error("Unexpected fictional request");
};
const root=createRoot(document.getElementById("root"));
window.__mount=(scenario)=>{
 const changed=scenario==="id"?{...learning,sourceOutcomeId:otherId}:scenario==="version"?{...learning,sourceOutcomeVersion:4}:scenario==="missing"?{...learning,sourceOutcomeId:null}:learning;
 root.render(<PrivateOutcome actorUserId={actor} initialOutcome={outcome} initialLearning={changed} initialSharedMemoryState={{status:"not_loaded"}} modelProvider="fake"/>);
};
`;
const plugin = {
  name: "private-learning-source-fixture",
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
          "  (globalThis as unknown as { __generate: unknown }).__generate = generateLearningProposal;\n" +
            anchor,
        ),
        loader: "tsx",
        resolveDir: path.dirname(sourcePath),
      };
    });
  },
};
type Harness = {
  __mount(scenario: string): void;
  __generate(): void;
  __requests: Array<{
    url: string;
    method: string;
    body?: string;
    actor: string | null;
  }>;
};
async function setup(page: Page, scenario: string) {
  const result = await esbuild.build({
    stdin: {
      contents: fixture,
      resolveDir: process.cwd(),
      sourcefile: "source-identity.fixture.tsx",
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
  await page.route("https://learning-source.fixture.test/", (route) =>
    route.fulfill({
      status: 200,
      contentType: "text/html",
      body: '<!doctype html><html><body><div id="root"></div></body></html>',
    }),
  );
  await page.goto("https://learning-source.fixture.test/");
  await page.addScriptTag({ content: result.outputFiles[0]!.text });
  await page.evaluate(
    (value) => (window as unknown as Harness).__mount(value),
    scenario,
  );
  await expect(
    page.getByRole("heading", { name: "Nothing is remembered by default." }),
  ).toBeVisible();
}
async function posts(page: Page) {
  return (
    await page.evaluate(() => (window as unknown as Harness).__requests)
  ).filter(
    (request) =>
      request.method === "POST" && request.url.endsWith("/learning/runs"),
  );
}
for (const scenario of ["id", "version", "missing"] as const) {
  test(`[ACTIVE-112] ${scenario} mismatch holds generation and explains why`, async ({
    page,
  }) => {
    await setup(page, scenario);
    const button = page.getByRole("button", {
      name: "Draft a private memory note",
    });
    await expect.soft(button).toBeDisabled();
    await expect
      .soft(
        page
          .getByRole("region", { name: "Nothing is remembered by default." })
          .getByText(
            /(?=.*(?:learning|memory|note))(?=.*(?:source|outcome))(?=.*(?:match|changed|different|inconsistent|unverified|recheck))/i,
          )
          .first(),
      )
      .toBeVisible();
    await page.evaluate(() => (window as unknown as Harness).__generate());
    await page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );
    expect.soft(await posts(page)).toHaveLength(0);
    await expect(page.getByLabel("Private reflection · optional")).toHaveValue(
      "Fictional visible outcome draft",
    );
  });
}
test("[ACTIVE-112] matching source generation sends exact Outcome ID and version", async ({
  page,
}) => {
  await setup(page, "matching");
  const button = page.getByRole("button", {
    name: "Draft a private memory note",
  });
  await expect(button).toBeEnabled();
  await button.click();
  await expect.poll(() => posts(page).then((items) => items.length)).toBe(1);
  const sent = (await posts(page))[0]!;
  expect(sent.actor).toBe("00000000-0000-4000-8000-000000000001");
  expect(JSON.parse(sent.body!)).toEqual({
    expectedOutcomeId: "00000000-0000-4000-8000-000000000003",
    expectedOutcomeVersion: 3,
  });
});
