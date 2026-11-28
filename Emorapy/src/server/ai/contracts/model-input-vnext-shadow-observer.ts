import { z } from "zod";

import {
  privateConversationShadowComparisonEventSchema,
  type PrivateConversationShadowComparisonEvent,
} from "@/server/ai/contracts/model-input-vnext-shadow-comparison";

export type PrivateConversationShadowComparisonSink = (
  event: PrivateConversationShadowComparisonEvent,
) => void | Promise<void>;

export type PrivateConversationShadowObservationResult = Readonly<{
  status:
    | "attempted"
    | "delivery_unknown"
    | "duplicate_collapsed"
    | "integrity_conflict"
    | "invalid_event"
    | "replay_suppressed";
}>;

type ObserverOptions = Readonly<{
  maxRetainedIdentities: number;
  sink: PrivateConversationShadowComparisonSink;
}>;

const maxRetainedIdentitiesSchema = z.number().int().min(1).max(4_096);
const observationInputSchema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("eligible"),
      event: privateConversationShadowComparisonEventSchema,
    })
    .strict(),
  z.object({ kind: z.literal("replay_readback") }).strict(),
]);

function eventIdentity(event: PrivateConversationShadowComparisonEvent) {
  return `${event.eventVersion}:${event.correlationDigest}`;
}

export function createPrivateConversationShadowComparisonObserver(
  options: ObserverOptions,
) {
  const maxRetainedIdentities = maxRetainedIdentitiesSchema.parse(
    options.maxRetainedIdentities,
  );
  const retainedPayloadDigestByIdentity = new Map<string, string>();

  function observe(
    candidate: unknown,
  ): PrivateConversationShadowObservationResult {
    const parsed = observationInputSchema.safeParse(candidate);
    if (!parsed.success) return { status: "invalid_event" };
    if (parsed.data.kind === "replay_readback") {
      return { status: "replay_suppressed" };
    }

    const event = parsed.data.event;
    const identity = eventIdentity(event);
    const retainedPayloadDigest = retainedPayloadDigestByIdentity.get(identity);

    if (retainedPayloadDigest === event.payloadDigest) {
      return { status: "duplicate_collapsed" };
    }
    if (retainedPayloadDigest !== undefined) {
      return { status: "integrity_conflict" };
    }

    if (retainedPayloadDigestByIdentity.size >= maxRetainedIdentities) {
      const oldestIdentity = retainedPayloadDigestByIdentity
        .keys()
        .next().value;
      if (oldestIdentity !== undefined) {
        retainedPayloadDigestByIdentity.delete(oldestIdentity);
      }
    }
    retainedPayloadDigestByIdentity.set(identity, event.payloadDigest);

    try {
      const sinkResult = options.sink(event);
      if (
        sinkResult !== null &&
        (typeof sinkResult === "object" || typeof sinkResult === "function") &&
        "then" in sinkResult
      ) {
        void Promise.resolve(sinkResult).catch(() => undefined);
      }
      return { status: "attempted" };
    } catch {
      return { status: "delivery_unknown" };
    }
  }

  return { observe };
}
