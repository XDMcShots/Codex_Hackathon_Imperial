import { z } from "zod";

import { neutralTopicOptions } from "@/shared/contracts/neutral-topic";

const privateTitle = z.string().trim().min(1).max(120);
const neutralTopic = z.enum(neutralTopicOptions);
const incidentPrompt = z.string().trim().min(1).max(4_000);
const desiredOutcome = z.string().trim().min(1).max(1_000);
const readiness = z.enum(["drafting", "ready_for_structure"]);

export const createPrivateCaseRequestSchema = z.union([
  z
    .object({
      entryMode: z.literal("progressive_room"),
      neutralTopic,
    })
    .strict(),
  z
    .object({
      entryMode: z.literal("private_case").optional(),
      privateTitle,
      neutralTopic,
      incidentPrompt,
      desiredOutcome,
      readiness,
    })
    .strict(),
]);

export const updatePrivateCaseRequestSchema = z
  .object({
    expectedVersion: z.number().int().positive(),
    privateTitle: privateTitle.optional(),
    neutralTopic: neutralTopic.optional(),
    incidentPrompt: incidentPrompt.optional(),
    desiredOutcome: desiredOutcome.optional(),
    readiness: readiness.optional(),
  })
  .strict()
  .refine(
    (value) =>
      value.privateTitle !== undefined ||
      value.neutralTopic !== undefined ||
      value.incidentPrompt !== undefined ||
      value.desiredOutcome !== undefined ||
      value.readiness !== undefined,
    { message: "At least one preparation field is required." },
  );

export const discardPrivateCaseRequestSchema = z
  .object({
    expectedVersion: z.number().int().positive(),
    confirmed: z.literal(true),
  })
  .strict();
