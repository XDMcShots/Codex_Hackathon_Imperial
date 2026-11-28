import { z } from "zod";

import { ApplicationError } from "@/shared/contracts/application-error";
import type {
  PrivateThreadReadModel,
  PrivateThreadListReadModel,
} from "@/shared/contracts/private-conversation";

type Reader = Readonly<{
  getThreadPage: (
    actorId: string,
    id: string,
  ) => Promise<PrivateThreadReadModel>;
  listThreadPages: (
    actorId: string,
    status: "all" | "active",
  ) => Promise<PrivateThreadListReadModel>;
}>;

export async function readPrivateEntry(
  reader: Reader,
  actorId: string,
  page: PrivateThreadListReadModel,
  selection: string | string[] | undefined,
) {
  if (selection !== undefined) {
    const parsed = z.string().uuid().safeParse(selection);
    if (!parsed.success) throw new ApplicationError("not_found");
    return { page, thread: await reader.getThreadPage(actorId, parsed.data) };
  }
  let active = page.threads.find((thread) => thread.status === "active");
  if (!active && page.olderCursor) {
    active = (await reader.listThreadPages(actorId, "active")).threads.find(
      (candidate) => candidate.status === "active",
    );
    if (active) page = { ...page, threads: [active, ...page.threads] };
  }
  let thread = active ? await reader.getThreadPage(actorId, active.id) : null;
  if (active && thread?.status !== "active") {
    page = await reader.listThreadPages(actorId, "all");
    active = page.threads.find((candidate) => candidate.status === "active");
    thread = active ? await reader.getThreadPage(actorId, active.id) : null;
  }
  return { page, thread };
}
