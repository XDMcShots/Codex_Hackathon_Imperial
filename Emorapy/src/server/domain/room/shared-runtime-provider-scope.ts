import { contentFreeCanonicalDigest } from "@/server/ai/provider-control/provider-execution-profile";

export type SharedRuntimeProviderScopeKeyDigestInput = Readonly<{
  fixtureNamespace: string;
  roomId: string;
  epoch: string;
}>;

export function sharedRuntimeProviderScopeKeyDigest(
  input: SharedRuntimeProviderScopeKeyDigestInput,
): string {
  return contentFreeCanonicalDigest("emorapy.ecr_shared_provider_scope.v1", {
    fixtureNamespace: input.fixtureNamespace,
    roomId: input.roomId,
    epoch: input.epoch,
    mode: "shared",
  });
}
