import {
  providerBatchEvidenceDigest,
  type ProviderBatchObservation,
  type ProviderBatchStatus,
} from "@/server/ai/provider-control/provider-batch-reconciliation-profile";

type CreateInput = Readonly<{
  inputFileId: string;
  requestedModel: string;
  manifestDigest: string;
  expectedItemCount: number;
  createdAt: Date;
}>;

export type DeterministicProviderBatchFakeTransport = Readonly<{
  calls: readonly Readonly<{
    endpointClass: "batches_create" | "batches_retrieve" | "batches_cancel";
    providerBatchId: string | null;
  }>[];
  create(input: CreateInput): Promise<ProviderBatchObservation>;
  retrieve(
    providerBatchId: string,
    status: ProviderBatchStatus,
    counts: ProviderBatchObservation["requestCounts"],
  ): Promise<ProviderBatchObservation>;
  cancel(providerBatchId: string): Promise<ProviderBatchObservation>;
}>;

export function createDeterministicProviderBatchFakeTransport(): DeterministicProviderBatchFakeTransport {
  const calls: Array<{
    endpointClass: "batches_create" | "batches_retrieve" | "batches_cancel";
    providerBatchId: string | null;
  }> = [];
  const observations = new Map<string, ProviderBatchObservation>();

  return {
    calls,
    async create(input) {
      calls.push({ endpointClass: "batches_create", providerBatchId: null });
      const providerBatchId = `batch_${providerBatchEvidenceDigest({
        manifestDigest: input.manifestDigest,
        inputFileId: input.inputFileId,
      }).slice(0, 32)}`;
      const observation: ProviderBatchObservation = {
        providerBatchId,
        inputFileId: input.inputFileId,
        endpoint: "/v1/responses",
        completionWindow: "24h",
        model: input.requestedModel,
        status: "validating",
        createdAt: input.createdAt,
        expiresAt: new Date(input.createdAt.getTime() + 86_400_000),
        outputFileId: null,
        errorFileId: null,
        requestCounts: {
          total: input.expectedItemCount,
          completed: 0,
          failed: 0,
        },
      };
      observations.set(providerBatchId, observation);
      return observation;
    },
    async retrieve(providerBatchId, status, counts) {
      calls.push({ endpointClass: "batches_retrieve", providerBatchId });
      const current = observations.get(providerBatchId);
      if (!current) throw new Error("provider_batch_missing");
      const terminal = ["completed", "expired", "cancelled", "failed"].includes(
        status,
      );
      const next: ProviderBatchObservation = {
        ...current,
        status,
        requestCounts: counts,
        outputFileId:
          terminal && counts.completed > 0
            ? `file-output-${providerBatchId.slice(6)}`
            : null,
        errorFileId:
          terminal && counts.failed > 0
            ? `file-error-${providerBatchId.slice(6)}`
            : null,
      };
      observations.set(providerBatchId, next);
      return next;
    },
    async cancel(providerBatchId) {
      calls.push({ endpointClass: "batches_cancel", providerBatchId });
      const current = observations.get(providerBatchId);
      if (!current) throw new Error("provider_batch_missing");
      const next = { ...current, status: "cancelling" as const };
      observations.set(providerBatchId, next);
      return next;
    },
  };
}
