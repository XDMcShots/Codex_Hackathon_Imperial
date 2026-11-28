import { createRequire } from "node:module";
import path from "node:path";
import { expect, test } from "@playwright/test";

type Builder = {
  build(
    options: Record<string, unknown>,
  ): Promise<{ outputFiles: Array<{ text: string }> }>;
};
const projectRequire = createRequire(path.join(process.cwd(), "package.json"));
const esbuild = createRequire(projectRequire.resolve("tsx"))(
  "esbuild",
) as Builder;
const fixture = String.raw`
import React from "react";
import {createRoot} from "react-dom/client";
import {usePrivateNavigationProtection} from "@/features/private-conversation/use-private-navigation-protection";
window.__confirms=[];window.__discards=0;window.__accept=false;
window.confirm=(text)=>{window.__confirms.push(text);return window.__accept;};
function Harness(){
 const held=React.useRef(false), busy=React.useRef(false), link=React.useRef(null);
 usePrivateNavigationProtection("Fictional later draft B",false,()=>window.__discards++,undefined,false,false,()=>busy.current,()=>held.current);
 return <><a href="/fictional-target" ref={link} onClick={event=>event.preventDefault()}>Leave private conversation</a><button onClick={()=>{held.current=true;link.current.click();}}>Set hold and leave in same event</button></>;
}
createRoot(document.getElementById("root")).render(<Harness/>);
`;
type Harness = { __confirms: string[]; __discards: number; __accept: boolean };
for (const accept of [false, true])
  test(`[ACTIVE-094] synchronous hold ref warns before leaving; confirm ${accept}`, async ({
    page,
  }) => {
    const result = await esbuild.build({
      stdin: {
        contents: fixture,
        resolveDir: process.cwd(),
        sourcefile: "private-navigation-ref.fixture.tsx",
        loader: "tsx",
      },
      alias: { "@": path.join(process.cwd(), "src") },
      bundle: true,
      define: { "process.env.NODE_ENV": '"development"' },
      format: "iife",
      jsx: "automatic",
      platform: "browser",
      target: "es2022",
      write: false,
    });
    const script = result.outputFiles[0]?.text;
    if (!script) throw new Error("No fixture bundle");
    await page.route("https://active094-navigation.fixture.test/", (route) =>
      route.fulfill({
        status: 200,
        contentType: "text/html",
        body: '<!doctype html><html><body><div id="root"></div></body></html>',
      }),
    );
    await page.goto("https://active094-navigation.fixture.test/");
    await page.addScriptTag({ content: script });
    await page.evaluate((value) => {
      (window as unknown as Harness).__accept = value;
    }, accept);
    await page
      .getByRole("button", { name: "Set hold and leave in same event" })
      .click();
    const observed = await page.evaluate(() => ({
      confirms: (window as unknown as Harness).__confirms,
      discards: (window as unknown as Harness).__discards,
    }));
    expect(observed.confirms).toHaveLength(1);
    expect(observed.confirms[0]).toMatch(
      /conversation could not be confirmed.*earlier request may still finish/i,
    );
    expect(observed.discards).toBe(accept ? 1 : 0);
  });
