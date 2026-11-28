import { createHmac } from "node:crypto";

export function runtimeBudgetScopeHash(options: {
  secret: string;
  profileVersion: string;
  environmentName: string;
  scopeKind:
    | "actor"
    | "environment"
    | "model"
    | "event_stream_actor"
    | "event_stream_room";
  scopeValue: string;
}): string {
  return createHmac("sha256", options.secret)
    .update(
      [
        "emorapy-runtime-budget",
        options.profileVersion,
        options.environmentName,
        options.scopeKind,
        options.scopeValue,
      ].join(":"),
    )
    .digest("hex");
}
