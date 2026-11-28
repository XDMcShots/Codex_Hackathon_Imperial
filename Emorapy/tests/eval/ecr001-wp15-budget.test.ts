import { describe, expect, it, vi } from "vitest";

import type { ConversationContextCountResult } from "@/server/ai/conversation-runtime/conversation-context-assembler";
import {
  buildConversationInputCountProjection,
  type ConversationInputCountProjection,
} from "@/server/ai/conversation-runtime/conversation-request-preflight";
import { buildConversationResponseRequest } from "@/server/ai/conversation-runtime/openai-wire";
import { createInitialConversationRequestPreview } from "@/server/ai/conversation-runtime/openai-conversation-replay";
import { personalWireInput } from "../fixtures/conversation-runtime/wire";
import {
  calculateEcr001Wp15GenerationReservationNanoUsd,
  createEcr001Wp15BudgetGate,
  ecr001Wp15BudgetLimits,
  ecr001Wp15BudgetSlots,
  ecr001Wp15SharedLongSummaryOutputTokenLimit,
  type Ecr001Wp15BudgetLane,
  type Ecr001Wp15BudgetSlot,
  type Ecr001Wp15BudgetProjectedCountInput,
  type Ecr001Wp15BudgetProjectedCountResult,
  type Ecr001Wp15BudgetVerifiedAdmissionEvidence,
} from "../../scripts/evaluation/ecr001-wp15-budget";

type NativeProjectionFixture = Readonly<{
  model: "gpt-5.6-luna" | "gpt-5.6-sol";
  outputTokenLimit: number;
  projection: ConversationInputCountProjection;
}>;

function nativeProjection(
  model: NativeProjectionFixture["model"],
  outputTokenLimit?: number,
  compacted = false,
): NativeProjectionFixture {
  const input = personalWireInput();
  const snapshot =
    outputTokenLimit === undefined ||
    outputTokenLimit <= input.snapshot.budget.outputReserve
      ? input.snapshot
      : {
          ...input.snapshot,
          budget: {
            ...input.snapshot.budget,
            outputReserve: outputTokenLimit,
            window:
              input.snapshot.budget.inputEstimate +
              outputTokenLimit +
              input.snapshot.budget.safetyMargin,
          },
        };
  const nativeRequest = buildConversationResponseRequest({
    ...input,
    snapshot,
    profile: {
      ...input.profile,
      requestedModel: model,
      ...(outputTokenLimit === undefined
        ? {}
        : { maxOutputTokens: outputTokenLimit }),
    },
  });
  const initialPreview = createInitialConversationRequestPreview(nativeRequest);
  const preview = compacted
    ? (() => {
        const request = JSON.parse(initialPreview.serializedRequest) as {
          input: unknown[];
        };
        request.input = request.input.slice(0, 1);
        return {
          ...initialPreview,
          serializedRequest: JSON.stringify(request),
        };
      })()
    : initialPreview;
  const projection = buildConversationInputCountProjection(preview);
  expect(projection.request.model).toBe(model);
  const parsedRequest = JSON.parse(preview.serializedRequest) as {
    max_output_tokens: number;
  };

  return {
    model,
    outputTokenLimit: parsedRequest.max_output_tokens,
    projection,
  };
}

function countResult(
  fixture: NativeProjectionFixture,
  inputTokens: number,
): ConversationContextCountResult {
  return {
    status: "counted",
    requestDigest: fixture.projection.requestDigest,
    projectionDigest: fixture.projection.projectionDigest,
    inputTokens,
    method: "provider_input_tokens",
  };
}

function countInput(
  lane: Ecr001Wp15BudgetLane,
  slot: Ecr001Wp15BudgetSlot,
  countId: string,
  fixture: NativeProjectionFixture,
) {
  return {
    lane,
    slotId: slot.id,
    countId,
    model: fixture.model,
    expectedRequestDigest: fixture.projection.requestDigest,
    expectedProjectionDigest: fixture.projection.projectionDigest,
    outputTokenLimit: fixture.outputTokenLimit,
  } as const;
}

async function recordCount(
  gate: ReturnType<typeof createEcr001Wp15BudgetGate>,
  input: ReturnType<typeof countInput>,
  fixture: NativeProjectionFixture,
  inputTokens: number,
) {
  const started = gate.beginCount(input);
  expect(started.status).toBe("authorized");
  if (started.status !== "authorized") throw new Error("count_not_authorized");
  return gate.completeCount(started.ticket, countResult(fixture, inputTokens));
}

function generationInput(
  lane: Ecr001Wp15BudgetLane,
  slot: Ecr001Wp15BudgetSlot,
  countId: string,
  fixture: NativeProjectionFixture,
) {
  return {
    lane,
    slotId: slot.id,
    countId,
    model: fixture.model,
    requestDigest: fixture.projection.requestDigest,
    projectionDigest: fixture.projection.projectionDigest,
    outputTokenLimit: fixture.outputTokenLimit,
  } as const;
}

function projectedCountInput(
  lane: Ecr001Wp15BudgetLane,
  slot: Ecr001Wp15BudgetSlot,
  countId: string,
  operationId: string,
  fixture: NativeProjectionFixture,
): Ecr001Wp15BudgetProjectedCountInput {
  return {
    lane,
    slotId: slot.id,
    countId,
    model: fixture.model,
    operationId,
    projectionDigest: fixture.projection.projectionDigest,
  };
}

function projectedCountResult(
  fixture: NativeProjectionFixture,
  inputTokens: number,
): Ecr001Wp15BudgetProjectedCountResult {
  return {
    status: "counted",
    projectionDigest: fixture.projection.projectionDigest,
    inputTokens,
    method: "provider_input_tokens",
  };
}

function verifiedAdmissionEvidence(
  input: Ecr001Wp15BudgetProjectedCountInput,
  fixture: NativeProjectionFixture,
  inputTokens: number,
): Ecr001Wp15BudgetVerifiedAdmissionEvidence {
  return {
    schemaVersion: "ecr001_wp15_native_admission_evidence/1",
    countId: input.countId,
    lane: input.lane,
    slotId: input.slotId,
    model: input.model,
    operationId: input.operationId,
    requestDigest: fixture.projection.requestDigest,
    projectionDigest: input.projectionDigest,
    inputTokens,
    outputTokenLimit: fixture.outputTokenLimit,
  };
}

const completed = { status: "completed", value: "synthetic_reply" } as const;

describe("WP15 D4 A0 offline generation budget", () => {
  it("binds one native count to one generation and blocks digest drift or replay", async () => {
    const fixture = nativeProjection("gpt-5.6-luna");
    const slot = ecr001Wp15BudgetSlots[0]!;
    const gate = createEcr001Wp15BudgetGate();
    const count = countInput(
      slot.lane,
      slot,
      "count-personal-legacy-1",
      fixture,
    );
    expect(await recordCount(gate, count, fixture, 4_200)).toMatchObject({
      status: "recorded",
      countId: count.countId,
    });

    const generate = vi.fn(async () => completed);
    const first = await gate.runGeneration(
      generationInput(slot.lane, slot, count.countId, fixture),
      generate,
    );
    expect(first).toMatchObject({
      status: "generated",
      value: "synthetic_reply",
    });
    expect(generate).toHaveBeenCalledTimes(1);

    const duplicate = await gate.runGeneration(
      generationInput(slot.lane, slot, count.countId, fixture),
      generate,
    );
    expect(duplicate.status).toBe("blocked");
    expect(generate).toHaveBeenCalledTimes(1);

    const mismatchGate = createEcr001Wp15BudgetGate();
    expect(
      await recordCount(mismatchGate, count, fixture, 4_200),
    ).toMatchObject({ status: "recorded" });
    const wrongDigestGenerate = vi.fn(async () => completed);
    const mismatch = await mismatchGate.runGeneration(
      {
        ...generationInput(slot.lane, slot, count.countId, fixture),
        projectionDigest: "f".repeat(64),
      },
      wrongDigestGenerate,
    );
    expect(mismatch.status).toBe("blocked");
    expect(wrongDigestGenerate).not.toHaveBeenCalled();
  });

  it("binds a projected native count to its verified admission before generation", async () => {
    const fixture = nativeProjection("gpt-5.6-luna");
    const slot = ecr001Wp15BudgetSlots[2]!;
    const operationId = "11111111-1111-4111-8111-111111111111";
    const count = projectedCountInput(
      slot.lane,
      slot,
      "count-native-personal-1",
      operationId,
      fixture,
    );
    const gate = createEcr001Wp15BudgetGate();
    const started = gate.beginProjectedCount(count);
    expect(started.status).toBe("authorized");
    if (started.status !== "authorized") {
      throw new Error("projected_count_not_authorized");
    }
    expect(
      gate.completeProjectedCount(
        started.ticket,
        projectedCountResult(fixture, 4_200),
      ),
    ).toMatchObject({
      status: "recorded",
      countId: count.countId,
      inputTokens: 4_200,
    });

    const generate = vi.fn(async () => completed);
    const generated = await gate.runGeneration(
      generationInput(slot.lane, slot, count.countId, fixture),
      generate,
      verifiedAdmissionEvidence(count, fixture, 4_200),
    );
    expect(generated).toMatchObject({
      status: "generated",
      value: "synthetic_reply",
    });
    expect(generate).toHaveBeenCalledTimes(1);
    expect(gate.snapshot()).toMatchObject({
      countCallsStarted: 1,
      countedInputs: [
        {
          countId: count.countId,
          lane: count.lane,
          slotId: count.slotId,
          model: count.model,
          requestDigest: null,
          projectionDigest: count.projectionDigest,
          inputTokens: 4_200,
        },
      ],
      generatedSlots: [slot.id],
    });

    const mixedCapGate = createEcr001Wp15BudgetGate();
    const legacySlot = ecr001Wp15BudgetSlots[0]!;
    for (
      let index = 0;
      index < ecr001Wp15BudgetLimits.maxCountCalls - 1;
      index += 1
    ) {
      const legacyCount = countInput(
        legacySlot.lane,
        legacySlot,
        `mixed-cap-legacy-${index + 1}`,
        fixture,
      );
      expect(
        await recordCount(mixedCapGate, legacyCount, fixture, 1_000),
      ).toMatchObject({ status: "recorded" });
    }
    const lastProjectedCount = projectedCountInput(
      slot.lane,
      slot,
      "mixed-cap-native-24",
      operationId,
      fixture,
    );
    const lastProjectedStart =
      mixedCapGate.beginProjectedCount(lastProjectedCount);
    expect(lastProjectedStart.status).toBe("authorized");
    if (lastProjectedStart.status !== "authorized") {
      throw new Error("last_projected_count_not_authorized");
    }
    expect(
      mixedCapGate.completeProjectedCount(
        lastProjectedStart.ticket,
        projectedCountResult(fixture, 1_000),
      ),
    ).toMatchObject({ status: "recorded" });
    expect(
      mixedCapGate.beginCount(
        countInput(legacySlot.lane, legacySlot, "mixed-cap-overflow", fixture),
      ),
    ).toMatchObject({ status: "blocked", reason: "count_cap" });
    expect(mixedCapGate.snapshot().countCallsStarted).toBe(
      ecr001Wp15BudgetLimits.maxCountCalls,
    );
  });

  it("rejects incomplete or mismatched native admission before generation", async () => {
    const fixture = nativeProjection("gpt-5.6-luna");
    const slot = ecr001Wp15BudgetSlots[2]!;
    const count = projectedCountInput(
      slot.lane,
      slot,
      "count-native-personal-mismatch",
      "11111111-1111-4111-8111-111111111111",
      fixture,
    );
    const inputTokens = 4_200;
    const gate = createEcr001Wp15BudgetGate();
    const started = gate.beginProjectedCount(count);
    expect(started.status).toBe("authorized");
    if (started.status !== "authorized") {
      throw new Error("projected_count_not_authorized");
    }
    expect(
      gate.completeProjectedCount(
        started.ticket,
        projectedCountResult(fixture, inputTokens),
      ),
    ).toMatchObject({ status: "recorded" });

    const baseInput = generationInput(slot.lane, slot, count.countId, fixture);
    const evidence = verifiedAdmissionEvidence(count, fixture, inputTokens);
    const rejectBeforeSend = async (
      expectedReason: string,
      admissionEvidence: Ecr001Wp15BudgetVerifiedAdmissionEvidence | undefined,
      input = baseInput,
    ) => {
      const generate = vi.fn(async () => completed);
      expect(
        await gate.runGeneration(input, generate, admissionEvidence),
      ).toMatchObject({ status: "blocked", reason: expectedReason });
      expect(generate).not.toHaveBeenCalled();
    };

    await rejectBeforeSend("admission_required", undefined);
    await rejectBeforeSend("admission_mismatch", {
      ...evidence,
      operationId: "22222222-2222-4222-8222-222222222222",
    });
    await rejectBeforeSend("admission_mismatch", {
      ...evidence,
      countId: "another-count",
    });
    await rejectBeforeSend("slot_mismatch", {
      ...evidence,
      lane: "personal_legacy",
    });
    await rejectBeforeSend("slot_mismatch", {
      ...evidence,
      slotId: ecr001Wp15BudgetSlots[3]!.id,
    });
    await rejectBeforeSend("model_mismatch", {
      ...evidence,
      model: "gpt-5.6-sol",
    });
    await rejectBeforeSend("request_digest_mismatch", {
      ...evidence,
      requestDigest: "f".repeat(64),
    });
    await rejectBeforeSend("request_digest_mismatch", evidence, {
      ...baseInput,
      requestDigest: "f".repeat(64),
    });
    await rejectBeforeSend("projection_digest_mismatch", {
      ...evidence,
      projectionDigest: "f".repeat(64),
    });
    await rejectBeforeSend("projection_digest_mismatch", evidence, {
      ...baseInput,
      projectionDigest: "f".repeat(64),
    });
    await rejectBeforeSend("invalid_count_evidence", {
      ...evidence,
      inputTokens: inputTokens + 1,
    });
    await rejectBeforeSend("invalid_count_request", {
      ...evidence,
      outputTokenLimit: fixture.outputTokenLimit + 1,
    });
    await rejectBeforeSend("invalid_count_request", evidence, {
      ...baseInput,
      outputTokenLimit: fixture.outputTokenLimit + 1,
    });
    expect(gate.snapshot()).toMatchObject({
      status: "ready",
      countCallsStarted: 1,
      generatedSlots: [],
      reservedNanoUsd: 0,
    });
  });

  it("records an oversized count and permits compacted and unrelated slots", async () => {
    const fixture = nativeProjection("gpt-5.6-luna");
    const [oversizedSlot, otherSlot] = ecr001Wp15BudgetSlots;
    expect(oversizedSlot).toBeDefined();
    expect(otherSlot).toBeDefined();
    const gate = createEcr001Wp15BudgetGate();
    const oversizedCount = countInput(
      oversizedSlot!.lane,
      oversizedSlot!,
      "count-oversized-personal",
      fixture,
    );
    expect(
      await recordCount(gate, oversizedCount, fixture, 12_001),
    ).toMatchObject({ status: "recorded" });
    const oversizedGenerate = vi.fn(async () => completed);
    const oversized = await gate.runGeneration(
      generationInput(
        oversizedSlot!.lane,
        oversizedSlot!,
        oversizedCount.countId,
        fixture,
      ),
      oversizedGenerate,
    );
    expect(oversized).toMatchObject({ status: "blocked", reason: "input_cap" });
    expect(gate.snapshot().countedInputs.at(-1)).toMatchObject({
      inputTokens: 12_001,
    });
    expect(oversizedGenerate).not.toHaveBeenCalled();

    const compacted = nativeProjection("gpt-5.6-luna", undefined, true);
    expect(compacted.projection.requestDigest).not.toBe(
      fixture.projection.requestDigest,
    );
    expect(compacted.projection.projectionDigest).not.toBe(
      fixture.projection.projectionDigest,
    );
    const compactedCount = countInput(
      oversizedSlot!.lane,
      oversizedSlot!,
      "count-compacted-personal",
      compacted,
    );
    expect(
      await recordCount(gate, compactedCount, compacted, 9_200),
    ).toMatchObject({
      status: "recorded",
    });
    const legalGenerate = vi.fn(async () => completed);
    expect(
      await gate.runGeneration(
        generationInput(
          oversizedSlot!.lane,
          oversizedSlot!,
          compactedCount.countId,
          compacted,
        ),
        legalGenerate,
      ),
    ).toMatchObject({ status: "generated" });
    expect(legalGenerate).toHaveBeenCalledTimes(1);

    const otherCount = countInput(
      otherSlot!.lane,
      otherSlot!,
      "count-other-legal-personal",
      fixture,
    );
    expect(await recordCount(gate, otherCount, fixture, 12_000)).toMatchObject({
      status: "recorded",
    });
    const otherGenerate = vi.fn(async () => completed);
    expect(
      await gate.runGeneration(
        generationInput(
          otherSlot!.lane,
          otherSlot!,
          otherCount.countId,
          fixture,
        ),
        otherGenerate,
      ),
    ).toMatchObject({ status: "generated" });
    expect(otherGenerate).toHaveBeenCalledTimes(1);
  });

  it("caps count requests and rejects model, slot, and output-limit mismatches", async () => {
    const luna = nativeProjection("gpt-5.6-luna");
    const sol = nativeProjection("gpt-5.6-sol");
    const slot = ecr001Wp15BudgetSlots[0]!;
    const gate = createEcr001Wp15BudgetGate();

    expect(
      gate.beginCount(countInput(slot.lane, slot, "wrong-model", sol)).status,
    ).toBe("blocked");
    expect(
      gate.beginCount({
        ...countInput(slot.lane, slot, "wrong-lane", luna),
        lane: "personal_ecr",
      }).status,
    ).toBe("blocked");
    expect(gate.snapshot().countCallsStarted).toBe(0);

    for (
      let index = 0;
      index < ecr001Wp15BudgetLimits.maxCountCalls;
      index += 1
    ) {
      const count = countInput(slot.lane, slot, `count-cap-${index + 1}`, luna);
      expect(await recordCount(gate, count, luna, 1_000)).toMatchObject({
        status: "recorded",
      });
    }
    expect(
      gate.beginCount(countInput(slot.lane, slot, "count-cap-overflow", luna)),
    ).toMatchObject({ status: "blocked", reason: "count_cap" });
    expect(gate.snapshot().countCallsStarted).toBe(24);

    const wrongSlotGate = createEcr001Wp15BudgetGate();
    const count = countInput(slot.lane, slot, "count-wrong-slot", luna);
    expect(await recordCount(wrongSlotGate, count, luna, 1_000)).toMatchObject({
      status: "recorded",
    });
    const wrongModelGenerate = vi.fn(async () => completed);
    expect(
      await wrongSlotGate.runGeneration(
        {
          ...generationInput(slot.lane, slot, count.countId, luna),
          model: "gpt-5.6-sol",
        },
        wrongModelGenerate,
      ),
    ).toMatchObject({ status: "blocked", reason: "model_mismatch" });
    expect(wrongModelGenerate).not.toHaveBeenCalled();
    const wrongSlot = ecr001Wp15BudgetSlots[1]!;
    const wrongSlotGenerate = vi.fn(async () => completed);
    expect(
      await wrongSlotGate.runGeneration(
        generationInput(wrongSlot.lane, wrongSlot, count.countId, luna),
        wrongSlotGenerate,
      ),
    ).toMatchObject({ status: "blocked", reason: "slot_mismatch" });
    expect(wrongSlotGenerate).not.toHaveBeenCalled();

    const overOutput = nativeProjection("gpt-5.6-luna", 801);
    const outputGate = createEcr001Wp15BudgetGate();
    const outputCount = countInput(
      slot.lane,
      slot,
      "count-output-cap",
      overOutput,
    );
    expect(
      await recordCount(outputGate, outputCount, overOutput, 1_000),
    ).toMatchObject({
      status: "recorded",
    });
    const outputGenerate = vi.fn(async () => completed);
    expect(
      await outputGate.runGeneration(
        generationInput(slot.lane, slot, outputCount.countId, overOutput),
        outputGenerate,
      ),
    ).toMatchObject({ status: "blocked", reason: "output_cap" });
    expect(outputGenerate).not.toHaveBeenCalled();
  });

  it("keeps an unknown generation terminal and never recycles its reservation", async () => {
    const fixture = nativeProjection("gpt-5.6-luna");
    const slot = ecr001Wp15BudgetSlots[0]!;
    const gate = createEcr001Wp15BudgetGate();
    const count = countInput(slot.lane, slot, "count-unknown", fixture);
    expect(await recordCount(gate, count, fixture, 7_000)).toMatchObject({
      status: "recorded",
    });

    const unknownGenerate = vi.fn(async () => ({ status: "unknown" }) as const);
    expect(
      await gate.runGeneration(
        generationInput(slot.lane, slot, count.countId, fixture),
        unknownGenerate,
      ),
    ).toMatchObject({ status: "unknown" });
    const stopped = gate.snapshot();
    expect(stopped.status).toBe("stopped");
    expect(stopped.stopReason).toBe("generation_unknown");
    expect(stopped.reservedNanoUsd).toBe(7_656_000);

    const secondSlot = ecr001Wp15BudgetSlots[1]!;
    expect(
      gate.beginCount(
        countInput(secondSlot.lane, secondSlot, "count-after-unknown", fixture),
      ),
    ).toMatchObject({ status: "blocked", reason: "batch_stopped" });
    const later = vi.fn(async () => completed);
    expect(
      await gate.runGeneration(
        generationInput(secondSlot.lane, secondSlot, "not-counted", fixture),
        later,
      ),
    ).toMatchObject({ status: "blocked" });
    expect(later).not.toHaveBeenCalled();

    const throwingGate = createEcr001Wp15BudgetGate();
    const throwingCount = countInput(
      slot.lane,
      slot,
      "count-throwing",
      fixture,
    );
    expect(
      await recordCount(throwingGate, throwingCount, fixture, 7_000),
    ).toMatchObject({ status: "recorded" });
    const thrown = vi.fn(async () => {
      throw new Error("synthetic_unknown");
    });
    expect(
      await throwingGate.runGeneration(
        generationInput(slot.lane, slot, throwingCount.countId, fixture),
        thrown,
      ),
    ).toMatchObject({ status: "unknown" });
    expect(throwingGate.snapshot()).toMatchObject({
      status: "stopped",
      stopReason: "generation_unknown",
      reservedNanoUsd: 7_656_000,
    });
    const afterThrow = vi.fn(async () => completed);
    expect(
      await throwingGate.runGeneration(
        generationInput(secondSlot.lane, secondSlot, "missing", fixture),
        afterThrow,
      ),
    ).toMatchObject({ status: "blocked", reason: "batch_stopped" });
    expect(afterThrow).not.toHaveBeenCalled();
  });

  it("scopes a larger reservation to the first Shared long summary slot", async () => {
    const summarySlot = ecr001Wp15BudgetSlots.find(
      ({ id }) => id === "shared_long_history_1",
    );
    if (!summarySlot) throw new Error("shared_long_summary_slot_missing");
    const replySlots = ecr001Wp15BudgetSlots.filter(
      ({ lane, id }) => lane === "shared_long_history" && id !== summarySlot.id,
    );
    const summaryReservation = calculateEcr001Wp15GenerationReservationNanoUsd(
      "gpt-5.6-sol",
      ecr001Wp15SharedLongSummaryOutputTokenLimit,
    );
    const replyReservation = calculateEcr001Wp15GenerationReservationNanoUsd(
      "gpt-5.6-sol",
      800,
    );
    expect(summaryReservation).toBe(184_800_000);
    expect(replyReservation).toBe(149_600_000);
    expect(summaryReservation + replyReservation * replySlots.length).toBe(
      633_600_000,
    );

    const gate = createEcr001Wp15BudgetGate({
      summaryReservationPolicy: {
        slotId: "shared_long_history_1",
        outputTokenLimit: ecr001Wp15SharedLongSummaryOutputTokenLimit,
        maxSpendNanoUsd: 633_600_000,
      },
    });
    const slots = [summarySlot, ...replySlots];
    const cumulativeReservations = [
      summaryReservation,
      summaryReservation + replyReservation,
      summaryReservation + replyReservation * 2,
      summaryReservation + replyReservation * 3,
    ];

    for (const [index, slot] of slots.entries()) {
      const outputTokenLimit =
        index === 0 ? ecr001Wp15SharedLongSummaryOutputTokenLimit : 800;
      const fixture = nativeProjection("gpt-5.6-sol", outputTokenLimit);
      const count = projectedCountInput(
        slot.lane,
        slot,
        `count-shared-long-${index + 1}`,
        `operation-shared-long-${index + 1}`,
        fixture,
      );
      const started = gate.beginProjectedCount(count);
      expect(started.status).toBe("authorized");
      if (started.status !== "authorized") {
        throw new Error("shared_long_count_not_authorized");
      }
      expect(
        gate.completeProjectedCount(
          started.ticket,
          projectedCountResult(fixture, 4_200),
        ),
      ).toMatchObject({ status: "recorded" });

      const generate = vi.fn(async () => completed);
      expect(
        await gate.runGeneration(
          generationInput(slot.lane, slot, count.countId, fixture),
          generate,
          verifiedAdmissionEvidence(count, fixture, 4_200),
        ),
      ).toMatchObject({ status: "generated" });
      expect(generate).toHaveBeenCalledTimes(1);
      expect(gate.snapshot()).toMatchObject({
        status: "ready",
        generatedSlots: slots.slice(0, index + 1).map(({ id }) => id),
        reservedNanoUsd: cumulativeReservations[index],
        maxBudgetNanoUsd: 633_600_000,
      });
    }

    const laterSlot = replySlots[0]!;
    const oversizedReply = nativeProjection(
      "gpt-5.6-sol",
      ecr001Wp15SharedLongSummaryOutputTokenLimit,
    );
    const laterGate = createEcr001Wp15BudgetGate({
      summaryReservationPolicy: {
        slotId: "shared_long_history_1",
        outputTokenLimit: ecr001Wp15SharedLongSummaryOutputTokenLimit,
        maxSpendNanoUsd: 633_600_000,
      },
    });
    const laterCount = projectedCountInput(
      laterSlot.lane,
      laterSlot,
      "count-shared-long-later-oversized",
      "operation-shared-long-later-oversized",
      oversizedReply,
    );
    const laterStarted = laterGate.beginProjectedCount(laterCount);
    expect(laterStarted.status).toBe("authorized");
    if (laterStarted.status !== "authorized") {
      throw new Error("shared_long_later_count_not_authorized");
    }
    expect(
      laterGate.completeProjectedCount(
        laterStarted.ticket,
        projectedCountResult(oversizedReply, 4_200),
      ),
    ).toMatchObject({ status: "recorded" });
    const blockedReply = vi.fn(async () => completed);
    expect(
      await laterGate.runGeneration(
        generationInput(
          laterSlot.lane,
          laterSlot,
          laterCount.countId,
          oversizedReply,
        ),
        blockedReply,
        verifiedAdmissionEvidence(laterCount, oversizedReply, 4_200),
      ),
    ).toMatchObject({ status: "blocked", reason: "output_cap" });
    expect(blockedReply).not.toHaveBeenCalled();
  });

  it("keeps the default conservative 800-token reservation below that output limit", async () => {
    const fixture = nativeProjection("gpt-5.6-luna", 128);
    const slot = ecr001Wp15BudgetSlots[0]!;
    const gate = createEcr001Wp15BudgetGate();
    const count = countInput(
      slot.lane,
      slot,
      "count-default-low-output",
      fixture,
    );
    expect(await recordCount(gate, count, fixture, 4_200)).toMatchObject({
      status: "recorded",
    });
    const generate = vi.fn(async () => completed);
    expect(
      await gate.runGeneration(
        generationInput(slot.lane, slot, count.countId, fixture),
        generate,
      ),
    ).toMatchObject({ status: "generated" });
    expect(gate.snapshot().reservedNanoUsd).toBe(7_656_000);
  });

  it("serializes overlapping generation and reserves the fixed cumulative ceiling", async () => {
    const gate = createEcr001Wp15BudgetGate();
    let releaseFirst: (() => void) | undefined;
    let announceFirst: (() => void) | undefined;
    const firstEntered = new Promise<void>((resolve) => {
      announceFirst = resolve;
    });
    const firstWait = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const luna = nativeProjection("gpt-5.6-luna");
    const firstSlot = ecr001Wp15BudgetSlots[0]!;
    const firstCount = countInput(
      firstSlot.lane,
      firstSlot,
      "count-overlap",
      luna,
    );
    expect(await recordCount(gate, firstCount, luna, 12_000)).toMatchObject({
      status: "recorded",
    });
    const firstGenerate = vi.fn(async () => {
      announceFirst?.();
      await firstWait;
      return completed;
    });
    const firstRun = gate.runGeneration(
      generationInput(firstSlot.lane, firstSlot, firstCount.countId, luna),
      firstGenerate,
    );
    await firstEntered;

    const overlapping = vi.fn(async () => completed);
    const secondSlot = ecr001Wp15BudgetSlots[1]!;
    expect(
      await gate.runGeneration(
        generationInput(secondSlot.lane, secondSlot, "not-counted", luna),
        overlapping,
      ),
    ).toMatchObject({ status: "blocked", reason: "busy" });
    expect(overlapping).not.toHaveBeenCalled();
    releaseFirst?.();
    expect(await firstRun).toMatchObject({ status: "generated" });

    const allSlotsGate = createEcr001Wp15BudgetGate();
    expect(
      ecr001Wp15BudgetSlots.filter((slot) => slot.model === "gpt-5.6-luna"),
    ).toHaveLength(4);
    expect(
      ecr001Wp15BudgetSlots.filter((slot) => slot.model === "gpt-5.6-sol"),
    ).toHaveLength(8);
    for (const slot of ecr001Wp15BudgetSlots) {
      const fixture = nativeProjection(slot.model);
      const count = countInput(slot.lane, slot, `count-${slot.id}`, fixture);
      expect(
        await recordCount(allSlotsGate, count, fixture, 12_000),
      ).toMatchObject({
        status: "recorded",
      });
      const generate = vi.fn(async () => completed);
      expect(
        await allSlotsGate.runGeneration(
          generationInput(slot.lane, slot, count.countId, fixture),
          generate,
        ),
      ).toMatchObject({ status: "generated" });
      expect(generate).toHaveBeenCalledTimes(1);
    }
    expect(allSlotsGate.snapshot()).toMatchObject({
      status: "ready",
      countCallsStarted: 12,
      generatedSlots: ecr001Wp15BudgetSlots.map(({ id }) => id),
      reservedNanoUsd: 1_227_424_000,
      maxBudgetNanoUsd: 1_250_000_000,
    });
    expect(allSlotsGate.snapshot().reservedNanoUsd).toBeLessThanOrEqual(
      allSlotsGate.snapshot().maxBudgetNanoUsd,
    );
  });
});
