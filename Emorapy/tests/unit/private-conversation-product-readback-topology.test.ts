import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

function source(path: string) {
  return readFileSync(resolve(process.cwd(), path), "utf8");
}

describe("Private bounded history product readback topology", () => {
  it("[EMO-CTX-PRI-035][EMO-CTX-PRI-041] composes the page and configured command readbacks from A4 bounded readers", () => {
    const page = source("src/app/private/page.tsx");
    const service = source(
      "src/server/domain/private/private-conversation-service.ts",
    );

    const overview = source(
      "src/server/domain/navigation/conversation-overview.ts",
    );
    const entry = source("src/server/domain/navigation/private-entry.ts");
    expect(page).toContain("getConversationOverview(principal.id)");
    expect(page).toContain("readPrivateEntry(");
    expect(overview).toMatch(/listThreadPages\(\s*actorUserId,\s*"all"/u);
    expect(entry).toContain("reader.getThreadPage(actorId, parsed.data)");
    expect(entry).toContain('reader.listThreadPages(actorId, "all")');
    for (const composedSource of [page, overview, entry]) {
      expect(composedSource).not.toContain("getDailyThread(");
      expect(composedSource).not.toContain("getOrCreateDailyThread(");
    }
    expect(service).toContain("function readProductThread(");
    expect(service).toContain(
      "paginatedReadService.readTranscriptPage(ownerUserId, threadId)",
    );
    expect(service).toContain(
      "thread: await readProductThread(input[0], result.threadId)",
    );
    expect(service).not.toMatch(/thread: await readThread\(/u);
    expect(service).not.toMatch(/const thread = await readThread\(/u);
    expect(service).not.toMatch(/\.\.\.\(await readThread\(/u);
  });

  it("[EMO-CTX-PRI-039][EMO-CTX-PRI-040][EMO-CTX-PRI-059][EMO-CTX-PRI-071] consumes only registered owner reads and commands while keeping archived/run details content-safe", () => {
    const component = source(
      "src/features/private-conversation/private-chat.tsx",
    );
    const history = source(
      "src/features/private-conversation/private-conversation-history.tsx",
    );
    const readback = source(
      "src/features/private-conversation/use-private-conversation-readback.ts",
    );
    const productSource = `${component}\n${history}\n${readback}`;
    const stopCommandStart = component.indexOf(
      "async function stopConversationRun(",
    );
    const stopCommandEnd = component.indexOf(
      "\n  async function retryConversation()",
      stopCommandStart,
    );
    const stopCommand = component.slice(stopCommandStart, stopCommandEnd);
    const productSourceOutsideStopCommand = `${component.slice(0, stopCommandStart)}${component.slice(stopCommandEnd)}\n${history}\n${readback}`;

    expect(productSource).toContain('aria-label="Conversation history"');
    expect(productSource).toContain("Load older messages");
    expect(productSource).toContain("Show AI activity");
    expect(productSource).toContain('thread?.status !== "archived"');
    expect(readback).toContain("readInFlight.current");
    expect(readback).toContain('"/api/private/threads?status=all"');
    expect(readback).toContain("/runs${cursor");
    expect(productSource).not.toContain("run.failureKind");
    expect(stopCommandStart).toBeGreaterThanOrEqual(0);
    expect(stopCommandEnd).toBeGreaterThan(stopCommandStart);
    expect(stopCommand).toContain(
      "previous.sourceMessageId === run.sourceMessageId",
    );
    expect(stopCommand).toContain("sourceMessageId: run.sourceMessageId");
    expect(stopCommand.match(/run\.sourceMessageId/gu)).toHaveLength(2);
    expect(productSourceOutsideStopCommand).not.toContain(
      "run.sourceMessageId",
    );
    expect(productSource).toContain(
      "`/api/private/threads/${thread.id}/${endpoint}`",
    );
    expect(productSource).toContain('command === "reset" ? "reset-continuity"');
    expect(productSource).toContain("privateResetContinuityPreviewVersion");
    expect(productSource).toMatch(
      /\/api\/private\/messages\/\$\{[^}]+\}\/future-use-withdrawals/,
    );
    expect(productSource).toContain(
      "privateFutureUseWithdrawalEffectPreviewVersion",
    );
    expect(productSource).not.toContain("delete-message");
    expect(productSource).not.toContain("erase-message");
  });
});
