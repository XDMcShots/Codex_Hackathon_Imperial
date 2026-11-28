import type { EmorapyDatabase } from "@/server/data/database";
import type { ConversationRuntimePublicationPort } from "@/server/runtime/conversation-runtime-publication-port";
import {
  createSharedRuntimePublicationStore,
  type CreateSharedRuntimePublicationStoreOptions,
} from "@/server/domain/room/shared-runtime-publication-store";
import type { SharedRuntimePublicationReceipt } from "@/server/domain/room/shared-runtime-publication-contract";

export type CreateSharedRuntimePublicationPortOptions = Readonly<
  Pick<
    CreateSharedRuntimePublicationStoreOptions,
    | "fixtureNamespace"
    | "supportedPublicationRuntimeRevisions"
    | "createId"
    | "readRelationshipSupportDigestUsing"
  > & { database: EmorapyDatabase }
>;

export function createSharedRuntimePublicationPort(
  options: CreateSharedRuntimePublicationPortOptions,
): ConversationRuntimePublicationPort<SharedRuntimePublicationReceipt> {
  const store = createSharedRuntimePublicationStore(options);
  return Object.freeze({
    publicationKind: "shared_reply",
    publish: (input) => store.publish(input),
    read: (input) => store.read(input),
    matchesDomainReceipt: (receipt, principalId) =>
      receipt.actorId === principalId,
  });
}
