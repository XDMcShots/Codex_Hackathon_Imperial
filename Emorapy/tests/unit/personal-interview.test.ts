import { createHash, randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";

import type { CurrentSession } from "@/server/auth/current-principal-contract";
import type {
  InterviewTurnInput,
  InterviewTurnResult,
} from "@/server/domain/private/interview/personal-interview-harness";
import { createInterviewService } from "@/server/domain/private/interview/personal-interview-service";
import type {
  MemoryChange,
  MemoryDocument,
} from "@/server/domain/support-workspace/contracts";
import type { InterviewCommand } from "@/shared/contracts/personal-interview";

const owner: CurrentSession = {
  sessionId: randomUUID(),
  authenticationExpiresAt: null,
  principal: {
    id: randomUUID(),
    displayName: "Fictional owner",
    avatarKey: "maya",
    fictional: true,
    authProvider: "demo",
    connectionCode: null,
    sessionExpiresAt: null,
    availableActions: ["sign_out"],
  },
};

function setup(actions: InterviewTurnResult[]) {
  const note = "I prefer short check-ins.";
  const workspace = {
    markdown: note,
    readMemory: vi.fn(async (): Promise<MemoryDocument> => ({
      ref: { kind: "profile" },
      title: "Profile",
      markdown: workspace.markdown,
      revision: createHash("sha256").update(workspace.markdown).digest("hex"),
    })),
    readProfileChatPermission: vi.fn(async () => ({
      revision: "missing" as const,
      profileRevision: (await workspace.readMemory()).revision,
      selection: null,
    })),
    changeMemory: vi.fn(async (change: MemoryChange) => {
      if (change.operation !== "save")
        throw new Error("Expected a Profile save");
      workspace.markdown = change.markdown;
      return { document: await workspace.readMemory() };
    }),
  };
  const runTurn = vi.fn(async (input: InterviewTurnInput) => {
    await input.checkAuthority();
    const action = actions.shift();
    if (!action) throw new Error("Missing fixture action");
    return action;
  });
  const sessionId = randomUUID();
  const send = createInterviewService({
    runTurn,
    getWorkspace: () => workspace,
  });
  const command = (
    fields: InterviewCommand extends infer T
      ? T extends InterviewCommand
        ? Omit<T, "sessionId" | "requestId">
        : never
      : never,
    auth = owner,
  ) => send(auth, { ...fields, requestId: randomUUID(), sessionId });
  return {
    note,
    runTurn,
    workspace,
    command,
    readVoiceQuestion: send.readVoiceQuestion,
  };
}

describe("adaptive Personal Interview", () => {
  it("authorizes only the current question for the same owner and authentication session", async () => {
    const question = "When would you like a check-in?";
    const { command, readVoiceQuestion } = setup([
      { kind: "ask", topic: "check_ins", question },
      { kind: "finish" },
    ]);
    const started = await command({ operation: "start", goal: "" });
    const selection = {
      sessionId: started.sessionId,
      version: started.version,
      questionNumber: 1,
    };
    expect(readVoiceQuestion(owner, selection)?.ask.question).toBe(question);
    expect(
      readVoiceQuestion({ ...owner, sessionId: randomUUID() }, selection),
    ).toBeUndefined();
    expect(
      readVoiceQuestion(
        {
          ...owner,
          principal: { ...owner.principal, id: randomUUID() },
        },
        selection,
      ),
    ).toBeUndefined();
    expect(
      readVoiceQuestion(owner, { ...selection, questionNumber: 2 }),
    ).toBeUndefined();
    expect(
      readVoiceQuestion(owner, { ...selection, version: started.version + 1 }),
    ).toBeUndefined();
    await command({
      operation: "answer",
      version: started.version,
      answer: "Tomorrow morning.",
    });
    expect(readVoiceQuestion(owner, selection)).toBeUndefined();
  });

  it("withholds questions generated with an approved saved Profile excerpt", async () => {
    const { command, readVoiceQuestion, workspace, note } = setup([
      {
        kind: "ask",
        topic: "check_ins",
        question: "When would a short check-in help?",
      },
    ]);
    const profile = await workspace.readMemory();
    const started = await command({
      operation: "start",
      goal: "",
      excerpt: {
        profileRevision: profile.revision,
        start: 0,
        text: note,
      },
    });
    expect(started.stage.kind).toBe("ask");
    expect(
      readVoiceQuestion(owner, {
        sessionId: started.sessionId,
        version: started.version,
        questionNumber: 1,
      }),
    ).toBeUndefined();
  });

  it("accepts an answered topic follow-up and closes it after a skip", async () => {
    const { command, runTurn, workspace } = setup([
      {
        kind: "ask",
        topic: "check_ins",
        question: "When would you like a check-in?",
      },
      {
        kind: "ask",
        topic: "check_ins",
        question: "How brief should that breakfast check-in be?",
      },
      {
        kind: "ask",
        topic: "check_ins",
        question: "What would make the breakfast check-in feel useful?",
      },
      {
        kind: "draft",
        change: "add",
        note: "I prefer a morning check-in.",
        answerIds: [1],
      },
    ]);
    await command({ operation: "start", goal: "" });
    await expect(
      command({
        operation: "answer",
        version: 1,
        answer: "Please check in while I have breakfast.",
      }),
    ).resolves.toMatchObject({
      stage: {
        kind: "ask",
        question: "How brief should that breakfast check-in be?",
        questionNumber: 2,
      },
    });
    await expect(
      command({ operation: "skip", version: 2 }),
    ).rejects.toMatchObject({ code: "invalid_model_output" });
    const result = await command({ operation: "skip", version: 2 });
    expect(result.stage).toMatchObject({
      kind: "review",
      note: "I prefer a morning check-in.",
    });
    expect(
      runTurn.mock.calls.at(-1)?.[0].rounds.map(({ answer }) => answer),
    ).toEqual(["Please check in while I have breakfast.", null]);
    expect(workspace.changeMemory).not.toHaveBeenCalled();
  });

  it.each([
    "When would you like a check-in?",
    "WHEN would you  like a check-in … ？",
  ])("rejects a repeat under a different topic (%s)", async (question) => {
    const { command } = setup([
      {
        kind: "ask",
        topic: "check_ins",
        question: "When would you like a check-in?",
      },
      { kind: "ask", topic: "routines", question },
    ]);

    await command({ operation: "start", goal: "" });
    await expect(
      command({ operation: "answer", version: 1, answer: "At breakfast." }),
    ).rejects.toMatchObject({ code: "invalid_model_output" });
  });

  it("stops at four questions and rejects draft evidence pointing to a skip", async () => {
    const { command, runTurn } = setup([
      { kind: "ask", topic: "focus", question: "What matters today?" },
      {
        kind: "ask",
        topic: "boundaries",
        question: "What should I steer clear of?",
      },
      {
        kind: "ask",
        topic: "routines",
        question: "What routines are helpful?",
      },
      { kind: "ask", topic: "check_ins", question: "When should I check in?" },
      { kind: "ask", topic: "strengths", question: "What helps you cope?" },
      {
        kind: "draft",
        change: "add",
        note: "Please check in each morning.",
        answerIds: [4],
      },
      { kind: "finish" },
    ]);
    await command({ operation: "start", goal: "" });
    await command({
      operation: "answer",
      version: 1,
      answer: "Make hard days easier.",
    });
    await command({ operation: "skip", version: 2 });
    await command({ operation: "skip", version: 3 });
    await expect(
      command({ operation: "skip", version: 4 }),
    ).rejects.toMatchObject({ code: "invalid_model_output" });
    await expect(
      command({ operation: "skip", version: 4 }),
    ).rejects.toMatchObject({ code: "invalid_model_output" });
    await expect(
      command({ operation: "skip", version: 4 }),
    ).resolves.toMatchObject({ stage: { kind: "done", savedNote: null } });
    expect(
      runTurn.mock.calls.slice(4).every(([input]) => !input.allowQuestion),
    ).toBe(true);
  });

  it("rejects another auth session and withholds a stale excerpt until the owner drops it", async () => {
    const { command, note, runTurn, workspace } = setup([
      { kind: "ask", topic: "focus", question: "What matters today?" },
      {
        kind: "ask",
        topic: "support_style",
        question: "What kind of support would help?",
      },
    ]);
    const profile = await workspace.readMemory();
    await command({
      operation: "start",
      goal: "",
      excerpt: { profileRevision: profile.revision, start: 0, text: note },
    });
    await expect(
      command(
        { operation: "skip", version: 1 },
        { ...owner, sessionId: randomUUID() },
      ),
    ).rejects.toMatchObject({ code: "not_found" });
    workspace.markdown += " New edit.";
    await expect(
      command({ operation: "answer", version: 1, answer: "A calm start." }),
    ).rejects.toMatchObject({ code: "stale_version" });
    expect(runTurn).toHaveBeenCalledTimes(1);
    await command({
      operation: "answer",
      version: 1,
      answer: "A calm start.",
      dropProfile: true,
    });
    expect(runTurn.mock.calls.at(-1)?.[0]).toMatchObject({ excerpt: null });
  });
});
