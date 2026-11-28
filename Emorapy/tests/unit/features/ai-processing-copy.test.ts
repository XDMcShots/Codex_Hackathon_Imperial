import { describe, expect, it } from "vitest";

import { aiProcessingCopy } from "@/features/ai-processing/ai-processing-copy";

describe("AI processing disclosure copy", () => {
  it("states the automatic private-message trigger and current OpenAI boundary", () => {
    const copy = aiProcessingCopy("openai", "automatic_after_save");

    expect(copy).toContain("saves your message first");
    expect(copy).toContain("automatically requests an AI response");
    expect(copy).toContain("not shown to the other participant");
    expect(copy).toContain("sent to OpenAI");
    expect(copy).toContain("Responses application-state storage is disabled");
    expect(copy).toContain("up to 30 days");
    expect(copy).toContain("up to 24 hours");
    expect(copy).toContain("unless the API organization opts in");
  });

  it("states explicit activation without making an external-provider claim for fake mode", () => {
    const copy = aiProcessingCopy("fake", "explicit_action");

    expect(copy).toContain("only when you choose the generation action");
    expect(copy).toContain("deterministic fake AI adapter");
    expect(copy).toContain("not sent to OpenAI");
    expect(copy).not.toContain("up to 30 days");
  });
});
