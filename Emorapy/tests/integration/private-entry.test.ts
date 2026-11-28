import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { and, count, eq } from "drizzle-orm";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { parseDemoSessionEnvironment } from "@/server/config/demo-session-environment";
import {
  createDatabaseConnection,
  type DatabaseConnection,
} from "@/server/data/database";
import { seedFictionalPrincipals } from "@/server/data/fixtures/fictional-principals";
import { privateThreads, operationReceipts } from "@/server/data/schema";
import { createPrivateConversationService } from "@/server/domain/private/private-conversation-service";
import { readPrivateEntry } from "@/server/domain/navigation/private-entry";

describe("[EMO-UX-006A] real SQL exact conversation resumption", () => {
  const environment = parseDemoSessionEnvironment(process.env);
  const fixtureNamespace = `test-ux006-entry-${randomUUID()}`;
  let connection: DatabaseConnection;

  beforeAll(async () => {
    connection = createDatabaseConnection(environment);
    await migrate(connection.database, {
      migrationsFolder: fileURLToPath(
        new URL("../../drizzle", import.meta.url),
      ),
    });
  });
  afterAll(async () => {
    await connection.close();
  });

  it("preserves reciprocal owner isolation, exact archive state and no-write entry", async () => {
    const [maya, daniel] = await seedFictionalPrincipals(
      connection.database,
      fixtureNamespace,
    );
    if (!maya || !daniel) throw new Error("Expected fictional principals");
    const service = createPrivateConversationService({
      database: connection.database,
      fixtureNamespace,
      cursorSecret: environment.SESSION_SIGNING_SECRET,
      privateLifecycleEnabled: true,
    });
    for (const [owner, other] of [
      [maya, daniel],
      [daniel, maya],
    ] as const) {
      const first = await service.getOrCreateDailyThread(owner.id);
      const foreign = await service.getOrCreateDailyThread(other.id);
      const next = await service.startNewConversation(
        owner.id,
        {
          expectedActiveThreadId: first.id,
          expectedActiveThreadVersion: first.version,
        },
        `ux006-next-${owner.id}`,
      );
      const page = await service.listThreadPages(owner.id, "all");
      const [beforeThreads] = await connection.database
        .select({ count: count() })
        .from(privateThreads)
        .where(eq(privateThreads.fixtureNamespace, fixtureNamespace));
      const [beforeReceipts] = await connection.database
        .select({ count: count() })
        .from(operationReceipts)
        .where(eq(operationReceipts.fixtureNamespace, fixtureNamespace));
      const archived = await readPrivateEntry(
        service,
        owner.id,
        page,
        first.id,
      );
      expect(archived.thread?.status).toBe("archived");
      expect(archived.thread?.id).toBe(first.id);
      const current = await readPrivateEntry(
        service,
        owner.id,
        page,
        undefined,
      );
      expect(current.thread?.id).toBe(next.thread.id);
      for (const selection of [
        foreign.id,
        randomUUID(),
        [first.id, first.id],
        "invalid",
      ]) {
        await expect(
          readPrivateEntry(service, owner.id, page, selection),
        ).rejects.toMatchObject({ code: "not_found" });
      }
      const [afterThreads] = await connection.database
        .select({ count: count() })
        .from(privateThreads)
        .where(eq(privateThreads.fixtureNamespace, fixtureNamespace));
      const [afterReceipts] = await connection.database
        .select({ count: count() })
        .from(operationReceipts)
        .where(eq(operationReceipts.fixtureNamespace, fixtureNamespace));
      expect(afterThreads).toEqual(beforeThreads);
      expect(afterReceipts).toEqual(beforeReceipts);
      const [stored] = await connection.database
        .select({ status: privateThreads.status })
        .from(privateThreads)
        .where(
          and(
            eq(privateThreads.id, first.id),
            eq(privateThreads.ownerUserId, owner.id),
          ),
        );
      expect(stored?.status).toBe("archived");
    }
  });
});
