import { contentFreeCanonicalDigest } from "@/server/ai/provider-control/provider-execution-profile";

export type PrivateRuntimeProviderScopeKeyDigestInput = Readonly<{
  fixtureNamespace: string;
  principalId: string;
  threadId: string;
  epoch: string;
}>;

export function privateRuntimeProviderScopeKeyDigest(
  input: PrivateRuntimeProviderScopeKeyDigestInput,
): string {
  return contentFreeCanonicalDigest("emorapy.ecr_personal_provider_scope.v1", {
    fixtureNamespace: input.fixtureNamespace,
    ownerUserId: input.principalId,
    threadId: input.threadId,
    epoch: input.epoch,
    mode: "personal",
  });
}
