import { randomUUID } from "node:crypto";

import { and, count, eq, inArray, isNull, sql } from "drizzle-orm";

import type { EmorapyDatabase } from "@/server/data/database";
import { pairedFictionalFixtureKey } from "@/server/data/fixtures/fictional-principals";
import {
  operationReceipts,
  relationshipParticipants,
  relationshipProposalDecisions,
  relationshipProposals,
  relationshipProposalVersions,
  relationships,
  users,
} from "@/server/data/schema";
import {
  type CreateRelationshipProposalInput,
  type DecideRelationshipProposalInput,
  type EditRelationshipProposalInput,
  isPostgresUniqueViolation,
  participantPairKey,
  type RelationshipCommandResult,
  type RelationshipServiceRuntime,
  requestFingerprint,
  validateIdempotencyKey,
  validateProposalFields,
} from "@/server/domain/relationship/relationship-contracts";
import {
  expireProposalIfNeeded,
  readProposalUsing,
} from "@/server/domain/relationship/relationship-read-model";
import {
  createRelationshipProposalCommandType,
  editRelationshipProposalCommandType,
  replayRelationshipReceipt,
} from "@/server/domain/relationship/relationship-idempotency";
import { ApplicationError } from "@/shared/contracts/application-error";

export type {
  CreateRelationshipProposalInput,
  DecideRelationshipProposalInput,
  EditRelationshipProposalInput,
  RelationshipCommandReceipt,
  RelationshipCommandResult,
  RelationshipProposalDecision,
  RelationshipProposalReadModel,
} from "@/server/domain/relationship/relationship-contracts";

type ServiceOptions = Readonly<{
  database: EmorapyDatabase;
  fixtureNamespace: string;
  now?: () => Date;
  createId?: () => string;
}>;

export function createRelationshipService(options: ServiceOptions) {
  const now = options.now ?? (() => new Date());
  const createId = options.createId ?? randomUUID;
  const runtime: RelationshipServiceRuntime = {
    database: options.database,
    fixtureNamespace: options.fixtureNamespace,
    now,
    createId,
  };

  async function createProposal(
    actorUserId: string,
    input: CreateRelationshipProposalInput,
  ): Promise<RelationshipCommandResult> {
    validateIdempotencyKey(input.idempotencyKey);
    const currentTime = now();
    const normalizedLabel = validateProposalFields(
      input.neutralLabel,
      input.expiresAt,
      currentTime,
    );
    const fingerprint = requestFingerprint({
      inviteeUserId: input.inviteeUserId,
      neutralLabel: normalizedLabel,
      expiresAt: input.expiresAt.toISOString(),
    });
    const initialReplay = await replayRelationshipReceipt(
      runtime,
      options.database,
      actorUserId,
      createRelationshipProposalCommandType,
      input.idempotencyKey,
      fingerprint,
    );

    if (initialReplay) {
      return initialReplay;
    }

    try {
      return await options.database.transaction(async (transaction) => {
        const replay = await replayRelationshipReceipt(
          runtime,
          transaction,
          actorUserId,
          createRelationshipProposalCommandType,
          input.idempotencyKey,
          fingerprint,
        );

        if (replay) {
          return replay;
        }

        const principals = await transaction
          .select({
            id: users.id,
            fixtureKey: users.fixtureKey,
            authProvider: users.authProvider,
          })
          .from(users)
          .where(
            and(
              eq(users.fixtureNamespace, options.fixtureNamespace),
              eq(users.status, "active"),
              inArray(users.id, [actorUserId, input.inviteeUserId]),
            ),
          );

        const fixtureKeyByUserId = new Map(
          principals.map((principal) => [principal.id, principal.fixtureKey]),
        );
        const actorFixtureKey = fixtureKeyByUserId.get(actorUserId) ?? null;
        const inviteeFixtureKey =
          fixtureKeyByUserId.get(input.inviteeUserId) ?? null;
        const isConfiguredFictionalPair =
          pairedFictionalFixtureKey(actorFixtureKey) === inviteeFixtureKey;
        const isClerkPair = principals.every(
          (principal) => principal.authProvider === "clerk",
        );

        if (
          actorUserId === input.inviteeUserId ||
          principals.length !== 2 ||
          (!isConfiguredFictionalPair && !isClerkPair)
        ) {
          throw new ApplicationError("invalid_request");
        }

        const pairKey = participantPairKey(actorUserId, input.inviteeUserId);
        await transaction
          .update(relationshipProposals)
          .set({ status: "expired", updatedAt: currentTime })
          .where(
            and(
              eq(
                relationshipProposals.fixtureNamespace,
                options.fixtureNamespace,
              ),
              eq(relationshipProposals.participantPairKey, pairKey),
              sql`${relationshipProposals.status} in ('proposed', 'accepted_by_one')`,
              sql`exists (
                select 1
                from relationship_proposal_versions current_version
                where current_version.proposal_id = ${relationshipProposals.id}
                  and current_version.version = ${relationshipProposals.currentVersion}
                  and current_version.expires_at <= ${currentTime}
              )`,
            ),
          );

        const activeMembership = await transaction
          .select({ userId: relationshipParticipants.userId })
          .from(relationshipParticipants)
          .where(
            and(
              eq(
                relationshipParticipants.fixtureNamespace,
                options.fixtureNamespace,
              ),
              inArray(relationshipParticipants.userId, [
                actorUserId,
                input.inviteeUserId,
              ]),
              isNull(relationshipParticipants.accessEndedAt),
            ),
          )
          .limit(1);

        if (activeMembership.length > 0) {
          throw new ApplicationError("conflict");
        }

        const proposalId = createId();
        const operationId = createId();

        await transaction.insert(relationshipProposals).values({
          id: proposalId,
          initiatorUserId: actorUserId,
          inviteeUserId: input.inviteeUserId,
          participantPairKey: pairKey,
          currentVersion: 1,
          status: "proposed",
          createdAt: currentTime,
          updatedAt: currentTime,
          fixtureNamespace: options.fixtureNamespace,
        });
        await transaction.insert(relationshipProposalVersions).values({
          proposalId,
          version: 1,
          neutralLabel: normalizedLabel,
          expiresAt: input.expiresAt,
          createdByUserId: actorUserId,
          createdAt: currentTime,
        });
        await transaction.insert(operationReceipts).values({
          id: operationId,
          actorUserId,
          commandType: createRelationshipProposalCommandType,
          idempotencyKey: input.idempotencyKey,
          requestFingerprint: fingerprint,
          targetId: proposalId,
          resultingVersion: 1,
          committedAt: currentTime,
          fixtureNamespace: options.fixtureNamespace,
        });

        return {
          proposal: await readProposalUsing(
            runtime,
            transaction,
            actorUserId,
            proposalId,
          ),
          receipt: {
            operationId,
            commandType: createRelationshipProposalCommandType,
            targetId: proposalId,
            resultingVersion: 1,
            idempotencyStatus: "created",
            committedAt: currentTime.toISOString(),
          },
        };
      });
    } catch (error) {
      if (!isPostgresUniqueViolation(error)) {
        throw error;
      }

      const replay = await replayRelationshipReceipt(
        runtime,
        options.database,
        actorUserId,
        createRelationshipProposalCommandType,
        input.idempotencyKey,
        fingerprint,
      );

      if (replay) {
        return replay;
      }

      throw new ApplicationError("conflict", { cause: error });
    }
  }

  async function editProposal(
    actorUserId: string,
    proposalId: string,
    input: EditRelationshipProposalInput,
  ): Promise<RelationshipCommandResult> {
    validateIdempotencyKey(input.idempotencyKey);
    const currentTime = now();
    const normalizedLabel = validateProposalFields(
      input.neutralLabel,
      input.expiresAt,
      currentTime,
    );
    const fingerprint = requestFingerprint({
      proposalId,
      expectedVersion: input.expectedVersion,
      neutralLabel: normalizedLabel,
      expiresAt: input.expiresAt.toISOString(),
    });
    await expireProposalIfNeeded(runtime, proposalId, currentTime);

    return options.database.transaction(async (transaction) => {
      const replay = await replayRelationshipReceipt(
        runtime,
        transaction,
        actorUserId,
        editRelationshipProposalCommandType,
        input.idempotencyKey,
        fingerprint,
      );

      if (replay) {
        return replay;
      }

      await transaction.execute(sql`
        select id
        from relationship_proposals
        where id = ${proposalId}
          and fixture_namespace = ${options.fixtureNamespace}
          and initiator_user_id = ${actorUserId}
        for update
      `);
      const proposal = await readProposalUsing(
        runtime,
        transaction,
        actorUserId,
        proposalId,
      );

      if (proposal.initiator.id !== actorUserId) {
        throw new ApplicationError("forbidden");
      }

      if (proposal.status === "expired") {
        throw new ApplicationError("expired");
      }

      if (
        proposal.status !== "proposed" &&
        proposal.status !== "accepted_by_one"
      ) {
        throw new ApplicationError("invalid_transition");
      }

      if (proposal.version !== input.expectedVersion) {
        throw new ApplicationError("stale_version");
      }

      const nextVersion = proposal.version + 1;
      const operationId = createId();

      await transaction.insert(relationshipProposalVersions).values({
        proposalId,
        version: nextVersion,
        neutralLabel: normalizedLabel,
        expiresAt: input.expiresAt,
        createdByUserId: actorUserId,
        createdAt: currentTime,
      });
      await transaction
        .update(relationshipProposals)
        .set({
          currentVersion: nextVersion,
          status: "proposed",
          updatedAt: currentTime,
        })
        .where(eq(relationshipProposals.id, proposalId));
      await transaction.insert(operationReceipts).values({
        id: operationId,
        actorUserId,
        commandType: editRelationshipProposalCommandType,
        idempotencyKey: input.idempotencyKey,
        requestFingerprint: fingerprint,
        targetId: proposalId,
        resultingVersion: nextVersion,
        committedAt: currentTime,
        fixtureNamespace: options.fixtureNamespace,
      });

      return {
        proposal: await readProposalUsing(
          runtime,
          transaction,
          actorUserId,
          proposalId,
        ),
        receipt: {
          operationId,
          commandType: editRelationshipProposalCommandType,
          targetId: proposalId,
          resultingVersion: nextVersion,
          idempotencyStatus: "created",
          committedAt: currentTime.toISOString(),
        },
      };
    });
  }

  async function decideProposal(
    actorUserId: string,
    proposalId: string,
    input: DecideRelationshipProposalInput,
  ): Promise<RelationshipCommandResult> {
    if (
      input.proposalVersion < 1 ||
      input.expectedVersion < 1 ||
      input.proposalVersion !== input.expectedVersion
    ) {
      throw new ApplicationError("invalid_request");
    }

    const currentTime = now();
    await expireProposalIfNeeded(runtime, proposalId, currentTime);

    return options.database.transaction(async (transaction) => {
      await transaction.execute(sql`
        select id
        from relationship_proposals
        where id = ${proposalId}
          and fixture_namespace = ${options.fixtureNamespace}
          and (${actorUserId} = initiator_user_id or ${actorUserId} = invitee_user_id)
        for update
      `);
      const proposal = await readProposalUsing(
        runtime,
        transaction,
        actorUserId,
        proposalId,
      );

      if (proposal.version !== input.expectedVersion) {
        throw new ApplicationError("stale_version");
      }

      const [existingDecision] = await transaction
        .select()
        .from(relationshipProposalDecisions)
        .where(
          and(
            eq(relationshipProposalDecisions.proposalId, proposalId),
            eq(
              relationshipProposalDecisions.proposalVersion,
              input.proposalVersion,
            ),
            eq(relationshipProposalDecisions.userId, actorUserId),
          ),
        )
        .limit(1);

      if (existingDecision) {
        if (existingDecision.decision !== input.decision) {
          throw new ApplicationError("invalid_transition");
        }

        return {
          proposal,
          receipt: {
            operationId: existingDecision.operationId,
            commandType: "relationship.proposal.decide",
            targetId: proposalId,
            resultingVersion: proposal.version,
            idempotencyStatus: "replayed",
            committedAt: existingDecision.createdAt.toISOString(),
          },
        };
      }

      if (proposal.status === "expired") {
        throw new ApplicationError("expired");
      }

      if (
        proposal.status !== "proposed" &&
        proposal.status !== "accepted_by_one"
      ) {
        throw new ApplicationError("invalid_transition");
      }

      const operationId = createId();
      await transaction.insert(relationshipProposalDecisions).values({
        id: createId(),
        proposalId,
        proposalVersion: proposal.version,
        userId: actorUserId,
        decision: input.decision,
        operationId,
        createdAt: currentTime,
      });

      if (input.decision === "decline") {
        await transaction
          .update(relationshipProposals)
          .set({ status: "rejected", updatedAt: currentTime })
          .where(eq(relationshipProposals.id, proposalId));
      } else {
        const [result] = await transaction
          .select({ value: count() })
          .from(relationshipProposalDecisions)
          .where(
            and(
              eq(relationshipProposalDecisions.proposalId, proposalId),
              eq(
                relationshipProposalDecisions.proposalVersion,
                proposal.version,
              ),
              eq(relationshipProposalDecisions.decision, "accept"),
            ),
          );
        const acceptanceCount = Number(result?.value ?? 0);

        if (acceptanceCount === 2) {
          const activeMemberships = await transaction
            .select({ userId: relationshipParticipants.userId })
            .from(relationshipParticipants)
            .where(
              and(
                eq(
                  relationshipParticipants.fixtureNamespace,
                  options.fixtureNamespace,
                ),
                inArray(relationshipParticipants.userId, [
                  proposal.initiator.id,
                  proposal.invitee.id,
                ]),
                isNull(relationshipParticipants.accessEndedAt),
              ),
            )
            .limit(1);

          if (activeMemberships.length > 0) {
            throw new ApplicationError("conflict");
          }

          const relationshipId = createId();
          await transaction.insert(relationships).values({
            id: relationshipId,
            status: "linked",
            establishedByProposalId: proposalId,
            establishedByProposalVersion: proposal.version,
            createdAt: currentTime,
            updatedAt: currentTime,
            version: 1,
            fixtureNamespace: options.fixtureNamespace,
          });
          await transaction.insert(relationshipParticipants).values([
            {
              relationshipId,
              userId: proposal.initiator.id,
              joinedAt: currentTime,
              version: 1,
              fixtureNamespace: options.fixtureNamespace,
            },
            {
              relationshipId,
              userId: proposal.invitee.id,
              joinedAt: currentTime,
              version: 1,
              fixtureNamespace: options.fixtureNamespace,
            },
          ]);
          await transaction
            .update(relationshipProposals)
            .set({ status: "confirmed", updatedAt: currentTime })
            .where(eq(relationshipProposals.id, proposalId));
        } else {
          await transaction
            .update(relationshipProposals)
            .set({ status: "accepted_by_one", updatedAt: currentTime })
            .where(eq(relationshipProposals.id, proposalId));
        }
      }

      return {
        proposal: await readProposalUsing(
          runtime,
          transaction,
          actorUserId,
          proposalId,
        ),
        receipt: {
          operationId,
          commandType: "relationship.proposal.decide",
          targetId: proposalId,
          resultingVersion: proposal.version,
          idempotencyStatus: "not_applicable",
          committedAt: currentTime.toISOString(),
        },
      };
    });
  }

  return {
    createProposal,
    decideProposal,
    editProposal,
    getProposal: async (actorUserId: string, proposalId: string) => {
      await expireProposalIfNeeded(runtime, proposalId, now());
      return readProposalUsing(
        runtime,
        options.database,
        actorUserId,
        proposalId,
      );
    },
  };
}
