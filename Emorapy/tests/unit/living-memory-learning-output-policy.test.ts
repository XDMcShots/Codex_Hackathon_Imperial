import { describe, expect, it } from "vitest";

import { validOutputFor } from "@/server/ai/fake/valid-output-fixtures";
import { validateOutputAuthorityPolicy } from "@/server/ai/pipeline/output-policy";
import { modelTaskRequestFixture } from "../fixtures/model-task-request";

describe("living-memory learning output policy", () => {
  it("accepts only exact owner-private manifest references", () => {
    const request = modelTaskRequestFixture("AI-PRI-MEMORY-001");
    expect(
      validateOutputAuthorityPolicy(request, validOutputFor(request)),
    ).toBe(null);
  });

  it("rejects unknown and non-owner source authority", () => {
    const request = modelTaskRequestFixture("AI-PRI-MEMORY-001");
    const output = validOutputFor(request) as {
      candidates: readonly Record<string, unknown>[];
    };
    expect(
      validateOutputAuthorityPolicy(request, {
        ...output,
        candidates: [
          {
            ...output.candidates[0],
            sourceIds: ["owner:maya:source:unknown"],
          },
        ],
      }),
    ).toBe("wrong_provenance");

    const sharedAuthorityRequest = {
      ...request,
      sourceManifest: request.sourceManifest.map((source) => ({
        ...source,
        authority: "shared_perspective" as const,
      })),
    };
    expect(
      validateOutputAuthorityPolicy(
        sharedAuthorityRequest,
        validOutputFor(request),
      ),
    ).toBe("learning_effect_authority_violation");
  });
});
