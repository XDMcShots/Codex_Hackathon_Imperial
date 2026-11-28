import { zodTextFormat } from "openai/helpers/zod";
import { z } from "zod";

import {
  interviewModelActionSchema,
  personalInterviewOutputFormatName,
} from "@/shared/contracts/personal-interview";

export { personalInterviewOutputFormatName };

const outputSchema = z.strictObject({
  safetyCheckRequested: z.boolean(),
  action: interviewModelActionSchema,
});

export function personalInterviewTextFormat() {
  const { type, name, schema } = zodTextFormat(
    outputSchema,
    personalInterviewOutputFormatName,
  );
  return { type, name, strict: true as const, schema };
}

export function parsePersonalInterviewOutput(text: string) {
  const parsed = outputSchema.safeParse(JSON.parse(text));
  if (!parsed.success) return null;
  // The shared Personal loop withholds a safety signal before returning a reply.
  return {
    userVisibleText: JSON.stringify(parsed.data.action),
    safetyCheckRequested: parsed.data.safetyCheckRequested,
  };
}
