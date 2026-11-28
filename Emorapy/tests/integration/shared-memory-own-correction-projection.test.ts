import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";

import { migrate } from "drizzle-orm/node-postgres/migrator";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { parseTestDatabaseEnvironment } from "@/server/config/database-environment";
import {
  createDatabaseConnection,
  type DatabaseConnection,
} from "@/server/data/database";
import { createSharedMemoryService } from "@/server/domain/memory/shared-memory-service";

import { createRegistryMemoryFixture } from "./support/context-registry-fixture";

import {
  fixtureDecisionTokens,
  readPartnerDecisionToken,
} from "./support/shared-memory-decision-fixture";

const migrationsFolder = fileURLToPath(
  new URL("../../drizzle", import.meta.url),
);

describe("[EMO-ACTIVE-071] actor's submitted correction projection", () => {
  const environment = parseTestDatabaseEnvironment(process.env);
  let connection: DatabaseConnection;

  beforeAll(async () => {
    connection = createDatabaseConnection(environment);
    await migrate(connection.database, { migrationsFolder });
  });
  afterAll(async () => {
    if (connection) await connection.close();
  });

  async function pendingFixture(name: string) {
    const fixtureNamespace = `${environment.DEMO_FIXTURE_NAMESPACE}-${randomUUID()}`;
    const now = new Date();
    const fixture = await createRegistryMemoryFixture({
      connection,
      fixtureNamespace,
      now,
      keyPrefix: name,
    });
    const memory = createSharedMemoryService({
      ...fixtureDecisionTokens,
      database: connection.database,
      fixtureNamespace,
      now: () => now,
    });
    const created = await memory.createProposal(
      fixture.maya.id,
      fixture.caseId,
      {
        expectedPrivateProposalVersion:
          fixture.mayaLearning.approvedProposal.version,
        target: "durable_shared_fact",
        idempotencyKey: `${name}-create`,
      },
    );
    const proposal = created.memory.private.proposal!;
    await memory.decideProposal(fixture.maya.id, fixture.caseId, proposal.id, {
      expectedProposalVersion: proposal.version,
      decision: "source_approve",
      idempotencyKey: `${name}-approve`,
    });
    const accepted = await memory.decideProposal(
      fixture.daniel.id,
      fixture.caseId,
      proposal.id,
      {
        decisionToken: await readPartnerDecisionToken(
          memory,
          fixture.daniel.id,
          fixture.caseId,
          proposal.id,
        ),
        decision: "accept",
        idempotencyKey: `${name}-accept`,
      },
    );
    const activeItem = accepted.memory.shared.items.find(
      (item) => item.status === "active",
    )!;
    const submittedText = `FICTIONAL_OWN_CORRECTION_${name}`;
    const correction = await memory.correctItem(
      fixture.daniel.id,
      fixture.caseId,
      activeItem.id,
      {
        expectedItemVersion: activeItem.version,
        exactText: submittedText,
        idempotencyKey: `${name}-correct`,
      },
    );
    const pendingItem = correction.memory.shared.items.find(
      (item) => item.id === activeItem.id,
    )!;
    expect(pendingItem.status).toBe("correction_pending");
    const partnerRead = await memory.getMemory(
      fixture.daniel.id,
      fixture.caseId,
    );
    expect(
      partnerRead.shared.proposals.find((entry) => entry.id === proposal.id),
    ).toMatchObject({
      projection: "own_submitted_correction",
      exactText: submittedText,
    });
    return {
      fixture,
      fixtureNamespace,
      memory,
      proposal,
      pendingItem,
      operationId: correction.receipt.operationId,
      submittedText,
    };
  }

  it.each(["actor", "target", "type", "duplicate"] as const)(
    "fails closed for %s correction lineage",
    async (fault) => {
      const h = await pendingFixture(`lineage-${fault}`);
      // Corrupt only the rows created by this unique fictional fixture; no
      // existing user, other fixture, or external database is touched.
      const changed =
        fault === "duplicate"
          ? await connection.pool.query(
              `insert into shared_memory_proposal_versions
                (proposal_id, version, status, target, exact_text, claim_type,
                 audience, purpose, visibility_scope, duration, expected_effect,
                 review_at, expires_at, created_by_user_id, operation_id,
                 created_at, fixture_namespace)
               select proposal_id, version + 1, status, target, exact_text, claim_type,
                 audience, purpose, visibility_scope, duration, expected_effect,
                 review_at, expires_at, created_by_user_id, operation_id,
                 created_at, fixture_namespace
               from shared_memory_proposal_versions
               where fixture_namespace = $1 and proposal_id = $2 and operation_id = $3`,
              [h.fixtureNamespace, h.proposal.id, h.operationId],
            )
          : await connection.pool.query(
              `update operation_receipts
               set actor_user_id = $3, target_id = $4, command_type = $5
               where fixture_namespace = $1 and id = $2`,
              [
                h.fixtureNamespace,
                h.operationId,
                fault === "actor" ? h.fixture.maya.id : h.fixture.daniel.id,
                fault === "target" ? randomUUID() : h.pendingItem.id,
                fault === "type"
                  ? "shared_memory.edit_proposal"
                  : "shared_memory.correct_item",
              ],
            );
      expect(changed.rowCount).toBe(1);
      const after = await h.memory.getMemory(
        h.fixture.daniel.id,
        h.fixture.caseId,
      );
      expect(
        after.shared.proposals.find((entry) => entry.id === h.proposal.id),
      ).toBeUndefined();
      expect(JSON.stringify(after)).not.toContain(h.submittedText);
    },
    120_000,
  );

  it.each(["withdraw", "invalidate"] as const)(
    "removes the historical projection after %s",
    async (action) => {
      const h = await pendingFixture(`lifecycle-${action}`);
      if (action === "withdraw") {
        await h.memory.withdrawItem(
          h.fixture.daniel.id,
          h.fixture.caseId,
          h.pendingItem.id,
          {
            expectedItemVersion: h.pendingItem.version,
            idempotencyKey: "historical-projection-withdraw",
          },
        );
      } else {
        await h.fixture.mayaLearning.outcomes.write(
          h.fixture.maya.id,
          h.fixture.caseId,
          {
            action: "submit",
            expectedOutcomeVersion: h.fixture.mayaLearning.outcome.version,
            expectedPromptSchemaVersion: "private_outcome_v1",
            answers: {
              feltHeard: "yes",
              accurateRepresentation: "partly",
              agreementRealistic: "yes",
              activityEffect: "helped",
              communicationBehavior: "yes",
              privateReflection: "FICTIONAL_CORRECTED_OUTCOME",
              shareableInsightDraft:
                "The source changed their fictional outcome.",
              privateSupportRequested: false,
            },
            idempotencyKey: "historical-projection-invalidate",
          },
        );
      }
      const after = await h.memory.getMemory(
        h.fixture.daniel.id,
        h.fixture.caseId,
      );
      expect(
        after.shared.items.find((item) => item.id === h.pendingItem.id)?.status,
      ).toBe(action === "withdraw" ? "withdrawn" : "invalidated");
      expect(
        after.shared.proposals.find((entry) => entry.id === h.proposal.id),
      ).toBeUndefined();
      expect(JSON.stringify(after)).not.toContain(h.submittedText);
    },
    120_000,
  );

  it("keeps the actor's historical submission stable across private source edits and excludes prior cycles", async () => {
    const fixtureNamespace = `${environment.DEMO_FIXTURE_NAMESPACE}-${randomUUID()}`;
    const now = new Date();
    const fixture = await createRegistryMemoryFixture({
      connection,
      fixtureNamespace,
      now,
      keyPrefix: "own-correction",
    });
    const memory = createSharedMemoryService({
      ...fixtureDecisionTokens,
      database: connection.database,
      fixtureNamespace,
      now: () => now,
    });
    const created = await memory.createProposal(
      fixture.maya.id,
      fixture.caseId,
      {
        expectedPrivateProposalVersion:
          fixture.mayaLearning.approvedProposal.version,
        target: "durable_shared_fact",
        idempotencyKey: "own-correction-create",
      },
    );
    const original = created.memory.private.proposal!;
    await memory.decideProposal(fixture.maya.id, fixture.caseId, original.id, {
      expectedProposalVersion: original.version,
      decision: "source_approve",
      idempotencyKey: "own-correction-approve",
    });
    const accepted = await memory.decideProposal(
      fixture.daniel.id,
      fixture.caseId,
      original.id,
      {
        decisionToken: await readPartnerDecisionToken(
          memory,
          fixture.daniel.id,
          fixture.caseId,
          original.id,
        ),
        decision: "accept",
        idempotencyKey: "own-correction-accept",
      },
    );
    const originalItem = accepted.memory.shared.items.find(
      (item) => item.status === "active",
    )!;
    const submittedText = "FICTIONAL_PARTNER_SUBMISSION_FIRST_CYCLE";
    await memory.correctItem(
      fixture.daniel.id,
      fixture.caseId,
      originalItem.id,
      {
        expectedItemVersion: originalItem.version,
        exactText: submittedText,
        idempotencyKey: "own-correction-first-submit",
      },
    );
    const first = await memory.getMemory(fixture.daniel.id, fixture.caseId);
    const submission = first.shared.proposals.find(
      (proposal) => proposal.id === original.id,
    );
    expect(submission).toBeDefined();
    expect.soft(submission).toMatchObject({
      projection: "own_submitted_correction",
      status: "correction_pending",
      exactText: submittedText,
      availableActions: [],
    });
    const roomBefore = await fixture.room.getRoom(
      fixture.daniel.id,
      fixture.caseId,
    );
    const eventsBefore = await connection.pool.query(
      "select id, event_sequence, event_type from room_domain_events where fixture_namespace = $1 and case_id = $2 order by event_sequence",
      [fixtureNamespace, fixture.caseId],
    );

    expect(submission).not.toHaveProperty("version");
    let privateVersion = (
      await memory.getMemory(fixture.maya.id, fixture.caseId)
    ).private.proposal!.version;
    const privateTexts = [
      "FICTIONAL_SOURCE_PRIVATE_EDIT_FIRST",
      "FICTIONAL_SOURCE_PRIVATE_EDIT_SECOND",
    ];
    for (const [index, exactText] of privateTexts.entries()) {
      const result = await memory.editProposal(
        fixture.maya.id,
        fixture.caseId,
        original.id,
        {
          expectedProposalVersion: privateVersion,
          exactText,
          idempotencyKey: `own-correction-private-edit-${index}`,
        },
      );
      privateVersion = result.memory.private.proposal!.version;
      expect(result.memory.private.proposal!.exactText).toBe(exactText);
      const partnerRead = await memory.getMemory(
        fixture.daniel.id,
        fixture.caseId,
      );
      expect.soft(partnerRead.shared).toEqual(first.shared);
      expect.soft(JSON.stringify(partnerRead)).not.toContain(exactText);
    }
    const roomAfter = await fixture.room.getRoom(
      fixture.daniel.id,
      fixture.caseId,
    );
    const eventsAfter = await connection.pool.query(
      "select id, event_sequence, event_type from room_domain_events where fixture_namespace = $1 and case_id = $2 order by event_sequence",
      [fixtureNamespace, fixture.caseId],
    );
    expect(roomAfter.roomVersion).toBe(roomBefore.roomVersion);
    expect(eventsAfter.rows).toEqual(eventsBefore.rows);

    await memory.decideProposal(fixture.maya.id, fixture.caseId, original.id, {
      expectedProposalVersion: privateVersion,
      decision: "source_approve",
      idempotencyKey: "own-correction-second-approve",
    });
    const reaccepted = await memory.decideProposal(
      fixture.daniel.id,
      fixture.caseId,
      original.id,
      {
        decisionToken: await readPartnerDecisionToken(
          memory,
          fixture.daniel.id,
          fixture.caseId,
          original.id,
        ),
        decision: "accept",
        idempotencyKey: "own-correction-second-accept",
      },
    );
    const currentItem = reaccepted.memory.shared.items.find(
      (item) => item.id === originalItem.id,
    )!;
    expect(currentItem.status).toBe("active");
    const sourceText = "FICTIONAL_SOURCE_SUBMISSION_SECOND_CYCLE";
    await memory.correctItem(fixture.maya.id, fixture.caseId, currentItem.id, {
      expectedItemVersion: currentItem.version,
      exactText: sourceText,
      idempotencyKey: "own-correction-source-submit",
    });
    const secondCycle = await memory.getMemory(
      fixture.daniel.id,
      fixture.caseId,
    );
    expect(
      secondCycle.shared.proposals.find(
        (proposal) => proposal.id === original.id,
      ),
    ).toBeUndefined();
    expect(JSON.stringify(secondCycle)).not.toContain(submittedText);
    expect(JSON.stringify(secondCycle)).not.toContain(sourceText);
  }, 120_000);
});
