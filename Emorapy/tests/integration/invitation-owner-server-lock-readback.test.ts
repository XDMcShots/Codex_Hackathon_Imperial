import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { attestTestDatabaseTarget } from "../../scripts/database/postgresql-major-attestation";
import { parseTestDatabaseEnvironment } from "@/server/config/database-environment";
import {
  createDatabaseConnection,
  type DatabaseConnection,
} from "@/server/data/database";
import { seedFictionalPrincipals } from "@/server/data/fixtures/fictional-principals";
import { createPrivateCaseService } from "@/server/domain/case/private-case-service";
import { createInvitationService } from "@/server/domain/invitation/invitation-service";
import { createRelationshipService } from "@/server/domain/relationship/relationship-service";
import {
  holdCaseLock,
  waitUntilBlockedBy,
  waitUntilTwoCommandChainFrom,
} from "./support/relationship-authority-barrier";

const currentTime = new Date("2026-07-19T16:00:00.000Z");
const expiry = new Date("2026-07-26T16:00:00.000Z");

describe("[ACTIVE-103] owner readback while the original holds a server lock", () => {
  const environment = parseTestDatabaseEnvironment(process.env);
  let connection: DatabaseConnection;

  beforeAll(async () => {
    if (process.env.MODEL_PROVIDER !== "fake")
      throw new Error("fictional fake profile required");
    await attestTestDatabaseTarget(environment.DATABASE_URL);
    connection = createDatabaseConnection(environment);
  });
  afterAll(async () => {
    await connection?.close();
  });

  it.each(["remind", "withdraw", "renew"] as const)(
    "%s readback ordering follows the actual locks",
    async (action) => {
      const fixtureNamespace = `${environment.DEMO_FIXTURE_NAMESPACE}-lock-${randomUUID()}`;
      const [maya, daniel] = await seedFictionalPrincipals(
        connection.database,
        fixtureNamespace,
      );
      if (!maya || !daniel) throw new Error("Expected fictional principals");
      const relationships = createRelationshipService({
        database: connection.database,
        fixtureNamespace,
        now: () => currentTime,
      });
      const proposal = await relationships.createProposal(maya.id, {
        inviteeUserId: daniel.id,
        neutralLabel: "Repair partners",
        expiresAt: expiry,
        idempotencyKey: "lock-link-key",
      });
      await relationships.decideProposal(maya.id, proposal.proposal.id, {
        proposalVersion: 1,
        expectedVersion: 1,
        decision: "accept",
      });
      await relationships.decideProposal(daniel.id, proposal.proposal.id, {
        proposalVersion: 1,
        expectedVersion: 1,
        decision: "accept",
      });
      const cases = createPrivateCaseService({
        database: connection.database,
        fixtureNamespace,
        now: () => currentTime,
      });
      const created = await cases.createCase(maya.id, {
        privateTitle: "Fictional title",
        neutralTopic: "A plan that changed",
        incidentPrompt: "Fictional incident",
        desiredOutcome: "Fictional outcome",
        readiness: "ready_for_structure",
        idempotencyKey: "lock-case-key",
      });
      const service = createInvitationService({
        database: connection.database,
        fixtureNamespace,
        now: () => currentTime,
      });
      const sent = await service.send(maya.id, created.case.id, {
        expectedCaseVersion: 1,
        expiresAt: expiry,
        idempotencyKey: "lock-send-key",
      });
      if (action === "renew")
        await service.withdraw(maya.id, sent.invitation.id, {
          expectedVersion: 1,
          idempotencyKey: "lock-setup-withdraw",
        });
      const gate = await holdCaseLock(
        connection,
        fixtureNamespace,
        created.case.id,
      );
      let released = false;
      const original =
        action === "remind"
          ? service.remind(maya.id, sent.invitation.id, {
              expectedVersion: 1,
              idempotencyKey: "lock-action-key",
            })
          : action === "withdraw"
            ? service.withdraw(maya.id, sent.invitation.id, {
                expectedVersion: 1,
                idempotencyKey: "lock-action-key",
              })
            : service.renew(maya.id, sent.invitation.id, {
                expectedVersion: 1,
                expiresAt: expiry,
                idempotencyKey: "lock-action-key",
              });
      // Keep rejections observed while PostgreSQL is intentionally blocked.
      void original.catch(() => {});
      let readback: ReturnType<typeof service.getForOwner> | undefined;
      try {
        await waitUntilBlockedBy(connection, gate.blockerPid);
        readback = service.getForOwner(maya.id, created.case.id);
        void readback.catch(() => {});
        if (action === "renew") {
          const old = await Promise.race([
            readback,
            new Promise<never>((_, reject) =>
              setTimeout(
                () =>
                  reject(
                    new Error(
                      "withdrawn GET did not finish while renewal held relationship lock",
                    ),
                  ),
                2000,
              ),
            ),
          ]);
          expect(old).toMatchObject({
            id: sent.invitation.id,
            status: "withdrawn",
            version: 1,
          });
        } else {
          // Prove the specific chain gate -> original -> GET, rather than assuming
          // a short timeout means GET is blocked.
          await waitUntilTwoCommandChainFrom(connection, gate.blockerPid);
        }
        await gate.commit();
        released = true;
        const result = await original;
        const current = await readback;
        expect(result.receipt).toMatchObject({
          commandType: `case_invitation.${action}`,
          targetId: sent.invitation.id,
          resultingVersion: action === "renew" ? 2 : 1,
          idempotencyStatus: "created",
        });
        if (action === "withdraw")
          expect(current).toMatchObject({ status: "withdrawn", version: 1 });
        if (action === "remind")
          expect(current).toMatchObject({ status: "sent", version: 1 });
        const saved = await connection.pool.query(
          "SELECT id FROM operation_receipts WHERE fixture_namespace=$1 AND actor_user_id=$2 AND target_id=$3 AND command_type=$4",
          [
            fixtureNamespace,
            maya.id,
            sent.invitation.id,
            `case_invitation.${action}`,
          ],
        );
        expect(saved.rowCount).toBe(1);
      } finally {
        if (!released) await gate.rollback();
        await Promise.allSettled([original, ...(readback ? [readback] : [])]);
      }
    },
    15000,
  );
});
