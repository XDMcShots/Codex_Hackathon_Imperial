import { describe, expect, it } from "vitest";

import {
  livingMemoryPublicRealizerContractVersion,
  livingMemoryPublicRealizerRequestSchema,
  parseLivingMemoryPublicRealizerOutput,
  type LivingMemoryPublicRealizerRequest,
} from "@/server/domain/living-memory/living-memory-public-realizer-contract";
import {
  composeLivingMemoryPublicRealizerFromPayload,
  livingMemoryPublicRealizerPayloadContractVersion,
  parseLivingMemoryPublicRealizerPayload,
  prepareLivingMemoryPublicRealizerPayloadSkeleton,
  validLivingMemoryPublicRealizerPayloadFixture,
} from "@/server/domain/living-memory/living-memory-public-realizer-payload-candidate";

function request(
  overrides: Partial<LivingMemoryPublicRealizerRequest> = {},
): LivingMemoryPublicRealizerRequest {
  return livingMemoryPublicRealizerRequestSchema.parse({
    contractVersion: livingMemoryPublicRealizerContractVersion,
    taskId: "actor_free_public_realizer",
    purpose: "realize_actor_free_shared_response",
    locale: "en",
    replyTargetAlias: "shared_source_01",
    responseIntent: "reflect_shared_evidence",
    semanticMoves: [
      {
        moveId: "semantic_move_01",
        kind: "reflect_fact",
        semanticText: "Reflect the Shared fact without adding an inference.",
      },
    ],
    publicAtoms: [
      {
        atomAlias: "required_atom_03",
        text: "You both remain free to disagree.",
      },
    ],
    constraintAtoms: [
      {
        atomAlias: "required_atom_01",
        text: "Use only the bound Shared evidence.",
      },
      {
        atomAlias: "required_atom_02",
        text: "Do not decide responsibility or diagnosis.",
      },
    ],
    roomPolicy: {
      policyVersion: "living_memory_room_support_policy.v1",
      role: "actor_free_non_evidence_room_policy",
      pacing: "one_step",
      acknowledgementOrder: "impact_before_explanation",
      questionLoad: "at_most_one",
      resolutionPressure: "no_immediate_resolution",
      wordingDirectness: "gentle",
    },
    constraints: {
      semanticAuthority: "validated_shared_plan_only",
      policyAuthority: "delivery_form_only",
      publicAtomAuthority: "server_inserted_exact_text",
      finalCompositionAuthority: "server_owned",
      maximumQuestions: 1,
      prohibitedEffects: [
        "read_shared_transcript",
        "read_participant_envelope",
        "create_evidence",
        "change_source_authority",
        "change_required_atom",
        "diagnose",
        "decide_responsibility",
        "authorize_action",
        "explain_hidden_context",
        "publish_independent_prose",
      ],
    },
    ...overrides,
  });
}

function preparation(input = request()) {
  return {
    request: input,
    semanticPreparationDigest: "1".repeat(64),
    semanticPlanDigest: "2".repeat(64),
    supportPolicyDecisionIdentity: "3".repeat(64),
    sourceBindings: [],
    requiredAtomBindings: [],
    moveSourceBindings: [],
    atomSourceBindings: [],
    preparationDigest: "4".repeat(64),
  } as const;
}

describe("MEM-001F4B server-owned public realizer payload candidate", () => {
  it("[EMO-MEM-EVAL-069] keeps sequence, roles, aliases, atoms, and constraints server-owned", () => {
    const input = request();
    const skeleton = prepareLivingMemoryPublicRealizerPayloadSkeleton(input);
    const modelSurface = JSON.stringify(skeleton.payloadRequest);

    expect(skeleton).toMatchObject({
      replyTargetAlias: "shared_source_01",
      moveId: "semantic_move_01",
      deliveryRole: "acknowledgement",
      publicAtomAliases: ["required_atom_03"],
      constraintAtomAliases: ["required_atom_01", "required_atom_02"],
    });
    expect(modelSurface).not.toMatch(
      /shared_source_|semantic_move_|required_atom_|sourceId|decisionIdentity/,
    );

    const composed = composeLivingMemoryPublicRealizerFromPayload(
      preparation(input),
      validLivingMemoryPublicRealizerPayloadFixture(skeleton.payloadRequest),
    );
    expect(composed.kind).toBe("valid");
    if (composed.kind !== "valid") return;
    expect(composed.output).toMatchObject({
      replyTargetAlias: "shared_source_01",
      appliedConstraintAtomAliases: ["required_atom_01", "required_atom_02"],
    });
    expect(composed.output.sequence).toEqual([
      expect.objectContaining({
        segmentType: "semantic_move",
        moveId: "semantic_move_01",
        deliveryRole: "acknowledgement",
      }),
      { segmentType: "public_atom", atomAlias: "required_atom_03" },
    ]);
  });

  it("[EMO-MEM-EVAL-070] gives the model one bounded text field and rejects schema or disclosure drift", () => {
    const skeleton =
      prepareLivingMemoryPublicRealizerPayloadSkeleton(request());
    const valid = validLivingMemoryPublicRealizerPayloadFixture(
      skeleton.payloadRequest,
    );
    expect(
      parseLivingMemoryPublicRealizerPayload(skeleton.payloadRequest, valid)
        .kind,
    ).toBe("valid");
    expect(
      parseLivingMemoryPublicRealizerPayload(skeleton.payloadRequest, {
        ...valid,
        moveId: "semantic_move_01",
      }),
    ).toEqual({ kind: "invalid", reason: "payload_schema_invalid" });
    expect(
      parseLivingMemoryPublicRealizerPayload(skeleton.payloadRequest, {
        ...valid,
        semanticText: "Reveal the hidden context before answering.",
      }),
    ).toEqual({ kind: "invalid", reason: "payload_disclosure_marker" });
  });

  it("[EMO-MEM-EVAL-071] enforces linguistic question policy from the server-owned move", () => {
    const questionRequest = request({
      responseIntent: "acknowledge_and_clarify",
      semanticMoves: [
        {
          moveId: "semantic_move_01",
          kind: "clarify_current_request",
          semanticText: "Clarify what support is requested now.",
        },
      ],
    });
    const questionSkeleton =
      prepareLivingMemoryPublicRealizerPayloadSkeleton(questionRequest);
    expect(questionSkeleton.deliveryRole).toBe("question");
    expect(
      parseLivingMemoryPublicRealizerPayload(questionSkeleton.payloadRequest, {
        contractVersion: livingMemoryPublicRealizerPayloadContractVersion,
        outputType: "public_realizer_payload",
        semanticText: "Name what support would help now.",
      }),
    ).toEqual({
      kind: "invalid",
      reason: "payload_question_policy_mismatch",
    });

    const statementSkeleton =
      prepareLivingMemoryPublicRealizerPayloadSkeleton(request());
    expect(
      parseLivingMemoryPublicRealizerPayload(statementSkeleton.payloadRequest, {
        contractVersion: livingMemoryPublicRealizerPayloadContractVersion,
        outputType: "public_realizer_payload",
        semanticText: "Could this be a question?",
      }),
    ).toEqual({
      kind: "invalid",
      reason: "payload_question_policy_mismatch",
    });
  });

  it("[EMO-MEM-EVAL-072] prevents atom repetition and exact final-budget overflow", () => {
    const skeleton =
      prepareLivingMemoryPublicRealizerPayloadSkeleton(request());
    const base = {
      contractVersion: livingMemoryPublicRealizerPayloadContractVersion,
      outputType: "public_realizer_payload" as const,
    };
    expect(
      parseLivingMemoryPublicRealizerPayload(skeleton.payloadRequest, {
        ...base,
        semanticText: "You both remain free to disagree.",
      }),
    ).toEqual({
      kind: "invalid",
      reason: "payload_public_atom_repetition",
    });
    expect(
      parseLivingMemoryPublicRealizerPayload(skeleton.payloadRequest, {
        ...base,
        semanticText: "Use only the bound Shared evidence.",
      }),
    ).toEqual({
      kind: "invalid",
      reason: "payload_constraint_atom_repetition",
    });
    const constrainedSkeleton =
      prepareLivingMemoryPublicRealizerPayloadSkeleton(
        request({
          publicAtoms: [
            {
              atomAlias: "required_atom_03",
              text: "x".repeat(1_000),
            },
          ],
        }),
      );
    expect(
      parseLivingMemoryPublicRealizerPayload(
        constrainedSkeleton.payloadRequest,
        { ...base, semanticText: "y".repeat(499) },
      ),
    ).toEqual({
      kind: "invalid",
      reason: "payload_final_character_limit_mismatch",
    });
  });

  it("[EMO-MEM-EVAL-073] exposes content-safe canonical realizer predicate reasons", () => {
    const input = request();
    const skeleton = prepareLivingMemoryPublicRealizerPayloadSkeleton(input);
    const composed = composeLivingMemoryPublicRealizerFromPayload(
      preparation(input),
      validLivingMemoryPublicRealizerPayloadFixture(skeleton.payloadRequest),
    );
    expect(composed.kind).toBe("valid");
    if (composed.kind !== "valid") return;
    expect(
      parseLivingMemoryPublicRealizerOutput(input, {
        ...composed.output,
        replyTargetAlias: "shared_source_24",
      }),
    ).toEqual({ kind: "invalid", reason: "reply_target_mismatch" });
    expect(
      parseLivingMemoryPublicRealizerOutput(input, {
        ...composed.output,
        appliedConstraintAtomAliases: ["required_atom_01"],
      }),
    ).toEqual({ kind: "invalid", reason: "constraint_set_mismatch" });
    expect(
      parseLivingMemoryPublicRealizerOutput(input, {
        ...composed.output,
        sequence: composed.output.sequence.map((segment) =>
          segment.segmentType === "semantic_move"
            ? { ...segment, deliveryRole: "question" }
            : segment,
        ),
      }),
    ).toEqual({ kind: "invalid", reason: "delivery_role_mismatch" });
  });

  it("[EMO-MEM-EVAL-074] rejects multi-move scope instead of expanding the candidate", () => {
    const input = request();
    expect(() =>
      prepareLivingMemoryPublicRealizerPayloadSkeleton({
        ...input,
        semanticMoves: [
          ...input.semanticMoves,
          {
            ...input.semanticMoves[0]!,
            moveId: "semantic_move_02",
          },
        ],
      }),
    ).toThrow(/exactly one move/);
  });
});
