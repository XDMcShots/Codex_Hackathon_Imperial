import { createHash } from "node:crypto";

import { and, eq } from "drizzle-orm";
import type { z } from "zod";

import type { EmorapyDatabase } from "@/server/data/database";
import {
  privateMessages,
  privateThreadContextAuthorities,
} from "@/server/data/schema";
import { ApplicationError } from "@/shared/contracts/application-error";

import type { createLivingMemoryItemService } from "./living-memory-item-service";
import { savePrivateMessageToLivingMemoryRequestSchema } from "./living-memory-request-schemas";

type Options = Readonly<{
  database: EmorapyDatabase;
  fixtureNamespace: string;
  enabled: boolean;
  items: Pick<ReturnType<typeof createLivingMemoryItemService>, "create">;
}>;

type SaveInput = z.input<typeof savePrivateMessageToLivingMemoryRequestSchema> &
  Readonly<{ idempotencyKey: string }>;

const directSaveSupportImplication =
  "Use this exact owner-saved statement only as owner-private support context; do not infer beyond it.";

function sha256Utf8(value: string) {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

export function createLivingMemoryDirectCommandService(options: Options) {
  async function savePrivateMessage(
    ownerUserId: string,
    messageId: string,
    rawInput: SaveInput,
  ) {
    if (!options.enabled) throw new ApplicationError("forbidden");
    const { idempotencyKey, ...request } = rawInput;
    const parsed =
      savePrivateMessageToLivingMemoryRequestSchema.safeParse(request);
    if (!parsed.success) throw new ApplicationError("invalid_request");

    const [source] = await options.database
      .select({
        threadId: privateMessages.threadId,
        version: privateMessages.version,
        authorType: privateMessages.authorType,
        status: privateMessages.status,
        content: privateMessages.content,
        futureModelUseState: privateMessages.futureModelUseState,
        futureModelUseVersion: privateMessages.futureModelUseVersion,
        eligibilityEpoch: privateThreadContextAuthorities.eligibilityEpoch,
      })
      .from(privateMessages)
      .innerJoin(
        privateThreadContextAuthorities,
        and(
          eq(
            privateThreadContextAuthorities.threadId,
            privateMessages.threadId,
          ),
          eq(
            privateThreadContextAuthorities.ownerUserId,
            privateMessages.ownerUserId,
          ),
          eq(
            privateThreadContextAuthorities.fixtureNamespace,
            privateMessages.fixtureNamespace,
          ),
        ),
      )
      .where(
        and(
          eq(privateMessages.id, messageId),
          eq(privateMessages.ownerUserId, ownerUserId),
          eq(privateMessages.fixtureNamespace, options.fixtureNamespace),
        ),
      )
      .limit(1);
    if (!source) throw new ApplicationError("not_found");
    if (
      source.threadId !== parsed.data.expectedThreadId ||
      source.version !== parsed.data.expectedMessageVersion ||
      source.futureModelUseVersion !==
        parsed.data.expectedFutureModelUseVersion ||
      source.eligibilityEpoch !== parsed.data.expectedEligibilityEpoch ||
      source.authorType !== "human" ||
      source.status !== "committed" ||
      source.futureModelUseState !== "eligible" ||
      source.content !== source.content.trim() ||
      source.content.length < 1 ||
      source.content.length > 1_500
    ) {
      throw new ApplicationError("stale_version");
    }

    return options.items.create(ownerUserId, {
      target: {
        scope: "owner_private",
        ownerUserId,
        subjectUserId: ownerUserId,
        relationshipId: null,
      },
      state: "active",
      versionOrigin: { kind: "owner_direct", privateModelRunId: null },
      atom: {
        statement: source.content,
        supportImplication: directSaveSupportImplication,
        memoryClass: parsed.data.memoryClass,
        sensitivity: parsed.data.sensitivity,
        assertionAuthority:
          parsed.data.memoryClass === "owner_attributed_perspective"
            ? "owner_attributed_perspective"
            : "owner_self_statement",
        timeHorizon: parsed.data.timeHorizon,
        confidencePermille: 1_000,
        sourceDiversity: 1,
        purposes: ["private_support", "personal_model_maintenance"],
        consumers: ["private_support_compiler", "personal_model_compiler"],
        providerExposure:
          parsed.data.sensitivity === "restricted" ? "withheld" : "eligible",
        reviewAt: parsed.data.reviewAt,
        expiresAt: parsed.data.expiresAt,
      },
      dependencies: [
        {
          sourceKind: "private_message",
          sourceId: messageId,
          sourceVersion: source.version,
          sourceContentHash: sha256Utf8(source.content),
          sourceOwnerUserId: ownerUserId,
          relationshipId: null,
          role: "primary_source",
        },
      ],
      idempotencyKey,
    });
  }

  return { savePrivateMessage };
}
