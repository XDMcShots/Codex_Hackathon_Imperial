import type { Page } from "@playwright/test";

// UX-010B: Home greets by the viewer's clock ("Good evening, Maya"); the
// server-rendered fallback before the clock is known is "Hello, Maya.".
export function homeHeading(page: Page, name: string) {
  return page.getByRole("heading", {
    level: 1,
    name: new RegExp(
      `^(?:Good (?:morning|afternoon|evening), ${name}|Hello, ${name}\\.)$`,
    ),
  });
}
