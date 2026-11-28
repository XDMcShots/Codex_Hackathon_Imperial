import { isDeepStrictEqual } from "node:util";

import { and, asc, eq } from "drizzle-orm";

import type { EmorapyDatabase } from "@/server/data/database";
import { personalContextModelDependencies } from "@/server/data/schema/personal-context";
import { privateModelRuns } from "@/server/data/schema/private";
import type { PrivatePersonalContextDependency } from "@/server/domain/personal-context/private-personal-context-compiler";
import {
  personalContextDeliveryPolicyVersion,
  personalContextPrivatePurpose,
} from "@/server/domain/personal-context/personal-context-policy";

type Transaction = Parameters<Parameters<EmorapyDatabase["transaction"]>[0]>[0];

const digestSchema = /^[a-f0-9]{64}$/;

export type PrivateRuntimePreferenceDependencyBindingResult =
  | Readonly<{ status: "captured" | "matched" }>
  | Readonly<{ status: "changed" | "unavailable" }>;

function validDependencies(
  dependencies: readonly PrivatePersonalContextDependency[],
): boolean {
  const itemIds = new Set<string>();
  for (const [index, dependency] of dependencies.entries()) {
    if (
      !Number.isSafeInteger(dependency.itemVersion) ||
      dependency.itemVersion <= 0 ||
      dependency.ordinal !== index ||
      dependency.ordinal < 0 ||
      dependency.ordinal > 4 ||
      dependency.purpose !== personalContextPrivatePurpose ||
      dependency.policyVersion !== personalContextDeliveryPolicyVersion ||
      !digestSchema.test(dependency.contentHash) ||
      dependency.itemId.trim().length === 0 ||
      itemIds.has(dependency.itemId)
    ) {
      return false;
    }
    itemIds.add(dependency.itemId);
  }
  return true;
}

export async function captureOrMatchPrivateRuntimePreferenceDependenciesUsing(
  transaction: Transaction,
  input: Readonly<{
    fixtureNamespace: string;
    ownerUserId: string;
    threadId: string;
    operationId: string;
    startedAt: Date | null;
    capture: boolean;
    dependencies: readonly PrivatePersonalContextDependency[];
  }>,
): Promise<PrivateRuntimePreferenceDependencyBindingResult> {
  try {
    if (
      !(input.startedAt instanceof Date) ||
      !validDependencies(input.dependencies)
    ) {
      return { status: "unavailable" };
    }

    const [run] = await transaction
      .select({
        inputManifestHash: privateModelRuns.inputManifestHash,
        status: privateModelRuns.status,
        failureKind: privateModelRuns.failureKind,
        startedAt: privateModelRuns.startedAt,
        completedAt: privateModelRuns.completedAt,
      })
      .from(privateModelRuns)
      .where(
        and(
          eq(privateModelRuns.fixtureNamespace, input.fixtureNamespace),
          eq(privateModelRuns.ownerUserId, input.ownerUserId),
          eq(privateModelRuns.threadId, input.threadId),
          eq(privateModelRuns.id, input.operationId),
        ),
      )
      .for("update")
      .limit(1);
    if (
      !run ||
      run.status !== "withheld" ||
      run.failureKind !== "pending_execution" ||
      run.startedAt?.getTime() !== input.startedAt.getTime() ||
      run.completedAt !== null
    ) {
      return { status: "unavailable" };
    }

    const stored = await transaction
      .select({
        fixtureNamespace: personalContextModelDependencies.fixtureNamespace,
        ownerUserId: personalContextModelDependencies.ownerUserId,
        itemId: personalContextModelDependencies.itemId,
        itemVersion: personalContextModelDependencies.itemVersion,
        purpose: personalContextModelDependencies.purpose,
        policyVersion: personalContextModelDependencies.policyVersion,
        ordinal: personalContextModelDependencies.ordinal,
        contentHash: personalContextModelDependencies.contentHash,
      })
      .from(personalContextModelDependencies)
      .where(eq(personalContextModelDependencies.runId, input.operationId))
      .orderBy(asc(personalContextModelDependencies.ordinal))
      .for("update");

    if (
      stored.some(
        (row) =>
          row.fixtureNamespace !== input.fixtureNamespace ||
          row.ownerUserId !== input.ownerUserId ||
          !Number.isSafeInteger(row.itemVersion) ||
          row.itemVersion <= 0 ||
          !Number.isSafeInteger(row.ordinal) ||
          row.ordinal < 0 ||
          row.ordinal > 4 ||
          row.purpose !== personalContextPrivatePurpose ||
          row.policyVersion !== personalContextDeliveryPolicyVersion ||
          !digestSchema.test(row.contentHash),
      )
    ) {
      return { status: "unavailable" };
    }

    const storedDependencies: PrivatePersonalContextDependency[] = stored.map(
      ({ itemId, itemVersion, ordinal, contentHash }) => ({
        itemId,
        itemVersion,
        ordinal,
        purpose: personalContextPrivatePurpose,
        policyVersion: personalContextDeliveryPolicyVersion,
        contentHash,
      }),
    );
    if (!validDependencies(storedDependencies)) {
      return { status: "unavailable" };
    }

    if (input.capture) {
      if (run.inputManifestHash !== null || stored.length !== 0) {
        return { status: "unavailable" };
      }
      if (input.dependencies.length > 0) {
        await transaction.insert(personalContextModelDependencies).values(
          input.dependencies.map((dependency) => ({
            runId: input.operationId,
            ownerUserId: input.ownerUserId,
            itemId: dependency.itemId,
            itemVersion: dependency.itemVersion,
            purpose: dependency.purpose,
            policyVersion: dependency.policyVersion,
            ordinal: dependency.ordinal,
            contentHash: dependency.contentHash,
            fixtureNamespace: input.fixtureNamespace,
          })),
        );
      }
      return { status: "captured" };
    }

    if (
      typeof run.inputManifestHash !== "string" ||
      !digestSchema.test(run.inputManifestHash)
    ) {
      return { status: "unavailable" };
    }
    return isDeepStrictEqual(storedDependencies, input.dependencies)
      ? { status: "matched" }
      : { status: "changed" };
  } catch {
    return { status: "unavailable" };
  }
}
