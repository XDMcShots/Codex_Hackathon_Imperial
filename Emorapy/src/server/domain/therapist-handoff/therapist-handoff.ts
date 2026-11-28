import type { CurrentPrincipal } from "@/server/auth/current-principal-contract";
import { getApplicationRuntimeEnvironment } from "@/server/config/application-runtime-environment";
import { getDatabaseConnection } from "@/server/data/database";
import { createPrivateConversationReadService } from "@/server/domain/private/private-conversation-read-service";
import { getSupportWorkspace } from "@/server/domain/support-workspace/support-workspace";
import type { PrivateMessageReadModel } from "@/shared/contracts/private-conversation";
import type {
  HandoffSection,
  TherapistHandoff,
} from "@/shared/contracts/therapist-handoff";

type Workspace = Pick<
  ReturnType<typeof getSupportWorkspace>,
  "readMemory" | "listMemory"
>;
type PrivateChat = Pick<
  ReturnType<typeof createPrivateConversationReadService>,
  "listThreads" | "readTranscriptPage"
>;

const threadListPageLimit = 10;
const transcriptPageLimit = 60;
const chatByteLimit = 1024 * 1024;
const caseByteLimit = 512 * 1024;

function openPrivateChat(): PrivateChat {
  const environment = getApplicationRuntimeEnvironment();
  // This is the read service behind listThreadPages/getThreadPage. No model runtime is needed.
  return createPrivateConversationReadService({
    database: getDatabaseConnection().database,
    fixtureNamespace: environment.DEMO_FIXTURE_NAMESPACE,
    cursorSecret: environment.SESSION_SIGNING_SECRET,
    privateLifecycleEnabled: false,
  });
}

function plainNote(markdown: string) {
  return markdown.trim().replace(/^#{1,6}[ \t]+(?=\S)/gm, "");
}

async function readSavedNote(
  workspace: Workspace,
  source: "profile" | "memory",
): Promise<HandoffSection> {
  const label = source === "profile" ? "Profile" : "Memory note";
  try {
    const document = await workspace.readMemory({ kind: source });
    const text = plainNote(document.markdown);
    return {
      source,
      text,
      scope: text
        ? source === "profile"
          ? "Current Profile text, including Interview notes you approved and saved there."
          : "Current text of your long-term Memory note."
        : `No saved ${label} text was found.`,
    };
  } catch {
    return { source, text: "", scope: `Your ${label} could not be read.` };
  }
}

async function readCases(
  workspace: Workspace,
  signal: AbortSignal,
): Promise<HandoffSection> {
  const source = "cases";
  const catalog = await workspace.listMemory().catch(() => null);
  if (!catalog)
    return {
      source,
      text: "",
      scope: "Personal Case Briefs could not be listed.",
    };
  if (catalog.cases.length === 0)
    return {
      source,
      text: "",
      scope: "No saved Personal Case Briefs were found.",
    };

  const notes: string[] = [];
  let bytes = 0;
  for (const entry of catalog.cases) {
    signal.throwIfAborted();
    const document = await workspace
      .readMemory({ kind: "case", id: entry.id })
      .catch(() => null);
    if (!document) continue;
    const text = plainNote(document.markdown);
    const size = Buffer.byteLength(text);
    if (bytes + size > caseByteLimit) break;
    notes.push(text);
    bytes += size;
  }
  return {
    source,
    text: notes.join("\n\n"),
    scope: `${notes.length} of ${catalog.cases.length} listed Personal Case Briefs captured.${notes.length < catalog.cases.length ? " Some briefs were unavailable or exceeded the size limit." : ""}`,
  };
}

type ChatEntry = Pick<PrivateMessageReadModel, "content" | "createdAt">;

async function readChatPages(
  chat: PrivateChat,
  ownerId: string,
  signal: AbortSignal,
): Promise<HandoffSection> {
  const threadEpochs = new Map<string, number>();
  const entries: ChatEntry[] = [];
  let threadsRead = 0;
  let pagesRead = 0;
  let bytes = 0;
  let bounded = false;
  let listCursor: string | undefined;

  scan: for (let listPage = 0; listPage < threadListPageLimit; listPage++) {
    signal.throwIfAborted();
    const list = await chat.listThreads(ownerId, "all", listCursor);
    for (const thread of list.threads) {
      if (thread.purpose !== "daily_reflection") continue;
      threadsRead++;
      let cursor: string | undefined;
      do {
        signal.throwIfAborted();
        if (pagesRead >= transcriptPageLimit) {
          threadsRead--;
          bounded = true;
          break scan;
        }
        const page = await chat.readTranscriptPage(ownerId, thread.id, cursor);
        pagesRead++;
        if (page.id !== thread.id || page.purpose !== "daily_reflection") {
          throw new Error("Invalid Personal transcript scope");
        }
        const epoch = threadEpochs.get(thread.id);
        if (epoch !== undefined && epoch !== page.eligibilityEpoch) {
          throw new Error("Personal transcript eligibility changed");
        }
        for (const message of page.messages.toReversed()) {
          if (
            message.authorType !== "human" ||
            message.futureModelUseState !== "eligible" ||
            !message.content.trim()
          )
            continue;
          const size = Buffer.byteLength(message.content);
          if (bytes + size > chatByteLimit) {
            threadsRead--;
            bounded = true;
            break scan;
          }
          entries.push({
            content: message.content,
            createdAt: message.createdAt,
          });
          threadEpochs.set(thread.id, page.eligibilityEpoch);
          bytes += size;
        }
        cursor = page.olderMessagesCursor ?? undefined;
      } while (cursor);
    }
    listCursor = list.olderCursor ?? undefined;
    if (!listCursor) break;
    if (listPage + 1 === threadListPageLimit) bounded = true;
  }

  for (const [threadId, epoch] of threadEpochs) {
    signal.throwIfAborted();
    // Earlier transcript pages can become ineligible while later pages are read.
    const current = await chat.readTranscriptPage(ownerId, threadId);
    if (current.eligibilityEpoch !== epoch) {
      throw new Error("Personal transcript eligibility changed");
    }
  }

  entries.reverse().sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  return {
    source: "chat",
    text: entries
      .map(
        ({ createdAt, content }) =>
          `${createdAt.slice(0, 16).replace("T", " ")} UTC\n${content}`,
      )
      .join("\n\n"),
    scope: `Captured ${entries.length} eligible Chat ${entries.length === 1 ? "message" : "messages"}. Read ${threadsRead} complete Chat ${threadsRead === 1 ? "thread" : "threads"} (active or archived).${entries.length ? " These excerpts may include preset text from earlier Chat shortcuts." : ""}${bounded ? " The preparation limit was reached, so some history may be missing." : ""}`,
  };
}

async function readChat(
  ownerId: string,
  signal: AbortSignal,
): Promise<HandoffSection> {
  try {
    return await readChatPages(openPrivateChat(), ownerId, signal);
  } catch {
    signal.throwIfAborted();
    return {
      source: "chat",
      text: "",
      scope:
        "Chat messages could not be captured. The history may have changed during preparation.",
    };
  }
}

/** Call only after authenticating the owner and validating this request's consent. */
export async function prepareTherapistHandoff(
  principal: CurrentPrincipal,
  signal: AbortSignal,
): Promise<TherapistHandoff> {
  signal.throwIfAborted();
  const workspace = getSupportWorkspace(principal);
  const sections = await Promise.all([
    readSavedNote(workspace, "profile"),
    readSavedNote(workspace, "memory"),
    readCases(workspace, signal),
    readChat(principal.id, signal),
  ]);
  signal.throwIfAborted();
  return { preparedAt: new Date().toISOString(), sections };
}
