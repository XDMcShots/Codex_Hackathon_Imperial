import { describe, expect, it, vi } from "vitest";
import { ApplicationError } from "@/shared/contracts/application-error";
import { readPrivateEntry } from "@/server/domain/navigation/private-entry";
import type { PrivateThreadReadModel } from "@/shared/contracts/private-conversation";

const id = "00000000-0000-4000-8000-000000000001";
const summary = {
  id,
  purpose: "daily_reflection" as const,
  status: "active" as const,
  version: 1,
  createdAt: "2026-10-02T12:00:00.000Z",
  updatedAt: "2026-10-02T12:00:00.000Z",
};

describe("[EMO-UX-006A] exact private entry", () => {
  it("finds the current thread even when many recently archived records fill the first metadata page", async () => {
    const reader = {
      getThreadPage: vi.fn().mockResolvedValue({ id, status: "active" }),
      listThreadPages: vi
        .fn()
        .mockResolvedValue({ threads: [summary], olderCursor: null }),
    };
    const result = await readPrivateEntry(
      reader,
      "owner",
      {
        threads: [{ ...summary, id: "older", status: "archived" }],
        olderCursor: "bounded-owner-cursor",
      },
      undefined,
    );
    expect(result.thread?.id).toBe(id);
    expect(reader.listThreadPages).toHaveBeenCalledWith("owner", "active");
    expect(result.page.olderCursor).toBe("bounded-owner-cursor");
  });
  it.each(["", "not-an-id", [id], [id, id]])(
    "rejects malformed or repeated exact selection %j before reading an object",
    async (selection) => {
      const reader = { getThreadPage: vi.fn(), listThreadPages: vi.fn() };
      await expect(
        readPrivateEntry(
          reader,
          "owner",
          { threads: [summary], olderCursor: null },
          selection,
        ),
      ).rejects.toMatchObject({ code: "not_found" });
      expect(reader.getThreadPage).not.toHaveBeenCalled();
    },
  );
  it("does not substitute the current thread after a foreign or missing exact selection", async () => {
    const reader = {
      getThreadPage: vi
        .fn()
        .mockRejectedValue(new ApplicationError("not_found")),
      listThreadPages: vi.fn(),
    };
    await expect(
      readPrivateEntry(
        reader,
        "owner",
        { threads: [summary], olderCursor: null },
        id,
      ),
    ).rejects.toMatchObject({ code: "not_found" });
    expect(reader.getThreadPage).toHaveBeenCalledOnce();
    expect(reader.getThreadPage).toHaveBeenCalledWith("owner", id);
    expect(reader.listThreadPages).not.toHaveBeenCalled();
  });
  it("opens an exact archive read-only without reopening or creating a thread", async () => {
    const thread = { id, status: "archived" } as PrivateThreadReadModel;
    const reader = {
      getThreadPage: vi.fn().mockResolvedValue(thread),
      listThreadPages: vi.fn(),
    };
    const result = await readPrivateEntry(
      reader,
      "owner",
      { threads: [], olderCursor: null },
      id,
    );
    expect(result.thread).toBe(thread);
    expect(reader.listThreadPages).not.toHaveBeenCalled();
  });
});
