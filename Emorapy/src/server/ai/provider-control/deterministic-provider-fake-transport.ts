import type { ProviderSemanticEvidence } from "@/server/ai/provider-control/provider-execution-profile";

export type ProviderTransportUsage = Readonly<{
  inputTokens: number;
  outputTokens: number;
  nanoUsd: number;
}>;

export type ProviderResponseMetadata = Readonly<{
  httpStatus: number;
  retryAfterMs?: number;
  rateLimitLimitRequests?: number;
  rateLimitRemainingRequests?: number;
  rateLimitLimitTokens?: number;
  rateLimitRemainingTokens?: number;
  rateLimitResetRequestsMs?: number;
  rateLimitResetTokensMs?: number;
  rateLimitLimitProjectTokens?: number;
  rateLimitRemainingProjectTokens?: number;
  rateLimitResetProjectTokensMs?: number;
}>;

export type ProviderTransportOutcome =
  | Readonly<{
      kind: "completed";
      providerRequestId: string;
      usage: ProviderTransportUsage;
      metadata?: ProviderResponseMetadata;
    }>
  | Readonly<{
      kind: "failed";
      failureClass: string;
      providerRequestId?: string;
      metadata?: ProviderResponseMetadata;
    }>
  | Readonly<{
      kind: "delivery_unknown";
      failureClass: string;
    }>;

export type ProviderBoundTransportOutcome =
  | Readonly<{
      kind: "completed";
      providerRequestId: string;
      usage: ProviderTransportUsage;
      semanticEvidence: ProviderSemanticEvidence;
      metadata?: ProviderResponseMetadata;
    }>
  | Exclude<ProviderTransportOutcome, { kind: "completed" }>;

export type ProviderHandoffEnvelope = Readonly<{
  attemptId: string;
  graphId: string;
  nodeId: string;
  clientRequestId: string;
}>;

export type ProviderTransport = Readonly<{
  handoff: (
    envelope: ProviderHandoffEnvelope,
  ) => Promise<ProviderTransportOutcome>;
  handoffCount: () => number;
}>;

export type ProviderBoundTransport = Readonly<{
  providerHandoff: (
    envelope: ProviderHandoffEnvelope,
  ) => Promise<ProviderBoundTransportOutcome>;
  handoffCount: () => number;
}>;

export type DeterministicProviderFakeOutcome = ProviderTransportOutcome;
export type DeterministicProviderFakeTransport = ProviderTransport;

type FakeTransportOptions<TOutcome extends ProviderTransportOutcome> =
  Readonly<{
    outcome: TOutcome;
    beforeHandoff?: (envelope: ProviderHandoffEnvelope) => void | Promise<void>;
  }>;

export function createDeterministicProviderFakeTransport(
  options: FakeTransportOptions<ProviderTransportOutcome>,
): DeterministicProviderFakeTransport {
  let count = 0;

  return {
    async handoff(envelope) {
      count += 1;
      await options.beforeHandoff?.(envelope);
      return options.outcome;
    },
    handoffCount: () => count,
  };
}

export function createDeterministicProviderBoundFakeTransport(
  options: FakeTransportOptions<ProviderBoundTransportOutcome>,
): ProviderBoundTransport {
  let count = 0;

  return {
    async providerHandoff(envelope) {
      count += 1;
      await options.beforeHandoff?.(envelope);
      return options.outcome;
    },
    handoffCount: () => count,
  };
}
