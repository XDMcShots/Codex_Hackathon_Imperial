import { describe, expect, it } from "vitest";

import {
  compilePrivateConversationDeliveryPolicy,
  isPersonalContextPreference,
  personalContextDeliveryPolicyVersion,
  personalContextPrivatePurpose,
  personalContextTaxonomyPolicyVersion,
  resolvePersonalContextPreferenceSnapshot,
} from "@/server/domain/personal-context/personal-context-policy";
import {
  personalContextPreferenceKinds,
  personalContextPreferenceValues,
  type PersonalContextPreference,
} from "@/shared/contracts/personal-context";

describe("Personal Context C1 policy", () => {
  it("owns the exact approved five-kind low-sensitivity taxonomy", () => {
    expect(personalContextPreferenceKinds).toEqual([
      "response_length",
      "directness",
      "pacing",
      "question_style",
      "support_mode",
    ]);
    expect(personalContextPreferenceValues).toEqual({
      response_length: ["concise", "balanced", "detailed"],
      directness: ["gentle", "balanced", "direct"],
      pacing: ["one_step_at_a_time", "standard", "space_before_suggestions"],
      question_style: ["exploratory", "practical", "mixed"],
      support_mode: ["listen_first", "clarify_first", "options_first"],
    });
    expect(personalContextTaxonomyPolicyVersion).toBe(
      "personal_context_taxonomy_v1",
    );
    expect(personalContextPrivatePurpose).toBe(
      "private_companion_response_presentation",
    );
  });

  it("rejects unknown kinds and cross-kind or free-text values", () => {
    expect(
      isPersonalContextPreference({
        kind: "response_length",
        value: "concise",
      }),
    ).toBe(true);
    expect(
      isPersonalContextPreference({
        kind: "response_length",
        value: "direct",
      }),
    ).toBe(false);
    expect(
      isPersonalContextPreference({
        kind: "owner_background",
        value: "anything",
      }),
    ).toBe(false);
  });

  it("always compiles the same provider-visible shape without item metadata", () => {
    const empty = compilePrivateConversationDeliveryPolicy([]);
    const selected = compilePrivateConversationDeliveryPolicy([
      { kind: "response_length", value: "concise" },
      { kind: "support_mode", value: "listen_first" },
    ]);

    expect(Object.keys(empty)).toEqual(Object.keys(selected));
    expect(empty).toEqual({
      policyVersion: "personal_context_delivery_v1",
      responseLength:
        "Use balanced detail and include only information needed for the current turn.",
      directness:
        "Use clear, balanced phrasing without softening or intensifying the conclusion.",
      pacing:
        "Use a standard pace without artificial delay or unnecessary question stacking.",
      questionStyle:
        "Mix exploratory and practical questions only when they help the current turn.",
      supportMode:
        "Respond to the current message without inferring a stable psychological need or preferred sequence.",
    });
    expect(selected.policyVersion).toBe(personalContextDeliveryPolicyVersion);
    expect(JSON.stringify(selected)).not.toMatch(
      /itemId|itemVersion|partner|shared room|sourceId|itemCount|confirmedAt|expiresAt|status|absence/i,
    );
  });

  it("changes only the field controlled by an exact preference", () => {
    const neutral = compilePrivateConversationDeliveryPolicy([]);
    const concise = compilePrivateConversationDeliveryPolicy([
      { kind: "response_length", value: "concise" },
    ]);

    expect(concise).toEqual({
      ...neutral,
      responseLength:
        "Keep the response concise while preserving material uncertainty and safety information.",
    });
  });

  it.each([
    [{ kind: "response_length", value: "detailed" }, "responseLength"],
    [{ kind: "directness", value: "gentle" }, "directness"],
    [{ kind: "pacing", value: "space_before_suggestions" }, "pacing"],
    [{ kind: "question_style", value: "practical" }, "questionStyle"],
    [{ kind: "support_mode", value: "options_first" }, "supportMode"],
  ] as const)(
    "[EMO-EVAL-PRI-CONTEXT-001] changes only %s through its named policy field",
    (preference, changedField) => {
      const neutral = compilePrivateConversationDeliveryPolicy([]);
      const selected = compilePrivateConversationDeliveryPolicy([preference]);

      expect(selected[changedField]).not.toBe(neutral[changedField]);
      for (const field of Object.keys(neutral) as (keyof typeof neutral)[]) {
        if (field !== changedField) {
          expect(selected[field]).toBe(neutral[field]);
        }
      }
    },
  );

  it("fails closed on duplicate kinds or a runtime-invalid value", () => {
    expect(() =>
      compilePrivateConversationDeliveryPolicy([
        { kind: "directness", value: "gentle" },
        { kind: "directness", value: "direct" },
      ]),
    ).toThrow("duplicate preference kind");

    expect(() =>
      compilePrivateConversationDeliveryPolicy([
        {
          kind: "directness",
          value: "unbounded",
        } as unknown as PersonalContextPreference,
      ]),
    ).toThrow("prohibited preference value");
  });

  it("resolves the immutable server-owned persistence snapshot", () => {
    expect(
      resolvePersonalContextPreferenceSnapshot({
        kind: "support_mode",
        value: "listen_first",
      }),
    ).toEqual({
      kind: "support_mode",
      normalizedValue: "listen_first",
      ownerFacingLabel: "Listen first",
      effect:
        "Reflect the owner's current message before clarifying or offering options.",
      contextClass: "delivery_preference",
      sensitivity: "low",
      purpose: "private_companion_response_presentation",
      taxonomyPolicyVersion: "personal_context_taxonomy_v1",
      deliveryPolicyVersion: "personal_context_delivery_v1",
    });
  });
});
