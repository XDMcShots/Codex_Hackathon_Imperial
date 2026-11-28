import { createHmac, timingSafeEqual } from "node:crypto";

import { z } from "zod";

import { ApplicationError } from "@/shared/contracts/application-error";

const repairPlanHistoryCursorSchema = z
  .object({
    kind: z.literal("repair_plan_history_v1"),
    direction: z.literal("older"),
    actorUserId: z.string().uuid(),
    asOf: z.string().datetime({ offset: true }),
    boundaryTransitionAt: z.string().datetime({ offset: true }),
    boundaryCaseId: z.string().uuid(),
    boundaryPlanId: z.string().uuid(),
  })
  .strict();

export type RepairPlanHistoryCursorPosition = Readonly<
  Omit<z.infer<typeof repairPlanHistoryCursorSchema>, "kind" | "direction">
>;

function signature(secret: string, body: string) {
  return createHmac("sha256", secret).update(body).digest("base64url");
}

export function encodeRepairPlanHistoryCursor(
  secret: string,
  position: RepairPlanHistoryCursorPosition,
) {
  const parsed = repairPlanHistoryCursorSchema.parse({
    kind: "repair_plan_history_v1",
    direction: "older",
    ...position,
  });
  const body = Buffer.from(JSON.stringify(parsed)).toString("base64url");
  return `${body}.${signature(secret, body)}`;
}

export function decodeRepairPlanHistoryCursor(
  secret: string,
  actorUserId: string,
  cursor: string,
): RepairPlanHistoryCursorPosition {
  const [body, providedSignature, extra] = cursor.split(".");
  if (!body || !providedSignature || extra) {
    throw new ApplicationError("invalid_request");
  }

  const expected = Buffer.from(signature(secret, body));
  const provided = Buffer.from(providedSignature);
  if (
    expected.length !== provided.length ||
    !timingSafeEqual(expected, provided)
  ) {
    throw new ApplicationError("forbidden");
  }

  try {
    const parsed = repairPlanHistoryCursorSchema.parse(
      JSON.parse(Buffer.from(body, "base64url").toString("utf8")),
    );
    if (parsed.actorUserId !== actorUserId) {
      throw new ApplicationError("forbidden");
    }
    return {
      actorUserId: parsed.actorUserId,
      asOf: parsed.asOf,
      boundaryTransitionAt: parsed.boundaryTransitionAt,
      boundaryCaseId: parsed.boundaryCaseId,
      boundaryPlanId: parsed.boundaryPlanId,
    };
  } catch (error) {
    if (error instanceof ApplicationError) throw error;
    throw new ApplicationError("invalid_request", { cause: error });
  }
}
