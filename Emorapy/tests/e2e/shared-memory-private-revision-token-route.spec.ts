import { randomUUID } from "node:crypto";
import {
  expect,
  test,
  type APIRequestContext,
  type Page,
} from "@playwright/test";

import { attestTestDatabaseTarget } from "../../scripts/database/postgresql-major-attestation";
import { parseTestDatabaseEnvironment } from "@/server/config/database-environment";
import { createDatabaseConnection } from "@/server/data/database";
import { createRegistryMemoryFixture } from "../integration/support/context-registry-fixture";
import { startSession } from "./support/active-room";
import { openDetailsPath } from "./support/details-card";

type Proposal = {
  id: string;
  version?: number;
  decisionToken?: string;
  projection?: string;
  exactText: string;
  availableActions: string[];
};
type Item = { id: string; version: number; status: string; target: string };
type Memory = {
  private: { proposal: Proposal | null };
  shared: { proposals: Proposal[]; items: Item[] };
};

async function readMemory(
  request: APIRequestContext,
  caseId: string,
): Promise<Memory> {
  const response = await request.get(`/api/cases/${caseId}/shared-memory`);
  expect(response.status()).toBe(200);
  return (await response.json()).data as Memory;
}

async function openMemory(page: Page) {
  await openDetailsPath(page, "Context & AI settings");
  const panel = page.getByTestId("shared-memory-panel");
  const outer = panel.locator("xpath=..");
  if ((await outer.getAttribute("open")) === null)
    await outer.locator(":scope > summary").click();
  if ((await panel.getAttribute("open")) === null)
    await panel.locator(":scope > summary").click();
  return panel;
}

test("[ACTIVE-086] partner surfaces do not expose private proposal revisions", async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(90_000);
  const environment = parseTestDatabaseEnvironment(process.env);
  const namespace = environment.DEMO_FIXTURE_NAMESPACE;
  if (
    !baseURL ||
    process.env.APP_ENV !== "test" ||
    process.env.MODEL_PROVIDER !== "fake" ||
    !/^active086-[a-z0-9-]+$/.test(namespace) ||
    namespace !== process.env.ACTIVE086_TEST_NAMESPACE ||
    !/^\d+$/.test(process.env.ACTIVE086_TEST_SYSTEM_ID ?? "") ||
    !/^\d+$/.test(process.env.ACTIVE086_TEST_JOURNAL_COUNT ?? "")
  )
    throw new Error("Attested isolated fictional target required");
  await attestTestDatabaseTarget(environment.DATABASE_URL);
  const connection = createDatabaseConnection(environment);
  const maya = await browser.newContext({ baseURL });
  const daniel = await browser.newContext({ baseURL });
  const mayaPage = await maya.newPage();
  const danielPage = await daniel.newPage();
  try {
    const identity = await connection.pool.query<{
      database_name: string;
      system_identifier: string;
    }>(
      "SELECT current_database() AS database_name, system_identifier::text FROM pg_control_system()",
    );
    const journal = await connection.pool.query<{ count: string }>(
      "SELECT count(*)::text AS count FROM drizzle.__drizzle_migrations",
    );
    if (
      identity.rows[0]?.database_name !== "emorapy_test" ||
      identity.rows[0]?.system_identifier !==
        process.env.ACTIVE086_TEST_SYSTEM_ID ||
      journal.rows[0]?.count !== process.env.ACTIVE086_TEST_JOURNAL_COUNT
    )
      throw new Error("Fictional target mismatch");
    const tables = await connection.pool.query<{ table_name: string }>(
      "SELECT table_name FROM information_schema.columns WHERE table_schema='public' AND column_name='fixture_namespace'",
    );
    for (const row of tables.rows) {
      const name = row.table_name.replaceAll('"', '""');
      const result = await connection.pool.query(
        `SELECT EXISTS (SELECT 1 FROM public."${name}" WHERE fixture_namespace=$1) AS present`,
        [namespace],
      );
      if (result.rows[0]?.present)
        throw new Error("Fictional namespace is not empty");
    }
    const now = new Date();
    const fixture = await createRegistryMemoryFixture({
      connection,
      fixtureNamespace: namespace,
      now,
      keyPrefix: "active086-token-route",
    });
    await Promise.all([
      startSession(mayaPage, "Maya"),
      startSession(danielPage, "Daniel"),
    ]);
    const sourceId = (await (await maya.request.get("/api/me")).json()).data
      .id as string;
    const actorId = (await (await daniel.request.get("/api/me")).json()).data
      .id as string;
    expect(sourceId).toBe(fixture.maya.id);
    expect(actorId).toBe(fixture.daniel.id);
    const path = `/api/cases/${fixture.caseId}/shared-memory`;
    const sourceHeaders = { "X-Emorapy-Expected-Principal": sourceId };
    const partnerHeaders = { "X-Emorapy-Expected-Principal": actorId };
    const wrongPrincipal = await daniel.request.get(path, {
      headers: sourceHeaders,
    });
    expect(wrongPrincipal.status()).toBe(401);
    expect(wrongPrincipal.headers()["cache-control"]).toContain("no-store");
    const create = await maya.request.post(path, {
      headers: {
        ...sourceHeaders,
        "Idempotency-Key": `active086-create-${randomUUID()}`,
      },
      data: {
        target: "durable_shared_fact",
        expectedPrivateProposalVersion:
          fixture.mayaLearning.approvedProposal.version,
      },
    });
    expect(create.status()).toBe(200);
    const initial = ((await create.json()).data as Memory).private.proposal;
    if (!initial || !initial.version)
      throw new Error("Missing source private proposal");
    const decisionPath = `${path}/proposals/${initial.id}/decisions`;
    const approve = await maya.request.post(decisionPath, {
      headers: {
        ...sourceHeaders,
        "Idempotency-Key": `active086-approve-${randomUUID()}`,
      },
      data: {
        expectedProposalVersion: initial.version,
        decision: "source_approve",
      },
    });
    expect(approve.status()).toBe(200);
    const firstPartner = (
      await readMemory(daniel.request, fixture.caseId)
    ).shared.proposals.find((proposal) => proposal.id === initial.id);
    if (!firstPartner) throw new Error("Missing initial partner proposal");
    if (!firstPartner.decisionToken)
      throw new Error("Missing initial partner token");
    const firstInput = {
      decisionToken: firstPartner.decisionToken,
      decision: "accept",
    };
    const accept = await daniel.request.post(decisionPath, {
      headers: {
        ...partnerHeaders,
        "Idempotency-Key": `active086-initial-accept-${randomUUID()}`,
      },
      data: firstInput,
    });
    expect(accept.status()).toBe(200);
    const item = ((await accept.json()).data as Memory).shared.items.find(
      (row) => row.target === "durable_shared_fact" && row.status === "active",
    );
    if (!item) throw new Error("Missing accepted fictional item");
    const correct = await daniel.request.post(
      `${path}/items/${item.id}/corrections`,
      {
        headers: {
          ...partnerHeaders,
          "Idempotency-Key": `active086-correct-${randomUUID()}`,
        },
        data: {
          expectedItemVersion: item.version,
          exactText: "Fictional partner correction.",
        },
      },
    );
    expect(correct.status()).toBe(200);
    const historical = (
      await readMemory(daniel.request, fixture.caseId)
    ).shared.proposals.find((proposal) => proposal.id === initial.id);
    if (!historical || historical.projection !== "own_submitted_correction")
      throw new Error("Missing historical correction");
    expect.soft(historical).not.toHaveProperty("version");
    expect.soft(historical).not.toHaveProperty("decisionToken");
    let sourceProposal = (await readMemory(maya.request, fixture.caseId))
      .private.proposal;
    if (!sourceProposal || !sourceProposal.version)
      throw new Error("Missing source correction");
    for (const suffix of ["one", "two"]) {
      const edit = await maya.request.post(
        `${path}/proposals/${initial.id}/edits`,
        {
          headers: {
            ...sourceHeaders,
            "Idempotency-Key": `active086-edit-${suffix}-${randomUUID()}`,
          },
          data: {
            expectedProposalVersion: sourceProposal.version,
            exactText: `Fictional source-private wording ${suffix}.`,
          },
        },
      );
      expect(edit.status()).toBe(200);
      sourceProposal = ((await edit.json()).data as Memory).private.proposal;
      if (!sourceProposal || !sourceProposal.version)
        throw new Error("Missing edited source proposal");
    }
    const stillHistorical = (
      await readMemory(daniel.request, fixture.caseId)
    ).shared.proposals.find((proposal) => proposal.id === initial.id);
    expect(stillHistorical).toEqual(historical);
    const reapprove = await maya.request.post(decisionPath, {
      headers: {
        ...sourceHeaders,
        "Idempotency-Key": `active086-reapprove-${randomUUID()}`,
      },
      data: {
        expectedProposalVersion: sourceProposal.version,
        decision: "source_approve",
      },
    });
    expect(reapprove.status()).toBe(200);
    const partnerRead = await daniel.request.get(path, {
      headers: partnerHeaders,
    });
    expect(partnerRead.status()).toBe(200);
    expect
      .soft(partnerRead.headers()["cache-control"] ?? "")
      .toContain("no-store");
    const publicProposal = (
      (await partnerRead.json()).data as Memory
    ).shared.proposals.find((proposal) => proposal.id === initial.id);
    if (!publicProposal) throw new Error("Missing reapproved partner proposal");
    expect.soft(publicProposal).not.toHaveProperty("version");
    expect
      .soft(publicProposal.decisionToken)
      .toMatch(/^sm1\.[A-Za-z0-9_-]{43}$/);
    const registry = await daniel.request.get(
      "/api/memory/registry?collection=shared_proposals",
      { headers: partnerHeaders },
    );
    expect(registry.status()).toBe(200);
    expect(registry.headers()["cache-control"]).toContain("no-store");
    const records = (await registry.json()).data.records as Array<{
      id: string;
      version?: number;
      sourceReference: string;
    }>;
    const record = records.find((entry) => entry.id === initial.id);
    if (!record) throw new Error("Missing partner registry proposal");
    expect.soft(record).not.toHaveProperty("version");
    expect.soft(record.sourceReference).not.toMatch(/\bv\d+\b/);
    const roomResult = await daniel.request.get(
      `/api/cases/${fixture.caseId}/room`,
    );
    expect(roomResult.status()).toBe(200);
    const roomId = (await roomResult.json()).data.roomId as string;
    for (const pagePath of [
      `/rooms/${roomId}`,
      `/cases/${fixture.caseId}/outcome`,
    ]) {
      const pageResponse = await daniel.request.get(pagePath);
      expect(pageResponse.status()).toBe(200);
      expect
        .soft(pageResponse.headers()["cache-control"] ?? "")
        .toContain("no-store");
      const payload = (await pageResponse.text()).replaceAll('\\"', '"');
      expect.soft(payload).toContain(publicProposal.decisionToken!);
      expect.soft(payload).not.toContain(`"id":"${initial.id}","version":`);
    }
    await danielPage.goto(`/rooms/${roomId}`);
    const panel = await openMemory(danielPage);
    const card = panel
      .locator("article")
      .filter({ hasText: "Fictional source-private wording two." });
    await expect(card).toBeVisible();
    expect
      .soft(await card.getByText("Edited", { exact: true }).count())
      .toBe(0);
    const wrongGuess = await daniel.request.post(decisionPath, {
      headers: {
        ...partnerHeaders,
        "Idempotency-Key": `active086-wrong-${randomUUID()}`,
      },
      data: {
        expectedProposalVersion: sourceProposal.version - 1,
        decision: "accept",
      },
    });
    expect.soft(wrongGuess.status()).toBe(400);
    expect.soft(wrongGuess.headers()["cache-control"]).toContain("no-store");
    expect.soft((await wrongGuess.json()).error.code).toBe("invalid_request");
    const operationKey = `active086-correct-${randomUUID()}`;
    const numericProbe = await daniel.request.post(decisionPath, {
      headers: { ...partnerHeaders, "Idempotency-Key": operationKey },
      data: {
        expectedProposalVersion: sourceProposal.version,
        decision: "accept",
      },
    });
    expect(numericProbe.status()).toBe(400);
    if (!publicProposal.decisionToken) throw new Error("Missing partner token");
    const correctBody = {
      decisionToken: publicProposal.decisionToken,
      decision: "accept",
    };
    const created = await daniel.request.post(decisionPath, {
      headers: { ...partnerHeaders, "Idempotency-Key": operationKey },
      data: correctBody,
    });
    expect(created.status()).toBe(200);
    const createdBody = await created.json();
    expect.soft(createdBody.receipt).not.toHaveProperty("resultingVersion");
    expect.soft(createdBody.receipt).toMatchObject({
      decisionToken: publicProposal.decisionToken,
      decision: "accept",
    });
    const replay = await daniel.request.post(decisionPath, {
      headers: { ...partnerHeaders, "Idempotency-Key": operationKey },
      data: correctBody,
    });
    expect(replay.status()).toBe(200);
    const replayBody = await replay.json();
    expect(replayBody.receipt.operationId).toBe(
      createdBody.receipt.operationId,
    );
    expect(replayBody.receipt.idempotencyStatus).toBe("replayed");
    expect.soft(replayBody.receipt).not.toHaveProperty("resultingVersion");
    expect.soft(replayBody.receipt).toMatchObject({
      decisionToken: publicProposal.decisionToken,
      decision: "accept",
    });
    const oldNumericReplay = await daniel.request.post(decisionPath, {
      headers: { ...partnerHeaders, "Idempotency-Key": operationKey },
      data: {
        expectedProposalVersion: sourceProposal.version,
        decision: "accept",
      },
    });
    expect.soft(oldNumericReplay.status()).toBe(400);
  } finally {
    await Promise.all([maya.close(), daniel.close(), connection.close()]);
  }
});
