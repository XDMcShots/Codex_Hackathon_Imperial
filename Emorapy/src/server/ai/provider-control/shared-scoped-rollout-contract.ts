import { z } from "zod";
import { contentFreeCanonicalDigest } from "./provider-execution-profile";

export const sharedRolloutRoomReferenceSchema = z
  .object({
    roomId: z.uuid(),
    caseId: z.uuid(),
  })
  .strict();
export type SharedRolloutRoomReference = z.infer<
  typeof sharedRolloutRoomReferenceSchema
>;

export const sharedRolloutScopeSchema = sharedRolloutRoomReferenceSchema
  .extend({
    relationshipId: z.uuid(),
    relationshipVersion: z
      .number()
      .int()
      .positive()
      .max(Number.MAX_SAFE_INTEGER),
    participants: z
      .array(
        z
          .object({
            principalId: z.uuid(),
            caseVersion: z
              .number()
              .int()
              .positive()
              .max(Number.MAX_SAFE_INTEGER),
            relationshipVersion: z
              .number()
              .int()
              .positive()
              .max(Number.MAX_SAFE_INTEGER),
          })
          .strict(),
      )
      .min(2)
      .max(32),
  })
  .strict();
export type SharedRolloutScope = z.infer<typeof sharedRolloutScopeSchema>;

export function sharedRolloutScopeDigest(
  namespace: string,
  input: SharedRolloutScope,
) {
  const scope = sharedRolloutScopeSchema.parse(input);
  const participants = [...scope.participants].sort((a, b) =>
    a.principalId.localeCompare(b.principalId),
  );
  if (
    new Set(participants.map((p) => p.principalId)).size !== participants.length
  )
    throw new Error("Invalid rollout scope");
  return contentFreeCanonicalDigest("emorapy.shared_scoped_rollout.v1", {
    namespace,
    ...scope,
    participants,
  });
}
