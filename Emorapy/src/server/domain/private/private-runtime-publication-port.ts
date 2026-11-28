import type { EmorapyDatabase } from "@/server/data/database";
import { createPrivateRuntimePublicationStore } from "@/server/domain/private/private-runtime-publication-store";
import type { PrivateRuntimePublication } from "@/server/domain/private/private-runtime-source-mapping";
import type { ConversationRuntimePublicationPort } from "@/server/runtime/conversation-runtime-publication-port";

type CreatePrivateRuntimePublicationPortOptions = Readonly<{
  database: EmorapyDatabase;
  fixtureNamespace: string;
  supportedPublicationRuntimeRevisions: readonly string[];
}>;

export function createPrivateRuntimePublicationPort(
  options: CreatePrivateRuntimePublicationPortOptions,
): ConversationRuntimePublicationPort<PrivateRuntimePublication> {
  const database = options.database;
  const fixtureNamespace = options.fixtureNamespace;
  const supportedPublicationRuntimeRevisions = Object.freeze([
    ...options.supportedPublicationRuntimeRevisions,
  ]);
  const store = createPrivateRuntimePublicationStore({
    database,
    fixtureNamespace,
    supportedPublicationRuntimeRevisions,
  });

  async function publish(
    input: Parameters<
      ConversationRuntimePublicationPort<PrivateRuntimePublication>["publish"]
    >[0],
  ): ReturnType<
    ConversationRuntimePublicationPort<PrivateRuntimePublication>["publish"]
  > {
    return store.publish(input);
  }

  async function read(
    input: Parameters<
      ConversationRuntimePublicationPort<PrivateRuntimePublication>["read"]
    >[0],
  ): ReturnType<
    ConversationRuntimePublicationPort<PrivateRuntimePublication>["read"]
  > {
    return store.read(input);
  }

  function matchesDomainReceipt(
    receipt: PrivateRuntimePublication,
    principalId: string,
  ): boolean {
    return receipt.ownerId === principalId;
  }

  return Object.freeze({
    publicationKind: "personal_reply",
    publish,
    read,
    matchesDomainReceipt,
  });
}
