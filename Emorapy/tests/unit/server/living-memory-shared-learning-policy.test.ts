import { expect, it } from "vitest";

import type { SharedLivingMemoryCheckpointSource } from "@/server/domain/living-memory/living-memory-shared-learning-checkpoint";
import { classifyRelationshipMemoryCandidate } from "@/server/domain/living-memory/living-memory-shared-learning-policy";

const participantUserIds = [
  "00000000-0000-4000-8000-000000000001",
  "00000000-0000-4000-8000-000000000002",
] as const;
const sources: readonly SharedLivingMemoryCheckpointSource[] = [
  {
    id: "00000000-0000-4000-8000-000000000101",
    providerSourceId: "room_message:00000000-0000-4000-8000-000000000101:v1",
    version: 1,
    sequence: 1,
    authorUserId: participantUserIds[0],
    sourceAuthorFutureUseVersion: 1,
    content: "Let us restate the change before proposing a solution.",
    contentHash: "a".repeat(64),
  },
  {
    id: "00000000-0000-4000-8000-000000000102",
    providerSourceId: "room_message:00000000-0000-4000-8000-000000000102:v1",
    version: 1,
    sequence: 2,
    authorUserId: participantUserIds[1],
    sourceAuthorFutureUseVersion: 1,
    content: "A short pause would help before deciding the next step.",
    contentHash: "b".repeat(64),
  },
];

const candidate = {
  sourceIds: sources.map(({ providerSourceId }) => providerSourceId),
  statement:
    "Changed plans are easier to discuss after the visible change is restated.",
  supportImplication:
    "Pause, restate the change together, and ask one neutral question.",
  subjectKind: "relationship_process" as const,
  sensitivity: "low" as const,
  stability: "stable" as const,
  conflictStatus: "none" as const,
  confidenceBand: "medium" as const,
  limitations: [],
};

it("admits only a stable actor-free pattern supported by both participants", () => {
  expect(
    classifyRelationshipMemoryCandidate({
      candidate,
      sources,
      participantUserIds,
      participantDisplayNames: ["Maya Judge", "Daniel Judge"],
      duplicateIdentity: false,
      now: new Date("2026-08-10T12:00:00.000Z"),
    }),
  ).toMatchObject({
    decision: "materialized",
    reason: "materialized",
    confidencePermille: 650,
    reviewAt: "2026-09-09T12:00:00.000Z",
  });
});

it.each([
  [
    "participant_attributed",
    {
      ...candidate,
      statement: "Maya needs a pause because she reacts badly to changes.",
      subjectKind: "participant_trait" as const,
    },
  ],
  ["unstable", { ...candidate, stability: "temporary" as const }],
  ["conflicting", { ...candidate, conflictStatus: "possible" as const }],
  ["sensitive", { ...candidate, sensitivity: "high" as const }],
  ["low_confidence", { ...candidate, confidenceBand: "low" as const }],
])("rejects %s model output before item materialization", (reason, value) => {
  expect(
    classifyRelationshipMemoryCandidate({
      candidate: value,
      sources,
      participantUserIds,
      participantDisplayNames: ["Maya Judge", "Daniel Judge"],
      duplicateIdentity: false,
      now: new Date("2026-08-10T12:00:00.000Z"),
    }),
  ).toMatchObject({ decision: "rejected", reason });
});

it("rejects one-participant sources and recorded identities", () => {
  expect(
    classifyRelationshipMemoryCandidate({
      candidate: { ...candidate, sourceIds: [sources[0]!.providerSourceId] },
      sources,
      participantUserIds,
      participantDisplayNames: ["Maya Judge", "Daniel Judge"],
      duplicateIdentity: false,
      now: new Date("2026-08-10T12:00:00.000Z"),
    }),
  ).toMatchObject({ decision: "rejected", reason: "unsupported_sources" });
  expect(
    classifyRelationshipMemoryCandidate({
      candidate,
      sources,
      participantUserIds,
      participantDisplayNames: ["Maya Judge", "Daniel Judge"],
      duplicateIdentity: true,
      now: new Date("2026-08-10T12:00:00.000Z"),
    }),
  ).toMatchObject({ decision: "rejected", reason: "duplicate_identity" });
});
