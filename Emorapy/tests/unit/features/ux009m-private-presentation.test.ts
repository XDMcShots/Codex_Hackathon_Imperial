import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { AiProcessingNotice } from "@/features/ai-processing/ai-processing-notice";
import { aiProcessingCopy } from "@/features/ai-processing/ai-processing-copy";
import { PrivateAiActivity } from "@/features/private-conversation/private-conversation-history";
import type { PrivateRunHistoryReadModel } from "@/shared/contracts/private-conversation";

function notice(provider: "openai" | "fake") {
  return renderToStaticMarkup(
    createElement(AiProcessingNotice, {
      activation: "automatic_after_save",
      provider,
      surface: "Your companion",
    }),
  );
}

describe("[EMO-TASK-UX-009][P-06][P-12] processing notice", () => {
  it("opens with a plain title and summary above the unchanged provider facts", () => {
    const html = notice("openai");
    expect(html).toContain("How your messages reach the AI");
    expect(html).toContain(
      "Your partner never sees this conversation. To reply, the text needed is sent to OpenAI.",
    );
    expect(html).toContain(
      aiProcessingCopy("openai", "automatic_after_save").replaceAll(
        "'",
        "&#x27;",
      ),
    );
    expect(html).not.toContain("AI processing boundary");
  });

  it("does not claim an OpenAI request in the fake runtime", () => {
    const html = notice("fake");
    expect(html).toContain("In this setup, nothing is sent to OpenAI.");
    expect(html).not.toContain("To reply, the text needed is sent to OpenAI.");
  });
});

const history = {
  runs: [
    {
      id: "run-1",
      taskId: "AI-PRI-CONVERSE-001",
      status: "validated",
      createdAt: "2026-10-24T10:05:00.000Z",
    },
    {
      id: "run-2",
      taskId: "AI-PRI-CONVERSE-001",
      status: "withheld",
      createdAt: "2026-10-24T10:06:00.000Z",
    },
  ],
  olderCursor: null,
} as unknown as PrivateRunHistoryReadModel;

describe("[EMO-TASK-UX-009][P-08] AI activity", () => {
  const html = renderToStaticMarkup(
    createElement(PrivateAiActivity, {
      mutationIdle: true,
      onLoadRunHistory: () => undefined,
      readStatus: "idle",
      runHistory: history,
    }),
  );

  it("names the work in plain words with date and time", () => {
    expect(html).toContain("Reply to your message");
    expect(html).not.toContain("Conversation response");
    expect(html).toMatch(/24 Oct 2026[^<]*<\/time>[\s\S]*?\d{1,2}:\d{2}/);
  });

  it("uses the attention tone only when a reply was not shown", () => {
    expect(html.match(/data-tone="attention"/g)).toHaveLength(1);
  });
});
