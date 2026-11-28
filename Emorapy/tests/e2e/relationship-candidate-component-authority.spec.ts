import { createRequire } from "node:module";
import path from "node:path";
import { expect, test } from "@playwright/test";

type Builder = {
  build(
    options: Record<string, unknown>,
  ): Promise<{ outputFiles: Array<{ text: string }> }>;
};
type BuildPlugin = {
  onResolve(
    options: { filter: RegExp },
    callback: (args: { path: string }) => { path: string; namespace: string },
  ): void;
  onLoad(
    options: { filter: RegExp; namespace: string },
    callback: () => { contents: string; loader: "js" },
  ): void;
};
const fromProject = createRequire(path.join(process.cwd(), "package.json"));
const esbuild = createRequire(fromProject.resolve("tsx"))("esbuild") as Builder;
const actor = "00000000-0000-4000-8000-000000000001";
const fixture = String.raw`
import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { ConversationWorkspace } from "@/features/chats/conversation-workspace";
import { RelationshipPanel } from "@/features/relationship/relationship-panel";
function Harness() {
  const [visible, setVisible] = useState(true);
  window.__candidateHarness = { unmount: () => setVisible(false), remount: () => setVisible(true) };
  return <ConversationWorkspace><header>Mounted Maya</header>
    {visible ? <RelationshipPanel currentUserId="${actor}" initialProposal={null}
      initialLifecycle={null} candidate={null} connectionCode="ABCDEFGH2345"
      minimumExpiresOn="2026-01-01" defaultExpiresOn="2026-12-01" />
      : <p>Replacement view</p>}
  </ConversationWorkspace>;
}
createRoot(document.getElementById("root")).render(<Harness />);
`;
const plugin = {
  name: "candidate-component-css",
  setup(build: BuildPlugin) {
    build.onResolve({ filter: /\.css$/ }, ({ path: cssPath }) => ({
      path: cssPath,
      namespace: "fixture-css",
    }));
    build.onLoad({ filter: /.*/, namespace: "fixture-css" }, () => ({
      contents:
        "export default new Proxy({}, { get: (_, key) => String(key) });",
      loader: "js",
    }));
  },
};
async function bundle() {
  const result = await esbuild.build({
    stdin: {
      contents: fixture,
      resolveDir: process.cwd(),
      sourcefile: "candidate-authority.fixture.tsx",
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
  const resultText = result.outputFiles[0]?.text;
  if (!resultText) throw new Error("No component bundle");
  return resultText;
}

for (const mode of [
  "401",
  "403",
  "404",
  "200",
  "late-401",
  "late-200",
] as const) {
  test(`[ACTIVE-084] controlled candidate component ${mode}`, async ({
    page,
  }) => {
    const script = await bundle();
    let count = 0,
      header = "",
      pathSeen = "",
      delivered = false,
      release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    try {
      await page.route("https://candidate.fixture.test/", (route) =>
        route.fulfill({
          status: 200,
          contentType: "text/html",
          body: '<!doctype html><html><body><div id="root"></div></body></html>',
        }),
      );
      await page.route(
        "https://candidate.fixture.test/api/relationships/candidate**",
        async (route) => {
          count++;
          header =
            route.request().headers()["x-emorapy-expected-principal"] ?? "";
          pathSeen = route.request().url();
          if (mode.startsWith("late-")) await held;
          const status = mode.endsWith("401")
            ? 401
            : mode === "403"
              ? 403
              : mode === "404"
                ? 404
                : 200;
          await route.fulfill({
            status,
            json:
              status === 200
                ? {
                    data: {
                      id: "00000000-0000-4000-8000-000000000002",
                      displayName: "Fictional Daniel",
                      avatarKey: "d",
                    },
                  }
                : {
                    error: {
                      code:
                        status === 401
                          ? "unauthenticated"
                          : status === 403
                            ? "forbidden"
                            : "not_found",
                      message: "Fictional denial",
                    },
                  },
          });
          delivered = true;
        },
      );
      await page.goto("https://candidate.fixture.test/");
      await page.addScriptTag({ content: script });
      await page
        .getByLabel("Other participant's connection code")
        .fill("ABCDEFGH2345");
      await page.getByRole("button", { name: "Find participant" }).click();
      await expect.poll(() => count).toBe(1);
      expect(header).toBe(actor);
      expect(new URL(pathSeen).searchParams.get("connectionCode")).toBe(
        "ABCDEFGH2345",
      );
      if (mode.startsWith("late-")) {
        await page.evaluate(() =>
          (
            window as unknown as { __candidateHarness: { unmount(): void } }
          ).__candidateHarness.unmount(),
        );
        await expect(page.getByText("Replacement view")).toBeVisible();
        await page.evaluate(() =>
          (
            window as unknown as { __candidateHarness: { remount(): void } }
          ).__candidateHarness.remount(),
        );
        await expect(
          page.getByRole("heading", { name: "Connect using a code." }),
        ).toBeVisible();
        release();
        await expect.poll(() => delivered).toBe(true);
        await page.evaluate(
          () => new Promise<void>((resolve) => setTimeout(resolve, 0)),
        );
        await expect(
          page.getByRole("heading", { name: "Sign in to continue" }),
        ).toHaveCount(0);
        await expect(
          page.getByRole("heading", { name: "Connect using a code." }),
        ).toBeVisible();
        await expect(page.getByText("Fictional Daniel")).toHaveCount(0);
      } else if (mode === "401") {
        await expect(
          page.getByRole("heading", { name: "Sign in to continue" }),
        ).toBeVisible();
        await expect(page.getByText("Mounted Maya")).toHaveCount(0);
        await expect(
          page.getByLabel("Other participant's connection code"),
        ).toHaveCount(0);
      } else if (mode === "200") {
        await expect(
          page.getByText("Fictional Daniel", { exact: false }).first(),
        ).toBeVisible();
        await expect(
          page.getByRole("heading", { name: "Sign in to continue" }),
        ).toHaveCount(0);
      } else {
        await expect(page.getByRole("alert")).toContainText(
          mode === "404"
            ? "No available participant matched"
            : "Fictional denial",
        );
        await expect(page.getByText("Mounted Maya")).toBeVisible();
        await expect(
          page.getByLabel("Other participant's connection code"),
        ).toHaveValue("ABCDEFGH2345");
        await expect(
          page.getByRole("heading", { name: "Sign in to continue" }),
        ).toHaveCount(0);
      }
    } finally {
      release();
    }
  });
}

test("[ACTIVE-084] candidate input changed while the response body is pending", async ({
  page,
}) => {
  const script = await bundle();
  await page.route("https://candidate-body.fixture.test/", (route) =>
    route.fulfill({
      status: 200,
      contentType: "text/html",
      body: '<!doctype html><html><body><div id="root"></div></body></html>',
    }),
  );
  await page.goto("https://candidate-body.fixture.test/");
  await page.addScriptTag({ content: script });
  await page.evaluate(() => {
    const target = window as unknown as {
      __releaseCandidateBody(): void;
      __candidateBodyRequests: number;
      __candidateHeader: string | null;
      __candidatePath: string;
    };
    target.__candidateBodyRequests = 0;
    window.fetch = (input, init) => {
      target.__candidateBodyRequests++;
      target.__candidatePath = String(input);
      target.__candidateHeader = new Headers(init?.headers).get(
        "X-Emorapy-Expected-Principal",
      );
      return Promise.resolve(
        new Response(
          new ReadableStream({
            start(controller) {
              target.__releaseCandidateBody = () => {
                controller.enqueue(
                  new TextEncoder().encode(
                    JSON.stringify({
                      data: {
                        id: "00000000-0000-4000-8000-000000000002",
                        displayName: "Fictional Daniel",
                        avatarKey: "d",
                      },
                    }),
                  ),
                );
                controller.close();
              };
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      );
    };
  });
  const input = page.getByLabel("Other participant's connection code");
  await input.fill("ABCDEFGH2345");
  await page.getByRole("button", { name: "Find participant" }).click();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          typeof (window as unknown as { __releaseCandidateBody?: () => void })
            .__releaseCandidateBody,
      ),
    )
    .toBe("function");
  await input.fill("ABCDEFGH2346");
  await page.evaluate(() =>
    (
      window as unknown as { __releaseCandidateBody(): void }
    ).__releaseCandidateBody(),
  );
  await expect(input).toHaveValue("ABCDEFGH2346");
  await expect(page.getByRole("alert")).toContainText(
    "The connection code changed while it was being checked. Check the current code again.",
  );
  await expect(
    page.getByText("Fictional Daniel", { exact: false }),
  ).toHaveCount(0);
  const request = await page.evaluate(() => {
    const target = window as unknown as {
      __candidateBodyRequests: number;
      __candidateHeader: string | null;
      __candidatePath: string;
    };
    return {
      count: target.__candidateBodyRequests,
      actor: target.__candidateHeader,
      path: target.__candidatePath,
    };
  });
  expect(request.count).toBe(1);
  expect(request.actor).toBe(actor);
  expect(
    new URL(
      request.path,
      "https://candidate-body.fixture.test",
    ).searchParams.get("connectionCode"),
  ).toBe("ABCDEFGH2345");
});

for (const mode of [
  "changed-200",
  "changed-404",
  "changed-401",
  "unchanged-200",
] as const) {
  test(`[ACTIVE-084] controlled candidate source change ${mode}`, async ({
    page,
  }) => {
    const script = await bundle();
    const codeA = "ABCDEFGH2345";
    const codeB = "ABCDEFGH2346";
    let release = () => {};
    let firstCode = "";
    let count = 0;
    let mutations = 0;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    page.on("request", (request) => {
      if (request.method() === "POST") mutations++;
    });
    try {
      await page.route("https://candidate-source.fixture.test/", (route) =>
        route.fulfill({
          status: 200,
          contentType: "text/html",
          body: '<!doctype html><html><body><div id="root"></div></body></html>',
        }),
      );
      await page.route(
        "https://candidate-source.fixture.test/api/relationships/candidate**",
        async (route) => {
          count++;
          const code = new URL(route.request().url()).searchParams.get(
            "connectionCode",
          );
          expect(
            route.request().headers()["x-emorapy-expected-principal"],
          ).toBe(actor);
          if (count === 1) {
            firstCode = code ?? "";
            await held;
            const status = mode.endsWith("401")
              ? 401
              : mode.endsWith("404")
                ? 404
                : 200;
            return route.fulfill({
              status,
              json:
                status === 200
                  ? {
                      data: {
                        id: "00000000-0000-4000-8000-000000000002",
                        displayName: "Fictional Daniel",
                        avatarKey: "d",
                      },
                    }
                  : {
                      error: {
                        code: status === 401 ? "unauthenticated" : "not_found",
                        message: "Fictional denial",
                      },
                    },
            });
          }
          expect(code).toBe(codeB);
          return route.fulfill({
            status: 200,
            json: {
              data: {
                id: "00000000-0000-4000-8000-000000000003",
                displayName: "Fictional Casey",
                avatarKey: "c",
              },
            },
          });
        },
      );
      await page.goto("https://candidate-source.fixture.test/");
      await page.addScriptTag({ content: script });
      const input = page.getByLabel("Other participant's connection code");
      await input.fill(codeA);
      await page.getByRole("button", { name: "Find participant" }).click();
      await expect.poll(() => count).toBe(1);
      expect(firstCode).toBe(codeA);
      if (mode !== "unchanged-200") {
        await input.fill(codeB);
      }
      const first = page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === "/api/relationships/candidate",
      );
      release();
      await first;
      if (mode === "changed-401") {
        await expect(
          page.getByRole("heading", { name: "Sign in to continue" }),
        ).toBeVisible();
      } else if (mode === "unchanged-200") {
        await expect(
          page.getByText("Fictional Daniel", { exact: false }).first(),
        ).toBeVisible();
      } else {
        await expect(input).toHaveValue(codeB);
        await expect(page.getByRole("alert")).toContainText(
          "The connection code changed while it was being checked. Check the current code again.",
        );
        await expect(
          page.getByText("Fictional Daniel", { exact: false }),
        ).toHaveCount(0);
        await expect(
          page.getByRole("button", { name: "Find participant" }),
        ).toBeEnabled();
        if (mode === "changed-200") {
          await page.getByRole("button", { name: "Find participant" }).click();
          await expect(
            page.getByText("Fictional Casey", { exact: false }).first(),
          ).toBeVisible();
          expect(count).toBe(2);
        }
      }
      expect(mutations).toBe(0);
    } finally {
      release();
    }
  });
}

for (const mode of [
  "headers",
  "body",
  "unchanged",
  "late-401",
  "unmount-200",
  "unmount-401",
] as const) {
  test(`[ACTIVE-084] controlled candidate deadline ${mode}`, async ({
    page,
  }) => {
    const script = await bundle();
    await page.clock.install();
    await page.route("https://candidate-deadline.fixture.test/", (route) =>
      route.fulfill({
        status: 200,
        contentType: "text/html",
        body: '<!doctype html><html><body><div id="root"></div></body></html>',
      }),
    );
    await page.goto("https://candidate-deadline.fixture.test/");
    await page.addScriptTag({ content: script });
    await page.evaluate((selected) => {
      const w = window as unknown as {
        __candidateRequests: Array<{ url: string; actor: string | null }>;
        __releaseCandidate(status: number): void;
      };
      w.__candidateRequests = [];
      window.fetch = (input, init) => {
        w.__candidateRequests.push({
          url: String(input),
          actor: new Headers(init?.headers).get("X-Emorapy-Expected-Principal"),
        });
        const isFirst = w.__candidateRequests.length === 1;
        const result = {
          data: {
            id: isFirst
              ? "00000000-0000-4000-8000-000000000002"
              : "00000000-0000-4000-8000-000000000003",
            displayName: isFirst ? "Fictional Daniel" : "Fictional Casey",
            avatarKey: isFirst ? "d" : "c",
          },
        };
        if (!isFirst) return Promise.resolve(Response.json(result));
        if (selected === "body")
          return Promise.resolve(
            new Response(
              new ReadableStream({
                start(controller) {
                  w.__releaseCandidate = () => {
                    controller.enqueue(
                      new TextEncoder().encode(JSON.stringify(result)),
                    );
                    controller.close();
                  };
                },
              }),
              { status: 200, headers: { "Content-Type": "application/json" } },
            ),
          );
        return new Promise<Response>((resolve) => {
          w.__releaseCandidate = (status) =>
            resolve(
              status === 401
                ? new Response(null, { status: 401 })
                : Response.json(result),
            );
        });
      };
    }, mode);
    const input = page.getByLabel("Other participant's connection code");
    await input.fill("ABCDEFGH2345");
    await page.getByRole("button", { name: "Find participant" }).click();
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            (window as unknown as { __candidateRequests: unknown[] })
              .__candidateRequests.length,
        ),
      )
      .toBe(1);
    if (mode !== "unchanged") await input.fill("ABCDEFGH2346");
    await page.clock.fastForward(10_001);
    await expect(input).toHaveValue(
      mode === "unchanged" ? "ABCDEFGH2345" : "ABCDEFGH2346",
    );
    await expect(
      page.getByRole("button", { name: "Find participant" }),
    ).toBeEnabled();
    await expect(page.getByRole("alert")).toContainText(
      mode === "unchanged"
        ? "The participant could not be checked. Try the code again."
        : "The connection code changed while it was being checked. Check the current code again.",
    );
    await page.clock.fastForward(60_000);
    expect(
      await page.evaluate(
        () =>
          (window as unknown as { __candidateRequests: unknown[] })
            .__candidateRequests,
      ),
    ).toHaveLength(1);

    if (mode === "late-401") {
      await page.evaluate(() =>
        (
          window as unknown as { __releaseCandidate(status: number): void }
        ).__releaseCandidate(401),
      );
      await expect(
        page.getByRole("heading", { name: "Sign in to continue" }),
      ).toBeVisible();
    } else if (mode.startsWith("unmount")) {
      await page.evaluate(() =>
        (
          window as unknown as { __candidateHarness: { unmount(): void } }
        ).__candidateHarness.unmount(),
      );
      await expect(page.getByText("Replacement view")).toBeVisible();
      await page.evaluate(
        async (status) => {
          (
            window as unknown as { __releaseCandidate(status: number): void }
          ).__releaseCandidate(status);
          await new Promise<void>((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
          );
        },
        mode === "unmount-401" ? 401 : 200,
      );
      await expect(page.getByText("Replacement view")).toBeVisible();
      await expect(
        page.getByRole("heading", { name: "Sign in to continue" }),
      ).toHaveCount(0);
    } else if (mode !== "unchanged") {
      await page.getByRole("button", { name: "Find participant" }).click();
      await expect(
        page.getByText("Fictional Casey", { exact: false }).first(),
      ).toBeVisible();
      await page.evaluate(async () => {
        (
          window as unknown as { __releaseCandidate(status: number): void }
        ).__releaseCandidate(200);
        await new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        );
      });
      await expect(
        page.getByText("Fictional Casey", { exact: false }).first(),
      ).toBeVisible();
      await expect(
        page.getByText("Fictional Daniel", { exact: false }),
      ).toHaveCount(0);
    }
    const requests = await page.evaluate(
      () =>
        (
          window as unknown as {
            __candidateRequests: Array<{ url: string; actor: string | null }>;
          }
        ).__candidateRequests,
    );
    expect(requests.every((request) => request.actor === actor)).toBe(true);
    expect(
      new URL(
        requests[0]!.url,
        "https://candidate-deadline.fixture.test",
      ).searchParams.get("connectionCode"),
    ).toBe("ABCDEFGH2345");
    if (mode === "headers" || mode === "body") {
      expect(requests).toHaveLength(2);
      expect(
        new URL(
          requests[1]!.url,
          "https://candidate-deadline.fixture.test",
        ).searchParams.get("connectionCode"),
      ).toBe("ABCDEFGH2346");
    } else expect(requests).toHaveLength(1);
  });
}
