import { randomUUID } from "node:crypto";

import { and, eq } from "drizzle-orm";

import type { EmorapyDatabase } from "@/server/data/database";
import {
  livingMemoryOwnerPrivateSidecarCandidates,
  livingMemoryOwnerPrivateSidecarSources,
} from "@/server/data/schema";
import { ApplicationError } from "@/shared/contracts/application-error";

import type { createLivingMemorySharedPersonalizationAuthorityService } from "./living-memory-shared-personalization-authority-service";
import {
  requireLivingMemoryEnabled,
  type LivingMemoryDatabase,
} from "./living-memory-command-support";
import {
  livingMemoryOwnerPrivateSidecarContractVersion,
  livingMemoryOwnerPrivateSidecarOutputSchema,
  parseLivingMemoryOwnerPrivateSidecarOutput,
  type LivingMemoryOwnerPrivateSidecarOutput,
} from "./living-memory-owner-private-sidecar-contract";
import { compileLivingMemoryOwnerPrivateSidecarUsing } from "./living-memory-owner-private-sidecar-source-compiler";
import { hashLivingMemoryContent } from "./living-memory-policy";

type AuthorityResolver = Pick<
  ReturnType<typeof createLivingMemorySharedPersonalizationAuthorityService>,
  "resolveUsing"
>;

type Options = Readonly<{
  database: EmorapyDatabase;
  fixtureNamespace: string;
  enabled: boolean;
  authority: AuthorityResolver;
  now?: () => Date;
  createId?: () => string;
}>;

export type LivingMemoryOwnerPrivateSidecarView = Readonly<{
  id: string;
  publicRunId: string;
  ownerUserId: string;
  output: LivingMemoryOwnerPrivateSidecarOutput;
  createdAt: string;
}>;

function view(
  row: typeof livingMemoryOwnerPrivateSidecarCandidates.$inferSelect,
  output: LivingMemoryOwnerPrivateSidecarOutput,
): LivingMemoryOwnerPrivateSidecarView {
  return Object.freeze({
    id: row.id,
    publicRunId: row.publicRunId,
    ownerUserId: row.ownerUserId,
    output,
    createdAt: row.createdAt.toISOString(),
  });
}

function parsePersistedOutput(
  row: typeof livingMemoryOwnerPrivateSidecarCandidates.$inferSelect,
) {
  const parsed = livingMemoryOwnerPrivateSidecarOutputSchema.safeParse(
    row.output,
  );
  if (
    !parsed.success ||
    row.contractVersion !== livingMemoryOwnerPrivateSidecarContractVersion ||
    row.outputType !== "owner_private_shared_sidecar" ||
    hashLivingMemoryContent(parsed.data) !== row.outputHash
  ) {
    throw new ApplicationError("internal_failure");
  }
  Object.freeze(parsed.data.questions);
  return Object.freeze(parsed.data);
}

export function createLivingMemoryOwnerPrivateSidecarService(options: Options) {
  const now = options.now ?? (() => new Date());
  const createId = options.createId ?? randomUUID;

  async function prepareCurrentUsing(
    database: LivingMemoryDatabase,
    ownerUserId: string,
    publicRunId: string,
    lockAuthority = false,
  ) {
    const compilation = await compileLivingMemoryOwnerPrivateSidecarUsing(
      database,
      options,
      { ownerUserId, publicRunId, now: now(), lockAuthority },
    );
    return Object.freeze({
      publicRunId,
      request: compilation.request,
      requestDigest: compilation.requestDigest,
      sourceSetDigest: compilation.sourceSetDigest,
      sharedAuthorityDigest: compilation.sharedAuthorityDigest,
    });
  }

  async function prepare(ownerUserId: string, publicRunId: string) {
    requireLivingMemoryEnabled(options.enabled);
    return prepareCurrentUsing(options.database, ownerUserId, publicRunId);
  }

  async function accept(
    ownerUserId: string,
    input: Readonly<{
      publicRunId: string;
      expectedRequestDigest: string;
      expectedSharedAuthorityDigest?: string;
      output: unknown;
    }>,
  ) {
    requireLivingMemoryEnabled(options.enabled);
    const parsed = parseLivingMemoryOwnerPrivateSidecarOutput(input.output);
    if (parsed.kind !== "valid") {
      throw new ApplicationError("invalid_model_output");
    }
    const outputHash = hashLivingMemoryContent(parsed.output);

    return options.database.transaction(async (transaction) => {
      const compilation = await compileLivingMemoryOwnerPrivateSidecarUsing(
        transaction,
        options,
        {
          ownerUserId,
          publicRunId: input.publicRunId,
          now: now(),
          lockAuthority: true,
        },
      );
      if (compilation.requestDigest !== input.expectedRequestDigest) {
        throw new ApplicationError("stale_version");
      }
      if (
        input.expectedSharedAuthorityDigest !== undefined &&
        compilation.sharedAuthorityDigest !==
          input.expectedSharedAuthorityDigest
      ) {
        throw new ApplicationError("consent_required");
      }

      const [existing] = await transaction
        .select()
        .from(livingMemoryOwnerPrivateSidecarCandidates)
        .where(
          and(
            eq(
              livingMemoryOwnerPrivateSidecarCandidates.fixtureNamespace,
              options.fixtureNamespace,
            ),
            eq(
              livingMemoryOwnerPrivateSidecarCandidates.publicRunId,
              input.publicRunId,
            ),
            eq(
              livingMemoryOwnerPrivateSidecarCandidates.ownerUserId,
              ownerUserId,
            ),
          ),
        )
        .limit(1);
      if (existing) {
        if (
          existing.requestDigest !== compilation.requestDigest ||
          existing.sourceSetDigest !== compilation.sourceSetDigest ||
          existing.sharedAuthorityDigest !==
            compilation.sharedAuthorityDigest ||
          existing.outputHash !== outputHash
        ) {
          throw new ApplicationError("duplicate_mismatch");
        }
        return Object.freeze({
          sidecar: view(existing, parsePersistedOutput(existing)),
          idempotencyStatus: "replayed" as const,
        });
      }

      const candidateId = createId();
      const createdAt = now();
      await transaction
        .insert(livingMemoryOwnerPrivateSidecarCandidates)
        .values({
          id: candidateId,
          publicRunId: compilation.publicRunId,
          relationshipId: compilation.relationshipId,
          caseId: compilation.caseId,
          roomId: compilation.roomId,
          ownerUserId,
          directMentionMessageId: compilation.directMentionMessageId,
          directMentionMessageVersion: compilation.directMentionMessageVersion,
          directMentionContentHash: compilation.directMentionContentHash,
          displayMessageId: compilation.displayMessageId,
          displayMessageVersion: compilation.displayMessageVersion,
          displayContentHash: compilation.displayContentHash,
          sharedAuthorityDigest: compilation.sharedAuthorityDigest,
          contractVersion: livingMemoryOwnerPrivateSidecarContractVersion,
          outputType: "owner_private_shared_sidecar",
          sourceSetDigest: compilation.sourceSetDigest,
          requestDigest: compilation.requestDigest,
          outputHash,
          output: parsed.output,
          createdAt,
          fixtureNamespace: options.fixtureNamespace,
        });
      await transaction.insert(livingMemoryOwnerPrivateSidecarSources).values(
        compilation.sources.map((source, ordinal) => ({
          candidateId,
          ordinal,
          itemId: source.itemId,
          itemVersion: source.itemVersion,
          sourceContentHash: source.sourceContentHash,
          fixtureNamespace: options.fixtureNamespace,
        })),
      );
      const [created] = await transaction
        .select()
        .from(livingMemoryOwnerPrivateSidecarCandidates)
        .where(eq(livingMemoryOwnerPrivateSidecarCandidates.id, candidateId))
        .limit(1);
      if (!created) throw new ApplicationError("internal_failure");
      return Object.freeze({
        sidecar: view(created, parsed.output),
        idempotencyStatus: "created" as const,
      });
    });
  }

  async function read(ownerUserId: string, candidateId: string) {
    requireLivingMemoryEnabled(options.enabled);
    const [row] = await options.database
      .select()
      .from(livingMemoryOwnerPrivateSidecarCandidates)
      .where(
        and(
          eq(
            livingMemoryOwnerPrivateSidecarCandidates.fixtureNamespace,
            options.fixtureNamespace,
          ),
          eq(livingMemoryOwnerPrivateSidecarCandidates.id, candidateId),
          eq(
            livingMemoryOwnerPrivateSidecarCandidates.ownerUserId,
            ownerUserId,
          ),
        ),
      )
      .limit(1);
    if (!row) throw new ApplicationError("not_found");
    return view(row, parsePersistedOutput(row));
  }

  async function readForPublicRun(ownerUserId: string, publicRunId: string) {
    requireLivingMemoryEnabled(options.enabled);
    const [row] = await options.database
      .select()
      .from(livingMemoryOwnerPrivateSidecarCandidates)
      .where(
        and(
          eq(
            livingMemoryOwnerPrivateSidecarCandidates.fixtureNamespace,
            options.fixtureNamespace,
          ),
          eq(
            livingMemoryOwnerPrivateSidecarCandidates.publicRunId,
            publicRunId,
          ),
          eq(
            livingMemoryOwnerPrivateSidecarCandidates.ownerUserId,
            ownerUserId,
          ),
        ),
      )
      .limit(1);
    if (!row) throw new ApplicationError("not_found");
    return view(row, parsePersistedOutput(row));
  }

  return Object.freeze({
    prepare,
    prepareCurrentUsing,
    accept,
    read,
    readForPublicRun,
  });
}
