import { z } from "zod";

export const sendInvitationRequestSchema = z
  .object({
    expectedCaseVersion: z.number().int().positive(),
    expiresAt: z.iso.datetime({ offset: true }),
  })
  .strict();

export const decideInvitationRequestSchema = z
  .object({
    invitationVersion: z.number().int().positive(),
    decision: z.enum(["join", "decline"]),
    roomMode: z.enum(["mention", "human_only"]).optional(),
  })
  .strict()
  .refine(
    (value) => value.decision === "join" || value.roomMode === undefined,
    { message: "Decline cannot select a Room mode." },
  );

export const versionedInvitationCommandRequestSchema = z
  .object({
    expectedVersion: z.number().int().positive(),
  })
  .strict();

export const renewInvitationRequestSchema = z
  .object({
    expectedVersion: z.number().int().positive(),
    expiresAt: z.iso.datetime({ offset: true }),
  })
  .strict();
