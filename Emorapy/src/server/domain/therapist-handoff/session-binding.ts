import { createHmac, timingSafeEqual } from "node:crypto";

import type { CurrentSession } from "@/server/auth/current-principal-contract";
import { getApplicationRuntimeEnvironment } from "@/server/config/application-runtime-environment";
import { ApplicationError } from "@/shared/contracts/application-error";

export function therapistHandoffSessionBinding(session: CurrentSession) {
  return createHmac(
    "sha256",
    getApplicationRuntimeEnvironment().SESSION_SIGNING_SECRET,
  )
    .update(
      JSON.stringify([
        "therapist-handoff.v1",
        session.principal.authProvider,
        session.principal.id,
        session.sessionId,
      ]),
    )
    .digest("hex");
}

export function assertTherapistHandoffSession(
  session: CurrentSession,
  binding: string | null,
) {
  if (
    !binding ||
    !/^[a-f0-9]{64}$/.test(binding) ||
    !timingSafeEqual(
      Buffer.from(binding, "hex"),
      Buffer.from(therapistHandoffSessionBinding(session), "hex"),
    )
  ) {
    throw new ApplicationError("unauthenticated");
  }
}
