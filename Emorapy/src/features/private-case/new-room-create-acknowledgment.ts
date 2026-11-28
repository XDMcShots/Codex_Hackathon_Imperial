import { z } from "zod";

const acknowledgmentSchema = z.object({
  data: z.object({
    id: z.uuid(),
    relationshipId: z.uuid(),
    caseRole: z.literal("creator"),
    version: z.literal(1),
    status: z.literal("private_draft"),
    privateTitle: z.literal(""),
    neutralTopic: z.string(),
    incidentPrompt: z.literal(""),
    desiredOutcome: z.literal(""),
    readiness: z.literal("drafting"),
    updatedAt: z.iso.datetime(),
    availableActions: z.array(
      z.enum(["edit", "discard", "continue_privately"]),
    ),
  }),
  receipt: z.object({
    operationId: z.uuid(),
    commandType: z.literal("relationship_room.create_draft"),
    targetId: z.uuid(),
    resultingVersion: z.literal(1),
    idempotencyStatus: z.enum(["created", "replayed"]),
    committedAt: z.iso.datetime(),
  }),
});

export function isNewRoomCreateAcknowledgment(
  value: unknown,
  expectedTopic: string,
): value is z.infer<typeof acknowledgmentSchema> {
  const result = acknowledgmentSchema.safeParse(value);
  return (
    result.success &&
    result.data.data.id === result.data.receipt.targetId &&
    result.data.data.neutralTopic === expectedTopic
  );
}
