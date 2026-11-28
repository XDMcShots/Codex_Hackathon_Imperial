import { createHash, randomUUID } from "node:crypto";

import { and, eq } from "drizzle-orm";
import type { z } from "zod";

import type { EmorapyDatabase } from "@/server/data/database";
import { operationReceipts } from "@/server/data/schema";
import { ApplicationError } from "@/shared/contracts/application-error";
import type { LivingMemoryItemView } from "@/shared/contracts/living-memory";

import {
  livingMemoryReceiptView,
  livingMemoryRequestFingerprint,
  requireLivingMemoryEnabled,
  validateLivingMemoryIdempotencyKey,
} from "./living-memory-command-support";
import type { createLivingMemoryItemService } from "./living-memory-item-service";
import { livingMemoryOwnerReviewBatchRequestSchema } from "./living-memory-request-schemas";

type Options = Readonly<{
  database: EmorapyDatabase;
  fixtureNamespace: string;
  enabled: boolean;
  items: Pick<
    ReturnType<typeof createLivingMemoryItemService>,
    "changeInTransaction" | "read" | "readInTransaction"
  >;
  now?: () => Date;
  createId?: () => string;
}>;
type ReviewBatch = z.infer<typeof livingMemoryOwnerReviewBatchRequestSchema>;

const batchCommand = "living_memory.owner_review.batch";

function itemOperationKey(
  batchIdempotencyKey: string,
  itemId: string,
  operation: "confirm" | "correct" | "reject",
) {
  const digest = createHash("sha256")
    .update(`${batchIdempotencyKey}\0${itemId}\0${operation}`, "utf8")
    .digest("hex")
    .slice(0, 48);
  return `memc3a_${operation}_${digest}`;
}

export function createLivingMemoryOwnerReviewService(options: Options) {
  const now = options.now ?? (() => new Date());
  const createId = options.createId ?? randomUUID;

  async function existingBatchUsing(
    actorUserId: string,
    idempotencyKey: string,
  ) {
    const [receipt] = await options.database
      .select()
      .from(operationReceipts)
      .where(
        and(
          eq(operationReceipts.fixtureNamespace, options.fixtureNamespace),
          eq(operationReceipts.actorUserId, actorUserId),
          eq(operationReceipts.commandType, batchCommand),
          eq(operationReceipts.idempotencyKey, idempotencyKey),
        ),
      )
      .limit(1);
    return receipt ?? null;
  }

  async function replayBatch(
    actorUserId: string,
    batch: ReviewBatch,
    requestFingerprint: string,
    receipt: typeof operationReceipts.$inferSelect,
  ) {
    if (receipt.requestFingerprint !== requestFingerprint) {
      throw new ApplicationError("duplicate_mismatch");
    }
    return {
      items: await Promise.all(
        batch.decisions.map((decision) =>
          options.items.read(actorUserId, decision.itemId),
        ),
      ),
      receipt: livingMemoryReceiptView(receipt, "replayed"),
    };
  }

  async function reviewBatch(
    actorUserId: string,
    rawBatch: unknown,
    idempotencyKey: string,
  ) {
    requireLivingMemoryEnabled(options.enabled);
    validateLivingMemoryIdempotencyKey(idempotencyKey);
    const parsed =
      livingMemoryOwnerReviewBatchRequestSchema.safeParse(rawBatch);
    if (!parsed.success) throw new ApplicationError("invalid_request");
    const batch = parsed.data;
    const requestFingerprint = livingMemoryRequestFingerprint(batch);
    const existing = await existingBatchUsing(actorUserId, idempotencyKey);
    if (existing) {
      return replayBatch(actorUserId, batch, requestFingerprint, existing);
    }

    return options.database.transaction(async (transaction) => {
      const [transactionReplay] = await transaction
        .select()
        .from(operationReceipts)
        .where(
          and(
            eq(operationReceipts.fixtureNamespace, options.fixtureNamespace),
            eq(operationReceipts.actorUserId, actorUserId),
            eq(operationReceipts.commandType, batchCommand),
            eq(operationReceipts.idempotencyKey, idempotencyKey),
          ),
        )
        .limit(1);
      if (transactionReplay) {
        if (transactionReplay.requestFingerprint !== requestFingerprint) {
          throw new ApplicationError("duplicate_mismatch");
        }
        return {
          items: await Promise.all(
            batch.decisions.map((decision) =>
              options.items.readInTransaction(
                transaction,
                actorUserId,
                decision.itemId,
              ),
            ),
          ),
          receipt: livingMemoryReceiptView(transactionReplay, "replayed"),
        };
      }

      const results = new Map<string, LivingMemoryItemView>();
      for (const decision of [...batch.decisions].sort((left, right) =>
        left.itemId.localeCompare(right.itemId),
      )) {
        const current = await options.items.readInTransaction(
          transaction,
          actorUserId,
          decision.itemId,
        );
        if (
          current.scope !== "owner_private" ||
          current.ownerUserId !== actorUserId ||
          current.state !== "provisional" ||
          current.version !== decision.expectedVersion
        ) {
          throw new ApplicationError("stale_version");
        }

        if (decision.decision === "confirm") {
          const confirmed =
            current.atom.assertionAuthority === "provisional_inference"
              ? await options.items.changeInTransaction(
                  transaction,
                  actorUserId,
                  decision.itemId,
                  {
                    action: "correct",
                    expectedVersion: decision.expectedVersion,
                    atom: {
                      ...current.atom,
                      assertionAuthority: "owner_self_statement",
                      confidencePermille: 1_000,
                    },
                    dependencies: current.dependencies,
                    idempotencyKey: itemOperationKey(
                      idempotencyKey,
                      decision.itemId,
                      "correct",
                    ),
                  },
                )
              : null;
          const result = await options.items.changeInTransaction(
            transaction,
            actorUserId,
            decision.itemId,
            {
              action: "promote",
              expectedVersion:
                confirmed?.item.version ?? decision.expectedVersion,
              idempotencyKey: itemOperationKey(
                idempotencyKey,
                decision.itemId,
                "confirm",
              ),
            },
          );
          results.set(decision.itemId, result.item);
          continue;
        }

        if (decision.decision === "reject") {
          const result = await options.items.changeInTransaction(
            transaction,
            actorUserId,
            decision.itemId,
            {
              action: "reject",
              expectedVersion: decision.expectedVersion,
              idempotencyKey: itemOperationKey(
                idempotencyKey,
                decision.itemId,
                "reject",
              ),
            },
          );
          results.set(decision.itemId, result.item);
          continue;
        }

        const corrected = await options.items.changeInTransaction(
          transaction,
          actorUserId,
          decision.itemId,
          {
            action: "correct",
            expectedVersion: decision.expectedVersion,
            atom: {
              ...current.atom,
              statement: decision.statement,
              supportImplication: decision.supportImplication,
              memoryClass: decision.memoryClass,
              assertionAuthority: "owner_self_statement",
              timeHorizon: decision.timeHorizon,
              confidencePermille: 1_000,
              reviewAt: decision.reviewAt,
              expiresAt: decision.expiresAt,
            },
            dependencies: current.dependencies,
            idempotencyKey: itemOperationKey(
              idempotencyKey,
              decision.itemId,
              "correct",
            ),
          },
        );
        const confirmed = await options.items.changeInTransaction(
          transaction,
          actorUserId,
          decision.itemId,
          {
            action: "promote",
            expectedVersion: corrected.item.version,
            idempotencyKey: itemOperationKey(
              idempotencyKey,
              decision.itemId,
              "confirm",
            ),
          },
        );
        results.set(decision.itemId, confirmed.item);
      }

      const receiptId = createId();
      await transaction.insert(operationReceipts).values({
        id: receiptId,
        actorUserId,
        commandType: batchCommand,
        idempotencyKey,
        requestFingerprint,
        targetId: actorUserId,
        resultingVersion: 1,
        committedAt: now(),
        fixtureNamespace: options.fixtureNamespace,
      });
      const [receipt] = await transaction
        .select()
        .from(operationReceipts)
        .where(eq(operationReceipts.id, receiptId))
        .limit(1);
      if (!receipt) throw new ApplicationError("internal_failure");
      return {
        items: batch.decisions.map((decision) => {
          const item = results.get(decision.itemId);
          if (!item) throw new ApplicationError("internal_failure");
          return item;
        }),
        receipt: livingMemoryReceiptView(receipt, "created"),
      };
    });
  }

  return { reviewBatch };
}
