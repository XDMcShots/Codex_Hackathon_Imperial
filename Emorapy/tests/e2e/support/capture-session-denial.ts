import { expect, type Page, type Response } from "@playwright/test";

const captured = new WeakMap<Page, Map<string, unknown>>();

// A 401 can immediately replace the document. Capture the real service body
// before delivering it, so browser navigation cannot destroy the test evidence.
export async function captureSessionDenials(page: Page) {
  const bodies = new Map<string, unknown>();
  captured.set(page, bodies);
  await page.route("**/api/private/**", async (route) => {
    const response = await route.fetch();
    if (response.status() === 401) {
      const body: unknown = await response.json();
      bodies.set(route.request().url(), body);
      return route.fulfill({ response, json: body });
    }
    return route.fulfill({ response });
  });
}

export function expectCapturedSessionDenial(page: Page, response: Response) {
  expect(response.status()).toBe(401);
  expect(captured.get(page)?.get(response.url())).toMatchObject({
    error: { code: "unauthenticated" },
  });
}
