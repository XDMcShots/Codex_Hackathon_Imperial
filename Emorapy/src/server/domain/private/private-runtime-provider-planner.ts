import type { EmorapyDatabase } from "@/server/data/database";
import type { PrivateRuntimeProductPolicy } from "@/server/domain/private/private-runtime-product-policy";
import { createConversationRuntimeProductProviderPlanner } from "@/server/runtime/conversation-runtime-product-provider-planner";

export function createPrivateRuntimeProviderPlanner(
  input: Readonly<{
    database: EmorapyDatabase;
    fixtureNamespace: string;
    product: PrivateRuntimeProductPolicy;
  }>,
) {
  const product = input.product;
  return createConversationRuntimeProductProviderPlanner({
    database: input.database,
    fixtureNamespace: input.fixtureNamespace,
    product: {
      mode: "personal",
      authorizationDigestDomain:
        "emorapy.ecr_personal_planner_authorization.v1",
      runtimeRevision: product.runtimeRevision,
      policyRevision: product.policyRevision,
      configDigest: product.configDigest,
      deployment: product.deployment,
      providerProfiles: product.providerProfiles,
    },
  });
}
