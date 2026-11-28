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
const source = "00000000-0000-4000-8000-000000000007";
const fixture = String.raw`
import React from "react";
import { createRoot } from "react-dom/client";
import { PrivateChat } from "@/features/private-conversation/private-chat";
import { PrivateConversationWorkspace } from "@/features/chats/conversation-workspace";
const actor="${actor}", source="${source}", threadId="00000000-0000-4000-8000-000000000002";
const message={id:source,version:1,authorType:"human",content:"Fictional saved source",createdAt:"2026-01-01T00:00:00.000Z",rememberedContext:[],futureModelUseState:"eligible",futureModelUseVersion:1,canStructure:true,canWithdrawFutureUse:true};
const mode=window.__mode;
const personalSafety=mode.startsWith("personal-safety");
const personal=mode==="personal-send"||personalSafety;
const failure=mode.startsWith("anchor")?"private_source_anchor_invalid":mode==="unknown"?"delivery_unknown":mode==="pending"?"pending_execution":mode==="safety"||personalSafety?"safety_signal":mode==="validated"?null:"claim_authority_violation";
const run={id:"00000000-0000-4000-8000-000000000009",sourceMessageId:source,taskId:"AI-PRI-CONVERSE-001",status:mode==="validated"?"validated":"withheld",failureKind:failure,retryable:mode==="anchor-inconsistent"||mode==="claim"||mode==="late401"||mode==="same401",...(mode==="pending"?{pendingClaimed:true}:{})};
const thread={id:threadId,purpose:"daily_reflection",status:"active",version:1,continuityEpoch:1,eligibilityEpoch:1,currentContextSegmentId:"00000000-0000-4000-8000-000000000003",contextMode:"ordinary",contextModeVersion:1,lifecycleCapabilities:{canStartNewConversation:true,canArchive:true,canReopen:false,canResetContinuity:true,canEnterCurrentSegmentOnly:true},messages:[message],latestRun:run,conversationStatusRun:run};
window.__requests = [];
window.__release = () => {};
let savedThread;
window.fetch = (url, init) => {
  const request = {
    url: String(url),
    method: init?.method ?? "GET",
    actor: new Headers(init?.headers).get("X-Emorapy-Expected-Principal"),
    body: init?.body ? JSON.parse(init.body) : null,
  };
  window.__requests.push(request);
  if (request.method !== "POST") throw Error("Unexpected GET");
  if (request.url.endsWith("/messages")) {
    const messageId = "00000000-0000-4000-8000-000000000010";
    const nextMessage = { ...message, id: messageId, content: request.body.text };
    const pendingRun = personal ? {
      ...run,
      sourceMessageId: messageId,
      failureKind: "pending_execution",
      pendingClaimed: false,
      retryable: true,
    } : null;
    savedThread = {
      ...thread,
      version: 2,
      messages: personal ? [nextMessage] : [message, nextMessage],
      latestRun: pendingRun,
      conversationStatusRun: pendingRun,
    };
    return Promise.resolve(Response.json({
      data: { thread: savedThread, messageId },
      receipt: {
        operationId: messageId,
        commandType: "private_message.create",
        targetId: messageId,
        resultingVersion: 2,
        idempotencyStatus: "created",
        committedAt: "2026-01-01T00:00:00.000Z",
      },
    }));
  }
  return new Promise((resolve) => {
    window.__release = () => {
      if (!personal) {
        return resolve(Response.json(
          { error: { code: "unauthenticated", message: "Sign in" } },
          { status: 401 },
        ));
      }
      const validated = {
        ...run,
        sourceMessageId: savedThread.latestRun.sourceMessageId,
        status: "validated",
        failureKind: null,
        retryable: false,
      };
      const reply = {
        ...message,
        id: "00000000-0000-4000-8000-000000000011",
        authorType: "private_ai",
        content: "Fictional published reply",
        canStructure: false,
        canWithdrawFutureUse: false,
      };
      resolve(Response.json({
        data: {
          ...savedThread,
          version: 3,
          messages: [...savedThread.messages, reply],
          latestRun: validated,
          conversationStatusRun: validated,
        },
        receipt: {
          operationId: validated.id,
          commandType: "private_conversation.run",
          targetId: threadId,
          resultingVersion: 3,
          idempotencyStatus: "created",
          committedAt: "2026-01-01T00:00:00.000Z",
        },
      }));
    };
  });
};
function Harness() {
  const [mounted, setMounted] = React.useState(true);
  const initialThread = mode === "personal-send"
    ? { ...thread, messages: [], latestRun: null, conversationStatusRun: null }
    : mode === "personal-safety-withdrawn"
      ? { ...thread, messages: [{ ...message, futureModelUseState: "withdrawn", canStructure: false }] }
      : thread;
  return (
    <PrivateConversationWorkspace>
      <button onClick={() => setMounted(false)}>Leave test page</button>
      <button onClick={() => window.__release()}>Release test response</button>
      {mounted ? (
        <PrivateChat
          principal={{ id: actor, displayName: "Fictional Maya" }}
          initialThread={initialThread}
          initialThreadList={{ threads: [], olderCursor: null }}
          modelProvider="fake"
          personal={personal}
          inlineSupportModules={personalSafety && mode !== "personal-safety-off"}
          canStopPrivateRun={personal}
        />
      ) : <p>Replacement page</p>}
    </PrivateConversationWorkspace>
  );
}
createRoot(document.getElementById("root")).render(<Harness/>);
`;
const plugin = {
  name: "active036-test-stubs",
  setup(build: Plugin) {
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
        'import React from "react"; export default function Link({children,href,...props}) { return React.createElement("a",{href,...props},children) }',
      loader: "js",
      resolveDir: process.cwd(),
    }));
    build.onResolve({ filter: /^next\/navigation$/ }, ({ path: value }) => ({
      path: value,
      namespace: "navigation",
    }));
    build.onLoad({ filter: /.*/, namespace: "navigation" }, () => ({
      contents:
        "export function useRouter() { return { push() {}, refresh() {} }; }",
      loader: "js",
    }));
  },
};
type Harness = {
  __mode: string;
  __requests: Array<{
    method: string;
    actor: string;
    body: { sourceMessageId: string };
  }>;
};
async function setup(page: Page, mode: string) {
  const built = await esbuild.build({
    stdin: {
      contents: fixture,
      resolveDir: process.cwd(),
      sourcefile: "active036.fixture.tsx",
      loader: "tsx",
    },
    alias: { "@": path.join(process.cwd(), "src") },
    bundle: true,
    define: {
      "process.env.NODE_ENV": '"development"',
      "process.env.__NEXT_IMAGE_OPTS": "undefined",
    },
    format: "iife",
    jsx: "automatic",
    platform: "browser",
    plugins: [plugin],
    target: "es2022",
    write: false,
  });
  const script = built.outputFiles[0]?.text;
  if (!script) throw new Error("No component bundle");
  await page.route("https://active036.fixture.test/", (route) =>
    route.fulfill({
      status: 200,
      contentType: "text/html",
      body: '<!doctype html><html><body><div id="root"></div></body></html>',
    }),
  );
  await page.goto("https://active036.fixture.test/");
  await page.evaluate((value) => {
    (window as unknown as Harness).__mode = value;
  }, mode);
  await page.addScriptTag({ content: script });
  await page.locator("#private-message").fill("Fictional unsent draft B");
}
test("Personal safety support opens and closes by keyboard without a request", async ({
  page,
}) => {
  await setup(page, "personal-safety");
  const card = page.getByRole("region", { name: "Human support options" });
  const summary = card.getByText("Human support options", { exact: true });
  const globalOption = card.getByRole("link", {
    name: /your country or region/,
  });
  await expect(globalOption).toBeVisible();
  await expect(globalOption).toHaveAttribute("rel", "noreferrer");
  await expect(globalOption).toHaveAccessibleDescription("Opens in a new tab.");
  await expect(
    page.getByText("Human support options are available."),
  ).toHaveAttribute("role", "status");
  await summary.focus();
  await summary.press("Space");
  await expect(summary).toBeFocused();
  await expect(globalOption).toHaveCount(0);
  await summary.press("Enter");
  await expect(globalOption).toBeVisible();
  await expect(page.locator("#private-message")).toHaveValue(
    "Fictional unsent draft B",
  );
  expect(
    await page.evaluate(() => (window as unknown as Harness).__requests),
  ).toHaveLength(0);
});

for (const mode of [
  "personal-safety-off",
  "personal-safety-withdrawn",
] as const) {
  test(`Personal safety support is absent for ${mode}`, async ({ page }) => {
    await setup(page, mode);
    await expect(
      page.getByRole("region", { name: "Human support options" }),
    ).toHaveCount(0);
    await expect(
      page.getByText("The conversation response is unavailable.", {
        exact: false,
      }),
    ).toBeVisible();
  });
}

test("Personal Chat shows one pending response after saving a message", async ({
  page,
}) => {
  await setup(page, "personal-send");
  await expect(
    page.getByRole("complementary", {
      name: "Your companion AI processing disclosure",
    }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Send", exact: true }).click();

  const pendingReply = page.getByRole("article").filter({
    hasText: "Responding to what you saved…",
  });
  await expect(pendingReply).toBeVisible();
  await expect(
    page.getByText("Your message is saved.", { exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Check for updates" }),
  ).toHaveCount(0);
  await expect(
    pendingReply.getByRole("button", { name: "Stop response" }),
  ).toBeEnabled();

  await page.getByRole("button", { name: "Release test response" }).click();
  await expect(page.getByText("Fictional published reply")).toBeVisible();
  await expect(pendingReply).toHaveCount(0);
});

for (const mode of ["anchor", "anchor-inconsistent"] as const) {
  test(`[ACTIVE-036] ${mode} holds same-source retry`, async ({ page }) => {
    await setup(page, mode);
    await expect(page.getByText("Your message is saved.")).toBeVisible();
    await expect(
      page.getByText("The conversation response is unavailable.", {
        exact: false,
      }),
    ).toBeVisible();
    await expect(
      page.getByText("You can continue writing.", { exact: false }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Retry response" }),
    ).toHaveCount(0);
    await expect(page.locator("#private-message")).toHaveValue(
      "Fictional unsent draft B",
    );
    expect(
      await page.evaluate(() => (window as unknown as Harness).__requests),
    ).toHaveLength(0);
  });
}
test("[ACTIVE-036] historical claim failure retains explicit retry", async ({
  page,
}) => {
  await setup(page, "claim");
  await page.getByRole("button", { name: "Retry response" }).click();
  await expect
    .poll(() =>
      page.evaluate(() => (window as unknown as Harness).__requests.length),
    )
    .toBe(1);
  const requests = await page.evaluate(
    () => (window as unknown as Harness).__requests,
  );
  expect(requests[0]).toMatchObject({
    method: "POST",
    actor,
    body: { sourceMessageId: source },
  });
  await expect(page.locator("#private-message")).toHaveValue(
    "Fictional unsent draft B",
  );
});
test("[ACTIVE-036] a new human message uses a new source despite the earlier failure", async ({
  page,
}) => {
  await setup(page, "anchor-send");
  await page.getByRole("button", { name: "Send privately" }).click();
  await expect
    .poll(() =>
      page.evaluate(() => (window as unknown as Harness).__requests.length),
    )
    .toBe(2);
  const requests = await page.evaluate(
    () => (window as unknown as Harness).__requests,
  );
  expect(requests[0]).toMatchObject({ method: "POST", actor });
  expect(requests[1]).toMatchObject({
    method: "POST",
    actor,
    body: { sourceMessageId: "00000000-0000-4000-8000-000000000010" },
  });
  expect(requests[1]!.body.sourceMessageId).not.toBe(source);
});
for (const mode of ["safety", "pending", "unknown", "validated"] as const) {
  test(`[ACTIVE-036] ${mode} retains existing recovery precedence`, async ({
    page,
  }) => {
    await setup(page, mode);
    await expect(
      page.getByRole("button", { name: "Retry response" }),
    ).toHaveCount(0);
    if (mode === "safety")
      await expect(
        page.getByText("The conversation response is unavailable.", {
          exact: false,
        }),
      ).toBeVisible();
    if (mode === "pending")
      await expect(
        page.getByRole("button", { name: "Check for updates" }),
      ).toBeVisible();
    if (mode === "unknown")
      await expect(
        page.getByText("The conversation response could not be confirmed.", {
          exact: false,
        }),
      ).toBeVisible();
    if (mode === "validated")
      await expect(
        page.getByText("The conversation response is unavailable.", {
          exact: false,
        }),
      ).toHaveCount(0);
    await expect(page.locator("#private-message")).toHaveValue(
      "Fictional unsent draft B",
    );
    expect(
      await page.evaluate(() => (window as unknown as Harness).__requests),
    ).toHaveLength(0);
  });
}
for (const mode of ["same401", "late401"] as const) {
  test(`[ACTIVE-036] ${mode} preserves session boundary`, async ({ page }) => {
    await setup(page, mode);
    await page.getByRole("button", { name: "Retry response" }).click();
    await expect
      .poll(() =>
        page.evaluate(() => (window as unknown as Harness).__requests.length),
      )
      .toBe(1);
    if (mode === "late401")
      await page.getByRole("button", { name: "Leave test page" }).click();
    await page.getByRole("button", { name: "Release test response" }).click();
    if (mode === "late401") {
      await expect(page.getByText("Replacement page")).toBeVisible();
      await expect(
        page.getByRole("heading", { name: "Sign in to continue" }),
      ).toHaveCount(0);
    } else
      await expect(
        page.getByRole("heading", { name: "Sign in to continue" }),
      ).toBeVisible();
  });
}
