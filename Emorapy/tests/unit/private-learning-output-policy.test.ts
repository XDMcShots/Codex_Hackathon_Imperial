import { describe, expect, it } from "vitest";

import { validOutputFor } from "@/server/ai/fake/valid-output-fixtures";
import { validateOutputAuthorityPolicy } from "@/server/ai/pipeline/output-policy";
import { modelTaskRequestFixture } from "../fixtures/model-task-request";

describe("private learning output policy", () => {
  it("accepts the exact server-requested private effect", () => {
    const request = modelTaskRequestFixture("AI-PRI-LEARNING-001");
    expect(
      validateOutputAuthorityPolicy(request, validOutputFor(request)),
    ).toBe(null);
  });

  it.each([
    ["proposedTarget", "shared_memory_proposal"],
    ["audience", "case_participants"],
    ["purpose", "repair_conversation"],
    ["scope", "current_case"],
    ["duration", "until_case_closure"],
    ["expectedEffect", "Share this with both participants."],
  ] as const)("rejects a changed %s", (field, value) => {
    const request = modelTaskRequestFixture("AI-PRI-LEARNING-001");
    const output = validOutputFor(request);
    expect(
      validateOutputAuthorityPolicy(request, {
        ...output,
        proposal: {
          ...(output as { proposal: Record<string, unknown> }).proposal,
          [field]: value,
        },
      }),
    ).toBe("learning_effect_authority_violation");
  });
});
