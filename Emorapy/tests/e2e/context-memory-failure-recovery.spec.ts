import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { Pool } from "pg";

import { parseTestDatabaseEnvironment } from "../../src/server/config/database-environment";
import { startSession } from "./support/active-room";

for (const name of ["Maya", "Daniel"] as const) {
  test(`[EMO-UX-004B][NFR-PRIV-001] preserves ${name}'s Private controls through failed Shared reads and a fresh retry`, async ({
    page,
  }) => {
    test.setTimeout(60_000);
    const environment = parseTestDatabaseEnvironment(process.env);
    const pool = new Pool({ connectionString: environment.DATABASE_URL });
    const lockClient = await pool.connect();
    let navigation: Promise<unknown> | null = null;

    try {
      await startSession(page, name);
      await lockClient.query("BEGIN");
      await lockClient.query(
        "LOCK TABLE relationships IN ACCESS EXCLUSIVE MODE",
      );
      navigation = page.goto("/memory");

      // Cancel only blocked application reads in this attested local test DB.
      // Authentication reads are deliberately outside the injected fault.
      const waitingReads = `
        SELECT pid FROM pg_stat_activity
        WHERE datname = current_database()
          AND application_name = $1
          AND wait_event_type = 'Lock'
          AND query LIKE 'select %'
          AND query LIKE '%"relationships"%'
      `;
      await expect
        .poll(async () => {
          const result = await pool.query(waitingReads, [
            `emorapy-${environment.APP_ENV}`,
          ]);
          return result.rowCount;
        })
        .toBe(2);
      const blocked = await pool.query<{ pid: number }>(waitingReads, [
        `emorapy-${environment.APP_ENV}`,
      ]);
      for (const row of blocked.rows) {
        const cancelled = await pool.query<{ cancelled: boolean }>(
          "SELECT pg_cancel_backend($1) AS cancelled",
          [row.pid],
        );
        expect(cancelled.rows[0]?.cancelled).toBe(true);
      }
      await navigation;
      await expect(
        page.getByRole("heading", { level: 3, name: `Private to ${name}` }),
      ).toBeVisible();
      await expect(
        page.getByText("Shared context could not be verified.", {
          exact: false,
        }),
      ).toBeVisible();
      await expect(
        page.getByRole("heading", {
          level: 3,
          name: "Shared context",
          exact: true,
        }),
      ).toBeVisible();
      await expect(
        page.getByRole("link", { name: /Open Trust Ledger/ }),
      ).toHaveCount(0);
      await expect(
        page.getByRole("link", { name: /Review relationship/ }),
      ).toHaveCount(0);
      await expect(
        page.getByRole("link", { name: /Review privately/ }),
      ).toHaveAttribute("href", "/private/context");
      await expect(
        page.getByRole("link", { name: /See where context comes from/ }),
      ).toHaveAttribute("href", "/private");
      await page.setViewportSize({ width: 320, height: 720 });
      await page.addStyleTag({
        content: "html { font-size: 200% !important; }",
      });
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      ).toBe(true);
      const axe = await new AxeBuilder({ page }).analyze();
      expect(
        axe.violations.filter(
          (v) => v.impact === "serious" || v.impact === "critical",
        ),
      ).toEqual([]);

      // A Shared table remains blocked while the independent Private route opens.
      const privatePage = await page.context().newPage();
      try {
        await privatePage.goto("/private/context");
        await expect(
          privatePage.getByRole("heading", { name: "How I want support" }),
        ).toBeVisible();
      } finally {
        await privatePage.close();
      }
      await lockClient.query("ROLLBACK");
      await page
        .getByRole("link", { name: /Check Shared context again/ })
        .click();
      await expect(
        page.getByText("Shared context could not be verified.", {
          exact: false,
        }),
      ).toHaveCount(0);
      await expect(
        page.getByRole("heading", { level: 3, name: `Private to ${name}` }),
      ).toBeVisible();
      await expect(
        page.getByRole("link", {
          name: /Review relationship|Open Trust Ledger/,
        }),
      ).toBeVisible();
    } finally {
      await lockClient.query("ROLLBACK");
      await navigation?.catch(() => undefined);
      lockClient.release();
      await pool.end();
    }
  });
}
