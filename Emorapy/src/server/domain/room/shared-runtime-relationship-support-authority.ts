import type { ConversationRuntimeTransaction } from "@/server/runtime/conversation-runtime-authority-port";

export type SharedRuntimeRelationshipSupportDigestReader = (
  transaction: ConversationRuntimeTransaction,
  relationshipId: string,
) => Promise<string | null>;

export async function checkSharedRuntimeRelationshipSupportUsing(
  transaction: ConversationRuntimeTransaction,
  relationshipId: string,
  digest: string | null,
  readDigest: SharedRuntimeRelationshipSupportDigestReader | undefined,
): Promise<"current" | "changed" | "unavailable"> {
  if (digest === null) return "current";
  if (readDigest === undefined) return "unavailable";
  const current = await readDigest(transaction, relationshipId);
  return current === digest ? "current" : "changed";
}
