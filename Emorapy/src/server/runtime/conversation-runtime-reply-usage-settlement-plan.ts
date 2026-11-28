import { z } from "zod";

import type { EmorapyDatabase } from "@/server/data/database";
import type { ConversationRuntimeTransaction } from "@/server/runtime/conversation-runtime-authority-port";
import {
  readConversationRuntimeOperationUsageUsing,
  type ConversationRuntimeOperationUsageResult,
} from "@/server/runtime/conversation-runtime-product-usage";
import type { ConversationRuntimeOperationUsageObservationBinding } from "@/server/runtime/conversation-runtime-product-usage";
import type { ConversationRuntimeReplyUsageSettlementPageInput } from "@/server/runtime/conversation-runtime-reply-usage-settlement-page";
import { id } from "@/server/usage-metering/observation";
import type { readUsageLedgerDisplayUsing } from "@/server/usage-metering/ledger-storage-repository";

type PagePlanResolver =
  ConversationRuntimeReplyUsageSettlementPageInput["resolveApprovedSettlementPlan"];
type SettlementWork = Parameters<PagePlanResolver>[0];
type SettlementPlan = NonNullable<Awaited<ReturnType<PagePlanResolver>>>;
type OperationUsage = Extract<
  ConversationRuntimeOperationUsageResult,
  { status: "verified" }
>;
type VerifiedAttempt = OperationUsage["attempts"][number];
type LedgerBinding = Parameters<
  typeof readUsageLedgerDisplayUsing
>[1]["binding"];
type AttemptTerms = Pick<
  ConversationRuntimeOperationUsageObservationBinding,
  "classification" | "rateVersion" | "toolCounts"
>;
const namespaceSchema = z
  .string()
  .min(1)
  .max(128)
  .refine((value) => value.trim() === value);
const workSchema = z
  .object({
    fixtureNamespace: namespaceSchema,
    operationId: z.uuid(),
    graphId: z.uuid(),
    receiptId: z.uuid(),
    kind: z.enum(["private", "shared"]),
    ledgerId: id,
    grantId: id,
    publishedAt: z.iso.datetime(),
  })
  .strict();
const bindingSchema = z
  .object({
    ledgerId: id,
    grantId: id,
    accountId: id,
    cycleId: id,
    poolId: id,
    kind: z.enum(["private", "shared"]),
    policyVersion: id,
    actorId: z.uuid(),
  })
  .strict();
const termsSchema = z
  .object({
    classification: id,
    rateVersion: id,
    toolCounts: z.record(
      id,
      z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
    ),
  })
  .strict();

function validGeneration(value: number): boolean {
  return Number.isSafeInteger(value) && value > 0;
}

function publicationMatchesWork(
  usage: OperationUsage,
  work: SettlementWork,
): boolean {
  const expectedKind =
    work.kind === "private" ? "personal_reply" : "shared_reply";
  const publication = usage.publication;
  if (
    !publication ||
    publication.kind !== expectedKind ||
    publication.receiptId !== work.receiptId ||
    publication.resultEventDigest.length === 0 ||
    publication.publishedAt !== work.publishedAt
  ) {
    return false;
  }

  const publishedAttempts = usage.attempts.filter(
    (attempt) => attempt.publication !== null,
  );
  if (publishedAttempts.length !== 1) return false;
  const [publishedAttempt] = publishedAttempts;
  const attemptPublication = publishedAttempt?.publication;
  return (
    Boolean(publishedAttempt) &&
    attemptPublication?.kind === expectedKind &&
    attemptPublication.receiptId === publication.receiptId &&
    attemptPublication.resultEventDigest === publication.resultEventDigest &&
    attemptPublication.publishedAt === publication.publishedAt
  );
}

export type ResolveConversationRuntimeSettlementAttemptTerms = (
  work: SettlementWork,
  attempt: VerifiedAttempt,
  context: Readonly<{
    isPublishedAttempt: boolean;
    binding: LedgerBinding;
  }>,
) => AttemptTerms | null | Promise<AttemptTerms | null>;

export function createConversationRuntimeReplyUsageSettlementPlanResolver({
  database,
  fixtureNamespace,
  readerGeneration,
  writerGeneration,
  latePolicy,
  resolveLedgerBindingWithin,
  resolveAttemptTerms,
}: Readonly<{
  database: Pick<EmorapyDatabase, "transaction">;
  fixtureNamespace: string;
  readerGeneration: number;
  writerGeneration: number;
  latePolicy: SettlementPlan["latePolicy"];
  resolveLedgerBindingWithin: (
    transaction: ConversationRuntimeTransaction,
    work: SettlementWork,
  ) => LedgerBinding | null | Promise<LedgerBinding | null>;
  resolveAttemptTerms: ResolveConversationRuntimeSettlementAttemptTerms;
}>): PagePlanResolver {
  const namespace = namespaceSchema.safeParse(fixtureNamespace);
  const configIsValid =
    namespace.success &&
    validGeneration(readerGeneration) &&
    validGeneration(writerGeneration) &&
    (latePolicy === "original-cycle" || latePolicy === "pending") &&
    typeof resolveAttemptTerms === "function" &&
    typeof resolveLedgerBindingWithin === "function";

  return async (untrustedWork) => {
    if (!configIsValid || !namespace.success) return null;

    let work: SettlementWork;
    try {
      const parsedWork = workSchema.safeParse(structuredClone(untrustedWork));
      if (
        !parsedWork.success ||
        parsedWork.data.fixtureNamespace !== namespace.data ||
        !Number.isFinite(Date.parse(parsedWork.data.publishedAt))
      ) {
        return null;
      }
      work = Object.freeze({
        ...parsedWork.data,
        operationId: parsedWork.data.operationId.toLowerCase(),
        graphId: parsedWork.data.graphId.toLowerCase(),
        receiptId: parsedWork.data.receiptId.toLowerCase(),
        publishedAt: new Date(parsedWork.data.publishedAt).toISOString(),
      });
    } catch {
      return null;
    }

    try {
      return await database.transaction(
        async (transaction) => {
          const usage = await readConversationRuntimeOperationUsageUsing(
            transaction,
            {
              fixtureNamespace: work.fixtureNamespace,
              operationId: work.operationId,
            },
          );
          if (
            usage.status !== "verified" ||
            usage.operationId !== work.operationId ||
            usage.graphId !== work.graphId ||
            !publicationMatchesWork(usage, work)
          ) {
            return null;
          }

          const resolvedBinding = await resolveLedgerBindingWithin(
            transaction,
            work,
          );
          const binding = bindingSchema.safeParse(
            resolvedBinding === null
              ? resolvedBinding
              : structuredClone(resolvedBinding),
          );
          if (
            !binding.success ||
            binding.data.kind !== work.kind ||
            binding.data.ledgerId !== work.ledgerId ||
            binding.data.grantId !== work.grantId
          ) {
            return null;
          }

          const publishedAttempt = usage.attempts.find(
            (attempt) => attempt.publication !== null,
          );
          if (!publishedAttempt) return null;

          const bindings: ConversationRuntimeOperationUsageObservationBinding[] =
            [];
          for (const [index, attempt] of usage.attempts.entries()) {
            if (
              attempt.ordinal !== index + 1 ||
              attempt.usage.length === 0 ||
              attempt.usage.some((evidence) => evidence.status === "pending")
            ) {
              return null;
            }
            if (
              !attempt.usage.some((evidence) => evidence.status === "observed")
            ) {
              continue;
            }

            const resolved = await resolveAttemptTerms(work, attempt, {
              isPublishedAttempt:
                attempt.attemptId === publishedAttempt.attemptId,
              binding: binding.data,
            });
            const terms = termsSchema.safeParse(resolved);
            if (!terms.success) return null;
            bindings.push({
              attemptId: attempt.attemptId,
              classification: terms.data.classification,
              rateVersion: terms.data.rateVersion,
              toolCounts: terms.data.toolCounts,
            });
          }

          if (
            !bindings.some(
              (entry) => entry.attemptId === publishedAttempt.attemptId,
            )
          ) {
            return null;
          }

          return {
            binding: binding.data,
            bindings,
            readerGeneration,
            writerGeneration,
            latePolicy,
          };
        },
        { isolationLevel: "repeatable read", accessMode: "read only" },
      );
    } catch {
      return null;
    }
  };
}
