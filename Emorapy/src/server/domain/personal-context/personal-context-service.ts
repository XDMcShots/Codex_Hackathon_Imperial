import { createHash, randomUUID } from "node:crypto";

import { and, asc, eq, sql } from "drizzle-orm";
import type { z } from "zod";

import type { EmorapyDatabase } from "@/server/data/database";
import {
  operationReceipts,
  personalContextDecisions,
  personalContextItems,
  personalContextItemVersions,
} from "@/server/data/schema";
import {
  isPersonalContextPreference,
  resolvePersonalContextPreferenceSnapshot,
} from "@/server/domain/personal-context/personal-context-policy";
import {
  changePersonalContextItemRequestSchema,
  createPersonalContextItemRequestSchema,
} from "@/server/domain/personal-context/personal-context-request-schemas";
import type {
  PersonalContextItemView,
  PersonalContextPreference,
  PersonalContextPreferenceKind,
} from "@/shared/contracts/personal-context";
import { ApplicationError } from "@/shared/contracts/application-error";

type Options = Readonly<{
  database: EmorapyDatabase;
  fixtureNamespace: string;
  now?: () => Date;
  createId?: () => string;
}>;

type Transaction = Parameters<Parameters<EmorapyDatabase["transaction"]>[0]>[0];
type Database = EmorapyDatabase | Transaction;
type CreateInput = z.input<typeof createPersonalContextItemRequestSchema> &
  Readonly<{ idempotencyKey: string }>;
type ChangeInput = z.input<typeof changePersonalContextItemRequestSchema> &
  Readonly<{ idempotencyKey: string }>;

const idempotencyKeyPattern = /^[A-Za-z0-9_-]{8,128}$/;
const createCommand = "personal_context.create";
const commandByAction = {
  correct: "personal_context.correct",
  withdraw: "personal_context.withdraw",
  reactivate: "personal_context.reactivate",
} as const;

function hash(value: unknown) {
  return createHash("sha256")
    .update(JSON.stringify(value), "utf8")
    .digest("hex");
}

function receiptView(
  receipt: typeof operationReceipts.$inferSelect,
  idempotencyStatus: "created" | "replayed",
) {
  return {
    operationId: receipt.id,
    commandType: receipt.commandType,
    targetId: receipt.targetId,
    resultingVersion: receipt.resultingVersion,
    idempotencyStatus,
    committedAt: receipt.committedAt.toISOString(),
  };
}

export function createPersonalContextService(options: Options) {
  const now = options.now ?? (() => new Date());
  const createId = options.createId ?? randomUUID;

  async function readItemUsing(
    database: Database,
    ownerUserId: string,
    itemId: string,
  ): Promise<PersonalContextItemView> {
    const [item] = await database
      .select()
      .from(personalContextItems)
      .where(
        and(
          eq(personalContextItems.fixtureNamespace, options.fixtureNamespace),
          eq(personalContextItems.ownerUserId, ownerUserId),
          eq(personalContextItems.id, itemId),
        ),
      )
      .limit(1);
    if (!item) {
      throw new ApplicationError("not_found");
    }

    const [version] = await database
      .select()
      .from(personalContextItemVersions)
      .where(
        and(
          eq(
            personalContextItemVersions.fixtureNamespace,
            options.fixtureNamespace,
          ),
          eq(personalContextItemVersions.itemId, item.id),
          eq(personalContextItemVersions.version, item.currentVersion),
          eq(personalContextItemVersions.ownerUserId, ownerUserId),
        ),
      )
      .limit(1);
    if (!version) {
      throw new ApplicationError("internal_failure");
    }

    const preference = {
      kind: item.kind,
      value: version.normalizedValue,
    };
    if (!isPersonalContextPreference(preference)) {
      throw new ApplicationError("internal_failure");
    }

    return {
      id: item.id,
      kind: preference.kind,
      value: preference.value,
      ownerFacingLabel: version.ownerFacingLabel,
      effect: version.effect,
      purpose: version.purpose,
      lifecycle: "active_until_changed" as const,
      status: item.currentStatus,
      version: item.currentVersion,
      createdAt: item.createdAt.toISOString(),
      updatedAt: item.updatedAt.toISOString(),
      withdrawnAt: item.withdrawnAt?.toISOString() ?? null,
    } as PersonalContextItemView;
  }

  async function list(ownerUserId: string) {
    const items = await options.database
      .select({
        id: personalContextItems.id,
      })
      .from(personalContextItems)
      .where(
        and(
          eq(personalContextItems.fixtureNamespace, options.fixtureNamespace),
          eq(personalContextItems.ownerUserId, ownerUserId),
        ),
      )
      .orderBy(asc(personalContextItems.kind));

    return Promise.all(
      items.map((item) =>
        readItemUsing(options.database, ownerUserId, item.id),
      ),
    );
  }

  async function replayOperation(
    database: Database,
    ownerUserId: string,
    commandType: string,
    idempotencyKey: string,
    requestFingerprint: string,
  ) {
    const [receipt] = await database
      .select()
      .from(operationReceipts)
      .where(
        and(
          eq(operationReceipts.fixtureNamespace, options.fixtureNamespace),
          eq(operationReceipts.actorUserId, ownerUserId),
          eq(operationReceipts.commandType, commandType),
          eq(operationReceipts.idempotencyKey, idempotencyKey),
        ),
      )
      .limit(1);
    if (!receipt) {
      return null;
    }
    if (receipt.requestFingerprint !== requestFingerprint) {
      throw new ApplicationError("duplicate_mismatch");
    }

    return {
      item: await readItemUsing(database, ownerUserId, receipt.targetId),
      receipt: receiptView(receipt, "replayed"),
    };
  }

  async function lockOwner(transaction: Transaction, ownerUserId: string) {
    const result = await transaction.execute(sql`
      select id
      from users
      where fixture_namespace = ${options.fixtureNamespace}
        and id = ${ownerUserId}
      for update
    `);
    if (result.rowCount !== 1) {
      throw new ApplicationError("not_found");
    }
  }

  async function lockItem(
    transaction: Transaction,
    ownerUserId: string,
    itemId: string,
  ) {
    const result = await transaction.execute(sql`
      select id
      from personal_context_items
      where fixture_namespace = ${options.fixtureNamespace}
        and owner_user_id = ${ownerUserId}
        and id = ${itemId}
      for update
    `);
    if (result.rowCount !== 1) {
      throw new ApplicationError("not_found");
    }
  }

  function validateIdempotencyKey(value: string) {
    if (!idempotencyKeyPattern.test(value)) {
      throw new ApplicationError("invalid_request");
    }
  }

  async function create(ownerUserId: string, rawInput: CreateInput) {
    validateIdempotencyKey(rawInput.idempotencyKey);
    const { idempotencyKey, ...request } = rawInput;
    const parsed = createPersonalContextItemRequestSchema.safeParse(request);
    if (!parsed.success) {
      throw new ApplicationError("invalid_request");
    }
    const requestFingerprint = hash(parsed.data);
    const replay = await replayOperation(
      options.database,
      ownerUserId,
      createCommand,
      idempotencyKey,
      requestFingerprint,
    );
    if (replay) {
      return replay;
    }

    return options.database.transaction(async (transaction) => {
      await lockOwner(transaction, ownerUserId);
      const transactionReplay = await replayOperation(
        transaction,
        ownerUserId,
        createCommand,
        idempotencyKey,
        requestFingerprint,
      );
      if (transactionReplay) {
        return transactionReplay;
      }

      const [existing] = await transaction
        .select({
          currentStatus: personalContextItems.currentStatus,
          currentVersion: personalContextItems.currentVersion,
        })
        .from(personalContextItems)
        .where(
          and(
            eq(personalContextItems.fixtureNamespace, options.fixtureNamespace),
            eq(personalContextItems.ownerUserId, ownerUserId),
            eq(personalContextItems.kind, parsed.data.kind),
          ),
        )
        .limit(1);
      if (existing) {
        throw new ApplicationError("conflict", {
          currentVersion: existing.currentVersion,
          currentState: existing.currentStatus,
        });
      }

      const itemId = createId();
      const operationId = createId();
      const changedAt = now();
      const snapshot = resolvePersonalContextPreferenceSnapshot(parsed.data);
      const contentHash = hash(snapshot);
      await transaction.insert(operationReceipts).values({
        id: operationId,
        actorUserId: ownerUserId,
        commandType: createCommand,
        idempotencyKey,
        requestFingerprint,
        targetId: itemId,
        resultingVersion: 1,
        committedAt: changedAt,
        fixtureNamespace: options.fixtureNamespace,
      });
      await transaction.insert(personalContextItems).values({
        id: itemId,
        ownerUserId,
        kind: parsed.data.kind,
        currentVersion: 1,
        currentStatus: "active",
        createdAt: changedAt,
        updatedAt: changedAt,
        fixtureNamespace: options.fixtureNamespace,
      });
      await transaction.insert(personalContextItemVersions).values({
        itemId,
        version: 1,
        ownerUserId,
        ...snapshot,
        contentHash,
        operation: "create",
        operationId,
        createdAt: changedAt,
        fixtureNamespace: options.fixtureNamespace,
      });
      await transaction.insert(personalContextDecisions).values({
        id: createId(),
        itemId,
        itemVersion: 1,
        actorUserId: ownerUserId,
        decision: "create",
        operationId,
        createdAt: changedAt,
        fixtureNamespace: options.fixtureNamespace,
      });

      const [receipt] = await transaction
        .select()
        .from(operationReceipts)
        .where(eq(operationReceipts.id, operationId))
        .limit(1);
      if (!receipt) {
        throw new ApplicationError("internal_failure");
      }
      return {
        item: await readItemUsing(transaction, ownerUserId, itemId),
        receipt: receiptView(receipt, "created"),
      };
    });
  }

  function preferenceForKind(
    kind: PersonalContextPreferenceKind,
    value: string,
  ): PersonalContextPreference {
    const preference = { kind, value };
    if (!isPersonalContextPreference(preference)) {
      throw new ApplicationError("invalid_request");
    }
    return preference;
  }

  async function change(
    ownerUserId: string,
    itemId: string,
    rawInput: ChangeInput,
  ) {
    validateIdempotencyKey(rawInput.idempotencyKey);
    const { idempotencyKey, ...request } = rawInput;
    const parsed = changePersonalContextItemRequestSchema.safeParse(request);
    if (!parsed.success) {
      throw new ApplicationError("invalid_request");
    }
    const commandType = commandByAction[parsed.data.action];
    const requestFingerprint = hash({ itemId, ...parsed.data });
    const replay = await replayOperation(
      options.database,
      ownerUserId,
      commandType,
      idempotencyKey,
      requestFingerprint,
    );
    if (replay) {
      return replay;
    }

    return options.database.transaction(async (transaction) => {
      await lockOwner(transaction, ownerUserId);
      await lockItem(transaction, ownerUserId, itemId);
      const transactionReplay = await replayOperation(
        transaction,
        ownerUserId,
        commandType,
        idempotencyKey,
        requestFingerprint,
      );
      if (transactionReplay) {
        return transactionReplay;
      }

      const [item] = await transaction
        .select()
        .from(personalContextItems)
        .where(
          and(
            eq(personalContextItems.fixtureNamespace, options.fixtureNamespace),
            eq(personalContextItems.ownerUserId, ownerUserId),
            eq(personalContextItems.id, itemId),
          ),
        )
        .limit(1);
      if (!item) {
        throw new ApplicationError("not_found");
      }
      if (item.currentVersion !== parsed.data.expectedVersion) {
        throw new ApplicationError("stale_version", {
          currentVersion: item.currentVersion,
          currentState: item.currentStatus,
        });
      }
      if (
        (parsed.data.action === "correct" && item.currentStatus !== "active") ||
        (parsed.data.action === "withdraw" &&
          item.currentStatus !== "active") ||
        (parsed.data.action === "reactivate" &&
          item.currentStatus !== "withdrawn")
      ) {
        throw new ApplicationError("invalid_transition", {
          currentVersion: item.currentVersion,
          currentState: item.currentStatus,
        });
      }

      const [currentVersion] = await transaction
        .select()
        .from(personalContextItemVersions)
        .where(
          and(
            eq(
              personalContextItemVersions.fixtureNamespace,
              options.fixtureNamespace,
            ),
            eq(personalContextItemVersions.itemId, itemId),
            eq(personalContextItemVersions.version, item.currentVersion),
            eq(personalContextItemVersions.ownerUserId, ownerUserId),
          ),
        )
        .limit(1);
      if (!currentVersion) {
        throw new ApplicationError("internal_failure");
      }

      const operationId = createId();
      const changedAt = now();
      const nextVersion =
        parsed.data.action === "withdraw"
          ? item.currentVersion
          : item.currentVersion + 1;
      await transaction.insert(operationReceipts).values({
        id: operationId,
        actorUserId: ownerUserId,
        commandType,
        idempotencyKey,
        requestFingerprint,
        targetId: itemId,
        resultingVersion: nextVersion,
        committedAt: changedAt,
        fixtureNamespace: options.fixtureNamespace,
      });

      if (parsed.data.action === "withdraw") {
        await transaction
          .update(personalContextItems)
          .set({
            currentStatus: "withdrawn",
            updatedAt: changedAt,
            withdrawnAt: changedAt,
          })
          .where(
            and(
              eq(personalContextItems.id, itemId),
              eq(personalContextItems.ownerUserId, ownerUserId),
              eq(personalContextItems.currentVersion, item.currentVersion),
            ),
          );
        await transaction.insert(personalContextDecisions).values({
          id: createId(),
          itemId,
          itemVersion: item.currentVersion,
          actorUserId: ownerUserId,
          decision: "withdraw",
          operationId,
          createdAt: changedAt,
          fixtureNamespace: options.fixtureNamespace,
        });
      } else {
        const preference = preferenceForKind(item.kind, parsed.data.value);
        if (
          parsed.data.action === "correct" &&
          currentVersion.normalizedValue === preference.value
        ) {
          throw new ApplicationError("invalid_transition", {
            currentVersion: item.currentVersion,
            currentState: item.currentStatus,
          });
        }
        const snapshot = resolvePersonalContextPreferenceSnapshot(preference);
        await transaction.insert(personalContextItemVersions).values({
          itemId,
          version: nextVersion,
          ownerUserId,
          ...snapshot,
          contentHash: hash(snapshot),
          operation: parsed.data.action,
          operationId,
          createdAt: changedAt,
          fixtureNamespace: options.fixtureNamespace,
        });
        await transaction
          .update(personalContextItems)
          .set({
            currentVersion: nextVersion,
            currentStatus: "active",
            updatedAt: changedAt,
            withdrawnAt: null,
          })
          .where(
            and(
              eq(personalContextItems.id, itemId),
              eq(personalContextItems.ownerUserId, ownerUserId),
              eq(personalContextItems.currentVersion, item.currentVersion),
            ),
          );
        await transaction.insert(personalContextDecisions).values({
          id: createId(),
          itemId,
          itemVersion: nextVersion,
          actorUserId: ownerUserId,
          decision: parsed.data.action,
          operationId,
          createdAt: changedAt,
          fixtureNamespace: options.fixtureNamespace,
        });
      }

      const [receipt] = await transaction
        .select()
        .from(operationReceipts)
        .where(eq(operationReceipts.id, operationId))
        .limit(1);
      if (!receipt) {
        throw new ApplicationError("internal_failure");
      }
      return {
        item: await readItemUsing(transaction, ownerUserId, itemId),
        receipt: receiptView(receipt, "created"),
      };
    });
  }

  return { list, create, change };
}
